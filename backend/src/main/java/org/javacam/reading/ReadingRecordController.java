package org.javacam.reading;

import org.javacam.common.AccountApi;
import org.javacam.document.JobAccess;

import java.io.IOException;
import java.security.Principal;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

@AccountApi
class ReadingRecordController {
    private final ReadingRecordService service;

    ReadingRecordController(ReadingRecordService service) { this.service = service; }

    @GetMapping("/api/reading-records/{job}")
    Map<String,Object> read(Principal principal,@PathVariable String job,
                            @RequestAttribute(name=JobAccess.RETIRED_JOB, required=false) Boolean retired) throws IOException {
        return Boolean.TRUE.equals(retired) ? service.readRetired(principal.getName(),job) : service.read(principal.getName(),job);
    }
    record RecordInput(String documentVersion,int page,String note) {}
    @PostMapping("/api/reading-records/{job}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void save(Principal principal,@PathVariable String job,@RequestBody RecordInput input) throws IOException {
        service.save(principal.getName(), job,input.documentVersion,input.page,input.note);
    }
}
