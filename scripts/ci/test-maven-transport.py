"""Exercise the pinned Wrapper and Resolver against a local Central mirror."""
from hashlib import sha1
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import shutil
import subprocess
import tempfile
from threading import Thread
from time import monotonic
import unittest

BACKEND = Path(__file__).resolve().parents[2] / "backend"
PARENT = b"""<project><modelVersion>4.0.0</modelVersion><groupId>ci</groupId>
<artifactId>parent</artifactId><version>1</version><packaging>pom</packaging></project>"""
CHILD = """<project><modelVersion>4.0.0</modelVersion><parent><groupId>ci</groupId>
<artifactId>parent</artifactId><version>1</version><relativePath/></parent>
<artifactId>child</artifactId></project>"""


class Mirror(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/ci/parent/1/parent-1.pom.sha1":
            status, body = 200, sha1(PARENT).hexdigest().encode()
        elif self.path == "/ci/parent/1/parent-1.pom":
            self.server.requests.append(monotonic())
            status = self.server.responses[min(len(self.server.requests), len(self.server.responses)) - 1]
            body = PARENT if status == 200 else b""
        else:
            status, body = 404, b""
        self.send_response(status)
        if status == 429 and self.server.retry_after is not None:
            self.send_header("Retry-After", self.server.retry_after)
        self.end_headers()
        self.wfile.write(body)


class MavenTransportTest(unittest.TestCase):
    def resolve(self, responses, retry_after=None, child=CHILD):
        with tempfile.TemporaryDirectory() as work, HTTPServer(("127.0.0.1", 0), Mirror) as server:
            project = Path(work)
            for script in ("maven", "mvnw"):
                shutil.copy(BACKEND / script, project)
            shutil.copytree(BACKEND / ".mvn", project / ".mvn")
            settings = project / ".mvn/settings.xml"
            settings.write_text(settings.read_text().replace(
                "https://maven-central.storage-download.googleapis.com/maven2",
                f"http://127.0.0.1:{server.server_port}"))
            (project / "pom.xml").write_text(child)
            server.requests = []
            server.responses = responses
            server.retry_after = retry_after
            thread = Thread(target=server.serve_forever)
            thread.start()
            try:
                result = subprocess.run(["./maven", "-B", "-ntp", "-Dmaven.repo.local=repo", "validate"],
                                        cwd=project, capture_output=True, text=True, timeout=90)
            finally:
                server.shutdown()
                thread.join()
            return result.returncode, result.stdout + result.stderr, server.requests

    def test_rate_limit_then_success(self):
        code, log, times = self.resolve([429, 200])
        self.assertEqual(code, 0, log)
        self.assertEqual(len(times), 2)
        self.assertGreaterEqual(times[1] - times[0], 1.9)

    def test_persistent_rate_limit(self):
        code, log, times = self.resolve([429], retry_after="0")
        self.assertNotEqual(code, 0)
        self.assertIn("429", log)
        self.assertEqual(len(times), 4)

    def test_missing_dependency(self):
        code, log, times = self.resolve([404])
        self.assertNotEqual(code, 0)
        self.assertIn("Non-resolvable parent POM", log)
        self.assertEqual(len(times), 1)

    def test_invalid_project(self):
        code, log, times = self.resolve([], child="<project>")
        self.assertNotEqual(code, 0)
        self.assertIn("Non-readable POM", log)
        self.assertEqual(times, [])


if __name__ == "__main__":
    unittest.main()
