#!/usr/bin/env python3
"""Run MySQL EXPLAIN ANALYZE on session-private tables with equivalent contents, toggling each index."""
import argparse
import json
import re
import statistics
import subprocess
from pathlib import Path

p=argparse.ArgumentParser(description=__doc__)
p.add_argument("--db-container",required=True)
p.add_argument("--database",required=True)
p.add_argument("--out",type=Path,required=True)
a=p.parse_args()
sql="""
CREATE TEMPORARY TABLE bench_paper LIKE catalog_paper;
INSERT INTO bench_paper SELECT * FROM catalog_paper;
CREATE TEMPORARY TABLE bench_turn(
    seq BIGINT PRIMARY KEY AUTO_INCREMENT, chat_seq BIGINT NOT NULL, id CHAR(36) NOT NULL, status VARCHAR(16),
    UNIQUE INDEX chat_request(chat_seq,id));
INSERT INTO bench_turn(chat_seq,id,status)
WITH RECURSIVE turns AS (SELECT 1 n UNION ALL SELECT n+1 FROM turns WHERE n<120),
chats AS (SELECT 1 n UNION ALL SELECT n+1 FROM chats WHERE n<64)
SELECT chats.n,UUID(),'ready' FROM chats JOIN turns ORDER BY turns.n,chats.n;
SET @alter=IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE()
  AND table_name='catalog_paper' AND index_name='catalog_recent')=0,
  'ALTER TABLE bench_paper ADD INDEX catalog_recent(active,year DESC,id)','SELECT 1');
PREPARE stmt FROM @alter; EXECUTE stmt; DEALLOCATE PREPARE stmt;
ALTER TABLE bench_turn ADD INDEX chat_recent(chat_seq,seq);
"""
cases=dict(catalog=("SELECT id,title,year,url,pdf FROM bench_paper {} WHERE active=1 ORDER BY year DESC,id ASC LIMIT 20","catalog_recent"),
           chat=("SELECT id,status FROM bench_turn {} WHERE chat_seq=7 ORDER BY seq DESC LIMIT 1","chat_recent"))
for i in range(42):
    for name,(query,index) in cases.items():
        for variant in (["before","after"] if i%2==0 else ["after","before"]):
            hint=f"IGNORE INDEX({index})" if variant=="before" else f"FORCE INDEX({index})"
            sql+=f"SELECT 'RUN {name} {variant}'; EXPLAIN ANALYZE {query.format(hint)};\n"
result=subprocess.run(["docker","exec","-i","-e","MYSQL_PWD",a.db_container,"mysql","-uroot","-BNr",a.database],
                      input=sql,capture_output=True,text=True,check=True)
samples={}
for match in re.finditer(r"^RUN (\w+) (\w+)\n(.*?)(?=^RUN |\Z)",result.stdout,re.S|re.M):
    name,variant,plan=match.groups()
    ms=float(re.search(r"actual time=[0-9.e+-]+\.\.([0-9.e+-]+) rows",plan).group(1))
    cell=samples.setdefault(name+"."+variant,dict(ms=[],example=plan.strip()))
    cell["ms"].append(ms)
for cell in samples.values():
    cell["ms"]=cell["ms"][2:]
    cell["p50ms"]=statistics.median(cell["ms"])
    cell["p95ms"]=sorted(cell["ms"])[37]
assert len(samples)==4
a.out.write_text(json.dumps(samples,indent=2)+"\n")
