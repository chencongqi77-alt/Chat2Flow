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
                        with self.assertRaises(BudgetExceeded), user_slot():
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
