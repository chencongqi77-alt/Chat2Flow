package org.javacam.catalog;

import java.util.List;
import java.util.Map;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
class CatalogController {
    private final CatalogService catalog;
    private final CatalogSource source;
    private final PublicCatalogCache cache;
    private final CitationMapper citations;
    CatalogController(CatalogService catalog, CatalogSource source, PublicCatalogCache cache, CitationMapper citations) {
        this.citations = citations;
        this.catalog = catalog;
        this.source = source;
        this.cache = cache;
    }

    @GetMapping("/api/catalog/legacy/index")
    ResponseEntity<List<CatalogSource.Paper>> legacyIndex() { return legacy(source.papers); }

    @GetMapping("/api/catalog/legacy/taxonomy")
    ResponseEntity<List<CatalogSource.Topic>> legacyTaxonomy() { return legacy(source.taxonomy); }

    @GetMapping("/api/catalog/topic-aliases")
    Map<String,String> topicAliases() { return source.aliases; }

    private <T> ResponseEntity<List<T>> legacy(List<T> data) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore().cachePrivate()).body(data);
    }

    @GetMapping(path="/api/taxonomy", produces="application/json")
    String taxonomy() { return cache.get("taxonomy", catalog::taxonomy); }

    @GetMapping("/api/topics/{id}/surveys")
    List<CatalogService.Paper> topicSurveys(@PathVariable String id) { return catalog.topicPapers(id); }

    @GetMapping(path="/api/surveys", produces="application/json")
    Object surveys(@RequestParam(required=false) String topicId,
                                @RequestParam(required=false) String q,
                                @RequestParam(required=false) String title,
                                @RequestParam(required=false) Integer year,
                                @RequestParam(required=false) String label,
                                @RequestParam(defaultValue="year-desc") String sort,
                                @RequestParam(defaultValue="1") int page,
                                @RequestParam(defaultValue="20") int size) {
        if (topicId == null && q == null && title == null && year == null && label == null &&
                "year-desc".equals(sort) && page == 1 && size == 20)
            return cache.get("first-page", () -> catalog.list(null,null,null,null,null,sort,page,size));
        return catalog.list(topicId,q,title,year,label,sort,page,size);
    }

    @GetMapping("/api/surveys/detail")
    CatalogService.Paper detail(@RequestParam String id) { return catalog.detail(id); }

    @GetMapping("/api/catalog/citations")
    List<CitationMapper.Ranked> citationRanking(@RequestParam(required=false) String topicId) {
        return citations.ranking(topicId == null ? null : catalog.requireTopic(topicId));
    }

    @GetMapping("/api/catalog/citations/{id}/surveys")
    List<CitationMapper.Survey> citingSurveys(@PathVariable String id, @RequestParam(required=false) String topicId) {
        return citations.citing(topicId == null ? null : catalog.requireTopic(topicId), id);
    }

    @GetMapping("/api/search")
    CatalogService.Search search(@RequestParam(defaultValue="") String q) { return catalog.search(q); }
}
