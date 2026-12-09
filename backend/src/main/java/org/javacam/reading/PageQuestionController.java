package org.javacam.reading;

import java.io.IOException;
import java.util.Map;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
class PageQuestionController {
    record Question(String question) {}
    private final PageIndexService service;
    PageQuestionController(PageIndexService service) { this.service = service; }

    @PostMapping("/api/jobs/{job}/questions")
    ResponseEntity<?> ask(@PathVariable String job,@RequestBody Question body) throws IOException {
        try {
            return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(service.ask(job,body.question()));
        } catch (ResponseStatusException e) {
            return ResponseEntity.status(e.getStatusCode()).cacheControl(CacheControl.noStore()).body(Map.of("error",e.getReason()));
        }
    }
}
