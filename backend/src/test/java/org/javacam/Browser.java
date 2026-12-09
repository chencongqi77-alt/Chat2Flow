package org.javacam;

import java.net.*;
import java.net.http.*;
import java.util.Map;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

public record Browser(String base,HttpClient client,ObjectMapper json) {
    public Browser(String base,ObjectMapper json) {
        this(base,HttpClient.newBuilder().cookieHandler(new CookieManager(null,CookiePolicy.ACCEPT_ALL)).build(),json);
    }
    public HttpResponse<String> get(String path) throws Exception {
        return client.send(HttpRequest.newBuilder(URI.create(base+path)).GET().build(),HttpResponse.BodyHandlers.ofString());
    }
    public HttpResponse<String> post(String path,String content,String type,boolean csrf) throws Exception {
        return mutate("POST",path,content,type,csrf);
    }
    public HttpResponse<String> mutate(String method,String path,String content,String type,boolean csrf) throws Exception {
        var request=HttpRequest.newBuilder(URI.create(base+path)).header("Content-Type",type);
        if (csrf) request.header("X-CSRF-TOKEN", json.readTree(get("/api/session").body()).path("csrf").asString());
        return client.send(request.method(method,HttpRequest.BodyPublishers.ofString(content)).build(),
                HttpResponse.BodyHandlers.ofString());
    }
    public void registerAndLogin(String name,String password) throws Exception {
        String user=json.writeValueAsString(Map.of("username",name,"password",password));
        assertEquals(403,post("/api/session/register",user,"application/json",false).statusCode());
        assertEquals(201,post("/api/session/register",user,"application/json",true).statusCode());
        assertEquals(204,post("/api/session/login","username="+name+"&password="+password,
                              "application/x-www-form-urlencoded",true).statusCode());
        assertEquals(name,json.readTree(get("/api/session").body()).path("username").asString());
    }
}
