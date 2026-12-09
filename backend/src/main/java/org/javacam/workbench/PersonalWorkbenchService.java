package org.javacam.workbench;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

@Service
class PersonalWorkbenchService {
    static final int MAX_SOURCE_BYTES = 512 * 1024;

    record Input(String url, String title, String instructions, String content, String filename, String description) {}
    record Edit(String title, String description) {}
    record PlanChoice(UUID planId) {}
    record Detail(String id, String title, String sourceUrl, Instant createdAt, int topicCount, int paperCount,
                  List<PersonalWorkbenchMap.Topic> topics, List<PersonalWorkbenchMap.Paper> papers,
                  String description, String instructions, int attachmentCount,
                  List<PersonalWorkbenchMapper.Attachment> attachments, String organization, String organizationError,
                  boolean directoryReady, PersonalWorkbenchClassifier.Guide guide,
                  List<PersonalWorkbenchClassifier.Proposal> plans, String selectedPlanId) {}
    private final PersonalWorkbenchMapper storage;
    private final PersonalWorkbenchOrganizationMapper organizations;
    private final PersonalWorkbenchSources sources;
    private final ObjectMapper json;
    private final TransactionTemplate transactions;

    PersonalWorkbenchService(PersonalWorkbenchMapper storage, PersonalWorkbenchOrganizationMapper organizations,
                             PersonalWorkbenchSources sources, ObjectMapper json,
                             PlatformTransactionManager manager) {
        this.storage = storage;
        this.organizations = organizations;
        this.sources = sources;
        this.json = json;
        this.transactions = new TransactionTemplate(manager);
    }

    List<PersonalWorkbenchMapper.Summary> list(String username) {
        return storage.list(username);
    }

    Detail create(String username, Input input, List<MultipartFile> uploads) throws IOException {
        if (input == null) throw bad("请填写工作台资料");
        String url = field(input.url(), 2048, "GitHub 链接过长");
        String title = field(input.title(), 120, "工作台名称最多 120 个字符");
        String description = field(input.description(), 2000, "简介最多 2000 个字符");
        String instructions = field(input.instructions(), 4000, "要求最多 4000 个字符");
        String filename = field(input.filename(), 160, "文件名过长");
        String content = input.content() == null ? "" : input.content();
        if (!url.isEmpty() && !content.isBlank()) throw bad("请提交 GitHub 链接或文本清单");
        if (url.isEmpty() && content.isBlank() && title.isEmpty() && description.isEmpty()
                && instructions.isEmpty() && uploads.isEmpty()) throw bad("请填写工作台资料");
        if (content.getBytes(StandardCharsets.UTF_8).length > MAX_SOURCE_BYTES)
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "清单需在 512 KiB 以内");
        var files = PersonalWorkbenchAttachments.receive(uploads);
        String sourceUrl = "";
        PersonalWorkbenchMap.Snapshot map;
        if (!url.isEmpty()) {
            var source = sources.github(url);
            sourceUrl = source.url();
            if (title.isEmpty()) title = source.title();
            map = PersonalWorkbenchMap.parse(source.content(), source.filename(), instructions);
        } else if (!content.isBlank()) {
            if (!filename.isEmpty() && !filename.toLowerCase(Locale.ROOT).matches(".*\\.(md|markdown|txt|csv)"))
                throw bad("工作台支持 Markdown、CSV 和纯文本清单");
            map = PersonalWorkbenchMap.parse(content, filename, instructions);
        } else {
            var textSources = files.stream().map(PersonalWorkbenchAttachments.File::textSource)
                    .filter(Objects::nonNull).toList();
            map = PersonalWorkbenchMap.fromAttachments(textSources, instructions);
        }
        if (title.isEmpty()) title = PersonalWorkbenchMap.shortText(map.title(), 120);
        if (title.isEmpty() && !files.isEmpty())
            title = PersonalWorkbenchMap.shortText(files.getFirst().metadata().name().replaceFirst("\\.[^.]+$", ""), 120);
        if (title.isEmpty()) title = "我的工作台";
        var metadata = files.stream().map(PersonalWorkbenchAttachments.File::metadata).toList();
        var saved = new WorkbenchSnapshot(map.title(), map.topics(), map.papers(), description, instructions, metadata.size(), null, null);
        var stored = new PersonalWorkbenchMapper.Stored(UUID.randomUUID().toString(), title, sourceUrl, Instant.now(),
                map.topics().size(), map.papers().size(), json.writeValueAsString(saved));
        transactions.executeWithoutResult(status -> {
            storage.create(username, stored);
            for (int index = 0; index < files.size(); index++) {
                var file = files.get(index);
                storage.attach(stored.id(), index, file.metadata(), file.bytes());
            }
            if (!map.papers().isEmpty()) organizations.enqueue(stored.id());
        });
        var organization = map.papers().isEmpty() ? null : new PersonalWorkbenchOrganizationMapper.Status("queued", null);
        return detail(stored, saved, metadata, organization, null);
    }

    Detail detail(String username, UUID id) {
        // Read the state and the map from one snapshot while a worker may be publishing a new directory.
        return transactions.execute(status -> {
            var stored = owned(username, id);
            var saved = map(stored);
            var organization = organizations.status(stored.id());
            if (needsPreparation(stored, saved, organization)) {
                stored = storage.lock(username, id.toString());
                if (stored == null) throw missing();
                saved = map(stored);
                organization = organizations.lockStatus(stored.id());
                if (needsPreparation(stored, saved, organization)) {
                    organizations.enqueue(stored.id());
                    organization = new PersonalWorkbenchOrganizationMapper.Status("queued", null);
                }
            }
            var draft = stored.paperCount() == 0 ? null : organizations.draft(stored.id());
            return detail(stored, saved, storage.attachments(username, stored.id()), organization, draft);
        });
    }

    private static boolean needsPreparation(PersonalWorkbenchMapper.Stored stored, WorkbenchSnapshot map,
                                            PersonalWorkbenchOrganizationMapper.Status organization) {
        return stored.paperCount() > 0 && !PersonalWorkbenchClassifier.usableGuide(map.guide()) &&
                (organization == null || organization.state().equals("semantic"));
    }

    String organize(String username, UUID id) {
        return transactions.execute(status -> {
            var stored = storage.lock(username, id.toString());
            if (stored == null) throw missing();
            if (stored.paperCount() == 0) throw bad("工作台需要有综述条目才能整理目录");
            if (PersonalWorkbenchClassifier.usableGuide(map(stored).guide())) return "semantic";
            organizations.enqueue(stored.id());
            return organizationState(organizations.lockStatus(stored.id()));
        });
    }

    String confirmPlan(String username, UUID id, PlanChoice input) {
        return transactions.execute(status -> {
            var stored = storage.lock(username, id.toString());
            if (stored == null) throw missing();
            if (input == null || input.planId() == null) throw bad("请选择一个目录方案");
            var organization = organizations.lockStatus(stored.id());
            var draft = organizations.draft(stored.id());
            if (draft == null) throw planConflict();
            String planId = input.planId().toString();
            if (draft.selectedId() != null) {
                if (!draft.selectedId().equals(planId)) throw planConflict();
                return organizationState(organization);
            }
            if (!organizationState(organization).equals("awaiting_selection")) throw planConflict();
            if (draft.plans(json).stream().noneMatch(plan -> plan.id().equals(planId))) throw planConflict();
            if (organizations.confirm(stored.id(), draft.draftId(), planId) == 0) throw planConflict();
            return "queued";
        });
    }

    void edit(String username, UUID id, Edit input) {
        if (input == null || input.title() == null || input.description() == null) throw bad("请填写工作台名称和简介");
        String title = field(input.title(), 120, "工作台名称最多 120 个字符");
        String description = field(input.description(), 2000, "简介最多 2000 个字符");
        if (title.isEmpty()) throw bad("工作台名称不能为空");
        if (storage.edit(username, id.toString(), title, description) == 0) throw missing();
    }

    PersonalWorkbenchSources.Preview preview(String username, UUID id, String paperId) {
        var stored = owned(username, id);
        var saved = map(stored);
        if (stored.paperCount() > 0 && !saved.semanticDirectory())
            throw new ResponseStatusException(HttpStatus.CONFLICT, "请等待语义目录生成后再预览综述");
        var paper = saved.papers().stream().filter(item -> item.id().equals(paperId)).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "未在此工作台找到这篇综述"));
        return sources.preview(paper);
    }

    void delete(String username, UUID id) {
        if (storage.delete(username, id.toString()) == 0) throw missing();
    }

    private PersonalWorkbenchMapper.Stored owned(String username, UUID id) {
        var stored = storage.read(username, id.toString());
        if (stored == null) throw missing();
        return stored;
    }

    private WorkbenchSnapshot map(PersonalWorkbenchMapper.Stored stored) {
        return WorkbenchSnapshot.read(json, stored);
    }

    private Detail detail(PersonalWorkbenchMapper.Stored stored, WorkbenchSnapshot map,
                          List<PersonalWorkbenchMapper.Attachment> attachments,
                          PersonalWorkbenchOrganizationMapper.Status organization,
                          PersonalWorkbenchOrganizationMapper.Draft draft) {
        boolean ready = stored.paperCount() == 0 || map.semanticDirectory();
        String state = organizationState(organization);
        return new Detail(stored.id(), stored.title(), stored.sourceUrl(), stored.createdAt(), ready ? stored.topicCount() : 0,
                stored.paperCount(), ready ? map.topics() : List.of(), ready ? map.papers() : List.of(), Objects.toString(map.description(), ""),
                Objects.toString(map.instructions(), ""), attachments.size(), attachments,
                state, organization == null ? null : organization.error(),
                ready, PersonalWorkbenchClassifier.usableGuide(map.guide()) ? map.guide() : null,
                state.equals("awaiting_selection") && draft != null ? draft.plans(json) : List.of(),
                draft == null ? null : draft.selectedId());
    }

    private static String organizationState(PersonalWorkbenchOrganizationMapper.Status organization) {
        if (organization == null) return "source";
        return PersonalWorkbenchOrganizationMapper.AWAITING_CHOICE.equals(organization.state())
                ? "awaiting_selection" : organization.state();
    }

    private static String field(String input, int max, String message) {
        String value = input == null ? "" : input.strip();
        if (value.length() > max) throw bad(message);
        return value;
    }

    private static ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "未找到这个工作台");
    }

    private static ResponseStatusException planConflict() {
        return new ResponseStatusException(HttpStatus.CONFLICT, "目录方案已更新，请查看当前状态。");
    }

    static ResponseStatusException bad(String error) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, error);
    }
}
