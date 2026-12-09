package org.javacam.config;

import java.util.List;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpHeaders;

public final class LocalRequest {
    private LocalRequest() {}

    public static boolean localAccess(HttpServletRequest request, int frontendPort) {
        String host = request.getHeader(HttpHeaders.HOST);
        String origin = request.getHeader(HttpHeaders.ORIGIN);
        if (origin != null && !origin.equals("http://" + host)) return false;
        int serverPort = request.getLocalPort();
        for (String address : List.of("localhost", "127.0.0.1", "[::1]")) {
            if ((address + ":" + serverPort).equals(host) || (address + ":" + frontendPort).equals(host)) return true;
        }
        return false;
    }
}
