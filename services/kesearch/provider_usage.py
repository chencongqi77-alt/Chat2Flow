"""Count provider submissions across worker threads and restarts, by UTC day."""
from contextlib import closing, contextmanager
from contextvars import ContextVar
from threading import Condition
from datetime import datetime, timezone
import os
from pathlib import Path
import sqlite3


account = ContextVar("provider_account", default="")
_active = {}
_slots = Condition()


@contextmanager
def user_slot(timeout=30):
    user = account.get()
    if not user:
        yield
        return
    limit = int(os.getenv("USER_MODEL_CONCURRENCY", "2"))
    with _slots:
        if not _slots.wait_for(lambda: _active.get(user, 0) < limit, timeout=timeout):
            raise BudgetExceeded("当前账号的模型请求正在处理中")
        _active[user] = _active.get(user, 0) + 1
    try:
        yield
    finally:
        with _slots:
            _active[user] -= 1
            if not _active[user]:
                del _active[user]
            _slots.notify_all()


class BudgetExceeded(ValueError):
    pass


def reserve(kind, setting):
    raw = os.getenv(setting)
    if raw is None:
        return
    ceiling = int(raw)
    day = datetime.now(timezone.utc).date().isoformat()
    path = Path(os.getenv("DATA_DIR", "/data")) / "provider-usage.sqlite"
    with closing(sqlite3.connect(path, timeout=5)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS usage
                   (day TEXT, kind TEXT, used INTEGER NOT NULL, PRIMARY KEY(day,kind))""")
        db.execute("DELETE FROM usage WHERE day < ?", (day,))
        counters = [(kind, ceiling)]
        if kind == "model" and account.get():
            counters.append(("account/" + account.get(), int(os.getenv("USER_DAILY_MODEL_CALLS", "500"))))
        for counter, limit in counters:
            db.execute("INSERT OR IGNORE INTO usage VALUES (?,?,0)", (day,counter))
            updated = db.execute("UPDATE usage SET used=used+1 WHERE day=? AND kind=? AND used<?",
                                 (day,counter,limit))
            if updated.rowcount != 1:
                raise BudgetExceeded("已达到服务当日调用额度")
