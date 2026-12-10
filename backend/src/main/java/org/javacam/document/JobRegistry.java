package org.javacam.document;

import java.util.Map;
import java.util.List;
import java.util.Set;
import java.io.IOException;
import java.nio.file.Files;
import tools.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

@Service
public class JobRegistry {
    private final JobMapper jobs;
    @org.springframework.beans.factory.annotation.Value("${USER_PENDING_UPLOADS:8}")
    private int pendingLimit;
    @org.springframework.beans.factory.annotation.Value("${CHAT2FLOW_ADMISSION:false}")
    private boolean limitUploads;

    private final LibraryFiles files;
    private final ObjectMapper json;

    JobRegistry(JobMapper jobs, LibraryFiles files, ObjectMapper json) {
        this.jobs = jobs;
        this.files = files;
        this.json = json;
    }

    public record Pending(String id, String version) {}

    public void registerUpload(String id, String owner, String name, String version) {
        if (limitUploads && owner != null && owner.startsWith("user:")) {
            // ManagedUpload registers the owner and outbox command in one transaction.
            jobs.lockUploadOwner(owner.substring(5));
            if (jobs.pendingForOwner(owner) >= pendingLimit)
                throw new org.springframework.web.server.ResponseStatusException(
                        org.springframework.http.HttpStatus.TOO_MANY_REQUESTS, "请等待当前上传解析完成");
        }
        jobs.createUpload(id, owner, name, version);
    }

    public List<Pending> awaitingDispatch() { return jobs.pending(); }

    public void deferUpload(String id) { jobs.deferUpload(id); }

    public void accepted(String id) { jobs.dispatched(id); }

    /** Local transport publishes progress through atomic job.json replacements. */
    public void refreshLocalProgress(boolean legacyOnly) throws IOException {
        for (String id : legacyOnly ? jobs.legacyProcessing() : jobs.processing()) {
            var manifest = files.workspace().resolve(id).resolve("job.json");
            if (!Files.isRegularFile(manifest)) continue;
            var state = json.readTree(manifest.toFile());
            String status = field(state, "status");
            if (id.equals(field(state, "id")) && Set.of("queued", "running", "failed", "ready").contains(status))
                jobs.syncProgress(id, status, field(state, "stage"));
        }
    }

    public Map<String,Object> pendingUpload(String id) {
        var pending = jobs.pendingUpload(id);
        if (pending == null) return null;
        return Map.of("id", id, "filename", pending.get("filename"),
                "document_version", pending.get("document_version"), "title", pending.get("filename"),
                "status", "queued", "stage", "queued", "message", "文件已保存，等待处理服务接收",
                "has_pdf", true, "has_reader", false, "has_markdown", false);
    }

    public void observe(String id, JsonNode manifest) {
        jobs.observe(id, field(manifest, "filename"), field(manifest, "paper_id"),
                field(manifest, "status"), field(manifest, "stage"));
    }

    private String field(JsonNode manifest, String field) { return manifest.path(field).asString("").trim(); }
}
