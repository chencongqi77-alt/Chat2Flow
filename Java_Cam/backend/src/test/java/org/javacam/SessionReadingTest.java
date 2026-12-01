package org.javacam;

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
    record Browser(String base,HttpClient client,ObjectMapper json) {
        Browser(String base,ObjectMapper json) {
            this(base,HttpClient.newBuilder().cookieHandler(new CookieManager(null,CookiePolicy.ACCEPT_ALL)).build(),json);
        }
        HttpResponse<String> get(String path) throws Exception {
            return client.send(HttpRequest.newBuilder(URI.create(base+path)).GET().build(),HttpResponse.BodyHandlers.ofString());
        }
        HttpResponse<String> post(String path,String content,String type,boolean csrf) throws Exception {
            var request=HttpRequest.newBuilder(URI.create(base+path)).header("Content-Type",type);
            if (csrf) request.header("X-CSRF-TOKEN", json.readTree(get("/api/session").body()).path("csrf").asString());
            return client.send(request.POST(HttpRequest.BodyPublishers.ofString(content)).build(),HttpResponse.BodyHandlers.ofString());
        }
        void registerAndLogin(String name,String password) throws Exception {
            String user=json.writeValueAsString(Map.of("username",name,"password",password));
            assertEquals(403,post("/api/session/register",user,"application/json",false).statusCode());
            assertEquals(201,post("/api/session/register",user,"application/json",true).statusCode());
            assertEquals(204,post("/api/session/login","username="+name+"&password="+password,
                                  "application/x-www-form-urlencoded",true).statusCode());
            assertEquals(name,json.readTree(get("/api/session").body()).path("username").asString());
        }
    }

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
                assertEquals(401,first.get(path).statusCode());
                assertEquals(401,first.post("/api/jobs/"+id+"/figures/fig-1/analysis","","application/json",true).statusCode());
                String translation="/api/jobs/"+UUID.randomUUID().toString().replace("-","")+"/translation";
                String excerpt=json.writeValueAsString(Map.of("text","Paper excerpt."));
                assertEquals(403,first.post(translation,excerpt,"application/json",false).statusCode());
                assertEquals(415,first.post(translation,excerpt,"text/plain",true).statusCode());
                assertEquals(422,first.post(translation,"{}","application/json",true).statusCode());
                assertEquals(404,first.post(translation,excerpt,"application/json",true).statusCode());
                String questions="/api/jobs/"+id+"/questions";
                assertEquals(403,first.post(questions,"{}","application/json",false).statusCode());
                assertEquals(400,first.post(questions,"{}","application/json",true).statusCode());
                first.registerAndLogin(a,UUID.randomUUID().toString());
                second.registerAndLogin(b,UUID.randomUUID().toString());
                var saved=json.readTree(first.get(path).body());
                assertEquals(LibraryFiles.documentVersion(pdf), saved.path("documentVersion").asString());
                String data=json.writeValueAsString(Map.of("documentVersion",saved.path("documentVersion").asString(),"page",1,"note","private reading"));
                assertEquals(403,first.post(path,data,"application/json",false).statusCode());
                assertEquals(409,first.post(path,data.replace(saved.path("documentVersion").asString(),"obsolete"),"application/json",true).statusCode());
                assertEquals(204,first.post(path,data,"application/json",true).statusCode());
                assertEquals("private reading",json.readTree(first.get(path).body()).path("note").asString());
                assertEquals("",json.readTree(second.get(path).body()).path("note").asString());
                assertEquals(204,first.post("/api/session/logout","","application/json",true).statusCode());
                assertEquals(401,first.get(path).statusCode());
            } finally {
                sql.update("DELETE FROM reading_record WHERE username IN (?,?)",a,b);
                sql.update("DELETE FROM library_user WHERE username IN (?,?)",a,b);
            }
        }
    }
}
