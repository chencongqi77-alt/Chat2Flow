"""Open SurveyLibrary papers on demand in the same persistent store as PDF uploads."""
from collections import deque
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
from hashlib import sha256
import csv
import json
import logging
import os
from pathlib import Path
from queue import Empty
import re
import shutil
from tempfile import NamedTemporaryFile, TemporaryDirectory
from threading import Timer, current_thread
from time import sleep, time
from urllib.parse import quote, urljoin, urlsplit
from uuid import NAMESPACE_URL, uuid5

import httpx
from deal_survey.mineru_pdf import MAX_PDF_BYTES, _write_json
from deal_survey.reader import reference_catalogue, refresh_reference_links
from deal_survey.server import JobStore, RequestError, STAGES, _checking_links, _failure_message

import aliyun
from offline import process_document
from online import OnlineError, process_online
from reference_sources import apply_reference_sources, catalogue_sources, publisher_sources


CATALOG_COMMIT = "87fe6e5646bf29fa301292d56972a667773ad41a"
# Keep the original URL as the UUID namespace for existing reader jobs and bookmarks.
CATALOG_NAMESPACE = f"https://raw.githubusercontent.com/chencongqi77-alt/KESearch/{CATALOG_COMMIT}/SurveyLibrary/papers/"
PUBLIC_PDF_ROOT = "https://raw.githubusercontent.com/chencongqi77-alt/Chat2Flow/095e45c998ad60a7b8f2e5a106678a18f397dd6e/data/SurveyLibrary/papers/"
PINNED_PDF_ROOT = f"https://raw.githubusercontent.com/chencongqi77-alt/Chat2Flow/{CATALOG_COMMIT}/SurveyLibrary/papers/"
CATALOG_DIRECTORY = Path("/survey-library")
CATALOG_PDF_DIRECTORY = CATALOG_DIRECTORY / "papers"
INDEX_PATH = CATALOG_DIRECTORY / "index.json"
PDF_CHUNK_BYTES = 256 * 1024
ARXIV_PDF = re.compile(r"https://arxiv\.org/pdf/(26(?:0[1-9]|1[0-2])\.\d{4,5})(?:v[1-9]\d*)?")
CATALOG_PDF_HOSTS = frozenset({
    "arxiv.org", "aclanthology.org", "openreview.net", "ijcai.org", "www.ijcai.org", "ijcai.scdn2.secure.raxcdn.com",
    "elliottd.github.io", "raw.githubusercontent.com", "www.mdpi.com", "mdpi-res.com", "pub.mdpi-res.com",
    "zenodo.org", "www.preprints.org", "www.techrxiv.org", "jcst.ict.ac.cn", "link.springer.com",
    "www.nature.com", "www.researchsquare.com", "ieeexplore.ieee.org",
})
LINK_RETRY_DELAYS = (60, 300, 900)
RETRYABLE_CHECKS = {"not_attempted", "incomplete", "unavailable", "timeout", "rate_limited"}


class CatalogError(Exception):
    """An actionable message generated locally and safe to display in the reader."""


def configured_parser():
    return "mineru" if os.environ.get("JAVACAM_ONLINE_PROCESSING") == "1" else "local"


def allowed_pdf_url(value):
    url = urlsplit(value)
    mirror = urlsplit(os.getenv("CATALOG_PDF_BASE_URL", ""))
    return (url.scheme == "https" and (url.netloc in CATALOG_PDF_HOSTS or
            (mirror.scheme == "https" and url.netloc == mirror.netloc and not mirror.username))
            and url.path.startswith("/") and not url.fragment)


def pdf_filename(filename):
    return ("/" not in filename and "\\" not in filename and filename.lower().endswith(".pdf")
            and filename.isprintable())


def load_papers(index_path=INDEX_PATH):
    records = json.loads(index_path.read_text(encoding="utf-8"))
    manifest = None
    manifest_file = index_path.with_name("manifest.tsv")
    if manifest_file.is_file() or index_path == INDEX_PATH:
        with manifest_file.open(encoding="utf-8", newline="") as source:
            manifest = {row["id"]: row for row in csv.DictReader(source, delimiter="\t")}
    papers = {}
    for record in records:
        paper_id, path = record["id"], record["pdf"]
        source_only = record.get("access") == "source_only"
        pdf_url = record.get("pdfUrl")
        directory, sep, filename = path.partition("/")
        if (paper_id in papers or (source_only and (path or pdf_url))
                or (not source_only and (directory != "papers" or not sep or not pdf_filename(filename)))):
            raise ValueError(f"SurveyLibrary 索引含有无效的记录 {paper_id}")
        if pdf_url:
            match = ARXIV_PDF.fullmatch(pdf_url)
            arxiv_id = record.get("arxivId")
            if not allowed_pdf_url(pdf_url) or (arxiv_id and (not match or match[1] != arxiv_id)):
                raise ValueError(f"馆藏论文的 PDF 来源无效 {paper_id}")
        papers[paper_id] = {"filename": filename, "title": record["title"],
                            "pdf_url": pdf_url, "source_only": source_only}
        if manifest is not None and not source_only:
            row = manifest.get(paper_id, {})
            if row.get("path") != path or not re.fullmatch(r"[0-9a-f]{64}", row.get("sha256","")):
                raise ValueError(f"无效的馆藏校验清单 {paper_id}")
            papers[paper_id]["digest"] = row["sha256"]
    return papers


def catalogue_identity(paper_id, record):
    pdf_url = record.get("pdf_url")
    if pdf_url:
        if ARXIV_PDF.fullmatch(pdf_url):
            return pdf_url, "arxiv:" + pdf_url.rsplit("/", 1)[1]
        return f"{pdf_url}#{paper_id}", "pdf:" + sha256(pdf_url.encode()).hexdigest()
    return f"{CATALOG_NAMESPACE}#{paper_id}", CATALOG_COMMIT


@contextmanager
def catalogue_pdf_response(url):
    for _ in range(5):
        with httpx.stream("GET", url, headers={"Accept-Encoding": "identity"},
                          timeout=httpx.Timeout(60, connect=15), follow_redirects=False) as response:
            if not response.has_redirect_location:
                yield response
                return
            url = urljoin(url, response.headers["Location"])
            if not allowed_pdf_url(url):
                raise CatalogError("馆藏 PDF 已重定向到未收录的来源。")
    raise CatalogError("馆藏 PDF 重定向次数过多，请检查原文页。")


@contextmanager
def local_pdf_stream(path):
    with path.open("rb") as body:
        yield os.fstat(body.fileno()).st_size, iter(lambda: body.read(PDF_CHUNK_BYTES), b"")


def local_catalogue_pdf(filename):
    path = CATALOG_PDF_DIRECTORY / filename
    if not CATALOG_PDF_DIRECTORY.is_symlink() and path.is_file() and not path.is_symlink():
        return path
    return None


@contextmanager
def paper_stream(source):
    if source.startswith("https://"):
        if not allowed_pdf_url(source):
            raise CatalogError("馆藏 PDF 来源无效。")
        urls = (source,)
    else:
        if not pdf_filename(source):
            raise CatalogError("馆藏 PDF 文件名无效。")
        local = local_catalogue_pdf(source)
        if local is not None:
            with local_pdf_stream(local) as stream:
                yield stream
            return
        filename = quote(source, safe="")
        urls = (PUBLIC_PDF_ROOT + filename, PINNED_PDF_ROOT + filename)
    for url in urls:
        with catalogue_pdf_response(url) as response:
            if len(urls) == 2 and url == urls[0] and response.status_code == 404:
                continue
            response.raise_for_status()
            length = response.headers.get("content-length", "")
            yield int(length) if length.isdecimal() else 0, response.iter_bytes(PDF_CHUNK_BYTES)
            return


def publish_pdf(stream, target: Path, progress, digest=None):
    """Publish only a complete PDF, whether the source is local or remote."""
    path = None
    try:
        with stream as (expected, chunks):
            if expected > MAX_PDF_BYTES:
                raise CatalogError("馆藏 PDF 超过 200 MiB，无法整篇解析。")
            with NamedTemporaryFile(dir=target.parent, prefix=".pdf-", delete=False) as out:
                path = Path(out.name)
                checksum = sha256()
                size, reported = 0, 0
                for chunk in chunks:
                    size += len(chunk)
                    if size > MAX_PDF_BYTES:
                        raise CatalogError("馆藏 PDF 超过 200 MiB，无法整篇解析。")
                    checksum.update(chunk)
                    out.write(chunk)
                    if expected and size * 10 // expected > reported:
                        reported = min(size * 10 // expected, 10)
                        progress("download", f"正在获取馆藏 PDF（{reported * 10}%）")
                if expected and size != expected:
                    raise CatalogError("馆藏 PDF 下载中断，请重试。")
                if digest and checksum.hexdigest() != digest:
                    raise CatalogError("馆藏原件与发布清单的 SHA-256 不符。")
                out.seek(0)
                if out.read(5) != b"%PDF-":
                    raise CatalogError("馆藏文件缺少有效的 PDF 文件头。")
                out.flush()
                os.fsync(out.fileno())
        path.replace(target)
    finally:
        if path is not None:
            path.unlink(missing_ok=True)


def download_paper(source, target: Path, progress, digest=None):
    for attempt in range(3):
        try:
            publish_pdf(paper_stream(source), target, progress, digest)
            return
        except httpx.HTTPError as error:
            transient = isinstance(error, httpx.TransportError) or (
                isinstance(error, httpx.HTTPStatusError) and
                (error.response.status_code == 429 or error.response.status_code >= 500))
            if transient and attempt < 2:
                sleep(2 ** attempt)
                continue
            provider = urlsplit(source).hostname or "SurveyLibrary"
            raise CatalogError(f"无法从 {provider} 下载这篇 PDF，请检查联网后重试。") from None


def copy_local_catalogue_pdf(filename, target, progress, digest=None):
    try:
        source = local_catalogue_pdf(filename)
        if source is not None:
            publish_pdf(local_pdf_stream(source), target, progress, digest)
            return True
    except (OSError, CatalogError):
        # The snapshot is optional. A broken local PDF must not block the vetted upstream source.
        return False
    return False


class WorkbenchStore(JobStore):
    def __init__(self, workspace, papers, *, download=None, ensure_survey_map=None, broker=False):
        self.broker = broker
        self.public_files = {}
        self.public_revision = 0
        self.papers = papers
        self.download = download or download_paper
        self.ensure_survey_map = ensure_survey_map
        self.link_timers = {}
        self.closing = False
        self.source_version = tuple(Path(__file__).with_name(name).stat().st_mtime_ns
                                    for name in ("verified_reference_sources.json", "reference_sources.py"))
        super().__init__(workspace, self.process_reading)
        with self.guard:
            for job_id, job in self.jobs.items():
                if self._retired_catalogue_job(job):
                    continue
                self._index_reader(job_id)
                if self.ensure_survey_map:
                    self._queue_survey_map(self.get(job_id))
                due = (job.get("link_check") or {}).get("next_check_at")
                if due and not _checking_links(job):
                    self._wake_at(job_id, due)

    def _retired_catalogue_job(self, job):
        paper_id = job.get("paper_id")
        return bool(paper_id and paper_id not in self.papers)

    def close(self):
        with self.guard:
            self.closing = True
            for timer in self.link_timers.values():
                timer.cancel()
            self.link_timers.clear()
        super().close()

    def _wake_at(self, job_id, when):
        if self.closing:
            return
        old = self.link_timers.pop(job_id, None)
        if old:
            old.cancel()
        def wake():
            with self.guard:
                if self.link_timers.get(job_id) is current_thread():
                    self.link_timers.pop(job_id)
                    self.read_job(job_id)
        timer = Timer(max(0, when - time()), wake)
        timer.daemon = True
        self.link_timers[job_id] = timer
        timer.start()

    def _index_reader(self, job_id):
        """Called under guard at initialization and every reader publication."""
        if not self.is_public_catalogue(job_id):
            return
        path = self.root / job_id / "reader.json"
        old = self.public_files.pop(job_id, None)
        if old:
            self.public_revision ^= old[2]
        if path.is_file() and not path.is_symlink():
            stat = path.stat()
            stamp = (stat.st_size, stat.st_ctime_ns, stat.st_ino)
            fingerprint = int.from_bytes(sha256(repr((job_id, stamp)).encode()).digest(), "big")
            self.public_files[job_id] = path, stamp, fingerprint
            self.public_revision ^= fingerprint

    def _public_readers(self, exclude):
        with self.guard:
            return sorted((path, stamp) for key, (path, stamp, _) in self.public_files.items() if key != exclude)

    def is_public_catalogue(self, job_id):
        with self.guard:
            job = self.jobs[job_id]
            paper_id = job.get("paper_id")
            record = self.papers.get(paper_id)
            if record is None:
                return False
            identity, revision = catalogue_identity(paper_id, record)
            return job.get("catalog_revision") == revision and uuid5(NAMESPACE_URL, identity).hex == job_id

    def _source_revision(self, excluded_id):
        own = self.public_files.get(excluded_id)
        revision = self.public_revision ^ (own[2] if own else 0)
        return sha256(repr((self.source_version, revision)).encode()).hexdigest()

    def _queue_survey_map(self, job):
        if (not self.ensure_survey_map or self.closing or not job["has_reader"]
                or job["status"] not in {"ready", "failed"}):
            return
        try:
            self.ensure_survey_map(self.root / job["id"])
        except Exception as error:
            logging.getLogger(__name__).warning("Could not schedule survey map for %s (%s)",
                                                job["id"], type(error).__name__)

    def read_job(self, job_id):
        """Schedule the map and reference checks for an available reader."""
        with self.guard:
            job = self.get(job_id)
            self._queue_survey_map(job)
            if (self.closing or not job["has_reader"] or job["status"] not in {"ready", "failed"} or _checking_links(job)):
                return job
            check = job.get("link_check") or {}
            if check.get("next_check_at", 0) > time():
                # Timers use a monotonic delay. A wall-clock correction can leave
                # the persisted deadline in the future when the timer fires.
                if job_id not in self.link_timers:
                    self._wake_at(job_id, check["next_check_at"])
                return job
            sync = job.get("source_sync") or {}
            revision = self._source_revision(job_id)
            online = (configured_parser() == "mineru" and job.get("parser") != "local"
                      and not sync.get("remote_done") and sync.get("rounds", 0) <= len(LINK_RETRY_DELAYS))
            if sync.get("revision") == revision and not online:
                if "next_check_at" in check:
                    self._save(job_id, link_check={k: v for k, v in check.items() if k != "next_check_at"})
                    return self.get(job_id)
                return job
            try:
                reader = json.loads((self.root / job_id / "reader.json").read_text())
                total = sum(not ref.get("url") or ref.get("link_kind") == "arxiv_search"
                            or (not ref.get("link_kind") and ref["url"].startswith("https://arxiv.org/search"))
                            for ref in reference_catalogue(reader).values())
            except (OSError, ValueError, KeyError, TypeError):
                self._save(job_id, source_sync={**sync, "remote_done": True, "revision": revision},
                           link_check={"status": "failed", "message": "未能读取这篇文档的引用。", "checked_at": time()})
                return self.get(job_id)
            if not total:
                self._save(job_id, source_sync={**sync, "revision": revision, "remote_done": True})
            else:
                self._save(job_id, link_check={"status": "queued", "total": total, "remaining": total, "resolved": 0,
                                              "automatic": True, "online": online, "message": "正在整理引用来源…"})
                self.queue.put((job_id, "links"))
            return self.get(job_id)

    def get(self, job_id):
        job = super().get(job_id)
        if self._retired_catalogue_job(job):
            raise RequestError(410, "这篇综述已从公共馆藏下架。")
        job.setdefault("parser", configured_parser())
        return job

    def list(self):
        with self.guard:
            visible = (self.get(job_id) for job_id, job in self.jobs.items() if not self._retired_catalogue_job(job))
            return sorted(visible, key=lambda job: job["created_at"], reverse=True)

    def open_paper(self, paper_id):
        record = self.papers.get(paper_id)
        if record is None:
            raise RequestError(404, "未在 SurveyLibrary 中找到这篇论文。")
        if record.get("source_only"):
            raise RequestError(422, "这篇论文已收录题录，可从馆藏的原文链接查看。")
        identity, revision = catalogue_identity(paper_id, record)
        job_id = uuid5(NAMESPACE_URL, identity).hex
        with self.guard:
            if job_id not in self.jobs:
                job = {
                    "id": job_id, "paper_id": paper_id, "catalog_revision": revision,
                    "title": record["title"], "filename": record["filename"],
                    "status": "queued", "stage": "queued", "message": STAGES["queued"],
                    "created_at": datetime.now(timezone.utc).isoformat(timespec="microseconds"),
                }
                if self.broker:
                    job["broker_managed"] = True
                with TemporaryDirectory(dir=self.root, prefix=".catalog-") as tmp:
                    staging = Path(tmp) / job_id
                    staging.mkdir()
                    _write_json(staging / "job.json", job)
                    staging.rename(self.root / job_id)
                self.jobs[job_id] = job
                if not self.broker:
                    self.queue.put((job_id, "parse"))
            return self.read_job(job_id)

    def retry(self, job_id):
        # The original route remains the retry operation for failed document parsing.
        with self.guard:
            if self.get(job_id)["has_reader"]:
                raise RequestError(409, "这篇综述已可阅读，可通过摘要入口生成中文总结。")
            return super().retry(job_id)

    def summarize(self, job_id):
        with self.guard:
            job = self.get(job_id)
            if not job["has_reader"]:
                raise RequestError(409, "请先完成综述解析。")
            if job["status"] in {"queued", "running"}:
                if job["stage"] == "summary":
                    return job
                raise RequestError(409, "请等待当前解析完成。")
            if _checking_links(job):
                raise RequestError(409, "正在核对链接，请稍后生成总结。")
            reader = json.loads((self.root / job_id / "reader.json").read_text(encoding="utf-8"))
            if reader.get("summary", {}).get("source") == "aliyun":
                return job
            if not aliyun.configured(aliyun.model_name()):
                raise RequestError(503, "请配置阿里云 API 密钥和模型。")
            if self.broker:
                return {**job, "status": "queued", "stage": "summary", "message": "已加入中文总结队列"}
            self._set(job_id, "queued", "summary", "已加入中文总结队列")
            self.queue.put((job_id, "summary"))
            return self.get(job_id)

    def _run_link_check(self, job_id):
        job = self.get(job_id)
        check = job["link_check"]
        path = self.root / job_id / "reader.json"
        sync = dict(job.get("source_sync") or {})
        automatic = check.get("automatic", False)
        allow_online = configured_parser() == "mineru" and job.get("parser") != "local"
        online = not automatic or (check.get("online") and allow_online)
        self._save(job_id, link_check={**check, "status": "running", "message": "正在核对出版社书目与论文来源…"})
        reader_updated = False
        try:
            saved = json.loads(path.read_text())
            reader = deepcopy(saved)
            with self.guard:
                files = self._public_readers(job_id)
                revision = self._source_revision(job_id)
            records = [r for file in files for r in catalogue_sources(*file)]
            recovered = apply_reference_sources(reader, records)
            works = reference_catalogue(reader)
            if automatic and allow_online and recovered and not sync.get("book_titles_checked"):
                for ref in recovered:
                    ref["link_checks"] = {k: v for k, v in ref.get("link_checks", {}).items()
                                          if v != "insufficient_metadata"}
                if not online:
                    # Give exhausted jobs one lookup limited to the repaired books.
                    refresh_reference_links({"references": recovered, "sections": []}, max_seconds=35)
                    apply_reference_sources(reader)
                sync["book_titles_checked"] = True
            remaining = sum(r.get("link_kind") == "arxiv_search" for r in works.values())
            sync["revision"] = revision
            attempted = online and remaining > 0
            if attempted:
                if not sync.get("publisher_checked"):
                    sources = publisher_sources(job.get("paper_id"), reader.get("title"))
                    if sources:
                        apply_reference_sources(reader, sources)
                        sync["publisher_checked"] = True
                if reader != saved:
                    with self.guard:
                        _write_json(path, reader)
                        self._index_reader(job_id)
                    reader_updated = True
                    saved = deepcopy(reader)
                result = refresh_reference_links(reader, max_seconds=35 if automatic else 70)
                remaining = result["remaining"]
            else:
                result = {"status": "partial" if remaining else "complete"}
            resolved = max(0, check["total"] - remaining)
            checked_at = time()
            if attempted and automatic:
                sync["rounds"] = sync.get("rounds", 0) + 1
            pending = [r for r in reference_catalogue(reader).values() if r.get("link_kind") == "arxiv_search"]
            retryable = any(not r.get("link_checks") or RETRYABLE_CHECKS.intersection(r["link_checks"].values()) for r in pending)
            rounds = sync.get("rounds", 0)
            if not remaining or attempted:
                sync["remote_done"] = not remaining or not retryable or rounds > len(LINK_RETRY_DELAYS)
            if resolved and result["status"] == "failed":
                result["status"] = "partial"
            result.update(resolved=resolved, remaining=remaining, checked_at=checked_at, total=check["total"],
                          message=f"已补全 {resolved} 篇，仍有 {remaining} 篇待核对。" if remaining else "已确认全部引用来源。")
            if automatic and attempted and not sync["remote_done"]:
                result["next_check_at"] = checked_at + LINK_RETRY_DELAYS[rounds - 1]
            with self.guard:
                if reader != saved:
                    _write_json(path, reader)
                    reader_updated = True
                self._save(job_id, link_check=result, source_sync=sync)
                if "next_check_at" in result:
                    self._wake_at(job_id, result["next_check_at"])
        except Exception:
            # A malformed artifact should not cause every GET to retry a failed read.
            sync.update(remote_done=True, revision=self._source_revision(job_id))
            self._save(job_id, link_check={**check, "status": "failed", "checked_at": time(),
                                          "message": "论文链接核对未完成。"}, source_sync=sync)
        finally:
            if reader_updated:
                with self.guard:
                    self._index_reader(job_id)
                    self._queue_survey_map(self.get(job_id))

    def process_reading(self, folder, progress, summary_only=False):
        job = self.get(folder.name)
        if summary_only:
            return process_online(folder, progress, summary_only=True)
        parser = configured_parser()
        self._save(folder.name, parser=parser)
        if "paper_id" in job and not job["has_pdf"]:
            record = self.papers.get(job["paper_id"])
            if record is None or job.get("catalog_revision") != catalogue_identity(job["paper_id"], record)[1]:
                raise CatalogError("这篇论文的馆藏版本与服务中的索引不一致。")
            progress("download", "正在获取馆藏 PDF")
            target = folder / "source.pdf"
            reserve = int(os.getenv("STORAGE_RESERVE_MIB", "0")) * 1048576
            if reserve and shutil.disk_usage(folder).free < reserve + MAX_PDF_BYTES:
                raise CatalogError("工作区可用磁盘空间不足。")
            source = record.get("pdf_url")
            digest = record.get("digest")
            filename = record["filename"]
            if not copy_local_catalogue_pdf(filename, target, progress, digest):
                if digest:
                    mirror = os.getenv("CATALOG_PDF_BASE_URL") or PUBLIC_PDF_ROOT
                    urls = [mirror.rstrip("/") + "/" + quote(filename, safe="")]
                    if source:
                        urls.append(source)
                    for i, url in enumerate(urls):
                        try:
                            self.download(url, target, progress, digest)
                            break
                        except CatalogError:
                            if i + 1 == len(urls):
                                raise
                else:
                    self.download(source or filename, target, progress)
        if parser == "mineru":
            title = process_online(folder, progress)
        else:
            title = process_document(folder, progress)
        return self.papers[job["paper_id"]]["title"] if job.get("paper_id") in self.papers else title

    def _work(self):
        # Preserve upstream queue/locking semantics. Only locally curated provider
        # and download errors may reach the UI; arbitrary transport errors stay private.
        links = deque()
        try:
            while True:
                try:
                    item = self.queue.get(block=not links)
                except Empty:
                    self._run_link_check(links.popleft())
                    continue
                if item is None or self.stopping:
                    return
                job_id, operation = item
                # The underlying store can restore interrupted link work from before a paper was removed.
                with self.guard:
                    if self._retired_catalogue_job(self.jobs[job_id]):
                        continue
                if operation == "links":
                    links.append(job_id)
                    continue

                def progress(stage, message=None):
                    self._set(job_id, "running", stage, message or STAGES[stage])

                try:
                    title = self.processor(self.root / job_id, progress, operation == "summary")
                    with self.guard:
                        self._index_reader(job_id)
                        self._set(job_id, "ready", "ready", STAGES["ready"], title=title)
                        self.read_job(job_id)
                except Exception as error:
                    stage = self.get(job_id)["stage"]
                    message = str(error) if isinstance(error, (CatalogError, OnlineError)) else _failure_message(stage, error)
                    self._set(job_id, "failed", "failed", message)
        finally:
            self.lock.__exit__(None, None, None)
