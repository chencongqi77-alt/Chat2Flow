package org.javacam.catalog;

import org.javacam.Application;
import org.javacam.Browser;
import org.javacam.document.JobMapper;
import org.javacam.document.LibraryFiles;

import java.net.*;
import java.net.http.*;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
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
class SessionReadingTest {
    @Test void authenticatedNotesAreVersionedCsrfProtectedAndPrivate(@TempDir Path dataDirectory) throws Exception {
        String id = UUID.randomUUID().toString().replace("-", "");
        Path job = Files.createDirectories(dataDirectory.resolve("workspace").resolve(id));
        Path pdf = Files.write(job.resolve("source.pdf"), new ClassPathResource("sample.pdf").getContentAsByteArray());
        Files.writeString(job.resolve("job.json"), "{\"id\":\"" + id + "\",\"status\":\"ready\"}");
        Files.writeString(job.resolve("reader.json"), "{\"pages\":3}");

        try (var app=new SpringApplicationBuilder(Application.class).run("--server.port=0","--debug=false","--javacam.data-dir="+dataDirectory)) {
            String base="http://127.0.0.1:"+((WebServerApplicationContext)app).getWebServer().getPort();
            var json=app.getBean(ObjectMapper.class);
            var sql=app.getBean(JdbcTemplate.class);
            String prefix="qa_"+UUID.randomUUID().toString().replace("-","").substring(0,14);
            String a=prefix+"_a", b=prefix+"_b";
            var first=new Browser(base,json); var second=new Browser(base,json);
            String path="/api/reading-records/"+id;
            try {
                assertEquals("",json.readTree(first.get("/api/session").body()).path("username").asString());
                assertEquals(200,first.get("/api/status").statusCode());
                for (String closed : List.of(path, "/api/search?q=test","/api/taxonomy","/api/surveys",
                        "/api/catalog/legacy/index","/api/catalog/legacy/taxonomy","/api/references","/api/sample.pdf",
                        "/api/jobs","/api/jobs/"+id+"/pdf","/api/jobs/"+id+"/outline","/api/jobs/"+id+"/chats")) {
                    assertEquals(401,first.get(closed).statusCode(),closed);
                }
                var mutations = List.of("/api/jobs","/api/papers/read","/api/jobs/"+id+"/retry",
                        "/api/jobs/"+id+"/summary","/api/jobs/"+id+"/figures/fig-1/analysis");
                for (String closed : mutations) {
                    assertEquals(401,first.post(closed,"{}","application/json",false).statusCode(),closed);
                    assertEquals(401,first.post(closed,"{}","application/json",true).statusCode(),closed);
                }
                first.registerAndLogin(a,UUID.randomUUID().toString());
                second.registerAndLogin(b,UUID.randomUUID().toString());
                for (String closed : mutations)
                    assertEquals(403,first.post(closed,"{}","application/json",false).statusCode(),closed);
                assertEquals(409,first.post("/api/session/register",json.writeValueAsString(Map.of("username",a,
                        "password","another-password")),"application/json",true).statusCode());
                assertEquals(400,first.post("/api/session/register",json.writeValueAsString(Map.of("username",prefix,
                        "password","short")),"application/json",true).statusCode());
                for (String query : List.of("jobId=", "jobId=bad", "jobId="+id+"&jobId="+id, "jobId%5B%5D="+id))
                    for (String endpoint : List.of("/api/references","/api/references/groups"))
                        assertEquals(400,first.get(endpoint+"?"+query).statusCode());
                assertEquals(400,first.get("/api/jobs/").statusCode());
                var catalog = app.getBean(CatalogSource.class);
                for (var asset : Map.of("index",catalog.papers,"taxonomy",catalog.taxonomy).entrySet()) {
                    var response=first.get("/api/catalog/legacy/"+asset.getKey());
                    assertEquals(200,response.statusCode());
                    String cache=response.headers().firstValue("Cache-Control").orElse("");
                    assertTrue(cache.contains("private") && cache.contains("no-store"));
                    assertEquals(json.valueToTree(asset.getValue()),json.readTree(response.body()));
                }
                String retiredSurvey = json.writeValueAsString(Map.of("paper_id","2003.08271"));
                var retiredRead = first.post("/api/papers/read",retiredSurvey,"application/json",true);
                assertEquals(404,retiredRead.statusCode());
                assertEquals("馆藏中没有这篇综述",json.readTree(retiredRead.body()).path("error").asString());
                String translation="/api/jobs/"+UUID.randomUUID().toString().replace("-","")+"/translation";
                String excerpt=json.writeValueAsString(Map.of("text","Paper excerpt."));
                assertEquals(403,first.post(translation,excerpt,"application/json",false).statusCode());
                assertEquals(415,first.post(translation,excerpt,"text/plain",true).statusCode());
                assertEquals(422,first.post(translation,"{}","application/json",true).statusCode());
                assertEquals(404,first.post(translation,excerpt,"application/json",true).statusCode());
                String questions="/api/jobs/"+id+"/questions";
                assertEquals(403,first.post(questions,"{}","application/json",false).statusCode());
                assertEquals(400,first.post(questions,"{}","application/json",true).statusCode());
                var saved=json.readTree(first.get(path).body());
                assertEquals(LibraryFiles.documentVersion(pdf), saved.path("documentVersion").asString());
                String data=json.writeValueAsString(Map.of("documentVersion",saved.path("documentVersion").asString(),"page",1,"note","private reading"));
                assertEquals(403,first.post(path,data,"application/json",false).statusCode());
                assertEquals(409,first.post(path,data.replace(saved.path("documentVersion").asString(),"obsolete"),"application/json",true).statusCode());
                assertEquals(204,first.post(path,data,"application/json",true).statusCode());
                assertEquals("private reading",json.readTree(first.get(path).body()).path("note").asString());
                String notebook=path+"/notebook";
                String draft=json.writeValueAsString(Map.of("documentVersion",saved.path("documentVersion").asString(),
                        "revision",0,"title","笔记甲","links",List.of("图检索"),
                        "body",Map.of("doc",Map.of("type","doc","content",List.of(Map.of("type","paragraph"))))));
                assertEquals(403,first.post(notebook,draft,"application/json",false).statusCode());
                assertEquals(409,first.post(notebook,draft.replace(saved.path("documentVersion").asString(),"obsolete"),"application/json",true).statusCode());
                assertEquals(200,first.post(notebook,draft,"application/json",true).statusCode());
                assertEquals(409,first.post(notebook,draft,"application/json",true).statusCode());
                assertEquals(1,json.readTree(first.get(notebook).body()).path("revision").asInt());
                assertEquals(0,json.readTree(second.get(notebook).body()).path("revision").asInt());
                assertTrue(first.get("/api/reading-records/notebooks").body().contains("笔记甲"));
                assertFalse(second.get("/api/reading-records/notebooks").body().contains("笔记甲"));
                assertEquals(200,first.post(notebook,draft.replace("\"revision\":0","\"revision\":1"),"application/json",true).statusCode());
                assertEquals(2,json.readTree(first.get(notebook).body()).path("revision").asInt());
                assertEquals("",json.readTree(second.get(path).body()).path("note").asString());
                Files.createDirectory(job.resolve("originals"));
                assertEquals(404,first.get(path).statusCode(),"sealed upload with missing ownership");
                assertEquals(404,second.get("/api/references/groups?jobId="+id).statusCode());
                var cookies=(CookieManager) first.client().cookieHandler().orElseThrow();
                var old=cookies.getCookieStore().getCookies().stream().filter(c -> c.getName().equals("JSESSIONID"))
                        .findFirst().orElseThrow().getValue();
                assertEquals(403,first.post("/api/session/logout","","application/json",false).statusCode());
                assertEquals(204,first.post("/api/session/logout","","application/json",true).statusCode());
                assertEquals(401,first.get(path).statusCode());
                var expired=HttpRequest.newBuilder(URI.create(base+"/api/taxonomy")).header("Cookie","JSESSIONID="+old).build();
                assertEquals(401,HttpClient.newHttpClient().send(expired,HttpResponse.BodyHandlers.discarding()).statusCode());
                assertEquals("",json.readTree(first.get("/api/session").body()).path("username").asString());
            } finally {
                sql.update("DELETE FROM reading_record WHERE username IN (?,?)",a,b);
                sql.update("DELETE FROM library_user WHERE username IN (?,?)",a,b);
            }
        }
    }

    @Test void recentReadingIncludesOnlyTheAccountsUploadsAndOpenedCatalogJobs(@TempDir Path dataDirectory) throws Exception {
        try (var app=new SpringApplicationBuilder(Application.class).run("--server.port=0","--debug=false","--javacam.data-dir="+dataDirectory)) {
            String base="http://127.0.0.1:"+((WebServerApplicationContext)app).getWebServer().getPort();
            var json=app.getBean(ObjectMapper.class);
            var sql=app.getBean(JdbcTemplate.class);
            var mapper=app.getBean(JobMapper.class);
            String prefix="qa_"+UUID.randomUUID().toString().replace("-","").substring(0,14);
            String a=prefix+"_a", b=prefix+"_b";
            String owned=UUID.randomUUID().toString().replace("-",""), catalogJob=UUID.randomUUID().toString().replace("-","");
            String paperId="2312.10997", version="0".repeat(64);
            var first=new Browser(base,json); var second=new Browser(base,json);
            String history="/api/reading-history";
            String ownedOpen="/api/jobs/"+owned+"/reading-history";
            String catalogOpen="/api/jobs/"+catalogJob+"/reading-history";
            String ownedCard=history+"/"+owned, catalogCard=history+"/"+catalogJob;
            String title="私人的阅读标题", description="我的主题阅读笔记";
            String updated=json.writeValueAsString(Map.of("title",title,"description",description));
            byte[] original=new ClassPathResource("sample.pdf").getContentAsByteArray();
            Path pdf=Files.write(Files.createDirectories(dataDirectory.resolve("workspace").resolve(owned))
                    .resolve("source.pdf"),original);
            try {
                assertEquals(401,first.get(history).statusCode());
                assertEquals(401,first.post(catalogOpen,"","application/json",true).statusCode());
                assertEquals(401,first.mutate("PATCH",ownedCard,updated,"application/json",true).statusCode());
                first.registerAndLogin(a,UUID.randomUUID().toString());
                second.registerAndLogin(b,UUID.randomUUID().toString());
                mapper.createUpload(owned,"user:"+a,"Private survey.pdf",version);
                mapper.dispatched(owned);
                mapper.observe(catalogJob,"rag.pdf",paperId,"ready","ready");
                var firstInitial=json.readTree(first.get(history).body()).path("items");
                assertEquals(1,firstInitial.size());
                assertEquals(owned,firstInitial.get(0).path("jobId").asString());
                assertEquals("Private survey.pdf",firstInitial.get(0).path("title").asString());
                assertEquals(0,json.readTree(second.get(history).body()).path("items").size());
                assertEquals(404,second.post(ownedOpen,"","application/json",true).statusCode());
                assertEquals(404,second.mutate("DELETE",ownedCard,"","application/json",true).statusCode());
                assertEquals(404,second.mutate("PATCH",catalogCard,updated,"application/json",true).statusCode());
                assertEquals(403,first.post(catalogOpen,"","application/json",false).statusCode());
                assertEquals(204,first.post(catalogOpen,"","application/json",true).statusCode());
                assertEquals(204,first.post(catalogOpen,"","application/json",true).statusCode());
                assertEquals(0,json.readTree(second.get(history).body()).path("items").size());
                var reply=first.get(history);
                assertTrue(reply.headers().firstValue("Cache-Control").orElse("").contains("no-store"));
                var firstOpened=json.readTree(reply.body()).path("items");
                assertEquals(2,firstOpened.size());
                var recent=firstOpened.get(0);
                assertEquals(catalogJob,recent.path("jobId").asString());
                assertEquals(paperId,recent.path("paperId").asString());
                assertEquals("ready",recent.path("status").asString());
                assertTrue(recent.path("title").asString().contains("Retrieval-Augmented Generation"));
                assertDoesNotThrow(() -> java.time.Instant.parse(recent.path("openedAt").asString()));
                sql.update("INSERT INTO reading_history(username,job_id) VALUES(?,?)",b,catalogJob);
                var secondOpened=json.readTree(second.get(history).body()).path("items");
                assertEquals(1,secondOpened.size());
                assertEquals(catalogJob,secondOpened.get(0).path("jobId").asString());
                assertEquals(403,first.mutate("PATCH",catalogCard,updated,"application/json",false).statusCode());
                assertEquals(204,first.mutate("PATCH",catalogCard,updated,"application/json",true).statusCode());
                assertEquals(204,first.mutate("PATCH",catalogCard,updated,"application/json",true).statusCode());
                var edited=json.readTree(first.get(history).body()).path("items").get(0);
                assertEquals(title,edited.path("title").asString());
                assertEquals(description,edited.path("description").asString());
                assertEquals(recent.path("openedAt"),edited.path("openedAt"));
                assertEquals(204,first.mutate("PATCH",catalogCard,"{\"description\":\"\"}","application/json",true).statusCode());
                var cleared=json.readTree(first.get(history).body()).path("items").get(0);
                assertEquals(title,cleared.path("title").asString());
                assertEquals("",cleared.path("description").asString());
                assertEquals(204,first.mutate("DELETE",catalogCard,"","application/json",true).statusCode());
                assertEquals(204,first.mutate("DELETE",ownedCard,"","application/json",true).statusCode());
                assertEquals(0,json.readTree(first.get(history).body()).path("items").size());
                var unaffected=json.readTree(second.get(history).body()).path("items").get(0);
                assertEquals(recent.path("title"),unaffected.path("title"));
                assertEquals("user:"+a,mapper.owner(owned));
                assertArrayEquals(original,Files.readAllBytes(pdf));
                assertEquals(204,first.post(catalogOpen,"","application/json",true).statusCode());
                var reopened=json.readTree(first.get(history).body()).path("items").get(0);
                assertEquals(title,reopened.path("title").asString());
                assertEquals(catalogJob,reopened.path("jobId").asString());
                assertEquals(204,first.post(ownedOpen,"","application/json",true).statusCode());
                assertEquals(2,json.readTree(first.get(history).body()).path("items").size());
            } finally {
                sql.update("DELETE FROM library_user WHERE username IN (?,?)",a,b);
                sql.update("DELETE FROM library_job WHERE id IN (?,?)",owned,catalogJob);
            }
        }
    }
}
