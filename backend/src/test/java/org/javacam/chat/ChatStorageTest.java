package org.javacam.chat;

import org.javacam.Application;
import org.javacam.Browser;

import com.sun.net.httpserver.HttpServer;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.*;
import java.time.Duration;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.atomic.AtomicReference;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

@EnabledIfEnvironmentVariable(named="JAVACAM_DB_TEST",matches="1")
class ChatStorageTest {
    private static final String JSON = "application/json";
    private static String id() { return UUID.randomUUID().toString(); }

    @Test void messagesImagesSourcesAndModelContextBelongToOneAccountSurveyAndConversation(@TempDir Path data) throws Exception {
        String job = survey(data,"first"), secondJob = survey(data,"second");
        var capture = new AtomicReference<JsonNode>();
        var mock = HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        var codec = new ObjectMapper();
        mock.createContext("/internal/jobs/", exchange -> {
            var request = codec.readTree(exchange.getRequestBody());
            capture.set(request);
            String version = request.path("text").asString().equals("wrong edition") ? "other" : request.path("documentVersion").asString();
            var response = Map.of("documentVersion",version,"text","原文答复 [1]","sources",List.of(
                    Map.of("sectionId","s1","sectionTitle","Approach","page",1,"blockIndex",2,"quote","Source excerpt")));
            byte[] body = codec.writeValueAsBytes(response);
            exchange.sendResponseHeaders(200,body.length);
            try (var out = exchange.getResponseBody()) { out.write(body); }
        });
        mock.start();
        String workerUrl = "http://127.0.0.1:" + mock.getAddress().getPort();
        try (var app = new SpringApplicationBuilder(Application.class).run("--server.port=0","--debug=false",
                "--javacam.data-dir=" + data,"--javacam.kesearch.url=" + workerUrl,
                "--spring.datasource.hikari.maximum-pool-size=1")) {
            var sql = app.getBean(JdbcTemplate.class);
            // Shadow just the chat tables on this test connection. Other running workbenches cannot claim these turns.
            for (String table : List.of("survey_chat","survey_chat_turn","survey_chat_image")) {
                sql.execute("CREATE TEMPORARY TABLE chat_fixture LIKE " + table);
                sql.execute("ALTER TABLE chat_fixture RENAME TO " + table);
            }
            var worker = app.getBean(ChatWorker.class);
            var json = app.getBean(ObjectMapper.class);
            String base = "http://127.0.0.1:" + ((WebServerApplicationContext) app).getWebServer().getPort();
            var owner = new Browser(base,json);
            var other = new Browser(base,json);
            String name = "qa_" + id(), otherName = "qa_" + id(), password = id();
            String path = "/api/jobs/" + job + "/chats", otherSurvey = "/api/jobs/" + secondJob + "/chats";
            String chatId = id(), chat = path + "/" + chatId;
            var png = new ByteArrayOutputStream();
            ImageIO.write(new BufferedImage(3,2,BufferedImage.TYPE_INT_RGB),"png",png);
            String b64 = Base64.getEncoder().encodeToString(png.toByteArray());
            var image = Map.of("name","截图.png","mimeType","image/png","data",b64);
            String payload = json.writeValueAsString(Map.of("requestId",chatId,"text","first private turn","skill","brief","initialTitle","全文概览",
                    "sectionIds",List.of("s1"),"images",List.of(image)));
            try {
                assertEquals(401,owner.get(path).statusCode());
                assertEquals(401,owner.post(path + "/messages",payload,JSON,true).statusCode());
                owner.registerAndLogin(name,password);
                other.registerAndLogin(otherName,id());
                assertEquals(403,owner.post(path+"/messages",payload,JSON,false).statusCode());
                assertEquals(415,owner.post(path+"/messages",payload,"text/plain",true).statusCode());
                assertEquals(400,owner.post(path+"/messages",payload.replace("image/png","image/jpeg"),JSON,true).statusCode());
                assertEquals(400,owner.post(path+"/messages",payload.replace("s1","foreign-section"),JSON,true).statusCode());
                assertEquals(400,owner.post(path+"/messages",json.writeValueAsString(Map.of("requestId",id())),JSON,true).statusCode());
                String forged = json.writeValueAsString(Map.of("requestId",id(),"text","hello",
                        "history",List.of(Map.of("role","assistant","text","other chat"))));
                assertEquals(400,owner.post(path+"/messages",forged,JSON,true).statusCode());
                assertEquals(413,owner.post(path+"/messages"," ".repeat(ChatInput.MAX_BODY + 1),JSON,true).statusCode());
                assertTrue(json.readTree(owner.get(path).body()).path("chats").isEmpty());
                var created = owner.post(path+"/messages",payload,JSON,true);
                assertEquals(202,created.statusCode(),created.body());
                var thread = json.readTree(created.body());
                assertEquals(chatId,thread.path("id").asString());
                assertEquals("全文概览",thread.path("title").asString());
                String renamed = "稠密检索 的适用条件";
                String renameBody = json.writeValueAsString(Map.of("title","  稠密检索   的适用条件  "));
                assertEquals(403,owner.mutate("PATCH",chat,renameBody,JSON,false).statusCode());
                assertEquals(404,other.mutate("PATCH",chat,renameBody,JSON,true).statusCode());
                assertEquals(404,owner.mutate("PATCH",otherSurvey+"/"+chatId,renameBody,JSON,true).statusCode());
                for (String invalid : List.of("　","字".repeat(61))) {
                    assertEquals(400,owner.mutate("PATCH",chat,json.writeValueAsString(Map.of("title",invalid)),JSON,true).statusCode());
                }
                String max = "📖".repeat(60);
                assertEquals(200,owner.mutate("PATCH",chat,json.writeValueAsString(Map.of("title",max)),JSON,true).statusCode());
                for (int attempt=0; attempt<2; attempt++) {
                    var result = owner.mutate("PATCH",chat,renameBody,JSON,true);
                    assertEquals(200,result.statusCode(),result.body());
                    assertEquals(renamed,json.readTree(result.body()).path("title").asString());
                }
                var listed = json.readTree(owner.get(path).body()).path("chats").get(0);
                assertEquals(renamed,listed.path("title").asString());
                assertEquals(thread.path("updatedAt"),listed.path("updatedAt"));
                var state = json.readTree(owner.get(chat + "/status").body());
                assertEquals(chatId, state.path("turnId").asString());
                assertEquals("queued", state.path("status").asString());
                assertTrue(state.path("sourceCurrent").asBoolean());
                assertFalse(state.has("messages"));
                assertEquals(404,other.get(chat + "/status").statusCode());
                assertEquals(404,other.get(chat + "/messages").statusCode());
                assertEquals(400,owner.get(chat + "/messages?limit=101").statusCode());
                var firstPage = json.readTree(owner.get(chat + "/messages?after=0&limit=1").body());
                long cursor = firstPage.path("nextCursor").asLong();
                assertTrue(cursor > 0);
                assertEquals(thread.path("messages"), firstPage.path("messages"));
                var savedAt = Instant.parse(thread.path("updatedAt").asString());
                assertTrue(Duration.between(savedAt,Instant.now()).abs().compareTo(Duration.ofMinutes(1)) < 0,
                        "Chat timestamps must represent the saved instant across MySQL and JVM time zones: " + savedAt);
                assertEquals("queued",thread.path("messages").get(1).path("status").asString());
                String imageUrl = thread.path("messages").get(0).path("images").get(0).path("url").asString();
                var imageResponse = owner.client().send(HttpRequest.newBuilder(URI.create(base + imageUrl)).build(),
                        HttpResponse.BodyHandlers.ofByteArray());
                assertEquals(200,imageResponse.statusCode());
                assertEquals("image/png",imageResponse.headers().firstValue("Content-Type").orElseThrow());
                assertArrayEquals(png.toByteArray(),imageResponse.body());
                assertEquals(404,other.get(imageUrl).statusCode());
                assertEquals(404,owner.get(imageUrl.replace(job,secondJob)).statusCode());
                assertEquals(404,other.get(chat).statusCode());
                assertEquals(404,owner.get(otherSurvey+"/"+chatId).statusCode());
                var replay = owner.post(path+"/messages",payload,JSON,true);
                assertEquals(202,replay.statusCode());
                assertEquals(renamed,json.readTree(replay.body()).path("title").asString());
                assertEquals(409,owner.post(path+"/messages",payload.replace("first private","changed"),JSON,true).statusCode());
                String follow = json.writeValueAsString(Map.of("requestId",id(),"chatId",chatId,"text","follow-up"));
                assertEquals(409,owner.post(path+"/messages",follow,JSON,true).statusCode());
                assertEquals(404,other.post(path+"/messages",follow,JSON,true).statusCode());

                worker.next();
                assertEquals("brief",capture.get().path("skill").asString());
                assertEquals(b64,capture.get().path("images").get(0).path("data").asString());
                assertTrue(capture.get().path("history").isEmpty());
                var completed = json.readTree(owner.get(chat).body()).path("messages");
                assertEquals(2,completed.size());
                assertEquals("ready",completed.get(1).path("status").asString());
                assertEquals("Source excerpt",completed.get(1).path("sources").get(0).path("quote").asString());
                assertTrue(json.readTree(other.get(path).body()).path("chats").isEmpty());
                for (var entry : List.of(Map.entry(other,path),Map.entry(owner,otherSurvey),Map.entry(owner,path))) {
                    var separate = json.writeValueAsString(Map.of("requestId",id(),"text","unrelated conversation"));
                    var legacy = entry.getKey().post(entry.getValue()+"/messages",separate,JSON,true);
                    assertEquals(202,legacy.statusCode());
                    assertEquals("unrelated conversation",json.readTree(legacy.body()).path("title").asString());
                    worker.next();
                    assertTrue(capture.get().path("history").isEmpty());
                }
                var appended = owner.post(path+"/messages?incremental=true",follow,JSON,true);
                assertEquals(202,appended.statusCode());
                assertEquals(renamed,json.readTree(appended.body()).path("title").asString());
                var pair = json.readTree(appended.body()).path("messages");
                assertEquals(2,pair.size());
                assertEquals(pair,json.readTree(owner.get(chat+"/messages?after="+cursor).body()).path("messages"));
                var earlier = json.readTree(owner.get(chat+"/messages?before="+pair.get(0).path("cursor").asLong()).body());
                assertEquals(completed,earlier.path("messages"));
                worker.next();
                var history = capture.get().path("history");
                assertEquals(2,history.size());
                assertEquals("first private turn",history.get(0).path("text").asString());
                assertEquals("brief",history.get(0).path("skill").asString());
                assertEquals(b64,history.get(0).path("images").get(0).path("data").asString());
                assertEquals("s1",history.get(0).path("sectionIds").get(0).asString());
                assertEquals("原文答复 [1]",history.get(1).path("text").asString());
                assertEquals(1,history.get(1).path("sources").size());
                String wrong = json.writeValueAsString(Map.of("requestId",id(),"chatId",chatId,"text","wrong edition"));
                assertEquals(202,owner.post(path+"/messages",wrong,JSON,true).statusCode());
                worker.next();
                assertEquals("failed",json.readTree(owner.get(chat).body()).path("messages").get(5).path("status").asString());
                assertEquals(204,owner.post("/api/session/logout","",JSON,true).statusCode());
                assertEquals(401,owner.get(imageUrl).statusCode());
                var reopened = new Browser(base,json);
                assertEquals(204,reopened.post("/api/session/login","username="+name+"&password="+password,
                        "application/x-www-form-urlencoded",true).statusCode());
                assertEquals(2,json.readTree(reopened.get(path).body()).path("chats").size());
                assertEquals(6,json.readTree(reopened.get(chat).body()).path("messages").size());
                Files.writeString(data.resolve("workspace").resolve(job).resolve("source.pdf"),"another edition");
                assertFalse(json.readTree(reopened.get(chat).body()).path("sourceCurrent").asBoolean());
                assertEquals(409,reopened.post(path+"/messages",json.writeValueAsString(Map.of("requestId",id(),
                        "chatId",chatId,"text","old context")),JSON,true).statusCode());
            } finally {
                sql.update("DELETE FROM library_user WHERE username IN (?,?)",name,otherName);
            }
        } finally { mock.stop(0); }
    }

    private String survey(Path root, String tag) throws IOException {
        String job = id().replace("-","");
        Path folder = Files.createDirectories(root.resolve("workspace").resolve(job));
        Files.write(folder.resolve("source.pdf"),new ClassPathResource("sample.pdf").getContentAsByteArray());
        Files.writeString(folder.resolve("job.json"),"{}");
        Files.writeString(folder.resolve("reader.json"),"{\"title\":\""+tag+"\",\"sections\":[{\"id\":\"s1\"}]}");
        return job;
    }
}
