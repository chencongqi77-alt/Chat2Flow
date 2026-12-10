"""Write a baseline reading record or verify it through the upgraded/restored HTTP stack."""
import argparse
import json
import os
from pathlib import Path
import secrets
from urllib.request import Request
from urllib.error import HTTPError
from hashlib import sha256

from verification_session import post_headers, session, sign_in


def write_json(client, base, path, payload):
    req = Request(path, data=json.dumps(payload).encode(), headers=post_headers(client,base,"application/json"))
    try:
        response = client.open(req,timeout=15)
    except HTTPError as error:
        response = error
    with response:
        body = response.read()
        return response.status, json.loads(body) if body else None


def check_notebook(saved, state):
    assert saved["documentVersion"] == state["version"]
    assert saved["revision"] == 2
    assert saved["body"] == state["notebook"]["body"]


def check_links(entries, state):
    matching = [entry for entry in entries if entry["job"] == state["job"] and entry["version"] == state["version"]]
    assert len(matching) == 1
    item = matching[0]
    assert item["title"] == state["notebook"]["title"]
    assert json.loads(item["outgoing"]) == state["notebook"]["links"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("seed", "check"))
    parser.add_argument("--base", required=True)
    parser.add_argument("--state", type=Path, required=True, help="Private 0600 file for the test account")
    parser.add_argument("--output", type=Path, help="Public result summary")
    args = parser.parse_args()
    report = {"step": args.action, "page": 2}
    base, owner = args.base.rstrip("/"), session()
    if args.action == "seed":
        job = "cd51f237d1dd5692ac87d11be4a5f2ce"
        state = {"job": job, "user": "upgrade_" + secrets.token_hex(6), "password": secrets.token_urlsafe(20)}
        sign_in(owner, base, state["user"], state["password"], register=True)
        # GET the legacy worker view and archive link to register this published job.
        with owner.open(base + "/api/jobs/" + job) as response:
            assert json.load(response)["has_reader"]
        path = base + "/api/reading-records/" + job
        with owner.open(path) as response:
            state["version"] = json.load(response)["documentVersion"]
        state["note"] = "migration fixture " + secrets.token_hex(12)
        content = {"documentVersion": state["version"], "page": 2, "note": state["note"]}
        with owner.open(Request(path, data=json.dumps(content).encode(),
                                headers=post_headers(owner, base, "application/json"))) as response:
            assert response.status == 204
        state["pdfDigest"] = sha256(owner.open(base + "/api/jobs/" + job + "/pdf").read()).hexdigest()
        assert state["pdfDigest"] == state["version"]
        notebook = {"documentVersion":state["version"], "revision":0, "title":"恢复校验", "links":["相关综述"],
                    "body":{"mode":"cursor","doc":{"type":"doc","content":[{"type":"paragraph","content":[
                        {"type":"text","text":state["note"]+" [[相关综述]]"}]}]}}}
        assert write_json(owner,base,path+"/notebook",notebook) == (200,{"revision":1})
        notebook["revision"] = 1
        notebook["body"]["doc"]["content"].append({"type":"paragraph","content":[{"type":"text","text":"第二版"}]})
        assert write_json(owner,base,path+"/notebook",notebook) == (200,{"revision":2})
        state["notebook"] = notebook
        with os.fdopen(os.open(args.state, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as record:
            json.dump(state, record)
    else:
        state = json.loads(args.state.read_text())
        sign_in(owner, base, state["user"], state["password"])
        path = base + "/api/reading-records/" + state["job"]
        with owner.open(path) as response:
            saved = json.load(response)
        assert saved["documentVersion"] == state["version"] and saved["note"] == state["note"] and saved["page"] == 2
        other = session()
        sign_in(other, base, "visitor_" + secrets.token_hex(6), secrets.token_urlsafe(20), register=True)
        with other.open(path) as response:
            assert json.load(response)["note"] == ""
        notebook = path + "/notebook"
        check_notebook(json.load(owner.open(notebook)),state)
        check_links(json.load(owner.open(base+"/api/reading-records/notebooks")),state)
        stale, _ = write_json(owner,base,notebook,state["notebook"])
        assert stale == 409
        check_notebook(json.load(owner.open(notebook)),state)
        assert json.load(other.open(notebook)) == {"documentVersion":state["version"], "revision":0, "body":None}
        assert not json.load(other.open(base+"/api/reading-records/notebooks"))
        digest = sha256(owner.open(base+"/api/jobs/"+state["job"]+"/pdf").read()).hexdigest()
        assert digest == state["pdfDigest"]
        report.update(notebookRevision=2,staleWrite=stale,linksRestored=True,isolated=True,
                      originalBytesPreserved=True,notebookBodyPreserved=True)
    report["privateReadingRecord"] = "verified"
    output = json.dumps(report,ensure_ascii=False,indent=2)
    if args.output:
        args.output.write_text(output+"\n")
    print(output)


if __name__ == "__main__":
    main()
