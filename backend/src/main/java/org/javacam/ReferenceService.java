package org.javacam;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class ReferenceService {
    private final ReferenceMapper db;
    private final LibraryFiles files;
    private final ObjectMapper json;
    private final CatalogJobIndex jobs;

    ReferenceService(ReferenceMapper db, LibraryFiles files, ObjectMapper json, CatalogJobIndex jobs) {
        this.db = db; this.files = files; this.json = json; this.jobs = jobs;
    }

    record Snapshot(String key, String paper, String title, Path data, Path pdf, boolean publisher) {}

    private Snapshot source(String job, String paper, boolean publisherOnly) throws IOException {
        if (job != null) {
            var folder = files.job(job);
            var metadata = json.readTree(folder.resolve("job.json").toFile());
            String actualPaper = Bibliography.field(metadata,"paper_id");
            if (paper != null && !actualPaper.equals(paper))
                throw new ResponseStatusException(HttpStatus.CONFLICT,"任务与馆藏文献不匹配");
            boolean publisherAvailable = !actualPaper.isEmpty() && Files.isRegularFile(
                    files.bibliography(Bibliography.hash(actualPaper)));
            if (actualPaper.isEmpty() || Files.isRegularFile(folder.resolve("reader.json")) &&
                    (!publisherAvailable || jobs.hasReferences(folder)))
                return new Snapshot("job:"+job,actualPaper,Bibliography.field(metadata,"title"),
                        folder.resolve("reader.json"),folder.resolve("source.pdf"),false);
            paper = actualPaper;
        }
        if (paper == null || paper.isBlank() || paper.length() > 191)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"请提供馆藏或任务编号");
        String title = db.catalogTitle(paper);
        if (title == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND,"馆藏中没有这篇文献");
        String key = Bibliography.hash(paper);
        Path cached = files.bibliography(key);
        Path ready = publisherOnly ? null : jobs.ready(paper);
        if (ready != null && (!Files.isRegularFile(cached) || jobs.hasReferences(ready)))
            return new Snapshot("job:"+ready.getFileName(),paper,title,ready.resolve("reader.json"),ready.resolve("source.pdf"),false);
        return new Snapshot("catalog:"+key,paper,title,cached,null,true);
    }

    private static String stamp(Path path) throws IOException {
        var attributes = Files.readAttributes(path, BasicFileAttributes.class);
        return attributes.lastModifiedTime() + "/" + attributes.size() + "/" + attributes.fileKey();
    }

    private String signature(Snapshot source, Path pack) throws IOException {
        if (source.publisher) return "v2/" + Bibliography.hash(stamp(source.data));
        if (!Files.isRegularFile(source.pdf))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"精读原件缺失，无法核验原文页码");
        return "v2/" + Bibliography.hash(stamp(source.data) + "/" + stamp(source.pdf) + "/"
                + (Files.isRegularFile(pack) ? stamp(pack) : "no-pack"));
    }

    static void verifyPack(JsonNode reader, JsonNode pack, String version) {
        var original = pack.path("source");
        if (!version.equals(Bibliography.field(original,"source_sha256"))
                || original.path("pdf_pages").asInt(-1) != reader.path("pages").asInt(0))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"精读包与当前 PDF 的文档版本或页数不匹配");
        var packed = pack.path("references");
        var displayed = reader.path("references");
        if (!packed.isArray() || packed.size() != displayed.size())
            throw new ResponseStatusException(HttpStatus.CONFLICT,"精读包与读本的参考文献数量不匹配");
        for (int i=0; i<packed.size(); i++) {
            if (!Objects.equals(packed.get(i).get("id"),displayed.get(i).get("id")) ||
                !Objects.equals(packed.get(i).get("entry"),displayed.get(i).get("entry")))
                throw new ResponseStatusException(HttpStatus.CONFLICT,"精读包与读本的原始书目不匹配");
        }
    }

    @Transactional(isolation=Isolation.READ_COMMITTED, rollbackFor=Exception.class)
    public Snapshot ensure(String jobId, String paperId, boolean publisherOnly) throws IOException {
        if (jobId != null && publisherOnly)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"出版社书目需要馆藏文献编号");
        var s = source(jobId,paperId,publisherOnly);
        if (!Files.isRegularFile(s.data)) return s;
        var pack = s.data.resolveSibling("reading").resolve("survey.json");
        String signature = signature(s,pack);
        if (signature.equals(db.signature(s.key))) return s;
        db.acquire(s.key);
        String current = db.locked(s.key);
        signature = signature(s,pack);
        if (signature.equals(current)) return s;
        var bytes = Files.readAllBytes(s.data);
        var doc = json.readTree(bytes);
        if (!doc.path(s.publisher ? "reference" : "references").isArray() ||
                s.publisher && !s.paper.equalsIgnoreCase("doi:" + Bibliography.field(doc,"DOI")))
            throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"书目来源与馆藏或任务不匹配");
        var rows = Bibliography.parse(s.key,doc,s.publisher,new HashSet<>(db.catalogIds()),json);
        String version = s.publisher ? Bibliography.sha(bytes) : LibraryFiles.documentVersion(s.pdf);
        if (!s.publisher && Files.isRegularFile(pack)) verifyPack(doc,json.readTree(pack.toFile()),version);
        if (!signature.equals(signature(s,pack)))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"精读数据正在更新，请重新加载");
        int count = doc.path(s.publisher ? "reference" : "references").size();
        int reported = doc.path(s.publisher ? "reference-count" : "reference_count").asInt(count);
        db.clear(s.key);
        for (int i = 0; i < rows.size(); i += 40)
            db.insert(s.key,rows.subList(i,Math.min(i + 40,rows.size())));
        db.completed(s.key,s.paper,s.title,version,signature,s.publisher ? "Crossref" : "Chat2Flow",
                reported != count ? "partial" : count == 0 ? "empty" : "ready",reported,count);
        return s;
    }

    private boolean available(Snapshot snapshot) {
        return Files.isRegularFile(snapshot.data) || snapshot.publisher && db.signature(snapshot.key) != null;
    }

    Map<String,Object> overview(Snapshot s) {
        int citing = s.paper == null || s.paper.isBlank() ? 0 : db.citingCount(s.paper);
        if (!available(s)) return Map.of("title",s.title,"status","missing","total",0,
                "groups",List.of(),"citedByCount",citing,"paperId",s.paper == null ? "" : s.paper);
        var data = new LinkedHashMap<>(db.metadata(s.key));
        data.replace("provenance", "KESearch", "Chat2Flow");
        if (!s.publisher) data.put("jobId", s.data.getParent().getFileName().toString());
        var groups = db.groups(s.key);
        data.put("groups",groups);
        data.put("citedByCount",citing);
        data.put("versionKind",s.publisher ? "crossref-snapshot-sha256" : "pdf-sha256");
        data.put("total",groups.stream().mapToLong(g -> ((Number)g.get("count")).longValue()).sum());
        return data;
    }

    Map<String,Object> citing(String id, String after) {
        if (id.length() > 191 || after.length() > 191)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"文献标识超出范围");
        if (db.catalogTitle(id) == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND,"馆藏中没有这篇文献");
        var page = db.citing(id,after);
        boolean more = page.size() > 12;
        if (more) page = page.subList(0,12);
        return Map.of("items",page,"nextCursor",more ? page.getLast().get("id") : "");
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> page(Snapshot s, String group, String q, int after, int limit, String version) {
        if (version != null && !version.equals(db.version(s.key)))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"书目版本已更新，请重新读取分组");
        if (limit < 1 || limit > 49 || after < 0 || q.length() > 240 || group != null && group.length() > 240)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"分页或检索参数超出范围");
        List<Map<String,Object>> rows = List.of();
        int total = 0;
        if (available(s)) {
            String query = q.strip();
            rows = db.page(s.key,group,query,after,limit+1);
            total = db.count(s.key,group,query);
        }
        boolean more = rows.size() > limit;
        if (more) rows = rows.subList(0,limit);
        for (var row : rows) row.put("evidence",json.readTree(row.get("evidence").toString()));
        Map<String,Object> result = new LinkedHashMap<>();
        result.put("items",rows); result.put("total",total);
        result.put("nextCursor",more ? rows.getLast().get("ordinal") : null);
        return result;
    }
}
