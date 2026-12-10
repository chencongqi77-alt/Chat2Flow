package org.javacam.processing;

import java.net.http.HttpRequest;
import java.net.http.HttpClient;
import java.time.Duration;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.springframework.security.core.context.SecurityContextHolder;

public final class WorkerAccess {
    private static final HttpClient client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(3)).build();

    public static HttpClient client() { return client; }

    public static String currentAccount() {
        var auth = SecurityContextHolder.getContext().getAuthentication();
        return auth != null && auth.isAuthenticated() ? auth.getName() : null;
    }

    public static HttpRequest.Builder authorize(HttpRequest.Builder request) {
        return authorize(request, currentAccount());
    }

    static String accountKey(String user) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(user.getBytes(StandardCharsets.UTF_8));
    }

    public static HttpRequest.Builder authorize(HttpRequest.Builder request, String user) {
        if (user != null) request.header("X-Chat2Flow-Account", accountKey(user));
        String token=System.getenv("JAVACAM_WORKER_TOKEN");
        if (token != null && !token.isEmpty()) request.header("X-Javacam-Worker",token);
        return request;
    }
    private WorkerAccess() {}
}
