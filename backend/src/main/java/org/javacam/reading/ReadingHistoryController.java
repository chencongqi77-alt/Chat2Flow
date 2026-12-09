package org.javacam.reading;

import org.javacam.common.AccountApi;
import org.javacam.document.LibraryFiles;

import java.security.Principal;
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
import org.springframework.web.server.ResponseStatusException;

@AccountApi
class ReadingHistoryController {
    record History(List<ReadingHistoryMapper.Item> items) {}
    record Edit(String title, String description) {}

    private final ReadingHistoryMapper history;

    ReadingHistoryController(ReadingHistoryMapper history) {
        this.history = history;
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
