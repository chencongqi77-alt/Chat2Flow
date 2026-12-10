"""Exercise the authenticated reading UI API against a deterministic, test-only model endpoint."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import secrets
import time
from urllib.request import Request
from uuid import uuid4


class Fixture(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/v1/chat/completions" or self.headers.get("Authorization") != "Bearer local-fixture":
            self.send_error(403)
            return
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages = payload["messages"]
        if payload["model"] == "fixture-translation":
            answer = "本地验收译文"
        elif payload["model"] == "fixture-vision":
            parts = messages[-1]["content"]
            assert any(p["type"] == "image_url" and p["image_url"]["url"].startswith("data:image/") for p in parts)
            answer = json.dumps({"nodes":[{"id":"n1","label":"测试节点","type":"module",
                                           "evidenceId":"image","certainty":"observed"},
                                         {"id":"n2","label":"测试输出","type":"output",
                                           "evidenceId":"image","certainty":"observed"}],
                                 "edges":[{"source":"n1","target":"n2","type":"flow",
                                           "evidenceId":"image","certainty":"observed"}]})
        else:
            data = json.loads(messages[-1]["content"])
            first = next(iter(data["passages"]))
            answer = json.dumps({"paragraphs":[{"kind":"survey","text":"模拟精读回答","sources":[first]}]})
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"choices":[{"message":{"content":answer},"finish_reason":"stop"}]}).encode())

    def log_message(self, *args):
        pass


def verify(base):
    from verification_session import post_headers, session, sign_in
    client = session()
    sign_in(client, base, "model_" + secrets.token_hex(6), secrets.token_urlsafe(24), register=True)
    route = base + "/api/jobs/cd51f237d1dd5692ac87d11be4a5f2ce"
    def request(path, data=None):
        call = route + path
        if data is not None:
            call = Request(call, data=json.dumps(data).encode(), headers=post_headers(client,base,"application/json"))
        with client.open(call,timeout=20) as response:
            return json.load(response)

    manifest = request("/exploration")
    assert manifest["parserVersion"].endswith("/fixture-vision"), "Expected an isolated test deployment"
    assert request("/translation",{"text":"A test passage."}) == {"text":"本地验收译文"}
    figure = manifest["figures"][0]
    analysis = "/figures/" + figure["id"] + "/analysis"
    request(analysis,{})
    chat = request("/chats/messages",{"requestId":str(uuid4()),"skill":"brief","text":"简述本文"})
    for _ in range(45):
        result = request(analysis)
        reply = request("/chats/" + chat["id"])["messages"][-1]
        if result["status"] == "ready" and reply["status"] == "ready":
            break
        assert result["status"] != "failed" and reply["status"] != "failed", (result.get("reason"),reply.get("error"))
        time.sleep(1)
    assert reply["text"].startswith("模拟精读回答") and reply["sources"][0]["page"] > 0
    assert result["result"]["graph"]["nodes"][0]["label"] == "测试节点"
    assert request(analysis,{})["result"] == result["result"]
    print(json.dumps({"translation":"ready","chat":"ready","citedPage":reply["sources"][0]["page"],
                      "figure":figure["id"],"figurePage":result["result"]["page"],"cachedFigure":True}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--serve", action="store_true")
    mode.add_argument("--base")
    args = parser.parse_args()
    if args.serve:
        with ThreadingHTTPServer(("0.0.0.0",9100),Fixture) as server:
            server.serve_forever()
    else:
        verify(args.base.rstrip("/"))
