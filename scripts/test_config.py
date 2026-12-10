from pathlib import Path
import os
import shlex
import shutil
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

    def test_legacy_project_and_workspace_survive_read_only_development_status(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            scripts = root/"scripts"
            scripts.mkdir()
            for name in ("env.sh","config.py"):
                shutil.copy(Path(__file__).with_name(name),scripts/name)
            shutil.copy(Path(__file__).resolve().parents[1]/".env.example",root/".env.example")
            private = root/"data/dev"
            private.mkdir(parents=True)
            (private/"worker-token").write_text("fixture")
            (private/"local-config").write_text("MYSQL_PASSWORD=fixture\nMYSQL_ROOT_PASSWORD=other\n")
            # Only simulate discovering the existing named volume. Dotenv uses real Compose.
            probe = """
                source scripts/env.sh
                docker() { [[ "$*" == 'volume inspect java-cam_mysql-data' ]]; }
                init_env status
                test "$PROJECT_NAME" = java-cam && test "$JAVACAM_RUNTIME_DIR" = "$PWD/data"
                test "$MYSQL_PASSWORD" = fixture && test "$JAVACAM_WORKER_TOKEN" = fixture
                """
            clean = {k:v for k,v in os.environ.items() if not k.startswith(("JAVACAM_","MYSQL_","COMPOSE_","CHAT2FLOW_","DEV_"))}
            for project in ({},{"COMPOSE_PROJECT_NAME":"java-cam"}):
                subprocess.run(["bash","-ec",probe],cwd=root,env={**clean,**project},check=True)
            self.assertEqual(sorted(p.name for p in private.iterdir()),["local-config","worker-token"])
