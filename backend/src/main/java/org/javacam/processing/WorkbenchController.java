package org.javacam.processing;

import org.javacam.catalog.CatalogSource;
import org.javacam.config.LocalRequest;
import org.javacam.document.JobAccess;
import org.javacam.document.JobRegistry;
import org.javacam.document.LibraryFiles;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;

/** Same-origin, streaming adapter for Deal_survey's native task and document protocol. */
@RestController
class WorkbenchController {
    private final String upstream;
    private final int frontendPort;
    private final HttpClient client = WorkerAccess.client();

    private final JobAccess access;
    private final JobRegistry jobs;
    private final ObjectMapper json;
    private final CatalogSource catalog;
    private final TaskCoordinator tasks;

    WorkbenchController(@Value("${javacam.kesearch.url}") String upstream,
                        @Value("${FRONTEND_PORT:5173}") int frontendPort,
                        JobAccess access, JobRegistry jobs, ObjectMapper json, CatalogSource catalog, TaskCoordinator tasks) {
        this.tasks=tasks;
        this.upstream = upstream;
        this.frontendPort = frontendPort;
        this.access=access; this.jobs=jobs; this.json=json;
        this.catalog = catalog;
    }

    @GetMapping("/api/jobs/{id:[0-9a-f]{32}}/tasks")
    List<java.util.Map<String,Object>> history(@PathVariable String id) {
        return tasks.history(id);
    }

    @RequestMapping(path = {"/api/jobs/**", "/api/papers/read"}, method = {RequestMethod.GET, RequestMethod.POST})
    void relay(HttpServletRequest request, HttpServletResponse response) throws IOException {
        if (!LocalRequest.localAccess(request, frontendPort)) {
            error(response, 403, "请从本地阅读台访问");
            return;
        }
        String path = org.springframework.web.util.ServletRequestPathUtils.getParsedRequestPath(request).pathWithinApplication().value();
        boolean posting = "POST".equals(request.getMethod());
        if ("GET".equals(request.getMethod()) && path.matches("/api/jobs/[0-9a-f]{32}")) {
            String id = path.substring("/api/jobs/".length());
            var pending = jobs.pendingUpload(id);
            if (pending != null) {
                ObjectNode status=json.valueToTree(pending);
                tasks.decorateListedJobs(List.of(status));
                writeJson(response,status);
                return;
            }
        }
        String query = request.getQueryString();
        // In broker mode the worker provides the manifest and SQL authorizes the retry.
        boolean brokerRetry = tasks.enabled() && posting && path.matches("/api/jobs/[0-9a-f]{32}/retry");
        String workerPath = brokerRetry ? path.substring(0, path.lastIndexOf('/')) : path;
        if (tasks.enabled() && path.matches("/api/jobs/[0-9a-f]{32}/(reader|markdown|outline|assets/.+|survey-map|evolution-notes)")
                && tasks.parseUnpublished(path.split("/")[3])) {
            error(response,409,"解析产物尚未通过校验，请查看任务状态"); return;
        }
        var outbound = WorkerAccess.authorize(HttpRequest.newBuilder(URI.create(upstream + workerPath + (query == null ? "" : "?" + query))))
                .timeout(Duration.ofSeconds(120));
        boolean openingPaper = posting && path.equals("/api/papers/read");
        boolean translation = path.matches("/api/jobs/[0-9a-f]{32}/translation");
        if (openingPaper || (posting && translation)) {
            String type = request.getContentType();
            if (type == null || !"application/json".equalsIgnoreCase(type.split(";", 2)[0].trim())) {
                error(response, 415, translation ? "请使用 JSON 提供待翻译原文" : "请使用 JSON 提供论文编号");
                return;
            }
            int limit = translation ? 20 * 1024 : 4096;
            byte[] payload = request.getInputStream().readNBytes(limit + 1);
            if (payload.length > limit) {
                error(response, 413, translation ? "待翻译原文过长" : "论文编号请求过大");
                return;
            }
            if (openingPaper && isUnlistedCatalogPaper(payload)) {
                error(response, 404, "馆藏中没有这篇综述");
                return;
            }
            outbound.header(HttpHeaders.CONTENT_TYPE, "application/json")
                    .POST(HttpRequest.BodyPublishers.ofByteArray(payload));
        } else if (posting && !brokerRetry) {
            outbound.POST(HttpRequest.BodyPublishers.noBody());
        }
        HttpResponse<InputStream> result;
        try {
            result = client.send(outbound.build(), HttpResponse.BodyHandlers.ofInputStream());
        } catch (IOException e) {
            error(response, 503, "无法连接综述工作台，请检查 Chat2Flow 阅读服务");
            return;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            error(response, 503, "请求已中断，请重试");
            return;
        }
        try (var body = result.body()) {
            response.setStatus(result.statusCode());
            if (result.statusCode() / 100 == 2) {
                if (path.equals("/api/jobs")) {
                    var visibility = access.visibility(request);
                    var visible = new ArrayList<ObjectNode>();
                    for (var task : json.readTree(body).path("jobs")) {
                        String id = task.path("id").asString("").trim();
                        String paper = task.path("paper_id").asString("").trim();
                        if (task instanceof ObjectNode job && visibility.visible(id, access.retiredPaper(paper)))
                            visible.add(job);
                    }
                    tasks.decorateListedJobs(visible);
                    writeJson(response,java.util.Map.of("jobs",visible));
                    return;
                }
                if (tasks.enabled() && path.matches("/api/jobs/[0-9a-f]{32}/(survey-map|evolution-notes)")) {
                    String id=path.split("/")[3];
                    var view=(ObjectNode)json.readTree(body);
                    var resultView=tasks.view(id,view,posting);
                    response.setStatus("building".equals(resultView.path("status").asString("")) ? 202 : 200);
                    writeJson(response,resultView);
                    return;
                }
                if (openingPaper || path.matches("/api/jobs/[0-9a-f]{32}(/(retry|summary))?")) {
                    var task = (ObjectNode)json.readTree(body);
                    String id = task.path("id").asString("").trim();
                    if (LibraryFiles.isJobId(id)) {
                        if (brokerRetry) {
                            if (!id.equals(path.split("/")[3])) {
                                error(response,502,"处理服务返回了错误的任务编号"); return;
                            }
                            if (task.path("has_reader").asBoolean(false)
                                    && !tasks.retryExistingReader(id, JobTaskStatuses.parseVersion(task))) {
                                error(response,409,"当前解析任务无法重试"); return;
                            }
                            response.setStatus(202);
                        }
                        Runnable observe = () -> jobs.observe(id,task);
                        if (tasks.enabled()) tasks.decorateJob(task,openingPaper,posting && path.endsWith("/retry"),observe);
                        else observe.run();
                    }
                    writeJson(response,task);
                    return;
                }
            }
            for (String name : List.of(HttpHeaders.CONTENT_TYPE, HttpHeaders.CONTENT_LENGTH,
                    HttpHeaders.CONTENT_DISPOSITION, HttpHeaders.CACHE_CONTROL)) {
                result.headers().firstValue(name).ifPresent(value -> response.setHeader(name, value));
            }
            body.transferTo(response.getOutputStream());
        }
    }

    private boolean isUnlistedCatalogPaper(byte[] payload) {
        try {
            var request = json.readTree(payload);
            if (request == null || !request.isObject() || request.size() != 1) return false;
            var id = request.path("paper_id");
            if (!id.isString()) return false;
            String paper = id.asString();
            return !paper.isEmpty() && paper.length() <= 512 && !catalog.containsPaper(paper);
        } catch (JacksonException malformed) {
            return false; // The worker provides the existing response for malformed reading requests.
        }
    }

    private void writeJson(HttpServletResponse response,Object value) throws IOException {
        response.setContentType("application/json;charset=UTF-8");
        response.setHeader("Cache-Control","no-store");
        json.writeValue(response.getOutputStream(),value);
    }

    private static void error(HttpServletResponse response, int status, String safeMessage) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write("{\"error\":\"" + safeMessage + "\"}");
    }
}
