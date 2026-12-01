"""Cache the survey classification independently from its leaf bibliographies."""
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from hashlib import sha256
import json
import logging
from threading import Lock
from time import time
from urllib.error import HTTPError

from deal_survey.mineru_pdf import _write_json
from deal_survey.reader import reference_catalogue
from deal_survey.server import RequestError

import aliyun
from exploration import file_digest
from reference_sources import resolved_reference_catalogue
from survey_labels import SurveyLabelFormatter, survey_topic
from survey_map import build_survey_map
from survey_expansion import expand_survey_map
from survey_paper_sources import paper_link_signature


READING_RECIPE = "grounded-survey-agent-1"
TREE_RECIPE = "printed-taxonomy-review-3"
EXPANSION_RECIPE = "survey-paper-review-1"
PAPER_RETRY_SECONDS = 6 * 3600


@lru_cache(maxsize=64)
def _digest(path, size, mtime_ns):
    if path.name == "reader.json":
        # Link resolution and summary jobs rewrite this file independently of its source passages.
        reader = json.loads(path.read_text())
        sections = []
        for section in reader.get("sections", []):
            references = [(r.get("id"), r.get("number"), r.get("link_kind") == "resource", r.get("quotes"))
                          for r in section.get("references", [])]
            sections.append(([section.get(k) for k in ("id", "parent_id", "level", "title", "blocks")], references))
        # Keep the persisted order of modern readers. Older ones can store works
        # only in bibliography or section copies; those entries affect the tree too.
        entries = {r["id"]: r for r in reader.get("references", [])}
        entries.update(reference_catalogue(reader))
        bibliography = [(rid, ref.get("number"), ref.get("entry")) for rid, ref in entries.items()]
        material = [reader.get("pages"), reader.get("title"), sections, bibliography]
        return sha256(json.dumps(material, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    return file_digest(path)


def _source_version(folder, recipe=None):
    digests = []
    for filename in ("source.pdf", "reader.json", "reading/survey.json", "cloud/result.zip"):
        path = folder / filename
        if path.is_file():
            stat = path.stat()
            digests.append(_digest(path, stat.st_size, stat.st_mtime_ns))
        else:
            digests.append(None)
    deployment = [aliyun.chat_endpoint(), aliyun.model_name(), aliyun.model_name("ALIYUN_FIGURE_MODEL")]
    return sha256(json.dumps([recipe or TREE_RECIPE, deployment, digests]).encode()).hexdigest()


@lru_cache(maxsize=6)
def _local_tree(folder, version):
    return build_survey_map(folder)


@lru_cache(maxsize=8)
def _load(path, size, mtime_ns):
    try:
        result = json.loads(path.read_text())
        if isinstance(result, dict) and isinstance(result.get("map"), dict):
            return result
    except (FileNotFoundError, ValueError):
        pass
    return {}


def _saved_map(path, version, model):
    try:
        stat = path.stat()
    except FileNotFoundError:
        return {}
    saved = _load(path, stat.st_size, stat.st_mtime_ns)
    if saved.get("sourceVersion") == version and saved.get("model") == model:
        return saved
    return {}


@lru_cache(maxsize=6)
def _preview(folder, version, links, checkpoint_model):
    # A link or title correction refreshes cards without re-extracting the tree.
    if checkpoint_model:
        checkpoint = _saved_map(folder / "survey-map.json", version, checkpoint_model)
        if checkpoint:
            return expand_survey_map(folder, checkpoint["map"])
    return expand_survey_map(folder, _local_tree(folder, version))


@lru_cache(maxsize=32)
def _paper_links(path, size, mtime_ns):
    catalogue = resolved_reference_catalogue(json.loads(path.read_text()))
    signatures = sorted((rid, ref.get("title"), ref.get("publication_year"), ref.get("year"),
                         paper_link_signature(ref)) for rid, ref in catalogue.items())
    return sha256(json.dumps([EXPANSION_RECIPE, signatures], sort_keys=True).encode()).hexdigest()


def _link_version(folder):
    path = folder / "reader.json"
    stat = path.stat()
    return _paper_links(path, stat.st_size, stat.st_mtime_ns)


@lru_cache(maxsize=8)
def _label_formatter(path, size, mtime_ns):
    reader = json.loads(path.read_text())

    def passages():
        yield reader.get("title", "")
        for section in reader.get("sections", []):
            for block in section.get("blocks", []):
                if block.get("type") == "text":
                    yield block.get("text") or ""
        for ref in reference_catalogue(reader).values():
            yield ref.get("title") or ""

    return SurveyLabelFormatter(passages())


class SurveyMapJobs:
    def __init__(self):
        self.pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="survey-map")
        self.lock = Lock()
        self.running = set()
        self.failures = {}

    def close(self):
        self.pool.shutdown(wait=True, cancel_futures=True)

    def _generate(self, folder, version, model, links):
        try:
            checkpoint = _saved_map(folder / "survey-map.json", version, model)
            base = checkpoint.get("map")
            metadata = {"sourceVersion": version, "model": model}
            if base is None:
                base = build_survey_map(folder, model=model, source_version=_source_version(folder, READING_RECIPE))
                with self.lock:
                    if _source_version(folder) != version:
                        return
                    _write_json(folder / "survey-map.json", {**metadata, "map": base})
            # Resolution can finish while the survey itself is being read.
            links = _link_version(folder)
            result = expand_survey_map(folder, base, model=model)
            with self.lock:
                if _source_version(folder) != version or _link_version(folder) != links:
                    return
                path = folder / "survey-map-expanded.json"
                previous = _saved_map(path, version, model)
                if (previous.get("linkVersion") == links
                        and result.get("expansion", {}).get("retryable")
                        and previous["map"].get("expansion", {}).get("usedPapers", 0)
                            > result["expansion"].get("usedPapers", 0)):
                    previous_map = previous["map"]
                    result = {**previous_map, "expansion": {**previous_map["expansion"], "retryable": True,
                              "reviewFailed": result["expansion"].get("reviewFailed", False)}}
                _write_json(path, {**metadata, "linkVersion": links,
                                   "updatedAt": time(), "map": result})
        except Exception as error:
            # Provider payloads and source passages must not leak in error responses.
            status = error.code if isinstance(error, HTTPError) else None
            logging.getLogger(__name__).warning("Survey map generation failed (%s, HTTP %s)", type(error).__name__, status)
            messages = {401: "模型凭据无效，请检查服务端配置。", 403: "模型服务拒绝了本次精读请求。",
                        429: "模型服务已达调用限额，请稍后重试。", 404: "配置的精读模型不可用。"}
            with self.lock:
                if len(self.failures) >= 64:
                    self.failures.pop(next(iter(self.failures)))
                self.failures[folder, version, model, links] = (str(error) if isinstance(error, RequestError) else
                                      messages.get(status, "导图补充未完成，已保留可用的原文依据。"))
        finally:
            with self.lock:
                self.running.discard(folder)

    def view(self, folder, start=False):
        result = self._result(folder, start)
        path = folder / "reader.json"
        stat = path.stat()
        format_label = _label_formatter(path, stat.st_size, stat.st_mtime_ns)
        # Normalize the public labels after grounding. IDs, quoted evidence and
        # bibliographic titles retain their original spellings for every reader.
        return {**result, "rootLabel": format_label(result.get("rootLabel") or survey_topic(result["title"])),
                "nodes": [{**node, "label": format_label(node["label"])} for node in result["nodes"]]}

    def _result(self, folder, start):
        version = _source_version(folder)
        model = aliyun.model_name()
        configured = aliyun.configured(model)
        links = _link_version(folder)
        key = (folder, version, model, links)
        with self.lock:
            checkpoint = _saved_map(folder / "survey-map.json", version, model)
            base = checkpoint.get("map")
            saved = _saved_map(folder / "survey-map-expanded.json", version, model)
            extended = None
            review_failed = False
            if saved.get("linkVersion") == links:
                extended = saved["map"]
                expansion = extended.get("expansion", {})
                review_failed = expansion.get("reviewFailed")
                if not review_failed and (not expansion.get("retryable") or time() - saved["updatedAt"] < PAPER_RETRY_SECONDS):
                    return {**extended, "mode": "agent", "model": model, "status": "ready", "canRefine": False}

            if start and configured and folder not in self.running:
                if len(self.running) >= 4:
                    raise RequestError(429, "阅读任务较多，请稍后重试。")
                self.running.add(folder)
                self.failures.pop(key, None)
                self.pool.submit(self._generate, *key)
            message = self.failures.get(key)
            if review_failed and not message and folder not in self.running:
                message = "部分关联文献的模型核对失败，已保留导图和已核对的文献。"
            status = "building" if folder in self.running else "failed" if message else "ready"
        preview = extended or _preview(folder, version, links, model if base else None)
        return {**preview, "mode": "agent" if extended or base else "extractive",
                "status": status, "stage": "literature" if base else "survey", "canRefine": configured,
                **({"message": message} if message else {})}
