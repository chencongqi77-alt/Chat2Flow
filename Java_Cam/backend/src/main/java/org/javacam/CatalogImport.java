package org.javacam;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.function.Consumer;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/** The index and taxonomy in the jar come from the same pinned checkout as the PDF worker. */
@Service
class CatalogImport implements SmartInitializingSingleton {
    record SourceTopic(String id, String name, String name_zh, String number, String part,
                       List<SourceTopic> children, List<String> recommended) {}
    record SourcePaper(String id, String title, int year, String url, String pdf, List<String> topics) {}

    private final CatalogMapper mapper;
    private final ObjectMapper json;

    CatalogImport(CatalogMapper mapper, ObjectMapper json) {
        this.mapper = mapper;
        this.json = json;
    }

    @Override
    @Transactional
    public void afterSingletonsInstantiated() {
        try {
            byte[] taxonomy = new ClassPathResource("catalog/taxonomy.json").getContentAsByteArray();
            byte[] index = new ClassPathResource("catalog/index.json").getContentAsByteArray();
            var digest = MessageDigest.getInstance("SHA-256");
            digest.update("catalog-v1\0".getBytes(StandardCharsets.UTF_8));
            digest.update(taxonomy);
            digest.update((byte)0);
            String fingerprint = HexFormat.of().formatHex(digest.digest(index));
            if (fingerprint.equals(mapper.lockImport())) return;

            var topics = new LinkedHashMap<String,CatalogMapper.StoredTopic>();
            var recommendations = new ArrayList<CatalogMapper.Recommendation>();
            for (var root : json.readValue(taxonomy, SourceTopic[].class))
                flatten(root, null, topics, recommendations);

            var papers = new ArrayList<CatalogMapper.PaperRow>();
            var memberships = new ArrayList<CatalogMapper.Membership>();
            var paperIds = new HashSet<String>();
            for (var paper : json.readValue(index, SourcePaper[].class)) {
                if (paper.id() == null || !paperIds.add(paper.id()))
                    throw new IllegalStateException("馆藏论文编号缺失或重复");
                papers.add(new CatalogMapper.PaperRow(paper.id(),paper.title(),paper.year(),paper.url(),paper.pdf()));
                memberships.addAll(memberships(paper,topics));
            }
            // Catalog sources own only their classification and metadata. Historical IDs remain addressable by saved notes/jobs.
            mapper.clearRecommendations();
            mapper.clearMemberships();
            mapper.archiveTopics();
            mapper.archivePapers();
            batch(new ArrayList<>(topics.values()), mapper::saveTopics);
            batch(papers, mapper::savePapers);
            batch(memberships, mapper::saveMemberships);
            batch(recommendations, mapper::saveRecommendations);
            mapper.finishImport(fingerprint);
        } catch (java.io.IOException | java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException("无法读取打包的 KESearch 馆藏", e);
        }
    }

    private void flatten(SourceTopic source, String parent, Map<String,CatalogMapper.StoredTopic> result,
                         List<CatalogMapper.Recommendation> recommendations) {
        var topic = new CatalogMapper.StoredTopic(source.id(),parent,source.name(),source.name_zh(),source.number(),result.size());
        if (topic.id() == null || result.putIfAbsent(topic.id(),topic) != null)
            throw new IllegalStateException("分类编号缺失或重复");
        if (source.recommended() != null) {
            for (int i=0; i<source.recommended().size(); i++)
                recommendations.add(new CatalogMapper.Recommendation(topic.id(),source.recommended().get(i),i));
        }
        if (source.children() != null)
            for (var child : source.children()) flatten(child,topic.id(),result,recommendations);
    }

    static Collection<CatalogMapper.Membership> memberships(SourcePaper paper, Map<String,CatalogMapper.StoredTopic> topics) {
        var membership = new LinkedHashMap<String,CatalogMapper.Membership>();
        for (int i=0; i<paper.topics().size(); i++) {
            String direct = paper.topics().get(i);
            String id = direct;
            while (id != null) {
                var topic = topics.get(id);
                if (topic == null) throw new IllegalArgumentException("论文 " + paper.id() + " 包含未知分类 " + id);
                var assignment = new CatalogMapper.Membership(id,paper.id(),id.equals(direct),i);
                if (id.equals(direct)) membership.put(id,assignment);
                else membership.putIfAbsent(id,assignment);
                id = topic.parentId();
            }
        }
        return membership.values();
    }

    private static <T> void batch(List<T> rows, Consumer<List<T>> insert) {
        for (int start=0; start<rows.size(); start+=128)
            insert.accept(rows.subList(start, Math.min(start+128,rows.size())));
    }
}
