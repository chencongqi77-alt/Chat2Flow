"""Read-only checks for a Chat2Flow Compose deployment. Never print effective credentials."""
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
from urllib.parse import urlsplit


def check(ok, name):
    print(("OK   " if ok else "FAIL ") + name)
    return bool(ok)


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def main():
    runtime = Path(os.environ["JAVACAM_RUNTIME_DIR"])
    version = tuple(map(int,re.findall(r"\d+", docker("compose","version","--short"))[:3]))
    passed = check(version >= (2,24,4), "Docker Compose >= 2.24.4")
    passed &= check(bool(docker("version","--format","{{.Server.Version}}")), "Docker Engine")
    if not check(runtime.is_dir(), "Runtime directory exists"):
        return 1
    free = shutil.disk_usage(runtime).free >> 20
    memory = int(docker("info","--format","{{.MemTotal}}")) >> 20
    print(f"Engine memory {memory} MiB, runtime disk free {free} MiB")
    passed &= check(free >= int(os.getenv("STORAGE_RESERVE_MIB","1024")), "Free disk reserve")
    passed &= check(all(os.access(runtime/d, os.W_OK | os.X_OK) for d in ["dev","kesearch","pageindex"]), "Runtime directories writable")
    origins = [s.strip() for s in os.getenv("CHAT2FLOW_PUBLIC_ORIGINS","").split(",") if s.strip()]
    for value in origins:
        u = urlsplit(value)
        passed &= check(u.scheme in ("http","https") and bool(u.hostname) and not
                        (u.username or u.password or u.path or u.query or u.fragment), "Public origin syntax")
    bind = os.getenv("WEB_BIND", "127.0.0.1")
    passed &= check(bind in ("127.0.0.1","::1","localhost") or origins, "Public listener has explicit origins")
    ports = [("web",bind,int(os.environ["WEB_PORT"]))]
    if "monitoring" in os.getenv("COMPOSE_PROFILES","").split(","):
        ports.append(("grafana","127.0.0.1",int(os.getenv("GRAFANA_PORT","3000"))))
    for service, address, port in ports:
        published = docker("ps","--filter","label=com.docker.compose.project="+os.environ["COMPOSE_PROJECT_NAME"],
                           "--filter","label=com.docker.compose.service="+service,"--format","{{.Ports}}")
        owned = f"{address}:{port}->" in published
        try:
            if not owned:
                with socket.socket(socket.AF_INET6 if ":" in address else socket.AF_INET) as probe:
                    probe.bind((address, port))
            passed &= check(True, service + " port")
        except OSError:
            passed &= check(False, service + " port")
    for name in ("USER_MODEL_CONCURRENCY","USER_DAILY_MODEL_CALLS","GLOBAL_DAILY_TASKS","USER_PENDING_UPLOADS","MODEL_CONCURRENCY","MODEL_DAILY_CALLS","MINERU_DAILY_DOCUMENTS","USER_DAILY_TASKS","USER_DAILY_MODEL_REQUESTS","USER_DAILY_UPLOAD_MIB"):
        n=os.getenv(name)
        passed &= check(n is None or (n.isdecimal() and (name not in ("MODEL_CONCURRENCY","USER_MODEL_CONCURRENCY") or int(n)>0)),name)
    if mirror := os.getenv("CATALOG_PDF_BASE_URL"):
        target = urlsplit(mirror)
        passed &= check(target.scheme == "https" and target.hostname and not (
            target.username or target.password or target.query or target.fragment), "HTTPS catalogue mirror")
    if os.getenv("JAVACAM_ONLINE_PROCESSING") == "1":
        passed &= check(bool(os.getenv("KET_MINERU_API_TOKEN")), "MinerU token configured")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
