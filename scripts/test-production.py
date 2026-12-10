"""Exercise the Nginx entry point and optional Redis failure on an isolated deployment."""
import argparse
import hashlib
import json
from pathlib import Path
import secrets
import subprocess
import time
from urllib.error import HTTPError
from zipfile import ZipFile

from verification_session import session, sign_in


def fetch(client, url):
    try:
        response = client.open(url, timeout=15)
    except HTTPError as error:
        response = error
    with response:
        return response.status, response.headers.get_content_type(), response.read()


def verify_public_data(client, base, taxonomy):
    library = Path(__file__).resolve().parents[1] / "data" / "SurveyLibrary"
    papers = json.loads((library / "index.json").read_bytes())
    expected = {paper["id"]: paper["pdf"] for paper in papers}
    assert expected and len(papers) == len(expected) == taxonomy["totalPapers"]
    stored = {}
    for offset in range(0, len(papers), 100):
        with client.open(f"{base}/api/surveys?size=100&page={1 + offset // 100}", timeout=15) as reply:
            page = json.load(reply)
        assert page["total"] == len(expected)
        stored.update((paper["id"], paper["pdf"]) for paper in page["items"])
    assert stored == expected, "The database catalogue differs from the checked-out index"

    def branches(nodes):
        return {node["id"]: branches(node.get("children") or []) for node in nodes}

    assert branches(taxonomy["topics"]) == branches(json.loads((library / "taxonomy.json").read_bytes()))
    with client.open(base + "/api/catalog/citations", timeout=15) as reply:
        ranked = json.load(reply)
    assert len(ranked) == 20 and all(work["surveyCount"] > 0 for work in ranked)

    archives = sorted((library / "demo-readings").glob("*.zip"))
    assert len(archives) == 3, "Expected all three published demo readers"
    for archive in archives:
        with ZipFile(archive) as bundle:
            job = json.loads(bundle.read("job.json"))
        route = base + "/api/jobs/" + job["id"]
        for resource in ("", "/outline", "/pdf", "/survey-map", "/evolution-notes"):
            code, mime, body = fetch(client, route + resource)
            assert code == 200, (archive.name, resource, code)
            if resource == "/pdf":
                assert body.startswith(b"%PDF") and mime == "application/pdf"
                original = library / expected[job["paper_id"]]
                assert hashlib.sha256(body).digest() == hashlib.sha256(original.read_bytes()).digest()
            else:
                result = json.loads(body)
                assert isinstance(result, dict), resource
                if not resource:
                    assert result["has_reader"] and result["paper_id"] == job["paper_id"]
    return {"cataloguePapers": len(stored), "topCitations": len(ranked),
            "demoReaders": len(archives), "demoResources": 5 * len(archives)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--fault-project", help="Explicit test project in which Redis may be stopped")
    parser.add_argument("--monitoring", action="store_true", help="Verify the monitoring profile on the test project")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    base = args.base.rstrip("/")
    guest, reader = session(), session()
    root = fetch(guest, base + "/")
    assert root[0:2] == (200, "text/html")
    sample = "cd51f237d1dd5692ac87d11be4a5f2ce"
    routes = ["/explore", "/account", "/workbenches/123", "/reader/" + sample, "/reader.html?job=" + sample]
    for route in routes:
        assert fetch(guest, base + route) == root, route
    for path in ("/fixtures/integration.html", "/assets/no-such.js", "/actuator/prometheus"):
        assert fetch(guest, base + path)[0] == 404, path
    assert fetch(guest, base + "/api/jobs")[0] == 401
    assert fetch(guest, base + "/api/no-such-path")[1] != "text/html"
    sign_in(reader, base, "smoke_" + secrets.token_hex(8), secrets.token_urlsafe(24), register=True)
    status = json.loads(fetch(reader, base + "/api/status")[2])
    assert all(status[s]["status"] == "up" for s in ("database", "kesearch"))
    values = [fetch(reader, base + "/api/taxonomy") for _ in range(3)]
    assert all(item == values[0] for item in values) and values[0][0:2] == (200, "application/json")
    assert json.loads(values[0][2])
    public_data = verify_public_data(reader, base, json.loads(values[0][2]))
    report = {"spaDeepLinks": routes, "guestJobs": 401, "staticMisses": 404, **public_data,
              "database": status["database"]["status"], "kesearch": status["kesearch"]["status"]}
    if args.fault_project:
        def container(service):
            ids = subprocess.check_output(["docker", "ps", "-q", "--filter", "label=com.docker.compose.config-hash", "--filter",
                "label=com.docker.compose.project=" + args.fault_project, "--filter",
                "label=com.docker.compose.service=" + service], text=True).split()
            if len(ids) != 1:
                raise RuntimeError("Expected one test container for " + service)
            return ids[0]
        redis, java = container("redis"), container("backend")
        keys = subprocess.check_output(["docker", "exec", redis, "redis-cli", "--scan", "--pattern",
                                        "chat2flow:catalog:*:taxonomy"], text=True).splitlines()
        assert keys, "Taxonomy was never stored in Redis"
        metrics = subprocess.check_output(["docker", "exec", java, "curl", "-fsS",
                                           "http://127.0.0.1:9090/actuator/prometheus"], text=True)
        assert any("chat2flow_catalog_cache_total" in line and 'result="hit"' in line
                   and float(line.split()[-1]) > 0 for line in metrics.splitlines() if not line.startswith("#"))
        subprocess.run(["docker", "stop", redis], check=True, stdout=subprocess.DEVNULL)
        try:
            assert fetch(reader, base + "/api/taxonomy") == values[0]
            assert fetch(guest, base + "/api/taxonomy")[0] == 401
        finally:
            subprocess.run(["docker", "start", redis], check=True, stdout=subprocess.DEVNULL)
        report.update(redisHitsObserved=True, redisStoppedFallback=True)
        if args.monitoring:
            prom = container("prometheus")
            deadline = time.monotonic() + 45
            while True:
                data = subprocess.check_output(["docker", "exec", prom, "wget", "-qO-",
                    "http://localhost:9090/api/v1/targets"], text=True)
                health = {t["labels"]["job"]: t["health"] for t in json.loads(data)["data"]["activeTargets"]}
                if health == {"java": "up", "kesearch": "up", "rabbitmq": "up"}:
                    break
                if time.monotonic() >= deadline:
                    raise RuntimeError("Prometheus targets " + repr(health))
                time.sleep(1)
            dashboard = subprocess.check_output(["docker", "exec", container("grafana"), "sh", "-ec",
                """auth=$(printf 'admin:%s' "$GF_SECURITY_ADMIN_PASSWORD" | base64 | tr -d '\n')
                wget -qO- --header="Authorization: Basic $auth" http://127.0.0.1:3000/api/dashboards/uid/chat2flow"""], text=True)
            panels = json.loads(dashboard)["dashboard"]["panels"]
            assert len(panels) >= 10 and all(p["datasource"]["uid"] == "chat2flow-prometheus" for p in panels)
            report.update(scrapeTargets=health, grafanaPanels=len(panels))
    result = json.dumps(report, ensure_ascii=False, indent=2)
    print(result)
    if args.output:
        args.output.write_text(result + "\n")


if __name__ == "__main__":
    main()
