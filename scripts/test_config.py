from pathlib import Path
import os
import shlex
import subprocess
from tempfile import TemporaryDirectory
from unittest import TestCase

from config import initialize


class ConfigTests(TestCase):
    def test_legacy_file_preserved_and_protected(self):
        with TemporaryDirectory() as directory:
            path = Path(directory)
            old, new = path / "old", path / ".env"
            old.write_text("MYSQL_PASSWORD='legacy # secret'\n")
            initialize(new, old)
            old.write_text("MYSQL_PASSWORD=changed\n")
            initialize(new, old)
            self.assertEqual(new.read_text(), "MYSQL_PASSWORD='legacy # secret'\n")
            self.assertEqual(new.stat().st_mode & 0o777, 0o600)

    def test_compose_quotes_literal_dollars_and_shell_priority(self):
        with TemporaryDirectory() as directory:
            env = Path(directory) / ".env"
            secret = "cost $5 $$value $(whoami) # one"
            env.write_text(f"ALIYUN_API_KEY='{secret}'\nWEB_PORT=30001\n")
            output = subprocess.check_output(["python3",str(Path(__file__).with_name("config.py")), "read", env],
                env={**{k:v for k,v in os.environ.items() if k != "ALIYUN_API_KEY"}, "WEB_PORT":"32000"}, text=True)
            values = dict(shlex.split(line)[1].split("=",1) for line in output.splitlines())
            self.assertEqual(values["ALIYUN_API_KEY"], secret)
            self.assertEqual(values["WEB_PORT"], "32000")
