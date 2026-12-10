package org.javacam.reading;

import java.io.IOException;
import org.javacam.document.JobAccess;
import java.util.Map;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/references")
class ReferenceController {
    private final ReferenceService service;
    ReferenceController(ReferenceService service) { this.service = service; }

    @GetMapping("/cited-by")
    Map<String,Object> citedBy(@RequestParam String surveyId, @RequestParam(defaultValue="") String after) {
        return service.citing(surveyId,after);
    }

    @GetMapping("/groups")
    Map<String,Object> groups(@RequestAttribute(name=JobAccess.REFERENCE_JOB, required=false) String jobId,
                              @RequestParam(required=false) String surveyId,
                              @RequestParam(defaultValue="false") boolean publisherOnly) throws IOException {
        return service.overview(service.ensure(jobId,surveyId,publisherOnly));
    }
    @GetMapping
    Map<String,Object> references(@RequestAttribute(name=JobAccess.REFERENCE_JOB, required=false) String jobId,
                                  @RequestParam(required=false) String surveyId,
                                  @RequestParam(required=false) String group, @RequestParam(defaultValue="") String q,
                                  @RequestParam(defaultValue="0") int after, @RequestParam(defaultValue="12") int limit,
                                  @RequestParam(defaultValue="false") boolean publisherOnly,
                                  @RequestParam(required=false) String version)
            throws IOException {
        return service.page(service.ensure(jobId,surveyId,publisherOnly),group,q,after,limit,version);
    }
}
