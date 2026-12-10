package org.javacam.workbench;

import java.util.Objects;
import java.util.UUID;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

@Service
class WorkbenchOrganizationWorker {
    private final PersonalWorkbenchMapper storage;
    private final PersonalWorkbenchOrganizationMapper organizations;
    private final PersonalWorkbenchClassifier classifier;
    private final ObjectMapper json;
    private final TransactionTemplate transactions;

    WorkbenchOrganizationWorker(PersonalWorkbenchMapper storage, PersonalWorkbenchOrganizationMapper organizations,
                                PersonalWorkbenchClassifier classifier, ObjectMapper json, TransactionTemplate transactions) {
        this.storage = storage;
        this.organizations = organizations;
        this.classifier = classifier;
        this.json = json;
        this.transactions = transactions;
    }

    @Scheduled(fixedDelayString = "${javacam.workbenches.organization.poll-ms:2000}")
    void organizeNext() {
        var task = organizations.next();
        if (task == null) return;
        String lease = UUID.randomUUID().toString();
        if (organizations.claim(task.id(), lease) != 1) return;
        try {
            var stored = storage.read(task.username(), task.id());
            if (stored == null) return;
            var saved = WorkbenchSnapshot.read(json, stored);
            var hints = saved.hints();
            String description = Objects.toString(saved.description(), "");
            String instructions = Objects.toString(saved.instructions(), "");
            boolean hasDirectory = saved.semanticDirectory();
            var draft = hasDirectory ? null : organizations.draft(task.id());
            if (!hasDirectory && (draft == null || draft.selectedId() == null)) {
                var plans = classifier.propose(task.username(), stored.title(), description, instructions, saved.papers(), hints);
                transactions.executeWithoutResult(transaction -> {
                    if (organizations.awaitSelection(task.id(), lease) == 1)
                        organizations.saveDraft(task.id(), UUID.randomUUID().toString(), json.writeValueAsString(plans));
                });
                return;
            }
            var result = hasDirectory
                    ? new PersonalWorkbenchClassifier.Organized(
                            new PersonalWorkbenchMap.Snapshot(saved.title(), saved.topics(), saved.papers()),
                            classifier.guide(task.username(), stored.title(), description, instructions, saved.topics(), saved.papers(), hints), null)
                    : classifier.organize(task.username(), stored.title(), description, instructions, saved.papers(), hints, selectedPlan(draft));
            transactions.executeWithoutResult(transaction -> {
                var latest = storage.lock(task.username(), task.id());
                if (latest == null) return;
                var current = WorkbenchSnapshot.read(json, latest);
                var directory = result.directory();
                var updated = new WorkbenchSnapshot(current.title(), directory.topics(), directory.papers(), current.description(),
                        current.instructions(), current.attachmentCount(), hints, result.guide());
                if (storage.replaceDirectory(task.username(), task.id(), directory.topics().size(), json.writeValueAsString(updated)) != 1 ||
                        organizations.finish(task.id(), lease, result.guide() == null ? "failed" : "semantic", result.guideError()) != 1)
                    transaction.setRollbackOnly();
            });
        } catch (PersonalWorkbenchClassifier.Failed error) {
            organizations.finish(task.id(), lease, "failed", error.getMessage());
        } catch (RuntimeException error) {
            organizations.finish(task.id(), lease, "failed", "暂时无法保存语义目录，请重试。");
        }
    }

    private PersonalWorkbenchClassifier.Proposal selectedPlan(PersonalWorkbenchOrganizationMapper.Draft draft) {
        return draft.plans(json).stream().filter(plan -> plan.id().equals(draft.selectedId())).findFirst()
                .orElseThrow(() -> new PersonalWorkbenchClassifier.Failed("无法读取已确认的目录方案。"));
    }
}
