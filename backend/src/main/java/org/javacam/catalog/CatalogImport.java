package org.javacam.catalog;

import java.util.*;
import java.util.function.Consumer;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/** Keeps the catalogue tables in sync with the authoritative public index and taxonomy. */
@Service
class CatalogImport implements SmartInitializingSingleton {
    private final CatalogMapper mapper;
    private final CatalogSource source;
    private final ObjectMapper json;

    private final PublicCatalogCache cache;

    CatalogImport(CatalogMapper mapper, CatalogSource source, ObjectMapper json, PublicCatalogCache cache) {
        this.mapper = mapper;
        this.source = source;
        this.json = json;
        this.cache = cache;
    }

    @Override
    @Transactional
    public void afterSingletonsInstantiated() {
        String previousFingerprint = mapper.lockImport();
        var retired = mapper.storedPaperIds().stream().filter(id -> !source.paperIds.contains(id)).toList();
        // Remove catalogue-owned metadata even when an older import saved the same fingerprint.
        // Reader jobs and account records do not belong to this snapshot.
        if (!retired.isEmpty()) cache.invalidateAfterCommit();
        batch(retired, mapper::deletePaperRecommendations);
        batch(retired, mapper::deletePaperMemberships);
        batch(retired, mapper::deletePaperLabels);
        batch(retired, mapper::deletePapers);
        if (source.fingerprint.equals(previousFingerprint) && mapper.countPapers(null) == source.paperIds.size()) return;

        var topics = new LinkedHashMap<String,CatalogMapper.StoredTopic>();
        var recommendations = new ArrayList<CatalogMapper.Recommendation>();
        for (var root : source.taxonomy)
            flatten(root, null, topics, recommendations);

        var papers = new ArrayList<CatalogMapper.PaperRow>();
        var evidence = new ArrayList<CatalogMapper.NewEvidence>();
        var memberships = new ArrayList<CatalogMapper.Membership>();
        var labels = new ArrayList<CatalogMapper.PaperLabel>();
        var byTopic = new HashMap<String,Set<String>>();
        for (var paper : source.papers) {
            papers.add(new CatalogMapper.PaperRow(paper.id(),paper.title(),paper.year(),paper.url(),paper.pdf()));
            var paperEvidence = source.evidence.get(paper.id());
            if (paperEvidence != null)
                evidence.add(new CatalogMapper.NewEvidence(paper.id(),json.writeValueAsString(paperEvidence)));
            for (var membership : memberships(paper,topics)) {
                memberships.add(membership);
                byTopic.computeIfAbsent(membership.topicId(), id -> new HashSet<>()).add(paper.id());
            }
            for (var label : paper.labels()) labels.add(new CatalogMapper.PaperLabel(paper.id(),label));
        }
        recommendations.removeIf(row -> !byTopic.getOrDefault(row.topicId(),Set.of()).contains(row.paperId()));
        // Replace the classification as one transaction with the public metadata.
        mapper.clearRecommendations();
        mapper.clearMemberships();
        mapper.clearLabels();
        mapper.clearEvidence();
        mapper.archiveTopics();
        batch(new ArrayList<>(topics.values()), mapper::saveTopics);
        batch(papers, mapper::savePapers);
        batch(evidence, mapper::saveEvidence);
        batch(memberships, mapper::saveMemberships);
        batch(recommendations, mapper::saveRecommendations);
        batch(labels, mapper::saveLabels);
        mapper.finishImport(source.fingerprint);
        if (retired.isEmpty()) cache.invalidateAfterCommit();
    }

    private void flatten(CatalogSource.Topic source, String parent, Map<String,CatalogMapper.StoredTopic> result,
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

    static Collection<CatalogMapper.Membership> memberships(CatalogSource.Paper paper, Map<String,CatalogMapper.StoredTopic> topics) {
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
