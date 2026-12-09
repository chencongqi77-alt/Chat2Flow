package org.javacam.reading;

import org.javacam.document.LibraryFiles;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.FileTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Read-only index of the worker's existing catalogue jobs. No download or processing is scheduled. */
@Component
class CatalogJobIndex {
    private record Candidate(Path directory, String createdAt) {}

    private final Path workspace;
    private final ObjectMapper json;
    private Map<String,List<Candidate>> byPaper = Map.of();
    private FileTime indexedAt;
    private record CachedReferences(FileTime modified, long bytes, Object fileKey, boolean nonempty) {}
    private final Map<Path,CachedReferences> references = new HashMap<>();

    synchronized boolean hasReferences(Path dir) throws IOException {
        var file = dir.resolve("reader.json");
        var stamp = Files.readAttributes(file, BasicFileAttributes.class);
        var cached = references.get(file);
        if (cached != null && stamp.lastModifiedTime().equals(cached.modified) && stamp.size() == cached.bytes
                && Objects.equals(stamp.fileKey(), cached.fileKey)) return cached.nonempty;
        boolean nonempty = !json.readTree(file.toFile()).path("references").isEmpty();
        references.put(file,new CachedReferences(stamp.lastModifiedTime(),stamp.size(),stamp.fileKey(),nonempty));
        return nonempty;
    }

    CatalogJobIndex(LibraryFiles files, ObjectMapper json) {
        this.workspace = files.workspace();
        this.json = json;
    }

    synchronized Path ready(String paper) throws IOException {
        if (!Files.isDirectory(workspace)) return null;
        FileTime modified = Files.getLastModifiedTime(workspace);
        if (!modified.equals(indexedAt)) {
            Map<String,List<Candidate>> updated = new HashMap<>();
            try (var folders = Files.newDirectoryStream(workspace)) {
                for (var folder : folders) {
                    String id = folder.getFileName().toString();
                    if (!LibraryFiles.isJobId(id) || !Files.isRegularFile(folder.resolve("job.json"))) continue;
                    JsonNode job;
                    try {
                        job = json.readTree(folder.resolve("job.json").toFile());
                    } catch (JacksonException malformed) {
                        LoggerFactory.getLogger(CatalogJobIndex.class).warn("跳过损坏的任务记录 {}", id);
                        continue;
                    }
                    String survey = Bibliography.field(job,"paper_id");
                    if (survey.isBlank() || !id.equals(Bibliography.field(job,"id"))) continue;
                    updated.computeIfAbsent(survey, ignored -> new ArrayList<>())
                           .add(new Candidate(folder,Bibliography.field(job,"created_at")));
                }
            }
            updated.values().forEach(items -> items.sort(Comparator.comparing(Candidate::createdAt).reversed()
                            .thenComparing(Candidate::directory)));
            byPaper = updated;
            indexedAt = modified;
        }
        // A queued job can become ready without creating another directory.
        for (var candidate : byPaper.getOrDefault(paper,List.of())) {
            Path dir = candidate.directory();
            if (Files.isRegularFile(dir.resolve("reader.json")) && Files.isRegularFile(dir.resolve("source.pdf")))
                return dir;
        }
        return null;
    }
}
