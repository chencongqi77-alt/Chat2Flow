#!/usr/bin/env python3
"""Verify Chat2Flow PDF upload, deferred dispatch and account isolation in offline test services."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from verification_session import post_headers, session, sign_in

ROOT = Path(__file__).resolve().parents[1]
RAG_SURVEY_ID = "17417517e14f53e1b974d6bcb634bc8c"


def survey_pdf(local_pdf):
    if local_pdf.is_file():
        return local_pdf.read_bytes()
    with urlopen("https://arxiv.org/pdf/2312.10997v5", timeout=60) as response:
        return response.read()


def command(*args, **kwargs):
    return subprocess.check_output(args, cwd=ROOT, text=True, **kwargs).strip()


def port(container, internal):
    return command("docker", "port", container, internal + "/tcp").split(":")[-1]


def fetch(client, base, path, expect=200, **kwargs):
    try:
        response = client.open(Request(base + path, **kwargs), timeout=15)
    except HTTPError as error:
        response = error
    with response:
        body = response.read()
        if response.status != expect:
            raise AssertionError(f"{path}: expected {expect}, got {response.status}: {body[:240]!r}")
        return body


def wait_until(condition, seconds, label):
    deadline = monotonic() + seconds
    while monotonic() < deadline:
        try:
            value = condition()
            if value:
                return value
        except (URLError, subprocess.CalledProcessError):
            pass
        sleep(0.4)
    raise TimeoutError(label)


def verify_questions(owner, visitor, java, job, version, pageindex):
    def ask(client,question,expected=200):
        body = fetch(client,java,"/api/jobs/"+job+"/questions",expected,
                     headers=post_headers(client, java, "application/json"),
                     data=json.dumps({"question":question}).encode())
        return json.loads(body) if expected==200 else None

    ask(visitor,"Modular RAG",404)
    fetch(visitor,java,"/api/jobs/"+job+"/translation",404,
          headers=post_headers(visitor, java, "application/json"),
          data=json.dumps({"text":"A passage from this PDF."}).encode())
    answer = ask(owner,"Modular RAG")
    assert answer["documentVersion"] == version and not answer["cached"]
    assert answer["status"] == "answered" and all(1 <= q["page"] <= 21 and q["text"] for q in answer["evidence"])
    assert answer["evidence"], answer
    command("docker","stop",pageindex)
    cached = ask(owner,"Modular RAG")
    assert cached["cached"] and cached["evidence"] == answer["evidence"]
    empty = ask(owner,"the is what")
    assert empty["cached"] and empty["status"] == "no-match" and not empty["evidence"]
    return {"pages":[q["page"] for q in answer["evidence"]],"cachedWithWorkerStopped":True,
            "otherAccount":404,"unmatched":"no-match"}


def check(java, worker, database, data, source, worker_name, pageindex):
    anonymous, owner, visitor = session(), session(), session()
    assert json.loads(fetch(anonymous, worker, "/health"))["parser"] == "local"
    fetch(anonymous, worker, "/api/jobs", 403)
    fetch(anonymous, java, "/api/jobs", 401)
    username = "upload_owner_" + secrets.token_hex(6)
    sign_in(owner, java, username, secrets.token_urlsafe(24), register=True)
    sign_in(visitor, java, "upload_visitor_" + secrets.token_hex(6), secrets.token_urlsafe(24), register=True)
    # The upload is committed while the worker is offline. On restart its SQL dispatch and PDF must survive.
    command("docker", "stop", worker_name)
    result = json.loads(fetch(owner, java, "/api/jobs?filename=upload-integration.pdf", 202,
                              data=source, headers=post_headers(owner, java, "application/pdf")))
    job = result["id"]
    assert re.fullmatch("[a-f0-9]{32}", job) and result["status"] == "queued"
    version = hashlib.sha256(source).hexdigest()
    assert result["document_version"] == version
    folder = data / "workspace" / job
    assert (folder / "source.pdf").read_bytes() == source
    sql = "SELECT status,dispatched,document_version,owner_key FROM library_job WHERE id='" + job + "'"

    def query():
        return command("docker","exec",database,"sh","-c",
                       'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql -u "$MYSQL_USER" -D "$MYSQL_DATABASE" -NBe "$1"',
                       "sh",sql)

    assert query().split("\t") == ["queued","0",version,"user:"+username]
    assert json.loads(fetch(owner,java,"/api/jobs/"+job))["status"] == "queued"
    fetch(visitor,java,"/api/jobs/"+job,404)
    command("docker","start",worker_name)

    # No browser polling after dispatch. Java must archive the worker's terminal status itself.
    wait_until(lambda: query().split("\t")[0] == "ready",75,"background SQL status did not reach ready")
    assert json.loads(fetch(owner, java, "/api/jobs/" + job))["has_reader"]
    assert (folder / "reader.json").is_file() and fetch(owner,java,"/api/jobs/"+job+"/pdf") == source
    record = query().split("\t")
    assert record == ["ready","1",version,"user:"+username], record
    references = json.loads(fetch(owner, java, "/api/references/groups?jobId="+job))
    assert references["documentVersion"] == version
    assert job in {row["id"] for row in json.loads(fetch(owner,java,"/api/jobs"))["jobs"]}
    assert job not in {row["id"] for row in json.loads(fetch(visitor,java,"/api/jobs"))["jobs"]}
    for path in ["/api/jobs/"+job, "/api/jobs/"+job+"/pdf", "/api/jobs/"+job+"/reader",
                 "/api/references/groups?jobId="+job, "/api/references?jobId="+job]:
        fetch(visitor,java,path,404)
    fetch(anonymous,worker,"/api/jobs/"+job+"/pdf",403)
    questions = verify_questions(owner,visitor,java,job,version,pageindex) if pageindex else None
    return {"status":record[0],"questions":questions,"dispatched":True,"size":len(source),"version":version,
            "recoveredAfterWorkerRestart":True, "otherAccountJobs":"hidden", "otherAccountPrivateRoutes":404, "anonymousJobs":401,"directWorker":403,
            "pages":json.loads((folder/"reader.json").read_text())["pages"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jar", type=Path, default=ROOT/"backend/target/java-cam.jar")
    parser.add_argument("--questions",action="store_true",help="Also exercise authenticated PageIndex questions and reuse with PageIndex stopped")
    args = parser.parse_args()
    source = survey_pdf(ROOT / "data" / "kesearch" / "workspace" / RAG_SURVEY_ID / "source.pdf")
    containers = []
    env = {**os.environ,"MYSQL_DATABASE":"upload_test","MYSQL_USER":"upload_tester",
           "MYSQL_PASSWORD":secrets.token_hex(24),"MYSQL_ROOT_PASSWORD":secrets.token_hex(24),
           "JAVACAM_WORKER_TOKEN":secrets.token_hex(24)}
    env.pop("DEBUG",None)
    with TemporaryDirectory(prefix="java-cam-upload-") as tmp:
        root = Path(tmp)
        data = root/"data"
        data.mkdir()
        jar = shutil.copyfile(args.jar,root/"server.jar")
        images = command("docker","compose","--profile","pageindex","config","--images").splitlines()
        worker_image = next(image for image in images if image.endswith("-kesearch"))
        mysql_image = next(image for image in images
                           if image.startswith("mysql:"))
        process = None
        log = root/"java.log"
        try:
            database = command("docker","run","-d","-p","127.0.0.1::3306","-e","MYSQL_ROOT_PASSWORD","-e","MYSQL_PASSWORD",
                               "-e","MYSQL_DATABASE","-e","MYSQL_USER",mysql_image,env=env)
            containers.append(database)
            with socket.socket() as available:
                available.bind(("127.0.0.1",0))
                worker_port = available.getsockname()[1]
            worker = command("docker","run","-d","-p",f"127.0.0.1:{worker_port}:8000","--user",f"{os.getuid()}:{os.getgid()}",
                             "-e","JAVACAM_ONLINE_PROCESSING=0","-e","JAVACAM_WORKER_TOKEN",
                             "-v",f"{data}:/data","-v",f"{ROOT / 'data/SurveyLibrary'}:/survey-library:ro",worker_image,env=env)
            containers.append(worker)
            pageindex = None
            if args.questions:
                index_image = next(image for image in images if image.endswith("-pageindex"))
                pageindex = command("docker","run","-d","-p","127.0.0.1::8000","-e","JAVACAM_WORKER_TOKEN",index_image,env=env)
                containers.append(pageindex)
                env["PAGEINDEX_PORT"] = port(pageindex,"8000")
            env["MYSQL_PORT"] = port(database,"3306")
            env["KESEARCH_PORT"] = port(worker,"8000")
            wait_until(lambda: command("docker","exec",database,"sh","-c",
                'MYSQL_PWD="$MYSQL_PASSWORD" mysql --protocol=TCP -h127.0.0.1 -u "$MYSQL_USER" -D "$MYSQL_DATABASE" -Nse "SELECT 1"',
                stderr=subprocess.DEVNULL)=="1",100,"isolated MySQL did not start")
            with log.open("w") as stream:
                process = subprocess.Popen(["java","-jar",str(jar),"--server.port=0","--management.server.port=-1","--javacam.data-dir="+str(data)],
                                           cwd=ROOT,env=env,stdout=stream,stderr=subprocess.STDOUT)
            started = wait_until(lambda: re.search(r"Tomcat started on port (\d+)",log.read_text()),60,"Java did not start")
            result = check("http://127.0.0.1:"+started.group(1),"http://127.0.0.1:"+env["KESEARCH_PORT"],
                           database,data,source,worker,pageindex)
            print(json.dumps(result),flush=True)
        except Exception:
            if log.exists(): print(log.read_text()[-3000:])
            raise
        finally:
            if process:
                process.terminate()
                process.wait(timeout=20)
            for container in reversed(containers):
                command("docker","rm","-fv",container)


if __name__ == "__main__":
    main()
