"""Prepare a complete, versioned set of source-checked explanations before it is served."""
from collections import defaultdict
from contextvars import copy_context
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass
import fcntl
from hashlib import sha256
import json
from pathlib import Path
from time import sleep

from deal_survey.mineru_pdf import _write_json
from deal_survey.reader import reference_catalogue
import aliyun
from milestone_notes import INSTRUCTION, _records, cached_item, generate_items, note_checkpoint
from resource_links import resource_reference_ids


PUBLISHED_RECIPE = "complete-evolution-reading-1"
BATCH_SIZE = 6
MAX_WORKERS = 3
MAX_ATTEMPTS = 3


def _digest(value):
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return sha256(raw.encode()).hexdigest()


def recipe_version():
    model = aliyun.model_name()
    return _digest([PUBLISHED_RECIPE, INSTRUCTION, model, aliyun.chat_endpoint(), aliyun.configured(model)])


@dataclass(frozen=True)
class EvolutionInput:
    version: str
    reference_ids: tuple
    records: dict
    model: str
    endpoint: str
    configured: bool


class SnapshotIncomplete(Exception):
    def __init__(self, progress, reasons):
        self.progress = progress
        self.reasons = dict(reasons)
        super().__init__("Research explanations are incomplete")


class SnapshotCancelled(Exception):
    pass


def prepare_evolution(folder, survey, map_version=None, *, resource_ids=()):
    if survey.get("status") != "ready":
        raise ValueError("A completed survey map is required")
    folder = Path(folder)
    excluded = set(resource_ids)
    if (folder / "reader.json").is_file():
        excluded.update(resource_reference_ids(reference_catalogue(json.loads((folder / "reader.json").read_text()))))
    children = defaultdict(list)
    for node in survey["nodes"]:
        if node.get("id") and "parentId" in node:
            children[node["parentId"]].append(node)
    seen, nodes, references, structure = set(), [], set(), []
    stack = list(reversed(children[None]))
    while stack:
        node = stack.pop()
        if node["id"] in seen:
            continue
        seen.add(node["id"])
        nodes.append(node)
        assignments = [(p["referenceId"], p.get("title"), p.get("year")) for p in node["papers"]
                       if p.get("referenceId") and p["referenceId"] not in excluded]
        references.update(row[0] for row in assignments)
        structure.append((node["id"], node["parentId"], node.get("label"), assignments))
        stack.extend(reversed(children[node["id"]]))
    # _records scans all assignments to one reference together, including
    # papers owned by internal nodes, without importing unassigned citations.
    records = deepcopy(_records(folder, {**survey, "nodes": nodes}, references))
    model, endpoint = aliyun.model_name(), aliyun.chat_endpoint()
    version = _digest([recipe_version(), map_version, survey.get("title"), survey.get("rootLabel"), structure, records])
    return EvolutionInput(version, tuple(sorted(references)), records, model, endpoint, aliyun.configured(model))


def _directory(folder):
    return Path(folder) / "reading" / "evolution-snapshots"


def _read(path):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, ValueError):
        return None


def _counts(total, notes, source_only):
    return {"total": total, "processed": len(notes) + len(source_only), "explained": len(notes), "sourceOnly": len(source_only)}


def read_evolution_snapshot(folder, version):
    envelope = _read(_directory(folder) / (version + ".json"))
    if isinstance(envelope, dict):
        data = envelope.get("snapshot")
        if (isinstance(data, dict) and data.get("status") == "ready" and data.get("version") == version
                and envelope.get("digest") == _digest(data)):
            return data
    return None


def read_evolution_progress(folder, version):
    ready = read_evolution_snapshot(folder, version)
    if ready:
        return {k: ready[k] for k in ("version", "status", "progress")}
    data = _read(_directory(folder) / (version + ".progress.json"))
    return data if isinstance(data, dict) and data.get("version") == version else None


def _check(cancelled):
    if cancelled and cancelled():
        raise SnapshotCancelled()


@contextmanager
def _version_lock(path, cancelled):
    # Separate workers/processes may resume the same immutable version.
    with path.open("a") as lock:
        while True:
            _check(cancelled)
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                sleep(0.1)
        yield


def _run_round(folder, inputs, pending, batch_size, cancelled, accept):
    queue = iter([pending[i:i+batch_size] for i in range(0, len(pending), batch_size)])
    reasons = {}
    # Submit only a small window so shutdown or a failing provider does not
    # leave a long queue of paid requests for a stale version.
    with ThreadPoolExecutor(max_workers=MAX_WORKERS, thread_name_prefix="evolution-caption") as pool:
        running = {}
        exhausted = provider_down = False
        while running or not exhausted:
            _check(cancelled)
            while not exhausted and not provider_down and len(running) < MAX_WORKERS:
                ids = next(queue, None)
                if ids is None:
                    exhausted = True
                    break
                batch = {rid: inputs.records[rid] for rid in ids}
                task = pool.submit(copy_context().run, generate_items, folder, batch, inputs.model, inputs.endpoint)
                running[task] = ids
            if provider_down:
                for ids in queue:
                    reasons.update(dict.fromkeys(ids, "provider-error"))
                exhausted = True
            if not running:
                continue
            finished, _ = wait(running, return_when=FIRST_COMPLETED)
            for task in finished:
                ids = running.pop(task)
                try:
                    items = task.result()
                except (KeyError, ValueError, TypeError):
                    items = {}
                except Exception:
                    reasons.update(dict.fromkeys(ids, "provider-error"))
                    provider_down = True
                    continue
                accept(items)
                reasons.update((rid, "unverified-response") for rid in ids if rid not in items)
    return reasons


def build_evolution_snapshot(folder, inputs, *, on_progress=None, cancelled=None):
    folder = Path(folder)
    target = _directory(folder)
    target.mkdir(parents=True, exist_ok=True)
    with _version_lock(target / (inputs.version + ".lock"), cancelled):
        ready = read_evolution_snapshot(folder, inputs.version)
        if ready is not None:
            if on_progress:
                on_progress(ready["progress"])
            return ready
        version, notes, source_only = inputs.version, {}, {}
        state_path = target / (version + ".progress.json")
        previous = None

        def report(status="building"):
            nonlocal previous
            counters = _counts(len(inputs.reference_ids), notes, source_only)
            state = {"status": status, "version": version, "progress": counters}
            if state != previous:
                _write_json(state_path, state)
                if on_progress:
                    on_progress(counters.copy())
                previous = state
            return counters

        def accept(items):
            for rid, item in items.items():
                if item["status"] == "insufficient":
                    source_only[rid] = "insufficient"
                else:
                    notes[rid] = item["note"]
            if items:
                report()

        pending = []
        cached = {}
        for rid in inputs.reference_ids:
            record = inputs.records.get(rid)
            if not record:
                source_only[rid] = "no-evidence"
            elif not inputs.configured:
                source_only[rid] = "model-unavailable"
            else:
                path = note_checkpoint(folder, rid, record, inputs.model, inputs.endpoint)
                item = cached_item(path, rid, record)
                if item is None:
                    pending.append(rid)
                else:
                    cached[rid] = item
        accept(cached)
        report()
        # Retry only missing/invalid results, with smaller batches on each pass.
        # Permanent service failures remain retryable by the scheduler, not evidence decisions.
        reasons = {}
        for attempt in range(MAX_ATTEMPTS):
            if not pending:
                break
            size = max(1, BATCH_SIZE // (2 ** attempt))
            reasons = _run_round(folder, inputs, pending, size, cancelled, accept)
            pending = list(reasons)
            if reasons and all(reason == "provider-error" for reason in reasons.values()):
                break
        _check(cancelled)
        if pending:
            raise SnapshotIncomplete(report("failed"), reasons)
        counters = _counts(len(inputs.reference_ids), notes, source_only)
        if counters["processed"] != counters["total"]:
            raise RuntimeError("A mapped reference has no terminal outcome")
        result = {"status": "ready", "version": version, "progress": counters,
                  "notes": dict(sorted(notes.items())), "sourceOnly": dict(sorted(source_only.items()))}
        # Other processes can observe either the previous file or this whole,
        # verified snapshot. A failed batch can never create a ready artifact.
        _check(cancelled)
        _write_json(target / (version + ".json"), {"snapshot": result, "digest": _digest(result)})
        report("ready")
        return result
