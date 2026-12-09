import json
from hashlib import sha256
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from pypdf import PdfWriter

from catalog_jobs import WorkbenchStore
from evolution_jobs import EvolutionSnapshotJobs
from exploration import file_digest
from survey_map_jobs import SurveyMapJobs
from processing.worker import BrokerWorker
from processing.inbox import Inbox
from processing.pipelines import StaleInput, task_hint
from processing.protocol import validate


def command():
    return dict(schemaVersion=1,taskId="b"*32, operation="parse", documentId="a"*32,
                documentVersion="c"*64,pipelineVersion="parse-v1",attempt=1,status="queued",stage="queued")


class DurableHandoffTest(TestCase):
    def test_validation_rejects_paths_unknown_fields_mixed_revisions_and_invalid_attempts(self):
        for changes in ({"attempt":True},{"documentId":"../outside"},{"taskId":"A"*32},{"contents":"body"},
                        {"pipelineVersion":"d"*64},{"operation":"evolution"},{"schemaVersion":2},{"attempt":0},
                        {"documentVersion":"catalog:"+"b"*32}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                validate(command() | changes)

    def test_acknowledged_handoff_is_resumable_and_replays_emit_one_terminal_event(self):
        cmd=command()
        with TemporaryDirectory() as tmp:
            dbpath=Path(tmp)/"work.sqlite"
            inbox=Inbox(dbpath)
            inbox.accept(cmd)
            with self.assertRaisesRegex(ValueError,"Conflicting"):
                inbox.accept(dict(cmd,pipelineVersion="parse-v1",documentVersion="0"*64))
            self.assertEqual(inbox.claim("parse"),(cmd,0))
            restarted=Inbox(dbpath)
            restarted.accept(cmd)
            self.assertEqual(restarted.claim("parse"),(cmd,1))
            restarted.finish(cmd,{"status":"failed","stage":"failed","errorCode":"STALE_INPUT","retryable":False})
            restarted.accept(cmd)
            self.assertIsNone(restarted.claim("parse"))
            with restarted.connect() as db:
                events=[json.loads(row[0]) for row in db.execute("SELECT body FROM events ORDER BY seq")]
                self.assertEqual([e["status"] for e in events],["running","failed"])
                db.execute("DELETE FROM events")
            restarted.accept(cmd)
            with restarted.connect() as db:
                replayed=json.loads(db.execute("SELECT body FROM events").fetchone()[0])
                self.assertEqual(replayed, events[-1])

    def test_source_change_even_with_restored_size_and_mtime_requires_new_version(self):
        with TemporaryDirectory() as tmp:
            path=Path(tmp)/"source.pdf"
            path.write_bytes(b"abcdef")
            stamp=path.stat().st_mtime_ns
            self.assertEqual(file_digest(path),sha256(b"abcdef").hexdigest())
            path.write_bytes(b"abcdeF")
            os.utime(path,ns=(stamp,stamp))
            self.assertEqual(file_digest(path),sha256(b"abcdeF").hexdigest())

    def test_interrupted_publication_reuses_complete_reader_and_rejects_changed_original(self):
        cmd=command()
        with TemporaryDirectory() as tmp, patch.dict(os.environ,{"JAVACAM_ONLINE_PROCESSING":"0"}):
            root=Path(tmp)
            folder=root/cmd["documentId"]
            folder.mkdir()
            pdf=folder/"source.pdf"
            writer=PdfWriter()
            writer.add_blank_page(width=300,height=400)
            writer.write(pdf)
            cmd["documentVersion"]=file_digest(pdf)
            (folder/"job.json").write_text(json.dumps({"id":folder.name,"status":"queued","stage":"queued",
                "created_at":"now","filename":"fixture.pdf","document_version":cmd["documentVersion"]}))
            store=WorkbenchStore(root,{},broker=True)
            maps=SurveyMapJobs()
            evolution=EvolutionSnapshotJobs()
            try:
                worker=BrokerWorker(store,maps,evolution)
                with patch("processing.pipelines._write_json",side_effect=OSError("publication interrupted")):
                    with self.assertRaises(OSError):
                        worker.pipelines.execute(cmd)
                with patch.object(store,"processor",side_effect=AssertionError("duplicate parse")):
                    event=worker.pipelines.execute(cmd)
                self.assertEqual(event["status"],"succeeded")
                receipt_path=root/event["artifactRef"]
                receipt=json.loads(receipt_path.read_text())
                snapshot=folder/receipt["artifact"]
                self.assertEqual(file_digest(snapshot),receipt["sha256"])
                (folder/"reader.json").write_text('{"sections":[]}')
                self.assertEqual(file_digest(snapshot),receipt["sha256"])
                pdf.write_bytes(b"%PDF- changed")
                with self.assertRaises(StaleInput):
                    worker.pipelines.execute(cmd)
            finally:
                store.close()
                maps.close()
                evolution.close()

    def test_summary_is_claimed_once_and_model_failure_keeps_readable_input(self):
        cmd = command()
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {"ALIYUN_MODEL":"fixture","ALIYUN_API_KEY":"unit"}):
            root = Path(tmp)
            folder = root/cmd["documentId"]
            folder.mkdir()
            pdf = folder/"source.pdf"
            pdf.write_bytes(b"%PDF- fixture")
            cmd.update(task_hint(folder,"summary"))
            (folder/"job.json").write_text(json.dumps({"id":folder.name,"status":"ready","stage":"ready",
                    "created_at":"now","filename":"fixture.pdf","document_version":cmd["documentVersion"]}))
            path = folder/"reader.json"
            path.write_text(json.dumps({"title":"sample","sections":[],"summary":{"source":"local"}}))
            store, maps, evolution = WorkbenchStore(root,{},broker=True), SurveyMapJobs(), EvolutionSnapshotJobs()
            try:
                broker = BrokerWorker(store,maps,evolution)
                self.assertEqual(store.summarize(folder.name)["status"],"queued")
                self.assertEqual(store.get(folder.name)["status"],"ready")
                with patch.object(store,"processor",side_effect=TimeoutError):
                    with self.assertRaises(TimeoutError):
                        broker.pipelines.execute(cmd)
                self.assertEqual(json.loads(path.read_text())["summary"]["source"],"local")
                def model(*args, **kwargs):
                    reader=json.loads(path.read_text())
                    reader["summary"]={"source":"aliyun","text":"test"}
                    path.write_text(json.dumps(reader))
                cmd["attempt"]+=1
                with patch.object(store,"processor",side_effect=model) as provider:
                    first=broker.pipelines.execute(cmd)
                    second=broker.pipelines.execute(cmd)
                self.assertEqual(first,second)
                self.assertEqual(provider.call_count,1)
            finally:
                store.close()
                maps.close()
                evolution.close()
