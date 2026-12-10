package org.javacam.workbench;

import org.javacam.processing.WorkerAccess;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Component
class PersonalWorkbenchClassifier {
    private static final int MAX_REPLY_BYTES = 512 * 1024;
    private static final String INVALID_PLAN = "模型返回的目录不完整，请重新整理。";
    private static final Pattern SENTENCE_END = Pattern.compile("(?:[!?。！？]|(?<!\\.)\\.)[”’\"'）)\\]】》]*$");
    private static final String ENGLISH_NUMBERS = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|" +
            "thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|" +
            "seventy|eighty|ninety|hundred|thousand";
    private static final Pattern GUIDE_COUNTS = Pattern.compile(
            "[0-9０-９零〇一二两兩三四五六七八九十百千万萬亿億]+\\s*(?:余|餘|多)?\\s*" +
            "(?:篇|(?:条|條)\\s*(?:综述|綜述|论文|論文|文献|文獻|记录|記錄)|" +
            "(?:个|個|项|項)\\s*(?:主题|主題|分类|分類|方向|分支|类别|類別))|" +
            "\\b(?:[0-9][0-9,.]*|(?:" + ENGLISH_NUMBERS + ")(?:[ -]+(?:and|" + ENGLISH_NUMBERS + ")){0,4})\\s+" +
            "(?:papers?|surveys?|reviews?|articles?|entries|topics?|categories|studies|publications)\\b",
            Pattern.CASE_INSENSITIVE);

    static class Failed extends RuntimeException {
        Failed(String message) { super(message); }
    }

    record Entry(String id, String title, int year, String summary, List<String> topics) {}
    record Request(String title, String description, String instructions, List<Entry> papers) {}
    record PlanLeaf(String label, String scope) {}
    record PlanGroup(String label, String scope, List<PlanLeaf> children) {}
    record Proposal(String id, String label, String description, List<PlanGroup> groups) {}
    private record Plan(List<PlanGroup> groups) {}
    private record SelectedRequest(String title, String description, String instructions, List<Entry> papers, Plan plan) {}
    record GuideSection(String title, String text) {}
    record Guide(String intro, List<GuideSection> sections) {}
    record Organized(PersonalWorkbenchMap.Snapshot directory, Guide guide, String guideError) {}
    private record Child(String label, List<String> paperIds) {}
    private record Group(String label, List<Child> children) {}
    private record GuideRequest(String title, String description, String instructions, List<Entry> papers,
                                List<Group> groups) {}

    private final HttpClient http = WorkerAccess.client();
    private final ObjectMapper json;
    private final URI endpoint;
    private final URI guideEndpoint;
    private final URI plansEndpoint;

    PersonalWorkbenchClassifier(ObjectMapper json, @Value("${javacam.kesearch.url}") String worker) {
        this.json = json;
        this.endpoint = URI.create(worker + "/internal/personal-workbenches/classify");
        this.guideEndpoint = URI.create(worker + "/internal/personal-workbenches/guide");
        this.plansEndpoint = URI.create(worker + "/internal/personal-workbenches/plans");
    }

    Organized organize(String username, String title, String description, String instructions,
                       List<PersonalWorkbenchMap.Paper> papers, Map<String, List<String>> sourceTopics, Proposal choice) {
        var result = send(username, endpoint, new SelectedRequest(title, description, instructions, entries(papers, sourceTopics),
                new Plan(choice.groups())), Duration.ofSeconds(390));
        if (result == null || !result.isObject() || result.size() < 2 || result.size() > 3) throw invalidPlan();
        var directory = apply(title, papers, json.createObjectNode().set("groups", result.path("groups")));
        verifySelectedHierarchy(choice, directory.topics());
        if (result.size() == 3 && result.path("guide").isNull())
            return new Organized(directory, null, guideText(result.path("guideError"), 240));
        if (result.size() != 2) throw invalidGuide();
        return new Organized(directory, readGuide(result.path("guide")), null);
    }

    List<Proposal> propose(String username, String title, String description, String instructions, List<PersonalWorkbenchMap.Paper> papers,
                           Map<String, List<String>> sourceTopics) {
        return readProposals(send(username, plansEndpoint, new Request(title, description, instructions, entries(papers, sourceTopics)),
                Duration.ofSeconds(125)));
    }

    static List<Proposal> readProposals(JsonNode reply) {
        if (reply == null || !reply.isObject() || reply.size() != 1) throw invalidProposals();
        var plans = reply.path("plans");
        if (!plans.isArray() || plans.size() < 2 || plans.size() > 3) throw invalidProposals();
        var options = new ArrayList<Proposal>();
        var optionLabels = new HashSet<String>();
        var hierarchies = new HashSet<Map<String,Set<String>>>();
        for (var option : plans) {
            if (!option.isObject() || option.size() != 3) throw invalidProposals();
            String label = proposalText(option.path("label"), 40);
            if (!optionLabels.add(label.toLowerCase(Locale.ROOT))) throw invalidProposals();
            var groups = option.path("groups");
            if (!groups.isArray() || groups.isEmpty() || groups.size() > 12) throw invalidProposals();
            var roots = new ArrayList<PlanGroup>();
            var hierarchy = new HashMap<String,Set<String>>();
            for (var group : groups) {
                if (!group.isObject() || group.size() != 3) throw invalidProposals();
                String root = proposalText(group.path("label"), 48);
                var children = group.path("children");
                if (!children.isArray() || children.isEmpty() || children.size() > 8) throw invalidProposals();
                var leaves = new ArrayList<PlanLeaf>();
                var childLabels = new HashSet<String>();
                for (var child : children) {
                    if (!child.isObject() || child.size() != 2) throw invalidProposals();
                    String name = proposalText(child.path("label"), 48);
                    if (name.equalsIgnoreCase(root) || !childLabels.add(name.toLowerCase(Locale.ROOT))) throw invalidProposals();
                    leaves.add(new PlanLeaf(name, proposalText(child.path("scope"), 160)));
                }
                if (hierarchy.putIfAbsent(root.toLowerCase(Locale.ROOT), childLabels) != null) throw invalidProposals();
                roots.add(new PlanGroup(root, proposalText(group.path("scope"), 160), List.copyOf(leaves)));
            }
            if (!hierarchies.add(hierarchy)) throw invalidProposals();
            options.add(new Proposal(UUID.randomUUID().toString(), label, proposalText(option.path("description"), 240),
                    List.copyOf(roots)));
        }
        return List.copyOf(options);
    }

    static void verifySelectedHierarchy(Proposal selected, List<PersonalWorkbenchMap.Topic> topics) {
        var names = topics.stream().map(PersonalWorkbenchMap.Topic::nameZh).toList();
        var expected = selected.groups().stream().filter(root -> names.contains(root.label())).toList();
        if (!names.equals(expected.stream().map(PlanGroup::label).toList())) throw invalidPlan();
        for (int index = 0; index < topics.size(); index++) {
            var children = topics.get(index).children().stream().map(PersonalWorkbenchMap.Topic::nameZh).toList();
            var desired = expected.get(index).children().stream().map(PlanLeaf::label).filter(children::contains).toList();
            if (!children.equals(desired)) throw invalidPlan();
        }
    }

    private static String proposalText(JsonNode value, int limit) {
        String text = value.asString("").strip();
        if (!value.isString() || text.isEmpty() || text.codePointCount(0,text.length()) > limit ||
                text.codePoints().anyMatch(Character::isISOControl)) throw invalidProposals();
        return text;
    }

    Guide guide(String username, String title, String description, String instructions, List<PersonalWorkbenchMap.Topic> topics,
                List<PersonalWorkbenchMap.Paper> papers, Map<String, List<String>> sourceTopics) {
        var membership = new HashMap<String,List<String>>();
        for (var paper : papers) {
            for (String topicId : paper.topics()) membership.computeIfAbsent(topicId, ignored -> new ArrayList<>()).add(paper.id());
        }
        var groups = topics.stream().map(topic -> new Group(topic.nameZh(), topic.children().stream()
                .map(child -> new Child(child.nameZh(), membership.getOrDefault(child.id(), List.of()))).toList())).toList();
        var reply = send(username, guideEndpoint, new GuideRequest(title, description, instructions, entries(papers, sourceTopics), groups),
                Duration.ofSeconds(65));
        if (reply == null || !reply.isObject() || reply.size() != 1) throw invalidGuide();
        return readGuide(reply.path("guide"));
    }

    private static List<Entry> entries(List<PersonalWorkbenchMap.Paper> papers, Map<String, List<String>> sourceTopics) {
        return papers.stream().map(paper -> new Entry(paper.id(), paper.title(), paper.year(),
                PersonalWorkbenchMap.shortText(Objects.toString(paper.summary(), ""), 220),
                sourceTopics.getOrDefault(paper.id(), List.of()))).toList();
    }

    private JsonNode send(String username, URI address, Object payload, Duration timeout) {
        try {
            var request = WorkerAccess.authorize(HttpRequest.newBuilder(address), username).timeout(timeout)
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(payload))).build();
            var response = http.send(request, HttpResponse.BodyHandlers.ofInputStream());
            try (var stream = response.body()) {
                byte[] bytes = stream.readNBytes(MAX_REPLY_BYTES + 1);
                if (bytes.length > MAX_REPLY_BYTES) throw invalidPlan();
                var result = json.readTree(bytes);
                if (response.statusCode() != 200) {
                    String error = result == null ? "" : result.path("error").asString("");
                    throw new Failed(error.isBlank() || error.length() > 240 ? "语义整理暂时不可用，请重试。" : error);
                }
                return result;
            }
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new Failed("语义整理已中断，请重试。");
        } catch (IOException | JacksonException error) {
            throw new Failed("暂时无法读取语义整理结果，请重试。");
        }
    }

    static Guide readGuide(JsonNode value) {
        if (!value.isObject() || value.size() != 2) throw invalidGuide();
        String intro = guideText(value.path("intro"), 240);
        var sections = value.path("sections");
        if (!sections.isArray() || sections.size() != 3) throw invalidGuide();
        var guide = new ArrayList<GuideSection>();
        var titles = new HashSet<String>();
        for (var section : sections) {
            if (!section.isObject() || section.size() != 2) throw invalidGuide();
            String title = guideText(section.path("title"), 48);
            if (!titles.add(title)) throw invalidGuide();
            guide.add(new GuideSection(title, guideText(section.path("text"), 420)));
        }
        var result = new Guide(intro, List.copyOf(guide));
        if (!usableGuide(result)) throw invalidGuide();
        return result;
    }

    static boolean usableGuide(Guide guide) {
        return guide != null && completeParagraph(guide.intro()) && guide.sections() != null && guide.sections().size() == 3 &&
                guide.sections().stream().allMatch(item -> !GUIDE_COUNTS.matcher(item.title()).find() && completeParagraph(item.text()));
    }

    private static boolean completeParagraph(String text) {
        return text != null && SENTENCE_END.matcher(text).find() && !GUIDE_COUNTS.matcher(text).find();
    }

    private static String guideText(JsonNode value, int limit) {
        String text = value.asString("").strip();
        if (!value.isString() || text.isEmpty() || text.codePointCount(0,text.length()) > limit ||
                text.codePoints().anyMatch(Character::isISOControl)) throw invalidGuide();
        return text;
    }

    static PersonalWorkbenchMap.Snapshot apply(String title, List<PersonalWorkbenchMap.Paper> papers, JsonNode reply) {
        if (reply == null || !reply.isObject() || reply.size() != 1) throw invalidPlan();
        var groups = reply.path("groups");
        if (!groups.isArray() || groups.isEmpty() || groups.size() > 12) throw invalidPlan();
        Set<String> known = new HashSet<>();
        for (var paper : papers) known.add(paper.id());
        var membership = new HashMap<String, List<String>>();
        var rootLabels = new HashSet<String>();
        var topics = new ArrayList<PersonalWorkbenchMap.Topic>();
        for (var group : groups) {
            String name = label(group, rootLabels);
            var children = group.path("children");
            if (!children.isArray() || children.isEmpty() || children.size() > 8) throw invalidPlan();
            String number = Integer.toString(topics.size() + 1);
            String rootId = semanticId(name);
            var branches = new ArrayList<PersonalWorkbenchMap.Topic>();
            var childLabels = new HashSet<String>();
            int count = 0;
            for (var child : children) {
                String branchName = label(child, childLabels);
                var assigned = child.path("paperIds");
                if (!assigned.isArray() || assigned.isEmpty()) throw invalidPlan();
                String childId = semanticId(rootId + "/" + branchName);
                for (var item : assigned) {
                    String id = item.asString("");
                    if (!item.isString() || !known.contains(id) || membership.putIfAbsent(id, List.of(rootId, childId)) != null)
                        throw invalidPlan();
                }
                count += assigned.size();
                branches.add(new PersonalWorkbenchMap.Topic(childId, branchName, branchName,
                        number + "." + (branches.size() + 1), rootId, assigned.size(), assigned.size(), List.of()));
            }
            topics.add(new PersonalWorkbenchMap.Topic(rootId, name, name, number, null, count, 0, List.copyOf(branches)));
        }
        if (membership.size() != papers.size()) throw invalidPlan();
        var classified = papers.stream().map(paper -> new PersonalWorkbenchMap.Paper(paper.id(), paper.title(), paper.year(),
                paper.url(), paper.pdf(), membership.get(paper.id()), paper.summary(), paper.authors(), paper.venue())).toList();
        return new PersonalWorkbenchMap.Snapshot(title, topics, classified);
    }

    private static String label(JsonNode node, Set<String> labels) {
        var field = node.path("label");
        String name = field.asString("").strip();
        if (!node.isObject() || node.size() != 2 || !field.isString() || name.isEmpty() || name.length() > 48 ||
                name.codePoints().anyMatch(Character::isISOControl) || !labels.add(name.toLowerCase(Locale.ROOT)))
            throw invalidPlan();
        return name;
    }

    private static String semanticId(String label) {
        return "semantic-" + UUID.nameUUIDFromBytes(label.getBytes(StandardCharsets.UTF_8));
    }

    private static Failed invalidPlan() {
        return new Failed(INVALID_PLAN);
    }

    private static Failed invalidProposals() {
        return new Failed("模型未返回可比较的目录方案，请重试。");
    }

    private static Failed invalidGuide() {
        return new Failed("模型未返回可用的工作台导览，请重试。");
    }
}
