package org.javacam.processing;

import java.net.http.HttpRequest;
import java.net.http.HttpClient;
import java.time.Duration;

public final class WorkerAccess {
    private static final HttpClient client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(3)).build();

    public static HttpClient client() { return client; }

    public static HttpRequest.Builder authorize(HttpRequest.Builder request) {
        String token=System.getenv("JAVACAM_WORKER_TOKEN");
        if (token != null && !token.isEmpty()) request.header("X-Javacam-Worker",token);
        return request;
    }
    private WorkerAccess() {}
}
