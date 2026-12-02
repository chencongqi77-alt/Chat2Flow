package org.javacam;

import java.util.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import tools.jackson.databind.ObjectMapper;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Run against the project's configured MySQL after Compose reports healthy. */
@EnabledIfEnvironmentVariable(named="JAVACAM_DB_TEST",matches="1")
class CatalogDatabaseTest {
    @Test void importedCatalogAgreesWithSourceAndMvcDoesNotLeakUnboundedResults() throws Exception {
        try (var context = new SpringApplicationBuilder(Application.class).run("--server.port=0","--debug=false")) {
            var catalog = context.getBean(CatalogService.class);
            var json = context.getBean(ObjectMapper.class);
            var source = context.getBean(CatalogSource.class);
            var upstream = json.readValue(new ClassPathResource("catalog/index.json").getContentAsByteArray(),
                                          CatalogSource.Paper[].class);
            var taxonomy = catalog.taxonomy();
            var expectedIds = new HashSet<>(Arrays.stream(upstream).map(CatalogSource.Paper::id).toList());
            assertEquals(974,expectedIds.size());
            expectedIds.addAll(source.supplement.keySet());
            var excludedIds = Arrays.stream(upstream).filter(p -> p.year() == 2020 || p.year() == 2021)
                    .map(CatalogSource.Paper::id).toList();
            assertEquals(13,excludedIds.size());
            expectedIds.removeAll(excludedIds);
            assertEquals(expectedIds,new HashSet<>(source.papers.stream().map(CatalogSource.Paper::id).toList()));
            assertEquals(expectedIds.size(),taxonomy.totalPapers());
            assertEquals(12,taxonomy.topics().size());
            assertEquals(81,taxonomy.topics().stream().mapToInt(t -> t.children().size()).sum());
            assertEquals(Map.of("mechanistic-interpretability","interpretability", "omni-modal","multimodal-modeling-fusion",
                                "agent-evaluation-trustworthiness","agents"),taxonomy.aliases());
            for (var topic : taxonomy.topics()) {
                var descendants = new HashSet<>(topic.children().stream().map(CatalogService.Topic::id).toList());
                var classified = source.papers.stream().filter(p -> !Collections.disjoint(descendants,p.topics())).toList();
                assertEquals(classified.size(),topic.paperCount(),topic.id());
                for (var child : topic.children())
                    assertEquals(classified.stream().filter(p -> p.topics().contains(child.id())).count(),
                                 child.paperCount(),child.id());
            }
            for (var alias : taxonomy.aliases().entrySet()) {
                assertEquals(catalog.topicPapers(alias.getValue()),catalog.topicPapers(alias.getKey()));
                assertTrue(source.papers.stream().noneMatch(p -> p.topics().contains(alias.getKey())));
            }
            var mechanism = catalog.list("interpretability",null,null,null,"mechanistic-interpretability","year-desc",1,100);
            assertTrue(mechanism.total() >= 3);
            assertTrue(mechanism.items().stream().allMatch(p -> p.labels().contains("mechanistic-interpretability")));
            assertEquals(1,catalog.list("omni-modal",null,null,null,"omni-modal","year-desc",1,10).total());
            var verified = catalog.detail("2604.17312").sourceEvidence();
            assertEquals("publisher_verified",verified.publication().status());
            assertTrue(catalog.search(verified.doi()).papers().stream().anyMatch(p -> p.id().equals("2604.17312")));
            assertEquals("preprint",catalog.detail("2604.10098").sourceEvidence().publication().status());
            var alternateTitle = catalog.detail("2601.12538").sourceEvidence().alternateTitles().getFirst();
            assertTrue(catalog.search(alternateTitle).papers().stream().anyMatch(p -> p.id().equals("2601.12538")));
            var anthology = catalog.detail("acl:2026.findings-emnlp.1194");
            assertEquals("doi:10.18653/2026.findings-emnlp.1194", anthology.id());
            assertEquals("publication", anthology.sourceEvidence().yearBasis());
            assertNull(anthology.sourceEvidence().published());
            assertEquals("2026-10", anthology.sourceEvidence().publication().published());
            assertEquals(List.of("architectures", "long-context"), anthology.topics());
            assertEquals(4, anthology.sourceMetadata().authors().size());
            assertTrue(catalog.search("2026.findings-emnlp.1194").papers().stream().anyMatch(p -> p.id().equals(anthology.id())));
            var mvc = MockMvcBuilders.webAppContextSetup((WebApplicationContext)context).build();
            var legacyIndex = mvc.perform(get("/api/catalog/legacy/index")).andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsByteArray();
            var legacyTaxonomy = mvc.perform(get("/api/catalog/legacy/taxonomy")).andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsByteArray();
            assertEquals(source.papers, Arrays.asList(json.readValue(legacyIndex,CatalogSource.Paper[].class)));
            assertEquals(source.taxonomy, Arrays.asList(json.readValue(legacyTaxonomy,CatalogSource.Topic[].class)));
            for (var root : source.taxonomy) {
                assertTrue(Collections.disjoint(excludedIds,root.recommended()));
                for (var child : root.children()) assertTrue(Collections.disjoint(excludedIds,child.recommended()));
            }
            var allSurveys = catalog.list(null,null,null,null,null,"year-desc",1,1);
            assertTrue(allSurveys.years().stream().noneMatch(y -> y.year() == 2020 || y.year() == 2021));
            for (String id : excludedIds) {
                mvc.perform(get("/api/surveys/detail").param("id",id)).andExpect(status().isNotFound());
                assertEquals(0,catalog.search(id).totalPapers());
            }
            var first = source.papers.getFirst();
            String firstTag = first.topics().getFirst();
            mvc.perform(get("/api/surveys").param("topicId","missing")).andExpect(status().isNotFound());
            mvc.perform(get("/api/surveys/detail").param("id",first.id())).andExpect(status().isOk());
            assertEquals(first.topics(),catalog.detail(first.id()).topics());
            var results = catalog.search(first.id());
            assertTrue(results.papers().stream().anyMatch(p -> p.id().equals(first.id())));
            String rootName = taxonomy.topics().getFirst().nameZh();
            var topicSearch = catalog.search(rootName);
            var topicPage = catalog.list(null,rootName,null,null,null,"year-desc",1,15);
            assertEquals(topicPage.total(),topicSearch.totalPapers());
            assertEquals(topicPage.items(),topicSearch.papers());
            var filtered = catalog.list(firstTag,null,null,first.year(),null,"year-desc",1,5);
            assertEquals(source.papers.stream().filter(p -> p.topics().contains(firstTag) && p.year()==first.year()).count(),
                         filtered.total());
            assertEquals(0,catalog.list("rag",null,"检索增强生成",null,null,"title",1,10).total());
            assertEquals(first.id(),catalog.list(firstTag,null,first.title(),first.year(),null,"title",1,10).items().getFirst().id());
            var page1 = catalog.list(null,null,null,null,null,"title",1,5);
            var page2 = catalog.list(null,null,null,null,null,"title",2,5);
            assertTrue(Collections.disjoint(page1.items(),page2.items()));
            assertEquals(0,catalog.search("%NO_SUCH_ID%").totalPapers());

            var sql = context.getBean(JdbcTemplate.class);
            String importedAt = sql.queryForObject("SELECT imported_at FROM catalog_import WHERE id=1", String.class);
            context.getBean(CatalogImport.class).afterSingletonsInstantiated();
            assertEquals(importedAt,sql.queryForObject("SELECT imported_at FROM catalog_import WHERE id=1",String.class));
            long lastAudit = sql.queryForObject("SELECT COALESCE(MAX(id),0) FROM operation_audit",Long.class);
            mvc.perform(post("/api/papers/read").header("Host","invalid"))
               .andExpect(status().isForbidden());
            assertTrue(sql.queryForObject("SELECT COUNT(*) FROM operation_audit WHERE id>? AND route='/api/papers/read' AND status=403",
                                          Integer.class,lastAudit)>0);
        }
    }
}
