"""Cache the survey classification independently from its leaf bibliographies."""
from contextvars import copy_context
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from hashlib import sha256
import json
import logging
import re
from threading import Lock
from time import time
from urllib.error import HTTPError

from deal_survey.mineru_pdf import _write_json
from deal_survey.reader import reference_catalogue
from deal_survey.server import RequestError

import aliyun
from demo_publication import published_view
from exploration import file_digest
from reference_sources import resolved_reference_catalogue
from resource_links import resource_reference_ids
from survey_labels import SurveyLabelFormatter, survey_topic
from survey_map import build_survey_map
from survey_expansion import expand_survey_map
from survey_paper_sources import paper_link_signature


READING_RECIPE = "grounded-survey-agent-1"
TREE_RECIPE = "grounded-topic-branches-8"
EXPANSION_RECIPE = "grounded-branch-bibliographies-6"
PAPER_RETRY_SECONDS = 6 * 3600


@lru_cache(maxsize=64)
def _digest(path, size, ctime_ns, inode):
    if path.name == "reader.json":
        # Link resolution and summary jobs rewrite this file independently of its source passages.
        reader = json.loads(path.read_text())
        catalogue = reference_catalogue(reader)
        resources = resource_reference_ids(catalogue)
        sections = []
        for section in reader.get("sections", []):
            references = [(r.get("id"), r.get("number"), r.get("id") in resources or r.get("link_kind") == "resource", r.get("quotes"))
                          for r in section.get("references", [])]
            sections.append(([section.get(k) for k in ("id", "parent_id", "level", "title", "blocks")], references))
        # Keep the persisted order of modern readers. Older ones can store works
        # only in bibliography or section copies; those entries affect the tree too.
        entries = {r["id"]: r for r in reader.get("references", [])}
        entries.update(catalogue)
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
            digests.append(_digest(path, stat.st_size, stat.st_ctime_ns, stat.st_ino))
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
            # The map and its inputs define the publication. Refreshing a timestamp
            # alone should not invalidate an already prepared evolution view.
            publication = [result.get(k) for k in ("sourceVersion", "linkVersion", "model", "map")]
            version = sha256(json.dumps(publication, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
            return {**result, "mapVersion": version}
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


def _job_key(folder):
    model = aliyun.model_name()
    return _source_version(folder), model if aliyun.configured(model) else None, _link_version(folder)


def _finished_cache(folder, key):
    version, model, links = key
    saved = _saved_map(folder / "survey-map-expanded.json", version, model)
    if saved.get("linkVersion") == links and not saved["map"].get("expansion", {}).get("reviewFailed"):
        return saved
    return {}


@lru_cache(maxsize=32)
def _reader_title(path, size, mtime_ns):
    return json.loads(path.read_text()).get("title") or "综述"


@lru_cache(maxsize=8)
def _reading_context(path, size, mtime_ns):
    reader = json.loads(path.read_text())

    def passages():
        yield reader.get("title", "")
        for section in reader.get("sections", []):
            for block in section.get("blocks", []):
                if block.get("type") == "text":
                    yield block.get("text") or ""
        for ref in reference_catalogue(reader).values():
            yield ref.get("title") or ""

    candidates = []
    for section in reader.get("sections", []):
        if not section.get("id") or re.fullmatch(r"(?:references|bibliography|参考文献)", section.get("title", "").strip(), re.I):
            continue
        for block in section.get("blocks", []):
            text = block.get("text") or ""
            if (block.get("type") == "text" and type(block.get("page")) is int and block["page"] > 0
                    and re.search(r"(?<!\d)[12]\d{3}(?!\d)", text)
                    and re.search(r"\b(?:first|originally)\b|最早|最初|首次", text, re.I)):
                candidates.append({"sectionId": section["id"], "kind": "text", "page": block["page"],
                                   "blockIndex": block.get("block_index"), "text": text})
    return SurveyLabelFormatter(passages()), candidates


def _origin_evidence(label, candidates):
    name = re.sub(r"\s*[(（]§[\d.]+[)）]\s*$", "", label).strip().casefold()
    matches = [row for row in candidates if name and name in row["text"].casefold()]
    return {"originEvidence": matches} if matches else {}


class SurveyMapJobs:
    def __init__(self, *, on_ready=None):
        self.pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="survey-map")
        self.lock = Lock()
        self.running = set()
        self.failures = {}
        self.closing = False
        self.on_ready = on_ready

    def close(self):
        with self.lock:
            self.closing = True
        self.pool.shutdown(wait=True, cancel_futures=True)

    def ensure(self, folder, *, retry=False, synchronous=False):
        if (folder / "demo" / "survey-map.json").is_file():
            return
        key = _job_key(folder)
        with self.lock:
            if self.closing or folder in self.running:
                return
            saved = _finished_cache(folder, key)
            # Retry temporarily unavailable primary papers in the background.
            # A completed map for this same input stays available during that retry.
            if saved and (not saved["map"].get("expansion", {}).get("retryable")
                          or time() - saved.get("updatedAt", 0) < PAPER_RETRY_SECONDS):
                return
            failed = self.failures.get(folder)
            if not retry and failed and failed[0] == key:
                return
            self.failures.pop(folder, None)
            self.running.add(folder)
            if not synchronous:
                self.pool.submit(copy_context().run, self._generate, folder, key)
                return
        self._generate(folder, key)

    def _build(self, folder, version, model):
        path = folder / "survey-map.json"
        base = _saved_map(path, version, model).get("map")
        if base is None:
            base = (build_survey_map(folder, model=model, source_version=_source_version(folder, READING_RECIPE))
                    if model else _local_tree(folder, version))
            if _source_version(folder) != version:
                return None
            _write_json(path, {"sourceVersion": version, "model": model, "map": base})
        return base

    def _generate(self, folder, key):
        while True:
            version, model, links = key
            message, result = None, None
            try:
                base = self._build(folder, version, model)
                if base is not None:
                    # Include links resolved while the survey itself was being read.
                    links = _link_version(folder)
                    result = expand_survey_map(folder, base, model=model)
                    if result.get("expansion", {}).get("reviewFailed"):
                        message = "关联文献核对未完成，请重试。"
            except Exception as error:
                message = self._failure_message(error)

            key = version, model, links
            published = None
            with self.lock:
                try:
                    current = _job_key(folder)
                    if not self.closing and (current != key or result is None and message is None):
                        key = current
                        continue
                    if current == key and result is not None and message is None:
                        previous = _finished_cache(folder, key).get("map")
                        expansion = result.get("expansion", {})
                        if (previous and expansion.get("retryable")
                                and previous.get("expansion", {}).get("usedPapers", 0) > expansion.get("usedPapers", 0)):
                            result = previous
                        _write_json(folder / "survey-map-expanded.json",
                                    {"sourceVersion": version, "model": model, "linkVersion": links,
                                     "updatedAt": time(), "map": result})
                        published = _finished_cache(folder, key)
                except Exception as error:
                    message = self._failure_message(error)
                if message:
                    self.failures[folder] = key, message
                self.running.remove(folder)
            if published and self.on_ready:
                try:
                    self.on_ready(folder, self._public_view(folder, published, model))
                except Exception as error:
                    logging.getLogger(__name__).warning("Could not schedule evolution preparation (%s)", type(error).__name__)
            return

    @staticmethod
    def _failure_message(error):
        if isinstance(error, RequestError):
            return str(error)
        status = error.code if isinstance(error, HTTPError) else None
        logging.getLogger(__name__).warning("Survey map generation failed (%s, HTTP %s)", type(error).__name__, status)
        messages = {401: "模型凭据无效，请检查服务端配置。", 403: "模型服务拒绝了本次精读请求。",
                    429: "模型服务已达调用限额，请稍后重试。", 404: "配置的精读模型不可用。"}
        return messages.get(status, "综述导图生成失败，请重试。")

    def view(self, folder, start=False, *, synchronous=False):
        demo = published_view(folder, "survey-map.json")
        if demo is not None:
            return demo
        if start:
            self.ensure(folder, retry=True, synchronous=synchronous)
        key = _job_key(folder)
        version, model, _ = key
        mode = "agent" if model else "extractive"
        path = folder / "reader.json"
        stat = path.stat()
        with self.lock:
            published = _finished_cache(folder, key)
            failure = self.failures.get(folder)
            message = failure[1] if failure and failure[0] == key else None
        if not published:
            stage = "literature" if _saved_map(folder / "survey-map.json", version, model) else "survey"
            return {"title": _reader_title(path, stat.st_size, stat.st_mtime_ns), "nodes": [], "figures": [],
                    "mode": mode, "status": "failed" if message else "building", "stage": stage,
                    "canRefine": bool(message), **({"message": message} if message else {})}
        return self._public_view(folder, published, model)

    @staticmethod
    def _public_view(folder, published, model):
        result = published["map"]
        path = folder / "reader.json"
        stat = path.stat()
        format_label, candidates = _reading_context(path, stat.st_size, stat.st_mtime_ns)
        root_label = format_label(result.get("rootLabel") or survey_topic(result["title"]))
        # Normalize the public labels after grounding. IDs, quoted evidence and
        # bibliographic titles retain their original spellings for every reader.
        return {**result, "mode": "agent" if model else "extractive", "model": model, "status": "ready", "canRefine": False,
                "mapVersion": published["mapVersion"],
                "rootLabel": root_label, **_origin_evidence(root_label, candidates),
                "nodes": [{**node, "label": format_label(node["label"]), **_origin_evidence(node["label"], candidates)}
                          for node in result["nodes"]]}
