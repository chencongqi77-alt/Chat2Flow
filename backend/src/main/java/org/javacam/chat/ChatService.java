package org.javacam.chat;

import org.javacam.document.JobAccess;
import org.javacam.document.LibraryFiles;

import java.io.IOException;
import java.time.Instant;
import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
class ChatService {
    record Attachment(String id, String name, String mimeType, String url) {}
    record Message(long cursor, String id, String role, String text, String skill, JsonNode sectionIds, List<Attachment> images,
                   JsonNode sources, String status, String error, Instant createdAt) {}
    record Detail(String id, String title, Instant createdAt, Instant updatedAt, boolean sourceCurrent, List<Message> messages, long nextCursor, boolean hasMore) {
        boolean pending() {
            return !messages.isEmpty() && Set.of("queued","running").contains(messages.getLast().status());
        }
    }

    private final ChatMapper db;
    private final LibraryFiles files;
    private final JobAccess access;
    private final ObjectMapper json;

    ChatService(ChatMapper db, LibraryFiles files, JobAccess access, ObjectMapper json) {
        this.db = db; this.files = files; this.access = access; this.json = json;
    }

    List<ChatMapper.Summary> list(String user, String job) { return db.list(user, job); }

    @Transactional
    public String rename(String user, String job, UUID id, String value) {
        var chat = db.lock(user, job, id.toString());
        if (chat == null) throw missing();
        String title = ChatInput.checkedTitle(value);
        if (!title.equals(chat.title())) db.rename(chat.seq(), title);
        return title;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Detail detail(String user, String job, UUID id) {
        var chat = db.chat(user, job, id.toString());
        if (chat == null) throw missing();
        return view(job, chat, files.isCurrent(job, chat.version()));
    }

    record Status(String turnId, String status, boolean sourceCurrent) {}

    Status status(String user, String job, UUID id) {
        var latest = db.latest(user, job, id.toString());
        if (latest == null) throw missing();
        return new Status(latest.turnId(), latest.status(), files.isCurrent(job, latest.version()));
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Detail page(String user, String job, UUID id, Long after, Long before, int limit) {
        if (after != null && before != null || limit < 1 || limit > 100 ||
                after != null && after < 0 || before != null && before < 0)
            throw ChatInput.bad("消息游标或分页大小无效");
        var chat = db.chat(user, job, id.toString());
        if (chat == null) throw missing();
        long cursor = before != null ? before : after == null ? 0 : after;
        var rows = before == null ? db.after(chat.seq(), cursor, limit + 1) : db.before(chat.seq(), cursor, limit + 1);
        boolean more = rows.size() > limit;
        if (more) rows = rows.subList(0, limit);
        long next = rows.isEmpty() ? cursor : rows.getLast().seq();
        if (before != null) rows = rows.reversed();
        return view(job, chat, files.isCurrent(job, chat.version()), rows, next, more);
    }

    ChatMapper.ImageFile image(String user, String job, UUID id, UUID image) {
        var file = db.download(user, job, id.toString(), image.toString());
        if (file == null) throw missing();
        return file;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Detail send(String user, String job, String guestOwner, ChatInput input, boolean incremental) throws IOException {
        var message = input.check(json);
        String turnId = input.requestId().toString();
        String id = input.chatId() == null ? turnId : input.chatId().toString();
        String version = null;
        if (input.chatId() == null && db.chat(user, job, id) == null) {
            version = files.readyVersion(job);
            access.claimForAccount(job, user, guestOwner);
            db.create(user, job, id, version, input.initialTitle() == null ? title(message) : ChatInput.checkedTitle(input.initialTitle()));
        }
        var chat = db.lock(user, job, id);
        if (chat == null) throw missing();
        var existing = db.turn(chat.seq(), turnId);
        if (existing != null) {
            if (!existing.hash().equals(message.hash()))
                throw new ResponseStatusException(HttpStatus.CONFLICT, "该请求编号已用于另一条消息");
            return incremental ? view(job, chat, files.isCurrent(job, chat.version()), List.of(existing), existing.seq(), false)
                    : view(job, chat, files.isCurrent(job, chat.version()));
        }
        if (db.active(chat.seq()) > 0)
            throw new ResponseStatusException(HttpStatus.CONFLICT, "请等待上一条回复完成后继续提问");
        if (version == null && !files.isCurrent(job, chat.version()))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "综述原件已变更，请为当前版本新建对话");
        if (!message.sections().isEmpty()) {
            var sections = new HashSet<String>();
            for (var section : json.readTree(files.job(job).resolve("reader.json").toFile()).path("sections"))
                sections.add(section.path("id").asString(""));
            if (!sections.containsAll(message.sections())) throw ChatInput.bad("所引用的章节不属于当前综述");
        }
        db.append(chat.seq(), turnId, message.hash(), message.text(), message.skill(), json.writeValueAsString(message.sections()));
        var appended = db.turn(chat.seq(), turnId);
        long turn = appended.seq();
        for (int i = 0; i < message.images().size(); i++) {
            var image = message.images().get(i);
            db.image(UUID.randomUUID().toString(), turn, i, image.name(), image.mimeType(), image.bytes());
        }
        db.touch(chat.seq());
        var updated = db.chat(user, job, id);
        return incremental ? view(job, updated, true, List.of(appended), turn, false) : view(job, updated, true);
    }

    private String title(ChatInput.Checked input) {
        String label = input.text().replaceAll("\\s+", " ");
        if (label.isBlank()) return input.skill() != null ? "生成简述" : input.images().isEmpty() ? "章节讨论" : "图片讨论";
        return label.substring(0, label.offsetByCodePoints(0, Math.min(48, label.codePointCount(0, label.length()))));
    }

    private Detail view(String job, ChatMapper.Chat chat, boolean current) {
        var turns = db.turns(chat.seq());
        return view(job, chat, current, turns, turns.isEmpty() ? 0 : turns.getLast().seq(), false);
    }

    private Detail view(String job, ChatMapper.Chat chat, boolean current, List<ChatMapper.Turn> turns, long next, boolean more) {
        String prefix = "/api/jobs/" + job + "/chats/" + chat.id() + "/attachments/";
        Map<Long,List<Attachment>> images = new HashMap<>();
        var attachments = turns.isEmpty() ? List.<ChatMapper.ImageInfo>of() : db.images(chat.seq(), turns.getFirst().seq(), turns.getLast().seq());
        for (var item : attachments) {
            images.computeIfAbsent(item.turn(), k -> new ArrayList<>())
                    .add(new Attachment(item.id(), item.name(), item.mimeType(), prefix + item.id()));
        }
        var messages = new ArrayList<Message>();
        var empty = json.createArrayNode();
        for (var turn : turns) {
            messages.add(new Message(turn.seq(), turn.id(), "user", turn.prompt(), turn.skill(), json.readTree(turn.sectionIds()),
                    images.getOrDefault(turn.seq(), List.of()), empty, "ready", null, turn.createdAt()));
            messages.add(new Message(turn.seq(), turn.id() + "-assistant", "assistant", turn.answer() == null ? "" : turn.answer(),
                    null, empty, List.of(), turn.sources() == null ? empty : json.readTree(turn.sources()), turn.status(),
                    turn.error(), turn.finishedAt() == null ? turn.createdAt() : turn.finishedAt()));
        }
        return new Detail(chat.id(),chat.title(),chat.createdAt(),chat.updatedAt(),current,messages,next,more);
    }

    private ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "未找到当前综述下的对话或附件");
    }
}
