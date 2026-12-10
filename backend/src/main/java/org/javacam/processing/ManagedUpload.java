package org.javacam.processing;

import org.javacam.document.JobRegistry;
import org.javacam.document.LibraryFiles;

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
    private final JobRegistry jobs;
    private final Path workspace;
    private final ObjectMapper json;
    private final String upstream;
    private final TaskCoordinator tasks;
    private final HttpClient client = WorkerAccess.client();

    ManagedUpload(JobRegistry jobs, LibraryFiles files, ObjectMapper json, TaskCoordinator tasks, @Value("${javacam.kesearch.url}") String upstream) {
        this.tasks=tasks; this.jobs=jobs; this.workspace=files.workspace(); this.json=json; this.upstream=upstream;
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
        boolean registered=false;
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
            LibraryFiles.sealUpload(pdf, version);
            var manifest = new LinkedHashMap<String,Object>();
            manifest.put("id",id); manifest.put("filename",filename);
            manifest.put("title",filename.substring(0,filename.length()-4));
            manifest.put("created_at",Instant.now().toString()); manifest.put("status","queued");
            manifest.put("stage","queued"); manifest.put("message","文件已保存，等待读取");
            manifest.put("document_version",version);
            if (owner != null && owner.startsWith("user:"))
                Files.writeString(stage.resolve(".provider-account"), WorkerAccess.accountKey(owner.substring(5)));
            json.writeValue(stage.resolve("job.json").toFile(),manifest);
            tasks.registerUpload(id,version,() -> jobs.registerUpload(id,owner,filename,version));
            registered=true;
            publish(id);
            manifest.put("has_pdf",true); manifest.put("has_reader",false); manifest.put("has_markdown",false);
            if (tasks.enabled()) tasks.resumeUpload(id,version);
            else dispatch(id);
            return manifest;
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
        finally {
            if (!registered) LibraryFiles.discardStage(stage);
        }
    }

    @Scheduled(fixedDelay=5000)
    void resume() throws IOException {
        for (var upload : jobs.awaitingDispatch()) {
            try { publish(upload.id()); }
            catch (IOException blocked) {
                jobs.deferUpload(upload.id());
                org.slf4j.LoggerFactory.getLogger(getClass()).warn("Upload publication pending job={} error={}",
                        upload.id(), blocked.getClass().getSimpleName());
                continue;
            }
            if (tasks.enabled()) tasks.resumeUpload(upload.id(), upload.version());
            else dispatch(upload.id());
        }
        jobs.refreshLocalProgress(tasks.enabled());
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
            if (result.statusCode() == 200) jobs.accepted(id);
        } catch(IOException ignored) {
            // The durable queue retains the original PDF for the next submission.
        } catch(InterruptedException e) {Thread.currentThread().interrupt();}
    }
}
