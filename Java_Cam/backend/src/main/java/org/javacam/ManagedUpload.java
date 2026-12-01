package org.javacam;

import java.io.*;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.security.*;
import java.time.*;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

@Service
class ManagedUpload {
    static final long MAX_PDF_BYTES = 200L * 1024 * 1024;
    private final JobMapper jobs;
    private final Path workspace;
    private final ObjectMapper json;
    private final String upstream;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();

    ManagedUpload(JobMapper jobs, LibraryFiles files, ObjectMapper json, @Value("${javacam.kesearch.url}") String upstream) {
        this.jobs=jobs; this.workspace=files.workspace; this.json=json; this.upstream=upstream;
    }

    Map<String,Object> create(InputStream input,long length,String filename,String owner) throws IOException {
        if (filename == null || filename.length() > 255 || !filename.toLowerCase(Locale.ROOT).endsWith(".pdf") ||
                filename.contains("/") || filename.contains("\\") || filename.chars().anyMatch(Character::isISOControl))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"请提供有效的 PDF 文件名");
        if (length < 5 || length > MAX_PDF_BYTES)
            throw new ResponseStatusException(length > MAX_PDF_BYTES ? HttpStatus.PAYLOAD_TOO_LARGE : HttpStatus.BAD_REQUEST,"请上传 200 MiB 以内的有效 PDF");
        String id = UUID.randomUUID().toString().replace("-","");
        Files.createDirectories(workspace);
        Path stage=Files.createDirectory(workspace.resolve(".java-upload-"+id));
        try {
            var hash = MessageDigest.getInstance("SHA-256");
            var pdf = stage.resolve("source.pdf");
            try (var stream = new DigestInputStream(input,hash); var out=Files.newOutputStream(pdf)) {
                byte[] head=stream.readNBytes(5);
                if (!Arrays.equals(head,new byte[]{'%', 'P', 'D', 'F', '-'}))
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"无效的 PDF 文件头");
                out.write(head);
                if (stream.transferTo(out)+5 != length)
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"PDF 上传中断");
            }
            String version=HexFormat.of().formatHex(hash.digest());
            var manifest = new LinkedHashMap<String,Object>();
            manifest.put("id",id); manifest.put("filename",filename);
            manifest.put("title",filename.substring(0,filename.length()-4));
            manifest.put("created_at",Instant.now().toString()); manifest.put("status","queued");
            manifest.put("stage","queued"); manifest.put("message","文件已保存，等待读取");
            manifest.put("document_version",version);
            json.writeValue(stage.resolve("job.json").toFile(),manifest);
            jobs.createUpload(id,owner,filename,version);
            try { publish(id); }
            catch(IOException e) { jobs.cancelUnpublished(id); throw e; }
            manifest.put("has_pdf",true); manifest.put("has_reader",false); manifest.put("has_markdown",false);
            dispatch(id);
            return manifest;
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
        finally {
            Files.deleteIfExists(stage.resolve("source.pdf")); Files.deleteIfExists(stage.resolve("job.json"));
            Files.deleteIfExists(stage);
        }
    }

    @Scheduled(fixedDelay=5000)
    void resume() throws IOException {
        for (String id : jobs.pending()) {
            publish(id);
            dispatch(id);
        }
        // The worker publishes job.json atomically. Persist terminal status even if the reader closed.
        for (String id : jobs.processing()) {
            Path manifest=workspace.resolve(id).resolve("job.json");
            if (!Files.isRegularFile(manifest)) continue;
            var state=json.readTree(manifest.toFile());
            String status=Bibliography.field(state,"status"), stage=Bibliography.field(state,"stage");
            if (id.equals(Bibliography.field(state,"id")) && Set.of("queued","running","failed","ready").contains(status))
                jobs.syncProgress(id,status,stage);
        }
    }

    private void publish(String id) throws IOException {
        Path target=workspace.resolve(id), staged=workspace.resolve(".java-upload-"+id);
        if (Files.isRegularFile(target.resolve("job.json"))) return;
        try { Files.move(staged,target,StandardCopyOption.ATOMIC_MOVE); }
        catch (NoSuchFileException | FileAlreadyExistsException race) {
            if (!Files.isRegularFile(target.resolve("job.json"))) throw race;
        }
    }

    private void dispatch(String id) {
        var req=WorkerAccess.authorize(HttpRequest.newBuilder(URI.create(upstream+"/internal/uploads/"+id)))
                .timeout(Duration.ofSeconds(4)).POST(HttpRequest.BodyPublishers.noBody()).build();
        try {
            var result=client.send(req,HttpResponse.BodyHandlers.discarding());
            if (result.statusCode() == 200) jobs.dispatched(id);
        } catch(IOException ignored) {
            // The durable queue retains the original PDF for the next submission.
        } catch(InterruptedException e) {Thread.currentThread().interrupt();}
    }
}
