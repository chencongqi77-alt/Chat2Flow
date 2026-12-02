package org.javacam;

import java.io.IOException;
import java.security.Principal;
import java.util.Map;
import java.util.UUID;
import jakarta.servlet.http.HttpSession;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/jobs/{job}/reports")
class ReportController {
    private final ReportService service;

    ReportController(ReportService service) { this.service = service; }

    @GetMapping
    ResponseEntity<?> list(Principal user, @PathVariable String job) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(Map.of("reports", service.list(user.getName(), job)));
    }

    @GetMapping("/{id}")
    ResponseEntity<?> read(Principal user, @PathVariable String job, @PathVariable UUID id) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(service.read(user.getName(), job, id));
    }

    @PostMapping
    ResponseEntity<?> create(Principal user, HttpSession session, @PathVariable String job,
                             @RequestBody ReportService.Input input) throws IOException {
        var saved = service.create(user.getName(), job, (String) session.getAttribute("uploadOwner"), input);
        boolean pending = saved.status().equals("queued") || saved.status().equals("running");
        return ResponseEntity.status(pending ? 202 : 200).cacheControl(CacheControl.noStore()).body(saved);
    }

}
