package org.javacam.reading;

import java.security.Principal;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import org.javacam.common.AccountApi;
import org.javacam.document.JobAccess;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@AccountApi
class NotebookController {
    private final NotebookService service;

    NotebookController(NotebookService service) { this.service = service; }

    @GetMapping("/api/reading-records/notebooks")
    List<Map<String,Object>> index(Principal principal) {
        return service.index(principal.getName());
    }

    @GetMapping("/api/reading-records/{job}/notebook")
    NotebookService.Snapshot read(Principal principal,@PathVariable String job,
                  @RequestAttribute(name=JobAccess.RETIRED_JOB, required=false) Boolean retired) throws IOException {
        if (Boolean.TRUE.equals(retired)) throw new ResponseStatusException(HttpStatus.GONE, JobAccess.RETIRED_MESSAGE);
        return service.read(principal.getName(), job);
    }

    @PostMapping("/api/reading-records/{job}/notebook")
    Map<String,Long> save(Principal principal,@PathVariable String job,@RequestBody NotebookService.Save data) throws IOException {
        return Map.of("revision", service.save(principal.getName(), job, data));
    }
}
