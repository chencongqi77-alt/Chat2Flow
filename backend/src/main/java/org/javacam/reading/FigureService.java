package org.javacam.reading;

import org.javacam.document.LibraryFiles;
import org.javacam.processing.WorkerAccess;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
@EnableScheduling
class FigureService {
    record State(String status, String reason, JsonNode result) {}
    private final FigureMapper mapper;
    private final ObjectMapper json;
    private final String upstream;
    private final HttpClient client = WorkerAccess.client();

    FigureService(FigureMapper mapper, ObjectMapper json, @Value("${javacam.kesearch.url}") String upstream) {
        this.mapper = mapper;
        this.json = json;
        this.upstream = upstream;
    }

    private JsonNode request(String path, boolean calculate, String requester) {
        try {
            var builder = WorkerAccess.authorize(HttpRequest.newBuilder(URI.create(upstream + path)), requester)
                    .timeout(Duration.ofSeconds(calculate ? 100 : 12));
            if (calculate) builder.POST(HttpRequest.BodyPublishers.noBody());
            var reply = client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
            var payload = json.readTree(reply.body());
            if (reply.statusCode() != 200) throw new ResponseStatusException(
                    HttpStatus.valueOf(reply.statusCode()), payload.path("error").asText("文档处理服务未完成请求"));
            return payload;
        } catch (ResponseStatusException e) {
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "图表处理已中断");
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "无法读取文档处理服务的响应");
        }
    }

    State state(String doc, String fid, boolean submit) {
        if (!LibraryFiles.isJobId(doc) || !fid.matches("fig-[0-9]{1,9}"))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "文档或图表编号无效");
        String requester = WorkerAccess.currentAccount();
        var manifest = request("/internal/jobs/" + doc + "/figures/" + fid, false, requester);
        String version = manifest.path("documentVersion").asText("");
        String parser = manifest.path("parserVersion").asText("");
        if (!version.matches("[0-9a-f]{64}") || parser.isBlank() || parser.length() > 191)
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "无效的文档或解析器版本");
        var figure = manifest.path("figure");
        if (!fid.equals(figure.path("id").asText("")))
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "图表编号不一致");
        var task = mapper.find(doc, version, fid, parser);
        // Re-parsing a PDF can change its crop, caption or extracted context under the same block index.
        boolean stale = task != null && !figure.equals(json.readTree(task.evidence()));
        if (task != null && !stale && (!submit || !"failed".equals(task.status()))) return response(task);
        if (!manifest.path("modelConfigured").asBoolean(false))
            return new State("unavailable", "请配置阿里云 API 密钥和支持图像输入的模型。你仍可对照原图。", null);
        if (!submit) return new State("idle", null, null);
        String evidence = json.writeValueAsString(figure);
        if (stale) mapper.replaceInput(task.id(), task.evidence(), evidence, requester);
        else mapper.enqueue(doc, version, fid, parser, evidence, requester);
        return response(mapper.find(doc, version, fid, parser));
    }

    private State response(FigureMapper.Task task) {
        return new State(task.status(), task.failure(), task.result() == null ? null : json.readTree(task.result()));
    }

    @Scheduled(fixedDelay = 1500)
    void processNext() {
        var task = mapper.next();
        if (task == null) return;
        String lease = UUID.randomUUID().toString();
        if (mapper.claim(task.id(), lease) != 1) return;
        try {
            var result = request("/internal/jobs/" + task.documentId() + "/figures/" + task.figureId()
                    + "?documentVersion=" + task.documentVersion() + "&parserVersion="
                    + URLEncoder.encode(task.parserVersion(), StandardCharsets.UTF_8), true, task.requestedBy());
            validate(task, result, json.readTree(task.evidence()));
            mapper.finish(task.id(), lease, "ready", json.writeValueAsString(result), null);
        } catch (ResponseStatusException error) {
            mapper.finish(task.id(), lease, "failed", null, error.getReason());
        } catch (IllegalArgumentException error) {
            mapper.finish(task.id(), lease, "failed", null, "图中缺少可确认的模块、关系或证据。请对照原图。");
        }
    }

    static void validate(FigureMapper.Task task, JsonNode result, JsonNode figure) {
        require(task.documentId().equals(result.path("documentId").asText()) &&
                task.documentVersion().equals(result.path("documentVersion").asText()) &&
                task.figureId().equals(result.path("figureId").asText()) &&
                task.parserVersion().equals(result.path("parserVersion").asText()));
        for (String field : Set.of("page", "blockIndex", "evidence")) {
            // MySQL may reorder object keys and normalize integer widths inside JSON.
            require(figure.path(field).equals(result.path(field)));
        }
        var evidenceIds = new HashSet<String>();
        for (var evidence : figure.path("evidence")) evidenceIds.add(evidence.path("id").asText());
        var graph = result.path("graph");
        var nodes = graph.path("nodes");
        var edges = graph.path("edges");
        require(nodes.isArray() && !nodes.isEmpty() && nodes.size() <= 40 &&
                edges.isArray() && !edges.isEmpty() && edges.size() <= 80);
        var ids = new HashSet<String>();
        for (var node : nodes) {
            String id = node.path("id").asText("");
            String label = node.path("label").asText("");
            require(id.matches("[a-zA-Z][a-zA-Z0-9_-]{0,47}") && ids.add(id) &&
                    !label.isBlank() && label.length() <= 200 &&
                    Set.of("module", "input", "output", "process").contains(node.path("type").asText("")));
            validateEvidence(node, evidenceIds);
        }
        var pairs = new HashSet<String>();
        for (var edge : edges) {
            String src = edge.path("source").asText(""), dst = edge.path("target").asText("");
            String type = edge.path("type").asText("");
            require(ids.contains(src) && ids.contains(dst) && Set.of("flow", "contains", "connects").contains(type)
                    && pairs.add(src + "/" + dst + "/" + type));
            validateEvidence(edge, evidenceIds);
        }
    }

    private static void validateEvidence(JsonNode item, Set<String> evidence) {
        require(evidence.contains(item.path("evidenceId").asText("")) &&
                Set.of("observed", "uncertain").contains(item.path("certainty").asText("")));
    }

    private static void require(boolean valid) {
        if (!valid) throw new IllegalArgumentException("Invalid figure graph");
    }
}
