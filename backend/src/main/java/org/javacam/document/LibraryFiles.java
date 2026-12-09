package org.javacam.document;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.FileSystemException;
import java.nio.file.StandardCopyOption;
import java.nio.file.Path;
import java.nio.file.LinkOption;
import java.nio.file.attribute.FileTime;
import java.nio.file.attribute.PosixFilePermission;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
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
public class LibraryFiles {
    private static final Pattern JOB_ID = Pattern.compile("[0-9a-f]{32}");
    private final Path root;
    final Path workspace;
    private record Identity(long device, long inode, long size, FileTime changed) {}
    private static final Map<Identity, String> versions = Collections.synchronizedMap(new LinkedHashMap<>(256, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<Identity,String> eldest) { return size() > 4096; }
    });
    private static final Object[] locks = java.util.stream.IntStream.range(0, 32).mapToObj(i -> new Object()).toArray();

    // ctime changes even when a writer restores mtime after an in-place, same-length edit.
    // Providers without this guarantee perform a full hash on every check.
    private static Identity identity(Path pdf) throws IOException {
        if (!pdf.getFileSystem().supportedFileAttributeViews().contains("unix")) return null;
        var attrs = Files.readAttributes(pdf, "unix:dev,ino,size,ctime");
        return new Identity((long) attrs.get("dev"), (long) attrs.get("ino"),
                (long) attrs.get("size"), (FileTime) attrs.get("ctime"));
    }

    public static void sealUpload(Path pdf, String version) throws IOException {
        var originals = Files.createDirectory(pdf.resolveSibling("originals"));
        var immutable = originals.resolve(version + ".pdf");
        if (pdf.getFileSystem().supportedFileAttributeViews().contains("posix")) {
            var permissions = Files.getPosixFilePermissions(pdf);
            permissions.removeAll(Set.of(PosixFilePermission.OWNER_WRITE, PosixFilePermission.GROUP_WRITE,
                    PosixFilePermission.OTHERS_WRITE));
            Files.setPosixFilePermissions(pdf, permissions);
        }
        try {
            Files.createLink(immutable, pdf);
        } catch (UnsupportedOperationException | FileSystemException unsupported) {
            // Some shared volumes do not implement hard links. Keep the old reader path usable there too.
            Files.copy(pdf, immutable, StandardCopyOption.COPY_ATTRIBUTES);
        }
        var id = identity(pdf);
        if (id != null) versions.put(id, version);
    }

    public static void discardStage(Path stage) throws IOException {
        var originals = stage.resolve("originals");
        if (Files.isDirectory(originals, LinkOption.NOFOLLOW_LINKS)) {
            try (var files = Files.newDirectoryStream(originals, "*.pdf")) {
                for (Path file : files) Files.deleteIfExists(file);
            }
            Files.deleteIfExists(originals);
        }
        Files.deleteIfExists(stage.resolve("source.pdf"));
        Files.deleteIfExists(stage.resolve("job.json"));
        Files.deleteIfExists(stage);
    }

    public Path workspace() { return workspace; }

    public LibraryFiles(@Value("${javacam.data-dir:}") String directory) {
        root = !directory.isBlank() ? Path.of(directory) :
                Files.isDirectory(Path.of("data/kesearch")) ? Path.of("data/kesearch") : Path.of("../data/kesearch");
        workspace = root.resolve("workspace");
    }

    public Path job(String id) {
        if (!isJobId(id))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "任务编号无效");
        var directory = workspace.resolve(id);
        if (!Files.isRegularFile(directory.resolve("job.json")))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "阅读任务不存在");
        return directory;
    }

    public Path bibliography(String key) {
        return root.resolve("bibliographies").resolve(key + ".json");
    }

    public String readyVersion(String job) throws IOException {
        var folder = job(job);
        var pdf = folder.resolve("source.pdf");
        if (!Files.isRegularFile(pdf) || !Files.isRegularFile(folder.resolve("reader.json")))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "请等待综述解析完成");
        return documentVersion(pdf);
    }

    public boolean isCurrent(String job, String version) {
        var pdf = workspace.resolve(job).resolve("source.pdf");
        try {
            return Files.isRegularFile(pdf) && version.equals(documentVersion(pdf));
        } catch (IOException unavailable) {
            return false;
        }
    }

    public static boolean isJobId(String id) {
        return id != null && JOB_ID.matcher(id).matches();
    }

    public static String documentVersion(Path pdf) throws IOException {
        var id = identity(pdf);
        if (id == null) return hash(pdf);
        var cached = versions.get(id);
        if (cached != null) return cached;
        synchronized (locks[Math.floorMod(id.hashCode(), locks.length)]) {
            cached = versions.get(id);
            if (cached != null) return cached;
            String version = hash(pdf);
            if (!Objects.equals(id, identity(pdf)))
                throw new ResponseStatusException(HttpStatus.CONFLICT, "原件正在更新，请重新打开文档");
            versions.put(id, version);
            return version;
        }
    }

    private static String hash(Path pdf) throws IOException {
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
