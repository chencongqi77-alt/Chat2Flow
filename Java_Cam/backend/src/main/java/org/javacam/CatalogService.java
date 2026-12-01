package org.javacam;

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
    record Taxonomy(int totalPapers, List<Topic> topics) {}
    record Paper(String id, String title, int year, String url, String pdf, List<String> topics) {}
    record Page(List<Paper> items, int total, int page, int size, List<CatalogMapper.YearCount> years) {}
    record Search(List<Topic> topics, List<Paper> papers, int totalPapers) {}

    private final CatalogMapper mapper;
    CatalogService(CatalogMapper mapper) { this.mapper=mapper; }

    Taxonomy taxonomy() {
        var topics = new LinkedHashMap<String,Topic>();
        for (var row : mapper.topics(null)) topics.put(row.id(),toTopic(row));
        var root = new ArrayList<Topic>();
        for (var topic : topics.values()) {
            if (topic.parentId() == null) root.add(topic);
            else topics.get(topic.parentId()).children().add(topic);
        }
        return new Taxonomy(mapper.countPapers(null),root);
    }

    Search search(String q) {
        String query = query(q);
        if (query == null) return new Search(List.of(),List.of(),0);
        var topics = mapper.topics(query).stream().map(CatalogService::toTopic).toList();
        var papers = mapper.papers(null,query,null,null,"year-desc",0,15);
        return new Search(topics,enrich(papers),mapper.countPapers(query));
    }

    List<Paper> topicPapers(String topicId) {
        requireTopic(topicId);
        return enrich(mapper.papers(topicId,null,null,null,"recommended",0,null));
    }

    private void requireTopic(String topicId) {
        if (mapper.topicExists(topicId) == 0)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,"未找到此馆藏主题");
    }

    Page list(String topicId, String q, String title, Integer year, String sort, int page, int size) {
        if (page < 1 || size < 1 || size > 100 || (year != null && (year < 1 || year > 9999))
                || !Set.of("year-desc","year-asc","title","recommended").contains(sort))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"无效的分页、年份或排序参数");
        if (topicId != null) requireTopic(topicId);
        String query = query(q);
        String titleQuery = query(title);
        var years = mapper.years(topicId,query,titleQuery);
        var rows = mapper.papers(topicId,query,titleQuery,year,sort,(long)(page-1)*size,size);
        return new Page(enrich(rows),total(years,year),page,size,years);
    }

    Paper detail(String id) {
        var paper = mapper.findPaper(id);
        if (paper == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND,"未找到此馆藏论文");
        return enrich(List.of(paper)).getFirst();
    }

    private List<Paper> enrich(List<CatalogMapper.PaperRow> papers) {
        if (papers.isEmpty()) return List.of();
        var byPaper = new HashMap<String,List<String>>();
        var tags = mapper.tags(papers.stream().map(CatalogMapper.PaperRow::id).toList());
        for (var tag : tags) byPaper.computeIfAbsent(tag.paperId(), k -> new ArrayList<>()).add(tag.topicId());
        return papers.stream().map(p -> new Paper(p.id(),p.title(),p.year(),p.url(),p.pdf(),
                                              byPaper.getOrDefault(p.id(),List.of()))).toList();
    }

    private static Topic toTopic(CatalogMapper.TopicRow row) {
        return new Topic(row.id(),row.name(),row.nameZh(),row.number(),row.parentId(),
                         row.paperCount(),row.directCount(),new ArrayList<>());
    }

    private static int total(List<CatalogMapper.YearCount> years, Integer filter) {
        return years.stream().filter(y -> filter == null || y.year()==filter).mapToInt(CatalogMapper.YearCount::count).sum();
    }

    private static String query(String q) {
        if (q == null || q.isBlank()) return null;
        if (q.length()>256) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"检索词过长");
        return q.strip();
    }
}
