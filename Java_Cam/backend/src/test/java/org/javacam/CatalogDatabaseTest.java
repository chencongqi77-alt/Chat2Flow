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
            var source = json.readValue(new ClassPathResource("catalog/index.json").getContentAsByteArray(),
                                        CatalogImport.SourcePaper[].class);
            var taxonomy = catalog.taxonomy();
            assertEquals(source.length,taxonomy.totalPapers());
            for (var topic : taxonomy.topics()) {
                var descendants = new HashSet<>(topic.children().stream().map(CatalogService.Topic::id).toList());
                descendants.add(topic.id());
                long expected = Arrays.stream(source).filter(p -> !Collections.disjoint(descendants,p.topics())).count();
                assertEquals(expected,topic.paperCount(),topic.id());
                for (var child : topic.children())
                    assertEquals(Arrays.stream(source).filter(p -> p.topics().contains(child.id())).count(),
                                 child.paperCount(),child.id());
            }
            var mvc = MockMvcBuilders.webAppContextSetup((WebApplicationContext)context).build();
            String firstTag = source[0].topics().getFirst();
            mvc.perform(get("/api/surveys").param("topicId","missing")).andExpect(status().isNotFound());
            mvc.perform(get("/api/surveys/detail").param("id",source[0].id())).andExpect(status().isOk());
            assertEquals(source[0].topics(),catalog.detail(source[0].id()).topics());
            var results = catalog.search(source[0].id());
            assertTrue(results.papers().stream().anyMatch(p -> p.id().equals(source[0].id())));
            String rootName = taxonomy.topics().getFirst().nameZh();
            var topicSearch = catalog.search(rootName);
            var topicPage = catalog.list(null,rootName,null,null,"year-desc",1,15);
            assertEquals(topicPage.total(),topicSearch.totalPapers());
            assertEquals(topicPage.items(),topicSearch.papers());
            var filtered = catalog.list(firstTag,null,null,source[0].year(),"year-desc",1,5);
            assertEquals(Arrays.stream(source).filter(p -> p.topics().contains(firstTag) && p.year()==source[0].year()).count(),
                         filtered.total());
            assertEquals(0,catalog.list("rag",null,"检索增强生成",null,"title",1,10).total());
            assertEquals(source[0].id(),catalog.list(firstTag,null,source[0].title(),source[0].year(),"title",1,10).items().getFirst().id());
            var page1 = catalog.list(null,null,null,null,"title",1,5);
            var page2 = catalog.list(null,null,null,null,"title",2,5);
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
