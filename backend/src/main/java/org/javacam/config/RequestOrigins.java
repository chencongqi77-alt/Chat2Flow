package org.javacam.config;

import java.io.IOException;
import java.net.URI;
import java.util.Arrays;
import java.util.Locale;
import java.util.Set;
import java.util.stream.Collectors;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/** Compare the browser authority to explicit external origins. Forwarding headers are never credentials. */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 10)
public class RequestOrigins extends OncePerRequestFilter {
    private final Set<String> allowed;
    private final int webPort;
    private final org.springframework.beans.factory.ObjectProvider<OperationAuditMapper> audit;

    public RequestOrigins(@Value("${CHAT2FLOW_PUBLIC_ORIGINS:}") String origins,
                          @Value("${FRONTEND_PORT:5173}") int webPort,
                          org.springframework.beans.factory.ObjectProvider<OperationAuditMapper> audit) {
        this.audit = audit;
        this.webPort = webPort;
        allowed = Arrays.stream(origins.split(",")).map(String::trim).filter(s -> !s.isEmpty())
                .map(RequestOrigins::origin).collect(Collectors.toUnmodifiableSet());
    }

    private static String origin(String value) {
        URI uri = URI.create(value);
        String scheme = uri.getScheme();
        if (!("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) || uri.getHost() == null
                || uri.getUserInfo() != null || !uri.getRawPath().isEmpty() || uri.getQuery() != null
                || uri.getFragment() != null || uri.getPort() > 65535 || uri.getPort() == 0)
            throw new IllegalArgumentException("Expected an HTTP(S) origin without a path");
        return value.toLowerCase(Locale.ROOT);
    }

    boolean permits(HttpServletRequest request) {
        String host = request.getHeader("Host");
        if (host == null) return false;
        host = host.toLowerCase(Locale.ROOT);
        String browser = request.getHeader("Origin");
        for (String scheme : new String[]{"http://","https://"}) {
            String candidate = scheme + host;
            if (allowed.contains(candidate) && (browser == null || candidate.equalsIgnoreCase(browser))) return true;
        }
        for (String loopback : new String[]{"localhost","127.0.0.1","[::1]"}) {
            if ((host.equals(loopback + ":" + webPort) || host.equals(loopback + ":" + request.getLocalPort()))
                    && (browser == null || ("http://" + host).equalsIgnoreCase(browser))) return true;
        }
        return false;
    }

    @Override protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws IOException, ServletException {
        if (req.getRequestURI().startsWith("/api/") && !permits(req)) {
            if (Set.of("POST","PUT","PATCH","DELETE").contains(req.getMethod())) {
                String route = req.getRequestURI().equals("/api/papers/read") ? "/api/papers/read" : "/api/**";
                try {
                    audit.getObject().record("anonymous", req.getMethod(), route, 403);
                } catch (RuntimeException failure) {
                    org.slf4j.LoggerFactory.getLogger(RequestOrigins.class).warn("Origin rejection audit unavailable");
                }
            }
            res.sendError(403);
            return;
        }
        chain.doFilter(req, res);
    }
}
