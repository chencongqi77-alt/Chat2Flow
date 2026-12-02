package org.javacam;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

@Service
class ReportService {
    record Input(String topic, String intent, UUID requestId) {}
    record Detail(String id, String topic, String intent, String status, Instant createdAt, String error,
                  JsonNode report, boolean sourceCurrent) {}

    private final ReportMapper reports;
    private final JobAccess access;
    private final LibraryFiles files;
    private final ObjectMapper json;
    private final String worker;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

    ReportService(ReportMapper reports, JobAccess access, LibraryFiles files, ObjectMapper json,
                  @Value("${javacam.kesearch.url}") String worker) {
        this.reports = reports;
        this.access = access;
        this.files = files;
        this.json = json;
        this.worker = worker;
    }

    List<ReportMapper.Summary> list(String username, String job) {
        return reports.list(username, job);
    }

    Detail read(String username, String job, UUID id) {
        var row = reports.read(username, job, id.toString());
        if (row == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "未找到这份专题报告");
        return detail(job, row);
    }

    private Detail detail(String job, ReportMapper.Stored row) {
        boolean sourceCurrent = row.result() == null || files.isCurrent(job, row.version());
        JsonNode report = row.result() == null ? null : json.readTree(row.result());
        if (report instanceof ObjectNode draft && draft.path("markdown").asString("").isBlank())
            draft.put("markdown", ReportMarkdown.render(draft, row.topic(), row.intent()));
        return new Detail(row.id(), row.topic(), row.intent(), row.status(), row.createdAt(), row.error(),
                report, sourceCurrent);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Detail create(String username, String job, String guestOwner, Input input) throws IOException {
        String topic = input.topic() == null ? "" : input.topic().strip();
        String intent = input.intent() == null ? "" : input.intent().strip();
        if (topic.isEmpty() || topic.length() > 500 || intent.length() > 2000 || input.requestId() == null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请提供请求编号、1–500 字的技术点和最多 2000 字的研究意图");
        String id = input.requestId().toString();
        var previous = reports.read(username, job, id);
        if (previous != null) return sameRequest(job, previous, topic, intent);

        String version = files.readyVersion(job);
        access.claimForAccount(job, username, guestOwner);

        reports.enqueue(username, job, id, version, topic, intent);
        return sameRequest(job, reports.read(username, job, id), topic, intent);
    }

    private Detail sameRequest(String job, ReportMapper.Stored row, String topic, String intent) {
        if (!row.topic().equals(topic) || !row.intent().equals(intent))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "请求编号已用于另一项报告需求");
        return detail(job, row);
    }

    @Scheduled(cron = "${javacam.reports.schedule:*/2 * * * * *}")
    void generateNext() {
        var task = reports.next();
        if (task == null) return;
        String token = UUID.randomUUID().toString();
        if (reports.claim(task.sequenceId(), token) != 1) return;
        String result = null;
        String failure = null;
        try {
            String body = json.writeValueAsString(Map.of("topic", task.topic(), "intent", task.intent(),
                    "documentVersion", task.version()));
            var request = WorkerAccess.authorize(HttpRequest.newBuilder(
                            URI.create(worker + "/internal/jobs/" + task.job() + "/reports")))
                    .timeout(Duration.ofMinutes(20)).header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(body)).build();
            var reply = http.send(request, HttpResponse.BodyHandlers.ofString());
            JsonNode payload = json.readTree(reply.body());
            if (reply.statusCode() == 200 && payload instanceof ObjectNode report && validReport(report, task.version())) {
                report.put("markdown", ReportMarkdown.render(report, task.topic(), task.intent()));
                result = json.writeValueAsString(report);
            } else {
                failure = payload == null ? "" : payload.path("error").asString("");
                if (failure.isBlank() || failure.length() > 500) failure = "生成服务返回的报告或原文版本无效，请重试";
            }
        } catch (IOException | JacksonException error) {
            failure = "生成服务暂时无法完成请求，请稍后重试";
        } catch (InterruptedException error) {
            try {
                reports.release(task.sequenceId(), token);
            } finally {
                Thread.currentThread().interrupt();
            }
            return;
        }
        reports.finish(task.sequenceId(), token, failure == null ? "ready" : "failed", result, failure);
    }

    private boolean validReport(JsonNode payload, String version) {
        return payload != null && version.equals(payload.path("documentVersion").asString("")) &&
                !payload.path("title").asString("").isBlank() && payload.path("questions").isArray() &&
                payload.path("evidence").isArray() && payload.path("sections").isArray() && payload.path("gaps").isArray();
    }
}
