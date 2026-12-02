package org.javacam;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
@Transactional(readOnly=true)
class CatalogService {
    record Topic(String id, String name, String nameZh, String number, String parentId,
                 int paperCount, int directCount, List<Topic> children) {}
    record Taxonomy(int totalPapers, List<Topic> topics, Map<String,String> aliases) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Paper(String id, String title, int year, String url, String pdf, List<String> topics,
                 List<String> labels, SourceEvidence sourceEvidence, SourceMetadata sourceMetadata) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record SourceEvidence(String arxivId, String published, String updated, String doi, List<String> alternateTitles,
                          CatalogSupplement.Publication publication, String sourceUrl, String yearBasis,
                          String publicVersionDate, String access) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record SourceMetadata(String sourceRecordId, List<String> identifiers, List<CatalogSupplement.SourceLink> sourceUrls,
                          List<String> authors, @JsonProperty("abstract") String abstractText, String abstractLanguage,
                          String license, String curationNote) {}
    record Page(List<Paper> items, int total, int page, int size, List<CatalogMapper.YearCount> years) {}
    record Search(List<Topic> topics, List<Paper> papers, int totalPapers) {}

    private final CatalogMapper mapper;
    private final CatalogSource source;
    CatalogService(CatalogMapper mapper, CatalogSource source) { this.mapper=mapper; this.source=source; }

    Taxonomy taxonomy() {
        var topics = new LinkedHashMap<String,Topic>();
        for (var row : mapper.topics(null)) topics.put(row.id(),toTopic(row));
        var root = new ArrayList<Topic>();
        for (var topic : topics.values()) {
            if (topic.parentId() == null) root.add(topic);
            else topics.get(topic.parentId()).children().add(topic);
        }
        return new Taxonomy(mapper.countPapers(null),root,source.aliases);
    }

    Search search(String q) {
        String query = paperQuery(q);
        if (query == null) return new Search(List.of(),List.of(),0);
        var topics = mapper.topics(query).stream().map(CatalogService::toTopic).toList();
        var papers = mapper.papers(null,query,null,null,null,"year-desc",0,15);
        return new Search(topics,enrich(papers),mapper.countPapers(query));
    }

    List<Paper> topicPapers(String topicId) {
        String id = requireTopic(topicId);
        return enrich(mapper.papers(id,null,null,null,null,"recommended",0,null));
    }

    private String requireTopic(String topicId) {
        String id = source.aliases.getOrDefault(topicId, topicId);
        if (mapper.topicExists(id) == 0)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,"未找到此馆藏主题");
        return id;
    }

    Page list(String topicId, String q, String title, Integer year, String label, String sort, int page, int size) {
        if (page < 1 || size < 1 || size > 100 || (year != null && (year < 1 || year > 9999))
                || !Set.of("year-desc","year-asc","title","recommended").contains(sort))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"无效的分页、年份或排序参数");
        String id = topicId == null ? null : requireTopic(topicId);
        String query = paperQuery(q);
        String titleQuery = query(title);
        if (label != null && !label.matches("[a-z0-9][a-z0-9-]{0,190}"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"无效的综述标签");
        var years = mapper.years(id,query,titleQuery,label);
        var rows = mapper.papers(id,query,titleQuery,year,label,sort,(long)(page-1)*size,size);
        return new Page(enrich(rows),total(years,year),page,size,years);
    }

    Paper detail(String id) {
        var paper = mapper.findPaper(id);
        if (paper == null) {
            String canonical = source.paperAliases.get(id.toLowerCase(Locale.ROOT));
            if (canonical != null) paper = mapper.findPaper(canonical);
        }
        if (paper == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND,"未找到此馆藏论文");
        return enrich(List.of(paper), true).getFirst();
    }

    private List<Paper> enrich(List<CatalogMapper.PaperRow> papers) {
        return enrich(papers, false);
    }

    private List<Paper> enrich(List<CatalogMapper.PaperRow> papers, boolean includeMetadata) {
        if (papers.isEmpty()) return List.of();
        var ids = papers.stream().map(CatalogMapper.PaperRow::id).toList();
        var byPaper = new HashMap<String,List<String>>();
        for (var tag : mapper.tags(ids)) byPaper.computeIfAbsent(tag.paperId(), k -> new ArrayList<>()).add(tag.topicId());
        var labels = new HashMap<String,List<String>>();
        for (var label : mapper.labels(ids)) labels.computeIfAbsent(label.paperId(), k -> new ArrayList<>()).add(label.label());
        return papers.stream().map(p -> {
            var entry = source.supplement.get(p.id());
            var evidence = entry == null ? null : new SourceEvidence(entry.arxivId(), entry.published(),
                    entry.updated(), entry.doi(), entry.alternateTitles(), entry.publication(),
                    entry.sourceRecordId() == null ? null : entry.url(), entry.yearBasis(), entry.publicVersionDate(), entry.access());
            var metadata = includeMetadata && entry != null && entry.sourceRecordId() != null
                    ? new SourceMetadata(entry.sourceRecordId(), entry.identifiers(), entry.sourceUrls(), entry.authors(),
                        entry.abstractText(), entry.abstractLanguage(), entry.license(), entry.curationNote()) : null;
            return new Paper(p.id(),p.title(),p.year(),p.url(),p.pdf(),byPaper.getOrDefault(p.id(),List.of()),
                    labels.getOrDefault(p.id(),List.of()),evidence,metadata);
        }).toList();
    }

    private static Topic toTopic(CatalogMapper.TopicRow row) {
        return new Topic(row.id(),row.name(),row.nameZh(),row.number(),row.parentId(),
                         row.paperCount(),row.directCount(),new ArrayList<>());
    }

    private static int total(List<CatalogMapper.YearCount> years, Integer filter) {
        return years.stream().filter(y -> filter == null || y.year()==filter).mapToInt(CatalogMapper.YearCount::count).sum();
    }

    private String paperQuery(String value) {
        String text = query(value);
        return text == null ? null : source.paperAliases.getOrDefault(text.toLowerCase(Locale.ROOT), text);
    }

    private static String query(String q) {
        if (q == null || q.isBlank()) return null;
        if (q.length()>256) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"检索词过长");
        return q.strip();
    }
}
