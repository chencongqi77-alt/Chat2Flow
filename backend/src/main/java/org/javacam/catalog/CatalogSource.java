package org.javacam.catalog;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/** The reviewed index and taxonomy packaged directly from SurveyLibrary. */
@Component
public class CatalogSource {
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Topic(String id, String name, String name_zh, String number, String part,
                 List<Topic> children, List<String> recommended) {}
    private record IndexTopic(String id, String name, String name_zh, String number, String part,
                              List<IndexTopic> children, List<String> recommended, List<String> aliases) {}
    record Paper(String id, String title, int year, String url, String pdf, List<String> topics, List<String> labels) {
        Paper { labels = labels == null ? List.of() : List.copyOf(labels); }
        Paper(String id, String title, int year, String url, String pdf, List<String> topics) {
            this(id, title, year, url, pdf, topics, List.of());
        }
    }

    final String fingerprint;
    final List<Topic> taxonomy;
    final List<Paper> papers;
    final Set<String> paperIds;
    final Map<String,String> aliases;
    final Map<String,CatalogEvidence> evidence;
    final Map<String,String> paperAliases;

    CatalogSource(ObjectMapper json) throws IOException, NoSuchAlgorithmException {
        byte[] taxonomyFile = resource("taxonomy.json");
        byte[] indexFile = resource("index.json");
        var topicIds = new HashSet<String>();
        var topicAliases = new HashMap<String,String>();
        var roots = json.readValue(taxonomyFile, IndexTopic[].class);
        taxonomy = Arrays.stream(roots).map(root -> topic(root,topicIds,topicAliases)).toList();
        if (taxonomy.isEmpty() || !Collections.disjoint(topicIds,topicAliases.keySet()))
            throw new IllegalStateException("馆藏分类目录或别名无效");
        aliases = Map.copyOf(topicAliases);

        var entries = json.readValue(indexFile, CatalogEntry[].class);
        var ids = new HashSet<String>();
        var byPaper = new HashMap<String,CatalogEvidence>();
        var identifiers = new HashMap<String,String>();
        var records = new ArrayList<Paper>();
        for (var entry : entries) {
            if (entry == null) throw new IllegalStateException("馆藏题录缺失");
            entry.validate();
            if (!ids.add(entry.id()) || !topicIds.containsAll(entry.topics()))
                throw new IllegalStateException("重复的馆藏编号或未知分类 " + entry.id());
            records.add(entry.paper());
            var paperEvidence = entry.evidence();
            if (paperEvidence != null) byPaper.put(entry.id(),paperEvidence);
            indexIdentifiers(identifiers,entry);
        }
        if (records.isEmpty()) throw new IllegalStateException("馆藏题录为空");
        papers = List.copyOf(records);
        paperIds = Set.copyOf(ids);
        evidence = Map.copyOf(byPaper);
        paperAliases = Map.copyOf(identifiers);

        var digest = MessageDigest.getInstance("SHA-256");
        digest.update("catalog-v6\0".getBytes(StandardCharsets.UTF_8));
        for (byte[] file : List.of(taxonomyFile,indexFile)) {
            digest.update(file);
            digest.update((byte)0);
        }
        fingerprint = HexFormat.of().formatHex(digest.digest());
    }

    public boolean containsPaper(String id) { return paperIds.contains(id); }

    private static Topic topic(IndexTopic node, Set<String> ids, Map<String,String> aliases) {
        if (node.id() == null || node.id().isBlank() || !ids.add(node.id()))
            throw new IllegalStateException("馆藏分类编号缺失或重复");
        if (node.aliases() != null) {
            for (String alias : node.aliases())
                if (alias == null || alias.isBlank() || aliases.putIfAbsent(alias,node.id()) != null)
                    throw new IllegalStateException("馆藏分类别名缺失或重复 " + node.id());
        }
        var children = node.children() == null ? null :
                node.children().stream().map(child -> topic(child,ids,aliases)).toList();
        return new Topic(node.id(),node.name(),node.name_zh(),node.number(),node.part(),children,node.recommended());
    }

    private static void indexIdentifiers(Map<String,String> identifiers, CatalogEntry entry) {
        if (entry.arxivId() != null) {
            addIdentifier(identifiers,entry.arxivId(),entry.id());
            addIdentifier(identifiers,"arxiv:" + entry.arxivId(),entry.id());
        }
        if (entry.doi() != null) {
            String doi = entry.doi().toLowerCase(Locale.ROOT);
            identifiers.put(doi,entry.id());
            identifiers.put("doi:" + doi,entry.id());
            identifiers.put("https://doi.org/" + doi,entry.id());
        }
        if (entry.alternateTitles() != null)
            for (String title : entry.alternateTitles()) identifiers.put(title.toLowerCase(Locale.ROOT),entry.id());
        if (entry.sourceRecordId() != null) {
            addIdentifier(identifiers,entry.sourceRecordId(),entry.id());
            addIdentifier(identifiers,entry.url(),entry.id());
            for (String identifier : entry.identifiers()) {
                addIdentifier(identifiers,identifier,entry.id());
                if (identifier.startsWith("acl:")) addIdentifier(identifiers,identifier.substring(4),entry.id());
            }
            for (var link : entry.sourceUrls()) addIdentifier(identifiers,link.url(),entry.id());
        }
    }

    private static void addIdentifier(Map<String,String> keys, String value, String id) {
        keys.putIfAbsent(value.toLowerCase(Locale.ROOT),id);
    }

    private static byte[] resource(String filename) throws IOException {
        String directory = System.getenv("CHAT2FLOW_CATALOG_DIR");
        if (directory != null && !directory.isBlank())
            return java.nio.file.Files.readAllBytes(java.nio.file.Path.of(directory, filename));
        return new ClassPathResource("catalog/" + filename).getContentAsByteArray();
    }
}
