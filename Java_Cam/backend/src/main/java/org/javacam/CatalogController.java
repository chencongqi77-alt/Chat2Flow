package org.javacam;

import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
class CatalogController {
    private final CatalogService catalog;
    CatalogController(CatalogService catalog) { this.catalog = catalog; }

    @GetMapping("/api/taxonomy")
    CatalogService.Taxonomy taxonomy() { return catalog.taxonomy(); }

    @GetMapping("/api/topics/{id}/surveys")
    List<CatalogService.Paper> topicSurveys(@PathVariable String id) { return catalog.topicPapers(id); }

    @GetMapping("/api/surveys")
    CatalogService.Page surveys(@RequestParam(required=false) String topicId,
                                @RequestParam(required=false) String q,
                                @RequestParam(required=false) String title,
                                @RequestParam(required=false) Integer year,
                                @RequestParam(defaultValue="year-desc") String sort,
                                @RequestParam(defaultValue="1") int page,
                                @RequestParam(defaultValue="20") int size) {
        return catalog.list(topicId,q,title,year,sort,page,size);
    }

    @GetMapping("/api/surveys/detail")
    CatalogService.Paper detail(@RequestParam String id) { return catalog.detail(id); }

    @GetMapping("/api/search")
    CatalogService.Search search(@RequestParam(defaultValue="") String q) { return catalog.search(q); }
}
