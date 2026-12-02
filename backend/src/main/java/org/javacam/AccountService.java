package org.javacam;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Map;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

@Service
class AccountService {
    private final AccountMapper db;
    private final PasswordEncoder encoder;
    private final LibraryFiles files;
    private final ObjectMapper json;

    AccountService(AccountMapper db, PasswordEncoder encoder, LibraryFiles files, ObjectMapper json) {
        this.db = db; this.encoder = encoder; this.files = files; this.json = json;
    }

    void register(String username,String password) {
        if (username == null || !username.matches("[\\p{L}0-9._-]{2,48}") || password == null ||
                password.length() < 8 || password.getBytes(StandardCharsets.UTF_8).length > 72)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"用户名需 2–48 个字符，密码至少 8 个字符且不超过 72 字节");
        try { db.register(username,encoder.encode(password)); }
        catch (DuplicateKeyException e) { throw new ResponseStatusException(HttpStatus.CONFLICT,"用户名已被使用"); }
    }

    private record Document(String version, int pages) {}
    private Document edition(String job) throws IOException {
        var folder = files.job(job);
        var pdf = folder.resolve("source.pdf");
        if (!Files.isRegularFile(pdf) || !Files.isRegularFile(folder.resolve("reader.json")))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"请等待原文与页码准备完成");
        String current = LibraryFiles.documentVersion(pdf);
        var pack = folder.resolve("reading/survey.json");
        if (Files.isRegularFile(pack)) {
            var source = json.readTree(pack.toFile()).path("source");
            String version = Bibliography.field(source,"source_sha256");
            if (!version.isBlank() && !version.equals(current))
                throw new ResponseStatusException(HttpStatus.CONFLICT,"精读包与原件版本不一致，无法写入阅读进度");
            if (version.equals(current)) return new Document(current,source.path("pdf_pages").asInt(0));
        }
        return new Document(current,json.readTree(folder.resolve("reader.json").toFile()).path("pages").asInt(0));
    }

    Map<String,Object> read(String name,String job) throws IOException {
        Document document;
        try {
            document = edition(job);
        } catch (ResponseStatusException unavailable) {
            if (unavailable.getStatusCode().equals(HttpStatus.NOT_FOUND))
                return latestRecord(name,job,unavailable);
            throw unavailable;
        }
        var saved = db.read(name,job,document.version);
        return saved == null ? Map.of("page",0,"note","","documentVersion",document.version) : saved;
    }

    Map<String,Object> readRetired(String name,String job) {
        return latestRecord(name,job,new ResponseStatusException(HttpStatus.GONE,JobAccess.RETIRED_MESSAGE));
    }

    private Map<String,Object> latestRecord(String name,String job,ResponseStatusException unavailable) {
        var saved = db.latestRecord(name,job);
        if (saved == null) throw unavailable;
        return saved;
    }

    void save(String name,String job,String version,int page,String note) throws IOException {
        var document = edition(job);
        if (!document.version.equals(version)) throw new ResponseStatusException(HttpStatus.CONFLICT,"文档版本已更新，请重新打开阅读记录");
        if (page < 1 || page > document.pages || note == null || note.length() > 8000)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"页码或笔记长度无效");
        db.save(name,job,version,page,note);
    }
}
