package org.javacam;

import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

@EnabledIfEnvironmentVariable(named="JAVACAM_DB_TEST",matches="1")
class ReportStorageTest {
    @Test void privateHistoryRetryAndAccountUploadSurviveNewSessions(@TempDir Path data) throws Exception {
        try (var app = new SpringApplicationBuilder(Application.class).run("--server.port=0","--debug=false",
                "--javacam.data-dir=" + data)) {
            String base = "http://127.0.0.1:" + ((WebServerApplicationContext) app).getWebServer().getPort();
            var json = app.getBean(ObjectMapper.class);
            var sql = app.getBean(JdbcTemplate.class);
            var first = new SessionReadingTest.Browser(base,json);
            var second = new SessionReadingTest.Browser(base,json);
            String username = "qa_" + UUID.randomUUID(), other = "qa_" + UUID.randomUUID();
            String password = UUID.randomUUID().toString();
            byte[] pdf = new ClassPathResource("sample.pdf").getContentAsByteArray();

            String uploadId = "";
            String publicId = UUID.randomUUID().toString().replace("-","");
            try {
                String publicReports = "/api/jobs/" + publicId + "/reports";
                assertEquals(401,first.get(publicReports).statusCode());
                assertEquals(401,first.post(publicReports,"{}","application/json",true).statusCode());
                first.registerAndLogin(username,password);
                second.registerAndLogin(other,UUID.randomUUID().toString());
                String csrf = json.readTree(first.get("/api/session").body()).path("csrf").asString();
                var upload = HttpRequest.newBuilder(URI.create(base + "/api/jobs?filename=private.pdf"))
                        .header("Content-Type","application/pdf").header("X-CSRF-TOKEN",csrf)
                        .POST(HttpRequest.BodyPublishers.ofByteArray(pdf)).build();
                var accepted = first.client().send(upload,HttpResponse.BodyHandlers.ofString());
                assertEquals(202,accepted.statusCode());
                uploadId = json.readTree(accepted.body()).path("id").asString();
                Path publicJob = Files.createDirectories(data.resolve("workspace").resolve(publicId));
                Files.write(publicJob.resolve("source.pdf"),pdf);
                Files.writeString(publicJob.resolve("job.json"),"{}");
                Files.writeString(publicJob.resolve("reader.json"),"{}");
                Files.writeString(data.resolve("workspace").resolve(uploadId).resolve("reader.json"),"{}");
                String uploadReports = "/api/jobs/" + uploadId + "/reports";
                String id = UUID.randomUUID().toString();
                String content = json.writeValueAsString(Map.of("topic","topic","intent","intent","requestId",id));
                String credentials = json.writeValueAsString(Map.of("username",username,"password",password));
                var duplicate = second.post("/api/session/register",credentials,"application/json",true);
                assertEquals(409,duplicate.statusCode());
                assertEquals("用户名已被使用",json.readTree(duplicate.body()).path("error").asString());
                assertEquals(403,first.post(publicReports,content,"application/json",false).statusCode());
                var created = first.post(publicReports,content,"application/json",true);
                assertEquals(202,created.statusCode(),created.body());
                var queued = json.readTree(created.body());
                assertEquals(id,queued.path("id").asString());
                Instant.parse(queued.path("createdAt").asString());
                assertTrue(queued.path("report").isNull());
                assertEquals(404,second.get(publicReports + "/" + id).statusCode());
                assertTrue(json.readTree(second.get(publicReports).body()).path("reports").isEmpty());
                String changed = json.writeValueAsString(Map.of("topic","other topic","intent","intent","requestId",id));
                assertEquals(409,first.post(publicReports,changed,"application/json",true).statusCode());
                var replay = first.post(publicReports,content,"application/json",true);
                assertTrue(replay.statusCode() == 200 || replay.statusCode() == 202);
                assertEquals(1,json.readTree(first.get(publicReports).body()).path("reports").size());

                // Save a completed generator response, independently of the configured model.
                sql.update("UPDATE topic_report SET result=?,status='ready',failure=NULL,lease_token=NULL " +
                        "WHERE username=? AND job_id=? AND id=?", "{\"title\":\"已保存的报告\"}",username,publicId,id);
                var saved = json.readTree(first.get(publicReports + "/" + id).body());
                assertEquals("已保存的报告",saved.path("report").path("title").asString());
                assertTrue(saved.path("report").path("markdown").asString().startsWith("# 已保存的报告\n"));
                assertTrue(saved.path("sourceCurrent").asBoolean());
                Files.writeString(publicJob.resolve("source.pdf"),"a different edition");
                var historical = json.readTree(first.get(publicReports + "/" + id).body());
                assertEquals(saved.path("report"),historical.path("report"));
                assertFalse(historical.path("sourceCurrent").asBoolean());
                assertEquals(404,second.post(uploadReports,content,"application/json",true).statusCode());
                assertEquals(202,first.post(uploadReports,content,"application/json",true).statusCode());
                assertEquals("user:" + username,app.getBean(JobMapper.class).owner(uploadId));
                assertEquals(204,first.post("/api/session/logout","","application/json",true).statusCode());
                assertEquals(401,first.get(publicReports).statusCode());
                var reopened = new SessionReadingTest.Browser(base,json);
                assertEquals(204,reopened.post("/api/session/login","username=" + username + "&password=" + password,
                        "application/x-www-form-urlencoded",true).statusCode());
                assertEquals(200,reopened.get(uploadReports + "/" + id).statusCode());
                assertEquals("已保存的报告",json.readTree(reopened.get(publicReports + "/" + id).body())
                        .path("report").path("title").asString());
            } finally {
                sql.update("DELETE FROM topic_report WHERE username IN (?,?)",username,other);
                sql.update("DELETE FROM library_job WHERE id=?",uploadId);
                sql.update("DELETE FROM library_user WHERE username IN (?,?)",username,other);
            }
        }
    }
}
