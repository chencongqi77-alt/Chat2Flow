package org.javacam.processing;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.javacam.document.LibraryFiles;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

@Service
public class TaskCoordinator {
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final ObjectMapper json;
    private final JobTaskStatuses statuses;
    private final boolean enabled;
    private final Semaphore relayWake = new Semaphore(0);

    TaskCoordinator(JdbcTemplate db, TransactionTemplate tx, ObjectMapper json, LibraryFiles files,
                    @Value("${JAVACAM_TASK_TRANSPORT:local}") String transport) {
        if (!Set.of("local", "rabbit").contains(transport)) throw new IllegalArgumentException("Invalid task transport");
        this.db = db;
        this.tx = tx;
        this.json = json;
        this.enabled = transport.equals("rabbit");
        this.statuses = new JobTaskStatuses(db,json,files);
    }

    public boolean enabled() { return enabled; }

    public void registerUpload(String id, String version, Runnable registerOwner) {
        tx.executeWithoutResult(ignored -> {
            registerOwner.run();
            if (enabled) {
                var task=request(id, "parse", version, "parse-v1", false, false);
                // The same transaction reserves ownership and the command; publish the directory before delivery.
                db.update("UPDATE processing_outbox SET available_at='9999-12-31' WHERE task_id=?",task.id);
            }
        });
    }

    public void resumeUpload(String id, String version) {
        tx.executeWithoutResult(ignored -> {
            var task=request(id,"parse",version,"parse-v1",false,false);
            db.update("""
                UPDATE processing_outbox SET available_at=CURRENT_TIMESTAMP(6)
                WHERE task_id=? AND attempt=? AND route='parse' AND available_at='9999-12-31' AND sent_at IS NULL
                """,task.id,task.attempt);
        });
        wakeRelay();
    }

    void wakeRelay() {
        if (relayWake.availablePermits()==0) relayWake.release();
    }

    void awaitWork() throws InterruptedException {
        relayWake.tryAcquire(1, TimeUnit.SECONDS);
        relayWake.drainPermits();
    }

    private record Task(String id,String doc,String op,String version,String pipeline,int attempt,
                        int retries,String status,String stage) {}

    private Task load(String key) {
        return db.queryForObject("SELECT * FROM processing_task WHERE task_id=? FOR UPDATE",
                (rs, n) -> new Task(rs.getString("task_id"),rs.getString("document_id"),rs.getString("operation"),
                    rs.getString("document_version"),rs.getString("pipeline_version"),rs.getInt("attempt"),
                    rs.getInt("retries"),rs.getString("status"),rs.getString("stage")), key);
    }

    private static void checkInput(String id,String op,String version,String pipeline) {
        if (!LibraryFiles.isJobId(id) || !Set.of("parse","survey-map","evolution","summary").contains(op)
                || !(version.matches("[0-9a-f]{64}") || (op.equals("parse") && version.equals("catalog:"+id)))
                || !(op.equals("parse") ? pipeline.equals("parse-v1") : pipeline.matches("[0-9a-f]{64}")))
            throw new IllegalArgumentException("Invalid task input");
    }

    private Task request(String id,String op,String version,String pipeline,boolean manual,boolean missing) {
        checkInput(id,op,version,pipeline);
        String key = UUID.nameUUIDFromBytes(String.join("/",id,op,version,pipeline)
                .getBytes(StandardCharsets.UTF_8)).toString().replace("-","");
        return tx.execute(ignored -> {
            db.update("""
                INSERT INTO processing_task(task_id,document_id,operation,document_version,pipeline_version)
                VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE task_id=task_id
                """,key,id,op,version,pipeline);
            var row = load(key);
            if ((manual && row.status.equals("failed")) || (missing && row.status.equals("succeeded"))) {
                advanceAttempt(row, 0, 0);
                return load(key);
            }
            if (row.status.equals("queued")) enqueue(row,0);
            return row;
        });
    }

    private void advanceAttempt(Task row,int retries,int delay) {
        db.update("""
            UPDATE processing_task SET attempt=attempt+1,retries=?,status='retrying',stage='queued',
                artifact_ref=NULL,error_code=NULL WHERE task_id=?
            """,retries,row.id);
        enqueue(load(row.id),delay);
    }

    private void enqueue(Task row,int delay) {
        var payload = Map.of("schemaVersion",1,"taskId",row.id,"operation",row.op,"documentId",row.doc,
                "documentVersion",row.version,"pipelineVersion",row.pipeline,"attempt",row.attempt,
                "status","queued","stage","queued");
        outbox(row,row.op,json.writeValueAsString(payload),delay);
    }

    private void outbox(Task row,String route,String payload,int delay) {
        int changed=db.update("""
            INSERT INTO processing_outbox(task_id,attempt,route,payload,available_at)
            VALUES(?,?,?,?,TIMESTAMPADD(SECOND,?,CURRENT_TIMESTAMP(6))) ON DUPLICATE KEY UPDATE id=id
            """,row.id,row.attempt,route,payload,delay);
        if (changed>0 && delay==0) TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void afterCommit() { wakeRelay(); }
        });
    }

    List<Map<String,Object>> pending() {
        return db.queryForList("""
            SELECT id,route,payload FROM processing_outbox WHERE sent_at IS NULL
            AND available_at<=CURRENT_TIMESTAMP(6) ORDER BY available_at,id LIMIT 24
            """);
    }

    void deferPublication(long id) {
        db.update("""
            UPDATE processing_outbox SET available_at=TIMESTAMPADD(SECOND,10,CURRENT_TIMESTAMP(6))
            WHERE id=? AND sent_at IS NULL
            """, id);
    }

    void confirmed(long id) {
        db.update("UPDATE processing_outbox SET sent_at=CURRENT_TIMESTAMP(6) WHERE id=?",id);
    }

    /** Runs before basicAck. Stale attempts or reordered running events cannot reopen a terminal row. */
    void receive(JsonNode e) {
        String key=e.path("taskId").asString(""), op=e.path("operation").asString(""),
                status=e.path("status").asString(""), stage=e.path("stage").asString("");
        if (!LibraryFiles.isJobId(key) || !e.path("schemaVersion").isInt() || e.path("schemaVersion").asInt()!=1
                || !e.path("attempt").isInt() || e.path("attempt").asInt()<1
                || !Set.of("running","succeeded","failed").contains(status))
            throw new IllegalArgumentException("Invalid result envelope");
        var fields=new java.util.HashSet<>(Set.of("schemaVersion","documentId","documentVersion","pipelineVersion",
                "taskId","operation","attempt","status","stage"));
        if (status.equals("failed")) fields.addAll(Set.of("errorCode","retryable"));
        if (status.equals("succeeded")) {
            fields.add("artifactRef");
            if (e.has("next")) fields.add("next");
        }
        if (!fields.equals(e.propertyNames())) throw new IllegalArgumentException("Unexpected event fields");
        tx.executeWithoutResult(ignored -> {
            var row = load(key);
            if (!row.doc.equals(e.path("documentId").asString("")) || !row.version.equals(e.path("documentVersion").asString(""))
                    || !row.pipeline.equals(e.path("pipelineVersion").asString("")) || !row.op.equals(op))
                throw new IllegalArgumentException("Invalid result binding");
            if (row.attempt != e.path("attempt").asInt() || Set.of("succeeded","failed").contains(row.status)) return;
            String artifact = null, error = null;
            if (status.equals("running") && !stage.equals(op)) throw new IllegalArgumentException("Invalid progress");
            if (status.equals("succeeded")) {
                artifact = row.doc+"/publications/"+row.id+"/"+row.attempt+".json";
                if (!stage.equals("ready") || !artifact.equals(e.path("artifactRef").asString("")))
                    throw new IllegalArgumentException("Invalid publication");
            }
            if (status.equals("failed")) {
                error=e.path("errorCode").asString("");
                if (!stage.equals("failed") || !Set.of("INVALID_INPUT","STALE_INPUT","PROCESSING_ERROR").contains(error)
                        || !e.path("retryable").isBoolean()) throw new IllegalArgumentException("Invalid failure");
                if (e.path("retryable").asBoolean() && row.retries < 2) {
                    advanceAttempt(row,row.retries+1,row.retries==0 ? 3 : 15);
                    return;
                }
                outbox(row,"dead",e.toString(),0);
            }
            db.update("UPDATE processing_task SET status=?,stage=?,artifact_ref=?,error_code=? WHERE task_id=?",
                    status,stage,artifact,error,row.id);
            if (op.equals("parse") || op.equals("summary")) {
                db.update("""
                    UPDATE library_job SET dispatched=1,status=?,stage=? WHERE id=?
                      AND (document_version=? OR (owner_key IS NULL AND document_version IS NULL))
                    """,status.equals("succeeded")?"ready":status,stage,row.doc,row.version);
            }
            if (status.equals("succeeded") && e.has("next")) {
                var next = e.path("next");
                String nextOp=next.path("operation").asString("");
                if (!(op.equals("parse") && nextOp.equals("survey-map") || op.equals("survey-map") && nextOp.equals("evolution")))
                    throw new IllegalArgumentException("Invalid successor");
                String version=next.path("documentVersion").asString("");
                if (!row.version.startsWith("catalog:") && !row.version.equals(version))
                    throw new IllegalArgumentException("Source changed between stages");
                request(row.doc,nextOp,version,next.path("pipelineVersion").asString(""),false,false);
            }
        });
    }

    JsonNode view(String id,ObjectNode view,boolean retry) {
        var hint = view.remove("_task");
        if (hint==null) return view;
        String op=hint.path("operation").asString(""), version=hint.path("documentVersion").asString(""),
                pipeline=hint.path("pipelineVersion").asString("");
        String status;
        if (view.path("status").asString("").equals("ready")) {
            var rows=db.queryForList("""
                SELECT status FROM processing_task WHERE document_id=? AND operation=?
                    AND document_version=? AND pipeline_version=?
                """, String.class,id,op,version,pipeline);
            if (rows.isEmpty() || rows.getFirst().equals("succeeded")) return view;
            status=rows.getFirst();
            if (retry && status.equals("failed")) status=request(id,op,version,pipeline,true,false).status;
            // The file exists but its result may still be in the worker outbox/RabbitMQ.
            var pending=json.createObjectNode().put("status","building").put("stage",op);
            pending.putArray("nodes");
            pending.putArray("figures");
            view=pending;
        } else {
            status=request(id,op,version,pipeline,retry,true).status;
        }
        view.put("status",status.equals("failed")?"failed":"building");
        if (status.equals("failed")) view.put("message","任务处理失败，可重新提交。");
        return view;
    }

    void decorateListedJobs(List<ObjectNode> visible) {
        if (enabled) statuses.apply(visible);
    }

    void decorateJob(ObjectNode job, boolean open, boolean retry, Runnable observe) {
        String id=job.path("id").asString("");
        var summary=job.remove("_summary");
        if (summary!=null) {
            var row=request(id,"summary",summary.path("documentVersion").asString(""),
                    summary.path("pipelineVersion").asString(""),true,true);
            job.put("status",row.status.equals("retrying")?"queued":row.status);
            job.put("stage","summary");
            return;
        }
        String source=JobTaskStatuses.parseVersion(job);
        boolean needsParse = !job.path("has_reader").asBoolean(false);
        if (needsParse && !source.isEmpty() && (open || retry)) {
            tx.executeWithoutResult(ignored -> {
                observe.run();
                request(id,"parse",source,"parse-v1",retry,true);
            });
        }
        if (statuses.apply(List.of(job))) return;
        if (needsParse && source.startsWith("catalog:") && job.path("broker_managed").asBoolean(false)) {
            // Java may have exited after Python staged the public manifest but before its SQL commit.
            tx.executeWithoutResult(ignored -> {
                observe.run();
                request(id,"parse",source,"parse-v1",false,false);
            });
            job.put("status","queued").put("stage","queued");
        } else observe.run();
    }

    List<Map<String,Object>> history(String documentId) {
        return db.queryForList("""
            SELECT task_id AS taskId,operation,document_version AS documentVersion,pipeline_version AS pipelineVersion,
            attempt,status,stage,error_code AS errorCode,created_at AS createdAt,updated_at AS updatedAt
            FROM processing_task WHERE document_id=? ORDER BY created_at DESC LIMIT 100
            """, documentId);
    }
}
