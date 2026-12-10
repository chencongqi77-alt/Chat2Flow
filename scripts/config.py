"""Initialize private configuration and read the project dotenv through Docker Compose."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import subprocess
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / ".env.example"


def publish(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent) as tmp:
        tmp.write(data)
        tmp.flush()
        try:
            os.link(tmp.name, path)
        except FileExistsError:
            pass


def initialize(path, legacy):
    if path.exists():
        return
    if legacy.is_file():
        publish(path, legacy.read_bytes())
        return
    text = TEMPLATE.read_text()
    for name in ("MYSQL_PASSWORD", "MYSQL_ROOT_PASSWORD"):
        text = text.replace(name + "=\n", name + "=" + secrets.token_hex(24) + "\n")
    publish(path, text.encode())


def read_settings(path):
    # Only these names can become shell variables. Compose interprets quoting and interpolation.
    names = re.findall(r"^([A-Z][A-Z0-9_]*)=", TEMPLATE.read_text(), re.M)
    names.extend(("COMPOSE_PROJECT_NAME", "COMPOSE_PROFILES", "JAVACAM_RUNTIME_DIR",
                  "ARCHITECTURE_LOCAL_URL", "ARCHITECTURE_LOCAL_MODEL", "RABBITMQ_DEV_PORT"))
    service = {"image": "scratch", "environment": {k: "${" + k + "-}" for k in names}}
    service["environment"]["DOLLAR_FORMAT"] = "$$"
    result = subprocess.run(["docker", "compose", "--env-file", str(path),
                             "-f", "-", "config", "--format", "json"],
                            input=json.dumps({"name": "chat2flow-settings-probe", "services": {"settings": service}}), text=True, capture_output=True)
    if result.returncode:
        raise SystemExit("Cannot read the project dotenv using Docker Compose. Check syntax and Compose version.")
    values = json.loads(result.stdout)["services"]["settings"]["environment"]
    escaped = values.pop("DOLLAR_FORMAT") == "$$"
    if values.get("COMPOSE_PROJECT_NAME") == "chat2flow-settings-probe":
        del values["COMPOSE_PROJECT_NAME"]
    for name, value in values.items():
        if value:
            print("export " + name + "=" + shlex.quote(value.replace("$$", "$") if escaped else value))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["init", "read", "credential"])
    parser.add_argument("path", type=Path)
    parser.add_argument("legacy", nargs="?", type=Path)
    args = parser.parse_args()
    if args.action == "init":
        initialize(args.path, args.legacy)
    elif args.action == "credential":
        if not args.path.exists():
            publish(args.path, secrets.token_hex(32).encode())
    else:
        read_settings(args.path)
