"""Persist handoffs and result events in the exclusively owned workspace."""
from contextlib import closing
import json
import sqlite3
from time import time

from .protocol import validate
from worker_metrics import QUEUE_WAIT, TASKS


class Inbox:
    """Rows and result outbox share a WAL; the upstream OS lock allows one active workspace owner."""
    def __init__(self, path):
        self.path = path
        with closing(self.connect()) as db, db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS work (
                    id TEXT, attempt INTEGER, op TEXT, command TEXT, state TEXT, starts INTEGER DEFAULT 0,
                    accepted REAL NOT NULL, result TEXT, PRIMARY KEY(id,attempt));
                CREATE INDEX IF NOT EXISTS pending_work ON work(op,state,accepted);
                CREATE TABLE IF NOT EXISTS events (
                    seq INTEGER PRIMARY KEY, body TEXT NOT NULL);
                DELETE FROM events WHERE seq NOT IN (SELECT MIN(seq) FROM events GROUP BY body);
                CREATE UNIQUE INDEX IF NOT EXISTS event_body ON events(body);
                UPDATE work SET state='queued' WHERE state='running';
            """)

            if not any(col[1] == "result" for col in db.execute("PRAGMA table_info(work)")):
                db.execute("ALTER TABLE work ADD COLUMN result TEXT")

    def connect(self):
        return sqlite3.connect(self.path, timeout=10)

    def accept(self, command):
        validate(command)
        encoded = json.dumps(command, sort_keys=True)
        with closing(self.connect()) as db, db:
            exists = db.execute("SELECT command,result FROM work WHERE id=? AND attempt=?",
                                (command["taskId"], command["attempt"])).fetchone()
            if exists and exists[0] != encoded:
                raise ValueError("Conflicting redelivery")
            if exists and exists[1] is not None:
                # Re-publish the exact terminal event when the sender repeats a confirmed command.
                db.execute("INSERT OR IGNORE INTO events(body) VALUES(?)", (exists[1],))
            inserted = db.execute("INSERT OR IGNORE INTO work(id,attempt,op,command,state,accepted) VALUES(?,?,?,?,'queued',?)",
                       (command["taskId"], command["attempt"], command["operation"], encoded, time()))
            return inserted.rowcount == 1

    def claim(self, op):
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT id,attempt,command,starts,accepted FROM work WHERE op=? AND state='queued' "
                             "ORDER BY accepted LIMIT 1", (op,)).fetchone()
            if not row:
                return None
            key, attempt, body, starts, accepted = row
            if not starts:
                QUEUE_WAIT.labels(op).observe(max(0, time()-accepted))
            db.execute("UPDATE work SET state='running',starts=starts+1 WHERE id=? AND attempt=?", (key, attempt))
            command = json.loads(body)
            self.event(db, command, "running", op)
            return command, starts

    @staticmethod
    def event(db, command, status, stage, **fields):
        body = {**command, "status": status, "stage": stage, **fields}
        encoded = json.dumps(body, sort_keys=True)
        db.execute("INSERT OR IGNORE INTO events(body) VALUES(?)", (encoded,))
        return encoded

    def finish(self, command, result):
        status = result["status"]
        with closing(self.connect()) as db, db:
            terminal = self.event(db, command, **result)
            db.execute("UPDATE work SET state=?,result=? WHERE id=? AND attempt=?",
                       (status, terminal, command["taskId"], command["attempt"]))
        TASKS.labels(command["operation"], status).inc()
