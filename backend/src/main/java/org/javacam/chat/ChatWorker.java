package org.javacam.chat;

import org.javacam.processing.WorkerAccess;

import java.io.IOException;
import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class ChatWorker {
    record History(String role, String text, String skill, JsonNode sectionIds, List<ChatInput.Upload> images, JsonNode sources) {}
    record Request(String documentVersion, String text, String skill, JsonNode sectionIds, List<ChatInput.Upload> images,
                   List<History> history) {}
    private final ChatTaskMapper db;
    private final ObjectMapper json;
    private final String worker;
    private final HttpClient http = WorkerAccess.client();

    ChatWorker(ChatTaskMapper db, ObjectMapper json, @Value("${javacam.kesearch.url}") String worker) {
        this.db = db; this.json = json; this.worker = worker;
    }

    @Scheduled(cron = "${javacam.chats.schedule:*/2 * * * * *}")
    void next() {
        var task = db.next();
        if (task == null) return;
        String lease = UUID.randomUUID().toString();
        if (db.claim(task.seq(), lease) != 1) return;
        try {
            var url = URI.create(worker + "/internal/jobs/" + task.job() + "/chat");
            var post = WorkerAccess.authorize(HttpRequest.newBuilder(url), task.username()).timeout(Duration.ofMinutes(8))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(request(task)))).build();
            var reply = http.send(post, HttpResponse.BodyHandlers.ofInputStream());
            JsonNode result;
            try (var body = reply.body()) {
                byte[] bytes = body.readNBytes(512 * 1024 + 1);
                if (bytes.length > 512 * 1024) throw new IOException("Oversized response");
                result = json.readTree(bytes);
            }
            if (reply.statusCode() == 200 && valid(result, task.version())) {
                db.finish(task.seq(), lease, "ready", result.path("text").asString(),
                        json.writeValueAsString(result.path("sources")), null);
            } else {
                String error = result == null ? "" : result.path("error").asString("");
                if (error.isBlank() || error.length() > 500) error = "对话服务未能生成有效回复，请重试";
                db.finish(task.seq(), lease, "failed", null, null, error);
            }
        } catch (IOException | JacksonException error) {
            db.finish(task.seq(), lease, "failed", null, null, "暂时无法读取对话服务的回复，请重试");
        } catch (InterruptedException error) {
            try { db.release(task.seq(), lease); }
            finally { Thread.currentThread().interrupt(); }
        }
    }

    private Request request(ChatTaskMapper.Task task) {
        var current = db.bySequence(task.seq());
        var images = attachments(task.seq(), 2);
        int available = 2 - images.size();
        var recent = db.history(task.chat(), task.seq()); // newest first, only completed pairs from this chat
        Map<Long,List<ChatInput.Upload>> previousImages = new HashMap<>();
        if (available > 0) {
            for (var turn : recent) {
                var attached = attachments(turn.seq(), available);
                if (!attached.isEmpty()) {
                    previousImages.put(turn.seq(), attached);
                    break;
                }
            }
        }
        var history = new ArrayList<History>();
        var empty = json.createArrayNode();
        for (var turn : recent.reversed()) {
            history.add(new History("user", turn.prompt(), turn.skill(), json.readTree(turn.sectionIds()),
                    previousImages.getOrDefault(turn.seq(), List.of()), empty));
            String answer = turn.answer();
            int end = answer.offsetByCodePoints(0, Math.min(12_000, answer.codePointCount(0, answer.length())));
            history.add(new History("assistant", answer.substring(0,end), null, empty, List.of(), json.readTree(turn.sources())));
        }
        return new Request(task.version(), current.prompt(), current.skill(), json.readTree(current.sectionIds()), images, history);
    }

    private List<ChatInput.Upload> attachments(long turn, int limit) {
        return db.files(turn, limit).stream().map(image -> new ChatInput.Upload(image.name(), image.mimeType(),
                Base64.getEncoder().encodeToString(image.bytes()))).toList();
    }

    private boolean valid(JsonNode reply, String version) {
        if (reply == null || !version.equals(reply.path("documentVersion").asString("")) ||
                !reply.path("text").isString() || reply.path("text").asString().isBlank() ||
                reply.path("text").asString().length() > 40_000) return false;
        var sources = reply.path("sources");
        if (!sources.isArray() || sources.size() > 32) return false;
        for (var s : sources) {
            if (s.size() != 5 || !textWithin(s.path("sectionId"),180) || !textWithin(s.path("sectionTitle"),600) ||
                    !textWithin(s.path("quote"),4000) ||
                    !s.path("page").isIntegralNumber() || s.path("page").asInt() < 1 ||
                    !s.path("blockIndex").isIntegralNumber() || s.path("blockIndex").asInt() < 0) return false;
        }
        return true;
    }

    private boolean textWithin(JsonNode value, int limit) {
        return value.isString() && !value.asString().isBlank() && value.asString().codePointCount(0,value.asString().length()) <= limit;
    }
}
