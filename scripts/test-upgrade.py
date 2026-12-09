"""Write a baseline reading record or verify it through the upgraded/restored HTTP stack."""
import argparse
import json
import os
from pathlib import Path
import secrets
from urllib.request import Request

from verification_session import post_headers, session, sign_in


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("seed", "check"))
    parser.add_argument("--base", required=True)
    parser.add_argument("--state", type=Path, required=True, help="Private 0600 file for the test account")
    args = parser.parse_args()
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
    print(json.dumps({"step": args.action, "privateReadingRecord": "verified", "page": 2}))


if __name__ == "__main__":
    main()
