package org.javacam.processing;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Set;
import org.javacam.document.LibraryFiles;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** Project committed document tasks onto the existing job JSON for both list and detail reads. */
final class JobTaskStatuses {
    private record State(String operation, String version, String status, String stage) {}
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final LibraryFiles files;

    JobTaskStatuses(JdbcTemplate db, ObjectMapper json, LibraryFiles files) {
        this.db = db;
        this.json = json;
        this.files = files;
    }

    boolean apply(List<ObjectNode> jobs) {
        if (jobs.isEmpty()) return false;
        var ids = jobs.stream().map(job -> job.path("id").asString("")).distinct().toList();
        var states = new HashMap<String,List<State>>();
        db.query("""
            SELECT t.document_id,t.operation,t.document_version,t.status,t.stage
            FROM JSON_TABLE(?, '$[*]' COLUMNS(id CHAR(32) PATH '$')) visible
            JOIN processing_task t ON t.document_id=visible.id
            WHERE t.operation IN ('parse','summary')
            ORDER BY t.created_at DESC,t.task_id DESC
            """, row -> {
                var state = new State(row.getString(2),row.getString(3),row.getString(4),row.getString(5));
                states.computeIfAbsent(row.getString(1), ignored -> new ArrayList<>()).add(state);
            },json.writeValueAsString(ids));
        boolean matched = false;
        for (var job : jobs) {
            String id = job.path("id").asString("");
            var content = job.remove("_contentVersion");
            var candidates = states.getOrDefault(id,List.of());
            // Public catalogue summaries bind to the downloaded content hash. Only documents which
            // actually have summary tasks need a local fingerprint when the list supplies no digest.
            String summaryVersion = "";
            if (job.path("has_reader").asBoolean(false) && candidates.stream().anyMatch(s -> s.operation.equals("summary")))
                summaryVersion = content==null ? contentVersion(id) : content.asString("");
            String parseVersion = parseVersion(job);
            State parse = null, summary = null;
            for (var candidate : candidates) {
                if (parse==null && candidate.operation.equals("parse") && candidate.version.equals(parseVersion))
                    parse = candidate;
                if (summary==null && candidate.operation.equals("summary") && candidate.version.equals(summaryVersion))
                    summary = candidate;
            }
            // An unverified parse takes precedence even if an earlier summary exists for the PDF.
            State current = parse!=null && !parse.status.equals("succeeded") ? parse : summary!=null ? summary : parse;
            if (current!=null) {
                project(job,current);
                matched = true;
            }
        }
        return matched;
    }

    static String parseVersion(ObjectNode job) {
        String version = job.path("document_version").asString("");
        if (version.isEmpty() && !job.path("paper_id").asString("").isBlank())
            return "catalog:" + job.path("id").asString("");
        return version;
    }

    private String contentVersion(String id) {
        if (!LibraryFiles.isJobId(id)) return "";
        var folder = files.workspace().resolve(id);
        var pdf = folder.resolve("source.pdf");
        if (Files.isSymbolicLink(folder) || !Files.isRegularFile(pdf,LinkOption.NOFOLLOW_LINKS)) return "";
        try { return LibraryFiles.documentVersion(pdf); }
        catch (IOException changed) { return ""; }
    }

    private static void project(ObjectNode job, State state) {
        boolean parse = state.operation.equals("parse");
        String status = switch (state.status) {
            case "retrying" -> "queued";
            case "succeeded" -> "ready";
            default -> state.status;
        };
        String old = job.path("status").asString("");
        String stage = job.path("stage").asString("");
        String message = switch (state.status) {
            case "retrying" -> "任务已安排重试";
            case "failed" -> parse ? "文档处理失败，可重试。" : "文档可阅读，摘要未完成，可重试。";
            case "succeeded" -> "可以阅读";
            case "running" -> parse ? "正在解析文档" : "正在生成中文总结";
            default -> parse ? "已加入解析队列" : "已加入中文总结队列";
        };
        if (!old.equals(status) || state.status.equals("retrying") || state.status.equals("failed"))
            job.put("message",message);
        job.put("status",status);
        if (!parse && !status.equals("ready")) job.put("stage","summary");
        else if (!(parse && old.equals("running") && status.equals("running") &&
                Set.of("download","mineru","structure","summary").contains(stage)))
            job.put("stage",state.stage);
        if (parse && !status.equals("ready")) job.put("has_reader",false).put("has_markdown",false);
    }
}
