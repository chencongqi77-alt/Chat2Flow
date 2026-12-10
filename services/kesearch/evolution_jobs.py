"""Background preparation and publication of a complete evolution view."""
from contextvars import copy_context
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import logging
import re
from threading import Lock

from deal_survey.mineru_pdf import _write_json

from demo_publication import published_view
from evolution_snapshot import (
    SnapshotCancelled,
    SnapshotIncomplete,
    build_evolution_snapshot,
    prepare_evolution,
    read_evolution_progress,
    read_evolution_snapshot,
    recipe_version,
)
from research_evolution import research_evolution


def _read_marker(path):
    try:
        record = json.loads(path.read_text())
        return record if isinstance(record, dict) else {}
    except (OSError, ValueError):
        return {}


class EvolutionSnapshotJobs:
    def __init__(self):
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="research-evolution")
        self.lock = Lock()
        self.current = {}
        self.running = {}
        self.closing = False

    def close(self):
        with self.lock:
            self.closing = True
        self.pool.shutdown(wait=True, cancel_futures=True)

    def _marker(self, folder, map_version):
        key = sha256(f"{recipe_version()}:{map_version}".encode()).hexdigest()
        return folder / "reading" / "evolution-publications" / (key + ".json")

    def ensure(self, folder, survey):
        self.view(folder, survey, include_notes=False)

    def view(self, folder, survey, *, retry=False, include_notes=True, schedule=True, synchronous=False):
        if survey["status"] == "failed":
            return {"status": "failed", "stage": "taxonomy", "message": survey.get("message") or "综述导图准备失败。"}
        if survey["status"] != "ready":
            return {"status": "building", "stage": "taxonomy"}
        map_version = survey["mapVersion"]
        demo = published_view(folder, "evolution-notes.json")
        if demo is not None and demo.get("mapVersion") == map_version:
            return demo
        marker = self._marker(folder, map_version)
        match = {"mapVersion": map_version}
        run_here = False
        with self.lock:
            self.current[folder] = marker
            job = (folder, marker)
            record = _read_marker(marker)
            version = record.get("version", "")
            if isinstance(version, str) and re.fullmatch(r"[0-9a-f]{64}", version):
                if record.get("status") == "ready":
                    snapshot = read_evolution_snapshot(folder, version) if include_notes else {}
                    if snapshot is not None:
                        return {**snapshot, "status": "ready", **match}
            if record.get("status") == "failed" and job not in self.running and not retry:
                return {**record, **match}
            if schedule and job not in self.running and not self.closing:
                self.running[job] = {}
                if synchronous:
                    run_here = True
                else:
                    self.pool.submit(copy_context().run, self._run, folder, survey, marker)
            progress = self.running.get(job) or record.get("progress")
            result = {"status": "building", "stage": "notes", **match}
            if progress:
                result["progress"] = progress
        if run_here:
            self._run(folder, survey, marker)
            return self.view(folder, survey, include_notes=include_notes, schedule=False)
        return result

    def _run(self, folder, survey, marker):
        job = (folder, marker)
        progress = None
        version = None

        def cancelled():
            with self.lock:
                return self.closing or self.current.get(folder) != marker

        def report(counts):
            nonlocal progress
            progress = counts
            with self.lock:
                self.running[job] = counts

        record = None
        try:
            if cancelled():
                return
            bibliography = research_evolution(folder, public_catalogue=False)
            inputs = prepare_evolution(folder, survey, survey["mapVersion"],
                                       resource_ids=bibliography.get("resourceIds", ()))
            version = inputs.version
            checkpoint = read_evolution_progress(folder, version)
            if checkpoint and checkpoint.get("progress"):
                report(checkpoint["progress"])
            snapshot = build_evolution_snapshot(folder, inputs, on_progress=report, cancelled=cancelled)
            record = {"status": "ready", "version": snapshot["version"]}
        except SnapshotCancelled:
            pass
        except SnapshotIncomplete as error:
            service_failed = "provider-error" in error.reasons.values()
            message = ("生成服务暂时中断。重试会接着处理尚未完成的文献。" if service_failed else
                       "部分文献的解读未能与原文对应。重试会接着核对尚未完成的文献。")
            record = {"status": "failed", "progress": error.progress,
                      "message": message}
        except Exception as error:
            logging.getLogger(__name__).warning("Evolution preparation failed (%s)", type(error).__name__)
            record = {"status": "failed", "message": "研究演进准备失败，请重试。"}
            if progress:
                record["progress"] = progress
        finally:
            with self.lock:
                try:
                    if record and not self.closing and self.current.get(folder) == marker:
                        if version:
                            record.setdefault("version", version)
                        marker.parent.mkdir(parents=True, exist_ok=True)
                        _write_json(marker, record)
                except OSError as error:
                    logging.getLogger(__name__).warning("Could not publish evolution status (%s)", type(error).__name__)
                finally:
                    self.running.pop(job, None)
