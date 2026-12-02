package org.javacam;

import java.net.http.HttpRequest;

final class WorkerAccess {
    static HttpRequest.Builder authorize(HttpRequest.Builder request) {
        String token=System.getenv("JAVACAM_WORKER_TOKEN");
        if (token != null && !token.isEmpty()) request.header("X-Javacam-Worker",token);
        return request;
    }
    private WorkerAccess() {}
}
