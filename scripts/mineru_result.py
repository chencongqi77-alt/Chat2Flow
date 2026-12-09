"""Fetch a completed MinerU result for Chat2Flow through the host when Docker Desktop cannot reach its CDN."""
import argparse
from contextlib import closing
import fcntl
from http.client import HTTPException
import os
from pathlib import Path
import shutil
import socket
import socketserver
import stat
from tempfile import TemporaryFile
import time
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


LIMIT = 200 * 1024 * 1024
SOCKET = Path(".runtime/mineru-result.sock")
HOST = "cdn-mineru.openxlab.org.cn"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def read_result(url, body):
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or parsed.netloc != HOST or parsed.fragment
            or not parsed.path.startswith("/") or any(ord(c) < 33 or ord(c) > 126 for c in url)
            or "\\" in url):
        raise ValueError("invalid CDN address")
    # Docker Desktop and the host proxy can use different routes. Connect publicly
    # to the exact official CDN using the operating system's TLS trust store.
    opener = build_opener(ProxyHandler({}), NoRedirect())
    deadline = time.monotonic() + 110
    with opener.open(Request(url, headers={"Accept-Encoding": "identity"}), timeout=20) as response:
        if response.status != 200:
            raise ValueError("unexpected HTTP status")
        size = response.headers.get("Content-Length")
        if size is not None and (not size.isdecimal() or not 0 < int(size) <= LIMIT):
            raise ValueError("invalid result size")
        total = 0
        while block := response.read(256 * 1024):
            total += len(block)
            if total > LIMIT or time.monotonic() > deadline:
                raise ValueError("download limit exceeded")
            body.write(block)
        if total == 0 or (size is not None and total != int(size)):
            raise ValueError("incomplete result")
    body.seek(0)
    return total


class ResultRequest(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(25)
        try:
            line = self.rfile.readline(16386)
            if line == b"PING\n":
                self.wfile.write(b"PONG\n")
                return
            if len(line) > 16385 or not line.endswith(b"\n"):
                raise ValueError("invalid request")
            url = line[:-1].decode("ascii")
            with TemporaryFile() as body:
                count = read_result(url, body)
                self.wfile.write(f"OK {count}\n".encode("ascii"))
                shutil.copyfileobj(body, self.wfile, 256 * 1024)
        except (ValueError, OSError, HTTPException):
            try:
                self.wfile.write(b"ERR\n")
            except OSError:
                pass


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--check", action="store_true")
    os.chdir(Path(os.environ.get("JAVACAM_RUNTIME_DIR", Path(__file__).resolve().parents[1] / "data")) / "kesearch")
    if args.parse_args().check:
        with closing(socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)) as probe:
            probe.settimeout(1)
            try:
                probe.connect(str(SOCKET))
                probe.sendall(b"PING\n")
                return 0 if probe.makefile("rb").readline(6) == b"PONG\n" else 1
            except OSError:
                return 1
    os.umask(0o077)
    SOCKET.parent.mkdir(mode=0o700, exist_ok=True)
    with (SOCKET.parent / "mineru-result.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if SOCKET.exists() and stat.S_ISSOCK(SOCKET.lstat().st_mode):
            SOCKET.unlink()
        with socketserver.UnixStreamServer(str(SOCKET), ResultRequest) as server:
            try:
                server.serve_forever()
            finally:
                SOCKET.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
