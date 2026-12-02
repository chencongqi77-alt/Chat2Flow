package org.javacam;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/** Applies the project's reviewed classifications to the pinned SurveyLibrary. */
@Component
class CatalogSource {
    private static final Set<Integer> EXCLUDED_YEARS = Set.of(2020, 2021);

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Topic(String id, String name, String name_zh, String number, String part,
                 List<Topic> children, List<String> recommended) {}
    record Paper(String id, String title, int year, String url, String pdf, List<String> topics, List<String> labels) {
        Paper { labels = labels == null ? List.of() : List.copyOf(labels); }
        Paper(String id, String title, int year, String url, String pdf, List<String> topics) {
            this(id, title, year, url, pdf, topics, List.of());
        }
    }
    record NewTopic(String parentId, String id, String name, String name_zh) {}
    record Refinements(List<NewTopic> topics, Map<String,Map<String,List<String>>> assignments) {}

    final String fingerprint;
    final List<Topic> taxonomy;
    final List<Paper> papers;
    final Set<String> paperIds;
    private final Set<String> excludedPaperIds;
    final Map<String,String> aliases;
    final Map<String,CatalogSupplement.Entry> supplement;
    final Map<String,String> paperAliases;

    CatalogSource(ObjectMapper json) throws IOException, NoSuchAlgorithmException {
        byte[] taxonomyFile = resource("taxonomy.json");
        byte[] indexFile = resource("index.json");
        byte[] refinementsFile = resource("refinements.json");
        byte[] migrationFile = resource("taxonomy-migration.json");
        byte[] supplementFile = resource("surveys-2026.json");
        byte[] batch2File = resource("surveys-2026-batch2.json");
        var refinements = json.readValue(refinementsFile, Refinements.class);
        var previousTaxonomy = addTopics(json.readValue(taxonomyFile, Topic[].class), refinements.topics());
        var previousPapers = applyAssignments(json.readValue(indexFile, Paper[].class), previousTaxonomy, refinements.assignments());
        var migration = json.readValue(migrationFile, CatalogTaxonomyMigration.class);
        var migratedTaxonomy = migration.taxonomy(previousTaxonomy);
        aliases = migration.topicAliases();
        var entries = new ArrayList<>(CatalogSupplement.read(supplementFile, json));
        entries.addAll(CatalogSupplement.read(batch2File, json));
        var curatedPapers = CatalogSupplement.apply(migration.papers(previousPapers, migratedTaxonomy), migratedTaxonomy, entries);
        excludedPaperIds = Set.copyOf(curatedPapers.stream().filter(paper -> EXCLUDED_YEARS.contains(paper.year()))
                .map(Paper::id).toList());
        papers = curatedPapers.stream().filter(paper -> !excludedPaperIds.contains(paper.id())).toList();
        paperIds = Set.copyOf(papers.stream().map(Paper::id).toList());
        taxonomy = migratedTaxonomy.stream().map(this::filterRecommendations).toList();

        var byId = new LinkedHashMap<String,CatalogSupplement.Entry>();
        var identifiers = new HashMap<String,String>();
        for (var entry : entries) {
            if (excludedPaperIds.contains(entry.id())) continue;
            byId.put(entry.id(), entry);
            if (entry.arxivId() != null) {
                addIdentifier(identifiers, entry.arxivId(), entry.id());
                addIdentifier(identifiers, "arxiv:" + entry.arxivId(), entry.id());
            }
            if (entry.doi() != null) {
                String doi = entry.doi().toLowerCase(Locale.ROOT);
                identifiers.put(doi, entry.id());
                identifiers.put("doi:" + doi, entry.id());
                identifiers.put("https://doi.org/" + doi, entry.id());
            }
            for (String title : entry.alternateTitles()) identifiers.put(title.toLowerCase(Locale.ROOT), entry.id());
            if (entry.sourceRecordId() != null) {
                addIdentifier(identifiers, entry.sourceRecordId(), entry.id());
                addIdentifier(identifiers, entry.url(), entry.id());
                for (String identifier : entry.identifiers()) {
                    addIdentifier(identifiers, identifier, entry.id());
                    if (identifier.startsWith("acl:")) addIdentifier(identifiers, identifier.substring(4), entry.id());
                }
                for (var link : entry.sourceUrls()) addIdentifier(identifiers, link.url(), entry.id());
            }
        }
        supplement = Map.copyOf(byId);
        paperAliases = Map.copyOf(identifiers);

        var digest = MessageDigest.getInstance("SHA-256");
        digest.update("catalog-v5\0".getBytes(StandardCharsets.UTF_8));
        for (byte[] file : List.of(taxonomyFile, indexFile, refinementsFile, migrationFile, supplementFile, batch2File)) {
            digest.update(file);
            digest.update((byte)0);
        }
        fingerprint = HexFormat.of().formatHex(digest.digest());
    }

    private Topic filterRecommendations(Topic topic) {
        var children = topic.children() == null ? null : topic.children().stream().map(this::filterRecommendations).toList();
        var recommended = topic.recommended() == null ? null
                : topic.recommended().stream().filter(id -> !excludedPaperIds.contains(id)).toList();
        return new Topic(topic.id(), topic.name(), topic.name_zh(), topic.number(), topic.part(), children, recommended);
    }

    private static void addIdentifier(Map<String,String> keys, String value, String id) {
        keys.putIfAbsent(value.toLowerCase(Locale.ROOT), id);
    }

    private static byte[] resource(String filename) throws IOException {
        return new ClassPathResource("catalog/" + filename).getContentAsByteArray();
    }

    private static List<Topic> addTopics(Topic[] roots, List<NewTopic> additions) {
        var rootsById = new HashMap<String,Topic>();
        var childrenByRoot = new HashMap<String,List<Topic>>();
        for (var root : roots) {
            rootsById.put(root.id(), root);
            childrenByRoot.put(root.id(), new ArrayList<>(root.children()));
        }
        for (var topic : additions) {
            var root = rootsById.get(topic.parentId());
            if (root == null)
                throw new IllegalStateException("找不到新增分类的一级主题 " + topic.parentId());
            var children = childrenByRoot.get(root.id());
            children.add(new Topic(topic.id(), topic.name(), topic.name_zh(),
                    Integer.parseInt(root.number()) + "." + (children.size()+1), null, null, List.of()));
        }
        return Arrays.stream(roots).map(root -> new Topic(root.id(), root.name(), root.name_zh(),
                root.number(), root.part(), List.copyOf(childrenByRoot.get(root.id())), root.recommended())).toList();
    }

    private static List<Paper> applyAssignments(Paper[] index, List<Topic> taxonomy,
                                                Map<String,Map<String,List<String>>> assignments) {
        var byId = new LinkedHashMap<String,Paper>();
        for (var paper : index)
            if (paper.id() == null || byId.putIfAbsent(paper.id(), paper) != null)
                throw new IllegalStateException("馆藏论文编号缺失或重复");

        var roots = new HashMap<String,Set<String>>();
        for (var topic : taxonomy)
            roots.put(topic.id(), new HashSet<>(topic.children().stream().map(Topic::id).toList()));
        for (var entry : assignments.entrySet()) {
            var rootId = entry.getKey();
            var children = roots.get(rootId);
            if (children == null)
                throw new IllegalStateException("找不到归类的一级主题 " + rootId);
            for (var change : entry.getValue().entrySet()) {
                var paper = byId.get(change.getKey());
                var topics = change.getValue();
                if (paper == null || !paper.topics().contains(rootId) || topics.isEmpty()
                        || !children.containsAll(topics))
                    throw new IllegalStateException("无效的二级归类 " + rootId + " / " + change.getKey());
                var updated = new LinkedHashSet<String>();
                for (var id : paper.topics()) {
                    if (rootId.equals(id)) updated.addAll(topics);
                    else updated.add(id);
                }
                byId.put(paper.id(), new Paper(paper.id(), paper.title(), paper.year(), paper.url(), paper.pdf(),
                        List.copyOf(updated)));
            }
        }
        for (var paper : byId.values()) {
            if (paper.topics().isEmpty())
                throw new IllegalStateException("论文缺少分类 " + paper.id());
            for (var id : paper.topics()) {
                var children = roots.get(id);
                if (children != null && Collections.disjoint(children, paper.topics()))
                    throw new IllegalStateException("论文缺少二级分类 " + id + " / " + paper.id());
            }
        }
        return List.copyOf(byId.values());
    }
}
