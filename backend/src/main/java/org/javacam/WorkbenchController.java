package org.javacam;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.JsonNode;
import org.springframework.web.server.ResponseStatusException;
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
    private final HttpClient client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(3)).build();

    private final ManagedUpload uploads;
    private final JobAccess access;
    private final JobMapper jobs;
    private final ObjectMapper json;
    private final CatalogSource catalog;

    WorkbenchController(@Value("${javacam.kesearch.url}") String upstream,
                        @Value("${FRONTEND_PORT:5173}") int frontendPort, ManagedUpload uploads,
                        JobAccess access, JobMapper jobs, ObjectMapper json, CatalogSource catalog) {
        this.upstream = upstream;
        this.frontendPort = frontendPort;
        this.uploads=uploads; this.access=access; this.jobs=jobs; this.json=json;
        this.catalog = catalog;
    }

    @RequestMapping(path = {"/api/jobs", "/api/jobs/**", "/api/papers/read"}, method = {RequestMethod.GET, RequestMethod.POST})
    void relay(HttpServletRequest request, HttpServletResponse response) throws IOException {
        if (!localAccess(request, frontendPort)) {
            error(response, 403, "请从本地阅读台访问");
            return;
        }
        String path = request.getRequestURI();
        boolean posting = "POST".equals(request.getMethod());
        if (posting && path.equals("/api/jobs")) {
            upload(request, response);
            return;
        }
        if ("GET".equals(request.getMethod()) && path.matches("/api/jobs/[0-9a-f]{32}")) {
            String id = path.substring("/api/jobs/".length());
            var pending = jobs.pendingUpload(id);
            if (pending != null) {
                writeJson(response,java.util.Map.of("id",id,"filename",pending.get("filename"),
                        "document_version",pending.get("document_version"),"title",pending.get("filename"),
                        "status","queued","stage","queued","message","文件已保存，等待处理服务接收",
                        "has_pdf",true,"has_reader",false,"has_markdown",false));
                return;
            }
        }
        String query = request.getQueryString();
        var outbound = WorkerAccess.authorize(HttpRequest.newBuilder(URI.create(upstream + path + (query == null ? "" : "?" + query))))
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
        } else if (posting) {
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
                    var hidden = access.hidden(request);
                    var visible = new ArrayList<JsonNode>();
                    for (var task : json.readTree(body).path("jobs")) {
                        String id = Bibliography.field(task,"id");
                        String paper = Bibliography.field(task,"paper_id");
                        if (!hidden.contains(id) && (!access.retiredPaper(paper) || jobs.owner(id) != null))
                            visible.add(task);
                    }
                    writeJson(response,java.util.Map.of("jobs",visible));
                    return;
                }
                if (openingPaper || path.matches("/api/jobs/[0-9a-f]{32}(/(retry|summary))?")) {
                    var task = json.readTree(body);
                    String id = Bibliography.field(task,"id");
                    if (LibraryFiles.isJobId(id))
                        jobs.observe(id,Bibliography.field(task,"filename"),Bibliography.field(task,"paper_id"),
                                Bibliography.field(task,"status"),Bibliography.field(task,"stage"));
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
            return !paper.isEmpty() && paper.length() <= 512 && !catalog.paperIds.contains(paper);
        } catch (JacksonException malformed) {
            return false; // The worker provides the existing response for malformed reading requests.
        }
    }

    private void upload(HttpServletRequest request, HttpServletResponse response) throws IOException {
        long length = request.getContentLengthLong();
        if (length < 5 || length > ManagedUpload.MAX_PDF_BYTES) {
            error(response, length < 0 ? 411 : length < 5 ? 400 : 413, "请选择 200 MiB 以内的有效 PDF");
            return;
        }
        if (!"application/pdf".equalsIgnoreCase(request.getContentType())) {
            error(response, 415, "请以 application/pdf 上传 PDF");
            return;
        }
        try {
            var job = uploads.create(request.getInputStream(), length, request.getParameter("filename"),
                    JobAccess.ownerForUpload(request));
            response.setStatus(202);
            writeJson(response, job);
        } catch (ResponseStatusException e) {
            error(response, e.getStatusCode().value(), e.getReason());
        }
    }

    private void writeJson(HttpServletResponse response,Object value) throws IOException {
        response.setContentType("application/json;charset=UTF-8");
        response.setHeader("Cache-Control","no-store");
        json.writeValue(response.getOutputStream(),value);
    }

    static boolean localAccess(HttpServletRequest request, int frontendPort) {
        String host = request.getHeader(HttpHeaders.HOST);
        String origin = request.getHeader(HttpHeaders.ORIGIN);
        if (origin != null && !origin.equals("http://" + host)) return false;
        int serverPort = request.getLocalPort();
        for (String address : List.of("localhost", "127.0.0.1", "[::1]")) {
            if ((address + ":" + serverPort).equals(host) || (address + ":" + frontendPort).equals(host)) return true;
        }
        return false;
    }

    private static void error(HttpServletResponse response, int status, String safeMessage) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write("{\"error\":\"" + safeMessage + "\"}");
    }
}
