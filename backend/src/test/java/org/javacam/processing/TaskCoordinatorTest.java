package org.javacam.processing;

import java.util.UUID;
import java.util.List;
import java.util.concurrent.Executors;
import java.nio.file.Files;
import java.nio.file.Path;
import org.javacam.document.LibraryFiles;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.jdbc.support.JdbcTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

@EnabledIfEnvironmentVariable(named="JAVACAM_DB_TEST",matches="1")
class TaskCoordinatorTest {
    private DriverManagerDataSource database() {
        String database=System.getenv().getOrDefault("MYSQL_DATABASE","java_cam");
        return new DriverManagerDataSource("jdbc:mysql://127.0.0.1:"+System.getenv().getOrDefault("MYSQL_PORT","3307")
                +"/"+database+"?sslMode=DISABLED&allowPublicKeyRetrieval=true",
                System.getenv().getOrDefault("MYSQL_USER","java_cam"),System.getenv("MYSQL_PASSWORD"));
    }

    @Test void atomicRegistrationBoundedRetriesAndStaleResultProtection() throws Exception {
        var data=database();
        var db = new JdbcTemplate(data);
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V4__jobs.sql"),new ClassPathResource("db/migration/V6__processing.sql"))
                .execute(data);
        var tx=new TransactionTemplate(new JdbcTransactionManager(data));
        var json=new ObjectMapper();
        var tasks=new TaskCoordinator(db,tx,json,new LibraryFiles("unused"),"rabbit");
        String id=UUID.randomUUID().toString().replace("-","");
        String version="a".repeat(64);
        try {
            assertThrows(IllegalStateException.class,()->tx.executeWithoutResult(ignored->{
                tasks.registerUpload(id,version,()->{});
                throw new IllegalStateException("injected rollback");
            }));
            assertTrue(tasks.history(id).isEmpty());
            tasks.registerUpload(id,version,()->{});
            assertTrue(tasks.pending().stream().noneMatch(r->r.get("payload").toString().contains(id)),
                    "Outbox waits for the directory publication");
            tasks.resumeUpload(id,version);
            var key=tasks.history(id).getFirst().get("taskId");
            var first=(ObjectNode)json.readTree(db.queryForObject(
                    "SELECT payload FROM processing_outbox WHERE task_id=?",String.class,key));
            assertEquals("queued",first.path("status").asString());
            var failed=first.deepCopy().put("status","failed").put("stage","failed")
                    .put("errorCode","PROCESSING_ERROR").put("retryable",true);
            try (var deliveries=Executors.newFixedThreadPool(4)) {
                for(int attempt=1;attempt<=3;attempt++){
                    failed.put("attempt",attempt);
                    var duplicates=new java.util.ArrayList<java.util.concurrent.Future<?>>();
                    for (int copy=0;copy<4;copy++)
                        duplicates.add(deliveries.submit(()->tasks.receive(failed)));
                    for (var delivery:duplicates) delivery.get();
                }
            }
            assertEquals("failed",tasks.history(id).getFirst().get("status"));
            assertEquals(3,tasks.history(id).getFirst().get("attempt"));
            assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM processing_outbox WHERE task_id=? AND route='dead'",
                    Integer.class,key));
            var job=json.createObjectNode().put("id",id).put("document_version",version);
            tasks.decorateJob(job,false,true,()->{});
            var success=first.deepCopy().put("status","succeeded").put("stage","ready").put("attempt",4);
            assertThrows(IllegalArgumentException.class,()->tasks.receive(success.put("artifactRef","../outside")));
            success.put("artifactRef",id+"/publications/"+key+"/4.json");
            tasks.receive(success);
            tasks.receive(failed);
            tasks.receive(first.put("attempt",4).put("status","running").put("stage","parse"));
            assertEquals("succeeded",tasks.history(id).getFirst().get("status"));
            assertEquals(4,tasks.history(id).getFirst().get("attempt"));
        } finally {
            db.update("DELETE FROM processing_outbox WHERE task_id IN (SELECT task_id FROM processing_task WHERE document_id=?)",id);
            db.update("DELETE FROM processing_task WHERE document_id=?",id);
        }
    }

    @Test void listReadsCommittedStatesOnceAndMatchesDetailAndPendingUploads(@TempDir Path dataDir) throws Exception {
        var data=database();
        var files=new LibraryFiles(dataDir.toString());
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V6__processing.sql")).execute(data);
        try (var connection=data.getConnection()) {
            var single=new SingleConnectionDataSource(connection,true);
            var db=new JdbcTemplate(single);
            var mapper=new ObjectMapper();
            var tasks=new TaskCoordinator(db,new TransactionTemplate(new JdbcTransactionManager(single)),mapper,files,"rabbit");
            String upload=id(), paper=id(), changed=id(), legacy=id();
            var ids=List.of(upload,paper,changed,legacy);
            var folder=Files.createDirectories(files.workspace().resolve(paper));
            var pdf=Files.writeString(folder.resolve("source.pdf"),"%PDF- public input");
            String current=LibraryFiles.documentVersion(pdf), stale="0".repeat(64);
            try {
                insertState(db,upload,"parse",current,"retrying","queued");
                insertState(db,paper,"parse","catalog:"+paper,"succeeded","ready");
                insertState(db,paper,"summary",current,"failed","failed");
                insertState(db,paper,"summary",stale,"running","summary");
                insertState(db,changed,"parse",stale,"failed","failed");
                ObjectNode ready=mapper.createObjectNode().put("status","ready").put("stage","ready")
                        .put("message","可以阅读").put("has_reader",true).put("has_markdown",true);
                var uploaded=ready.deepCopy().put("id",upload).put("document_version",current);
                var publicPaper=ready.deepCopy().put("id",paper).put("paper_id","public-id");
                var listed=List.of(uploaded,publicPaper,ready.deepCopy().put("id",changed).put("document_version",current),
                        ready.deepCopy().put("id",legacy));
                long before=selects(db);
                tasks.decorateListedJobs(listed);
                assertEquals(before+1,selects(db),"one SELECT for all visible statuses");
                assertEquals("queued",uploaded.path("status").asString());
                assertFalse(uploaded.path("has_reader").asBoolean());
                assertEquals("failed",publicPaper.path("status").asString());
                assertEquals("summary",publicPaper.path("stage").asString());
                assertTrue(publicPaper.path("has_reader").asBoolean());
                assertEquals("ready",listed.get(2).path("status").asString());
                assertEquals("ready",listed.get(3).path("status").asString());

                var detail=ready.deepCopy().put("id",paper).put("paper_id","public-id").put("_contentVersion",current);
                tasks.decorateJob(detail,false,false,()->fail("managed job must not be overwritten by observation"));
                assertEquals(publicPaper,detail);
                var pending=mapper.createObjectNode().put("id",upload).put("document_version",current)
                        .put("status","queued").put("stage","queued").put("has_reader",false);
                db.update("UPDATE processing_task SET status='failed',stage='failed' WHERE document_id=?",upload);
                tasks.decorateListedJobs(List.of(pending));
                assertEquals("failed",pending.path("status").asString());
                assertEquals("failed",pending.path("stage").asString());
            } finally {
                for (var key:ids) db.update("DELETE FROM processing_task WHERE document_id=?",key);
            }
        }
    }

    private long selects(JdbcTemplate db) {
        return Long.parseLong(db.queryForMap("SHOW SESSION STATUS LIKE 'Com_select'").get("Value").toString());
    }

    private static String id() { return UUID.randomUUID().toString().replace("-",""); }

    private void insertState(JdbcTemplate db,String job,String op,String version,String status,String stage) {
        db.update("""
            INSERT INTO processing_task(task_id,document_id,operation,document_version,pipeline_version,status,stage)
            VALUES(?,?,?,?,?,?,?)
            """,id(),job,op,version,op.equals("parse")?"parse-v1":"d".repeat(64),status,stage);
    }
}
