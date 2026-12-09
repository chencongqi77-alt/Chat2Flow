"""Exercise an isolated offline Compose deployment, including intentional process failures."""
import argparse
import json
from pathlib import Path
import secrets
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import Request

from verification_session import post_headers, session, session_info, sign_in


def pdf(pages=1):
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>",
               b"<< /Type /Pages /Kids ["+b" ".join(f"{3+i} 0 R".encode() for i in range(pages))
               +f"] /Count {pages} >>".encode()]
    page = b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>"
    if pages>1:
        # Give the external controller time to interrupt actual PDF extraction after the claim commits.
        font_id=3+pages
        content_id=font_id+1
        page=f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 {font_id} 0 R >> >> /Contents {content_id} 0 R >>".encode()
        content=b"BT /F1 8 Tf 12 385 Td "+60*b"(Durable document processing and storage.) Tj 0 -6 Td "+b"ET"
        objects += [page]*pages+[b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
                                 f"<< /Length {len(content)} >>\nstream\n".encode()+content+b"\nendstream"]
    else:
        objects.append(page)
    data = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objects, 1):
        offsets.append(len(data))
        data += f"{i} 0 obj\n".encode()+body+b"\nendobj\n"
    start = len(data)
    data += f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n".encode()
    data += b"".join(f"{pos:010} 00000 n \n".encode() for pos in offsets)
    data += f"trailer\n<< /Root 1 0 R /Size {len(objects)+1} >>\nstartxref\n{start}\n%%EOF\n".encode()
    return bytes(data)


def eventually(probe, seconds=120):
    end = time.monotonic()+seconds
    while time.monotonic() < end:
        try:
            result = probe()
            if result:
                return result
        except (URLError, ConnectionError):
            pass
        time.sleep(.2)
    raise TimeoutError(probe.__name__)


def docker(*args,input=None):
    return subprocess.check_output(["docker", *args],text=True,input=input).strip()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--fault-project", help="Test-only Compose project whose Java, worker and broker may be killed")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--samples",type=int,default=5)
    args=parser.parse_args()
    base=args.base.rstrip("/")
    client=session()
    username="mq"+secrets.token_hex(6)
    password=secrets.token_hex(12)
    sign_in(client,base,username,password,register=True)

    def upload(pages=1):
        body=pdf(pages)
        request=Request(base+"/api/jobs?filename=receipt.pdf",data=body,headers=post_headers(client,base,"application/pdf"))
        return json.load(client.open(request,timeout=30))["id"]

    def read(job,path=""):
        with client.open(base+"/api/jobs/"+job+path,timeout=8) as r:
            return json.load(r)

    def ready(job):
        def probe():
            state=read(job)
            if state["status"]=="failed": raise AssertionError(state["message"])
            return state["status"]=="ready"
        eventually(probe)
        for path in ("/survey-map","/evolution-notes"):
            def artifact():
                result=read(job,path)
                if result["status"]=="failed": raise AssertionError(result)
                return result["status"]=="ready"
            eventually(artifact)
        if args.fault_project:
            def chain():
                states=read(job,"/tasks")
                if any(t["status"]=="failed" for t in states): raise AssertionError(states)
                return len(states)==3 and all(t["status"]=="succeeded" for t in states)
            eventually(chain)

    elapsed=[]
    for i in range(args.samples):
        start=time.monotonic()
        job=upload()
        ready(job)
        elapsed.append(time.monotonic()-start)
    report={"fixture":"one blank local PDF page, no online key","concurrency":1,
            "pollSeconds":.2,"endToEndSeconds":elapsed,"successes":len(elapsed)}
    if args.fault_project:
        def container(service):
            ids=docker("ps","-q","--filter","label=com.docker.compose.config-hash",
                       "--filter","label=com.docker.compose.project="+args.fault_project,
                       "--filter","label=com.docker.compose.service="+service).splitlines()
            if len(ids)!=1: raise RuntimeError("Expected one running test container: "+service)
            return ids[0]
        java,worker,rabbit=map(container,("backend","kesearch","rabbitmq"))
        docker("pause",rabbit)
        try:
            job=upload()
            assert read(job,"/tasks")[0]["status"]=="queued"
            docker("kill",java)
        finally:
            docker("unpause",rabbit)
            docker("start",java)
        eventually(lambda: session_info(session(),base))
        client=session()
        sign_in(client,base,username,password)
        ready(job)
        report["brokerPauseAndJavaKill"]="recovered"
        # Kill the real worker as soon as its durable handoff is claimed.
        watch="""import os, sqlite3, time, signal
db=sqlite3.connect('/data/workspace/.task-inbox.sqlite')
start=time.time()
print('watching', flush=True)
while time.time()<start+60:
 if db.execute("SELECT 1 FROM work WHERE op='parse' AND state='running' AND accepted>=?",(start,)).fetchone():
  print('claimed', flush=True)
  break
 time.sleep(.001)
else: raise TimeoutError("no active claim")
"""
        watcher=subprocess.Popen(["docker","exec","-i",worker,"python","-u","-c",watch],
                                 stdout=subprocess.PIPE,text=True)
        assert watcher.stdout.readline().strip()=="watching"
        job=upload(175)
        assert watcher.stdout.readline().strip()=="claimed"
        docker("kill",worker)
        watcher.wait(timeout=5)
        docker("start",worker)
        ready(job)
        report["workerKilledDuringParse"]="recovered"
        # Redeliver the same command, a forged reference, and a late progress event.
        replay="""import json, os, sqlite3, sys, pika
job=sys.argv[1]
db=sqlite3.connect('/data/workspace/.task-inbox.sqlite')
row=db.execute("SELECT command,starts FROM work WHERE op='parse' AND json_extract(command,'$.documentId')=?",(job,)).fetchone()
command=json.loads(row[0])
conn=pika.BlockingConnection(pika.ConnectionParameters(os.environ['RABBITMQ_HOST'],int(os.getenv('RABBITMQ_PORT','5672')),credentials=pika.PlainCredentials(os.environ['RABBITMQ_USER'],os.environ['RABBITMQ_PASSWORD'])))
c=conn.channel(); c.confirm_delivery()
for body,route in [(command,'parse'),(command,'parse'),({**command,'status':'running','stage':'parse'},'results'),
                   ({**command,'documentId':'../outside'},'parse')]:
 c.basic_publish('','chat2flow.v1.'+route,json.dumps(body),mandatory=True,properties=pika.BasicProperties(delivery_mode=2))
conn.close()
print(row[1])
"""
        starts=int(docker("exec",worker,"python","-c",replay,job))
        assert starts==2, starts
        def redelivered():
            script="""import os,pika,sqlite3,sys
c=pika.BlockingConnection(pika.ConnectionParameters(os.environ['RABBITMQ_HOST'],int(os.getenv('RABBITMQ_PORT','5672')),credentials=pika.PlainCredentials(os.environ['RABBITMQ_USER'],os.environ['RABBITMQ_PASSWORD']))).channel()
dead=c.queue_declare('chat2flow.v1.dead',passive=True).method.message_count
pending=sum(c.queue_declare('chat2flow.v1.'+name,passive=True).method.message_count for name in ('parse','results'))
with sqlite3.connect('/data/workspace/.task-inbox.sqlite') as db:
 starts=db.execute("SELECT starts FROM work WHERE op='parse' AND json_extract(command,'$.documentId')=?",(sys.argv[1],)).fetchone()[0]
print(dead,pending,starts)
"""
            dead,pending,restarts=map(int,docker("exec",worker,"python","-c",script,job).split())
            assert restarts==starts
            return dead>=1 and pending==0
        eventually(redelivered)
        ready(job)
        # Validate actual Java-authored command and Python-authored terminal bytes from the durable inbox.
        from jsonschema import Draft7Validator
        schema=Path(__file__).resolve().parents[1]/"contracts/document-task-v1.schema.json"
        validator=Draft7Validator(json.loads(schema.read_text()))
        wire=docker("exec",worker,"python","-c","""import json,sqlite3,sys
with sqlite3.connect('/data/workspace/.task-inbox.sqlite') as db:
 rows=db.execute("SELECT command,result FROM work WHERE json_extract(command,'$.documentId')=? ORDER BY op",(sys.argv[1],)).fetchall()
print(json.dumps([json.loads(value) for row in rows for value in row]))
""",job)
        messages=json.loads(wire)
        assert len(messages)==6
        for message in messages:
            validator.validate(message)
        report["validatedWireEnvelopes"]=len(messages)
        report["replayedCommands"]=2
        report["lateProgress"]="ignored"
        report["invalidPath"]="dead-lettered"
    output=json.dumps(report,ensure_ascii=False,indent=2)
    if args.output: args.output.write_text(output+"\n")
    print(output)


if __name__=="__main__":
    main()
