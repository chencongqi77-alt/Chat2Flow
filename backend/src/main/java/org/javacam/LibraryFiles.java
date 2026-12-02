package org.javacam;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

@Component
class LibraryFiles {
    private static final Pattern JOB_ID = Pattern.compile("[0-9a-f]{32}");
    private final Path root;
    final Path workspace;

    LibraryFiles(@Value("${javacam.data-dir:}") String directory) {
        root = !directory.isBlank() ? Path.of(directory) :
                Files.isDirectory(Path.of("data/kesearch")) ? Path.of("data/kesearch") : Path.of("../data/kesearch");
        workspace = root.resolve("workspace");
    }

    Path job(String id) {
        if (!isJobId(id))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "任务编号无效");
        var directory = workspace.resolve(id);
        if (!Files.isRegularFile(directory.resolve("job.json")))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "阅读任务不存在");
        return directory;
    }

    Path bibliography(String key) {
        return root.resolve("bibliographies").resolve(key + ".json");
    }

    String readyVersion(String job) throws IOException {
        var folder = job(job);
        var pdf = folder.resolve("source.pdf");
        if (!Files.isRegularFile(pdf) || !Files.isRegularFile(folder.resolve("reader.json")))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "请等待综述解析完成");
        return documentVersion(pdf);
    }

    boolean isCurrent(String job, String version) {
        var pdf = workspace.resolve(job).resolve("source.pdf");
        try {
            return Files.isRegularFile(pdf) && version.equals(documentVersion(pdf));
        } catch (IOException unavailable) {
            return false;
        }
    }

    static boolean isJobId(String id) {
        return id != null && JOB_ID.matcher(id).matches();
    }

    static String documentVersion(Path pdf) throws IOException {
        try {
            var digest = MessageDigest.getInstance("SHA-256");
            try (var input = new DigestInputStream(Files.newInputStream(pdf), digest)) {
                input.transferTo(OutputStream.nullOutputStream());
            }
            return HexFormat.of().formatHex(digest.digest());
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
