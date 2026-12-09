package org.javacam.reading;

import org.javacam.document.LibraryFiles;
import org.javacam.processing.WorkerAccess;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

@Service
class PageIndexService {
    static final String PARSER = "pageindex-flash-0.2.10/evidence-v1";
    private static final int MAX_RESPONSE = 16 * 1024 * 1024;

    record Answer(String status,String source,String documentVersion,String parserVersion,boolean cached,
                  List<PageEvidence.Excerpt> evidence) {}
    private record Loaded(PageEvidence.Index index,boolean cached) {}
    private final PageIndexMapper db;
    private final ObjectMapper json;
    private final LibraryFiles files;
    private final URI worker;
    private final HttpClient http = WorkerAccess.client();
    private final ConcurrentHashMap<String,CompletableFuture<Loaded>> building = new ConcurrentHashMap<>();

    PageIndexService(PageIndexMapper db, ObjectMapper json, LibraryFiles files,
                     @Value("${javacam.pageindex.url}") String base) {
        this.db=db; this.json=json; this.files=files; this.worker=URI.create(base+"/internal/index");
    }

    Answer ask(String job,String question) throws IOException {
        if (question == null || question.isBlank() || question.length()>500)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"请输入 1–500 个字符的问题");
        Path pdf = files.job(job).resolve("source.pdf");
        if (!Files.isRegularFile(pdf)) throw new ResponseStatusException(HttpStatus.CONFLICT,"原文尚未准备完成");
        String version = LibraryFiles.documentVersion(pdf);
        var loaded = load(version,pdf);
        var evidence = PageEvidence.find(loaded.index,question);
        return new Answer(evidence.isEmpty()?"no-match":"answered","PageIndex Flash",version,PARSER,loaded.cached,evidence);
    }

    private Loaded load(String version,Path pdf) {
        var attempt = new CompletableFuture<Loaded>();
        var running = building.putIfAbsent(version,attempt);
        if (running != null) {
            try { return running.join(); }
            catch (CompletionException e) {
                if (e.getCause() instanceof RuntimeException cause) throw cause;
                throw e;
            }
        }
        try {
            String cached = db.index(version,PARSER);
            Loaded result;
            if (cached != null) {
                result = new Loaded(json.readValue(cached, PageEvidence.Index.class),true);
            } else {
                var index = build(version,pdf);
                db.store(version,PARSER,json.writeValueAsString(index));
                result = new Loaded(index,false);
            }
            attempt.complete(result);
            return result;
        } catch (RuntimeException | Error e) {
            attempt.completeExceptionally(e);
            throw e;
        } finally {
            building.remove(version,attempt);
        }
    }

    private PageEvidence.Index build(String version,Path pdf) {
        try {
            var req = WorkerAccess.authorize(HttpRequest.newBuilder(worker)).timeout(Duration.ofMinutes(2))
                    .header("Content-Type","application/pdf").header("X-Document-Version",version)
                    .POST(HttpRequest.BodyPublishers.ofFile(pdf)).build();
            var reply = http.send(req,HttpResponse.BodyHandlers.ofInputStream());
            try (var body = reply.body()) {
                if (reply.statusCode() != 200) {
                    HttpStatus status = switch(reply.statusCode()) {
                        case 413 -> HttpStatus.PAYLOAD_TOO_LARGE;
                        case 422 -> HttpStatus.UNPROCESSABLE_ENTITY;
                        case 409 -> HttpStatus.CONFLICT;
                        default -> HttpStatus.SERVICE_UNAVAILABLE;
                    };
                    throw new ResponseStatusException(status,status == HttpStatus.SERVICE_UNAVAILABLE
                            ? "PageIndex 暂不可用，请检查可选服务" : "PageIndex 无法为当前原件建立页索引");
                }
                byte[] bytes = body.readNBytes(MAX_RESPONSE+1);
                if (bytes.length>MAX_RESPONSE) throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"页索引响应过大");
                var index = json.readValue(bytes,PageEvidence.Index.class);
                validate(index,version);
                return index;
            }
        } catch (JacksonException malformed) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"页索引响应格式无效");
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,"无法连接 PageIndex，请启用 pageindex 服务");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,"页索引请求已中断");
        }
    }

    static void validate(PageEvidence.Index index,String version) {
        if (index == null || !version.equals(index.documentVersion()) || !PARSER.equals(index.parserVersion()) ||
                index.pages()==null || index.pages().isEmpty() || index.pages().size()>200 || index.sections()==null)
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"页索引版本或页码无效");
        for (int i=0; i<index.pages().size(); i++) {
            var page = index.pages().get(i);
            if (page==null || page.page()!=i+1 || page.text()==null)
                throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"页索引缺少物理页");
        }
        for (var section : index.sections())
            if (section==null || section.title()==null || section.start()<1 || section.end()<section.start()
                    || section.end()>index.pages().size())
                throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"页索引章节区间无效");
    }
}
