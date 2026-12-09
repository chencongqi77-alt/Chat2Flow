package org.javacam.reading;

import org.javacam.config.LocalRequest;

import java.util.Map;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
class FigureController {
    private final FigureService figures;
    private final int frontendPort;

    FigureController(FigureService figures, @Value("${FRONTEND_PORT:5173}") int frontendPort) {
        this.figures = figures;
        this.frontendPort = frontendPort;
    }

    @RequestMapping(path="/api/jobs/{doc}/figures/{figure}/analysis", method={RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<?> analysis(@PathVariable String doc, @PathVariable String figure, HttpServletRequest request) {
        if (!LocalRequest.localAccess(request, frontendPort))
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("error", "请从本地阅读台访问"));
        try {
            var result = figures.state(doc, figure, request.getMethod().equals("POST"));
            return ResponseEntity.status(result.status().equals("queued") || result.status().equals("running") ? 202 : 200)
                    .cacheControl(org.springframework.http.CacheControl.noStore()).body(result);
        } catch (ResponseStatusException e) {
            return ResponseEntity.status(e.getStatusCode()).body(Map.of("error", e.getReason()));
        }
    }
}
