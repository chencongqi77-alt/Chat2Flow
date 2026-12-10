from concurrent.futures import ThreadPoolExecutor
import os
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from provider_usage import BudgetExceeded, account, reserve, user_slot


class ProviderBudgetTest(TestCase):
    def test_concurrent_limit_and_reopen(self):
        with TemporaryDirectory() as root, patch.dict(os.environ, DATA_DIR=root, MODEL_DAILY_CALLS="3"):
            def admit(_):
                try:
                    reserve("model", "MODEL_DAILY_CALLS")
                    return True
                except BudgetExceeded:
                    return False
            with ThreadPoolExecutor(8) as pool:
                self.assertEqual(sum(pool.map(admit, range(12))), 3)
            self.assertFalse(admit(None))

    def test_user_and_global_accounting_roll_back_together(self):
        with TemporaryDirectory() as root, patch.dict(os.environ, DATA_DIR=root, MODEL_DAILY_CALLS="2",
                USER_DAILY_MODEL_CALLS="1", USER_MODEL_CONCURRENCY="1", MINERU_DAILY_DOCUMENTS="1"):
            for user in ("reader-a", "reader-b"):
                token = account.set(user)
                try:
                    with user_slot():
                        with self.assertRaises(BudgetExceeded), user_slot(timeout=0):
                            pass
                    reserve("model", "MODEL_DAILY_CALLS")
                    with self.assertRaises(BudgetExceeded):
                        reserve("model", "MODEL_DAILY_CALLS")
                finally:
                    account.reset(token)
            with self.assertRaises(BudgetExceeded):
                reserve("model", "MODEL_DAILY_CALLS")
            reserve("mineru", "MINERU_DAILY_DOCUMENTS")
            with self.assertRaises(BudgetExceeded):
                reserve("mineru", "MINERU_DAILY_DOCUMENTS")

    def test_transport_limits_overlapping_requests_to_a_simulated_provider(self):
        import json
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from threading import BoundedSemaphore, Event, Lock, Thread
        import aliyun

        release, two_active = Event(), Event()
        active, maximum = {}, {}
        mutex = Lock()
        class Provider(BaseHTTPRequestHandler):
            def do_POST(self):
                record = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                user = record["messages"][-1]["content"]
                with mutex:
                    active[user] = active.get(user, 0) + 1
                    maximum[user] = max(active[user], maximum.get(user, 0))
                    if sum(active.values()) == 2:
                        two_active.set()
                try:
                    if not release.wait(5):
                        self.send_error(503)
                        return
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b'{"choices":[{"message":{"content":"ok"}}]}')
                finally:
                    with mutex:
                        active[user] -= 1
            def log_message(self, *args):
                pass

        with ThreadingHTTPServer(("127.0.0.1", 0), Provider) as provider, TemporaryDirectory() as root, \
                patch.dict(os.environ, DATA_DIR=root, ALIYUN_API_KEY="test-only", MODEL_DAILY_CALLS="3",
                           USER_DAILY_MODEL_CALLS="2", USER_MODEL_CONCURRENCY="1",
                           ALIYUN_BASE_URL=f"http://127.0.0.1:{provider.server_port}"), \
                patch.object(aliyun, "_MODEL_SLOTS", BoundedSemaphore(2)):
            thread = Thread(target=provider.serve_forever, daemon=True)
            thread.start()
            try:
                def call(user):
                    token = account.set(user)
                    try:
                        return aliyun.chat_choice("test", "echo", user, max_tokens=5, timeout=5)
                    finally:
                        account.reset(token)
                with ThreadPoolExecutor(3) as pool:
                    calls = [pool.submit(call, user) for user in ("one", "one", "two")]
                    try:
                        self.assertTrue(two_active.wait(4))
                    finally:
                        release.set()
                    self.assertTrue(all(task.result()["message"]["content"] == "ok" for task in calls))
                self.assertEqual(maximum, {"one":1, "two":1})
                with self.assertRaises(BudgetExceeded):
                    call("three")
            finally:
                provider.shutdown()
                thread.join()
