package org.javacam;

import java.io.IOException;
import java.nio.file.Path;
import java.security.Principal;
import java.util.ArrayList;
import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
class ReadingHistoryController {
    private static final List<String> EXAMPLE_PAPERS = List.of("2604.15951", "2311.05232", "2601.17717");
    record History(List<ReadingHistoryMapper.Item> items) {}
    record Edit(String title, String description) {}
    record Example(String paperId, String jobId, String title, String filename) {}

    private final ReadingHistoryMapper history;
    private final CatalogMapper catalog;
    private final CatalogJobIndex jobs;

    ReadingHistoryController(ReadingHistoryMapper history, CatalogMapper catalog, CatalogJobIndex jobs) {
        this.history = history;
        this.catalog = catalog;
        this.jobs = jobs;
    }

    @GetMapping("/api/reading-examples")
    List<Example> examples() throws IOException {
        var examples = new ArrayList<Example>();
        for (String id : EXAMPLE_PAPERS) {
            Path directory = jobs.ready(id);
            if (directory == null) continue;
            var paper = catalog.findPaper(id);
            if (paper != null) examples.add(new Example(id, directory.getFileName().toString(),
                    paper.title(), Path.of(paper.pdf()).getFileName().toString()));
        }
        return examples;
    }

    @GetMapping("/api/reading-history")
    ResponseEntity<History> recent(Principal principal) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(new History(history.list(principal.getName())));
    }

    @PostMapping("/api/jobs/{job}/reading-history")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void opened(Principal principal, @PathVariable String job) {
        if (!LibraryFiles.isJobId(job) || history.recordOpen(principal.getName(), job) == 0)
            throw missing();
    }

    @PatchMapping("/api/reading-history/{job}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void edit(Principal principal, @PathVariable String job, @RequestBody Edit input) {
        if (!LibraryFiles.isJobId(job)) throw missing();
        String title = input == null || input.title() == null ? null : input.title().strip();
        String description = input == null || input.description() == null ? null : input.description().strip();
        if (title == null && description == null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请填写精读名称或简介");
        if (title != null && (title.isEmpty() || title.length() > 160))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "精读名称需在 1 至 160 个字符之间");
        if (description != null && description.length() > 2000)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "精读简介最多 2000 个字符");
        if (history.edit(principal.getName(), job, title, description) == 0) throw missing();
    }

    @DeleteMapping("/api/reading-history/{job}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void hide(Principal principal, @PathVariable String job) {
        if (!LibraryFiles.isJobId(job) || history.hide(principal.getName(), job) == 0) throw missing();
    }

    private static ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "阅读任务不存在");
    }
}
