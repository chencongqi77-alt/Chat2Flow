package org.javacam.catalog;

import org.javacam.Application;
import org.javacam.document.JobMapper;
import org.javacam.document.LibraryFiles;
import org.javacam.reading.ReadingHistoryMapper;
import org.javacam.reading.ReferenceMapper;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import org.mybatis.spring.SqlSessionTemplate;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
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
            var index = json.readValue(new ClassPathResource("catalog/index.json").getContentAsByteArray(),
                                       CatalogEntry[].class);
            var taxonomy = catalog.taxonomy();
            var excludedIds = Set.of("2003.08271");
            assertEquals(1194,index.length);
            assertEquals(Arrays.stream(index).map(CatalogEntry::paper).toList(),source.papers);
            assertEquals(index.length,taxonomy.totalPapers());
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
            var abbreviated = catalog.search("2026.findings-emnlp.1194").papers().getFirst();
            assertEquals(anthology.id(),abbreviated.id());
            assertEquals(anthology.sourceEvidence(),abbreviated.sourceEvidence());
            assertNull(abbreviated.sourceMetadata());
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
            assertEquals(1194,sql.queryForObject("SELECT COUNT(*) FROM catalog_paper", Integer.class));
            assertEquals(1192,sql.queryForObject("SELECT COUNT(*) FROM catalog_paper WHERE pdf LIKE 'papers/%.pdf'", Integer.class));
            assertEquals(2,sql.queryForObject("SELECT COUNT(*) FROM catalog_paper WHERE pdf=''", Integer.class));
            var paths = new HashMap<String,String>();
            sql.query("SELECT id,pdf FROM catalog_paper", result -> { paths.put(result.getString(1),result.getString(2)); });
            for (var entry : index) assertEquals(entry.pdf(),paths.get(entry.id()),entry.id());
            var documents = new HashMap<String,String>();
            sql.query("SELECT paper_id,data FROM catalog_paper_evidence", result -> {
                documents.put(result.getString(1),result.getString(2));
            });
            assertEquals(source.evidence.keySet(),documents.keySet());
            for (var entry : source.evidence.entrySet())
                assertEquals(json.valueToTree(entry.getValue()),json.readTree(documents.get(entry.getKey())),entry.getKey());
            String importedAt = sql.queryForObject("SELECT imported_at FROM catalog_import WHERE id=1", String.class);
            context.getBean(CatalogImport.class).afterSingletonsInstantiated();
            assertEquals(importedAt,sql.queryForObject("SELECT imported_at FROM catalog_import WHERE id=1",String.class));
            long lastAudit = sql.queryForObject("SELECT COALESCE(MAX(id),0) FROM operation_audit",Long.class);
            MockMvcBuilders.webAppContextSetup((WebApplicationContext)context)
                    .addFilters(context.getBean(org.javacam.config.RequestOrigins.class)).build()
                    .perform(post("/api/papers/read").header("Host","invalid"))
               .andExpect(status().isForbidden());
            assertTrue(sql.queryForObject("SELECT COUNT(*) FROM operation_audit WHERE id>? AND route='/api/papers/read' AND status=403",
                                          Integer.class,lastAudit)>0);
        }
    }

    @Test void upgradesExistingCataloguePathsAndLoadsPersistedEvidence() {
        try (var context = new SpringApplicationBuilder(Application.class).run("--server.port=0","--debug=false")) {
            var sql = context.getBean(JdbcTemplate.class);
            var catalog = context.getBean(CatalogService.class);
            var source = context.getBean(CatalogSource.class);
            var importer = context.getBean(CatalogImport.class);
            var sessions = context.getBean(SqlSessionTemplate.class);
            var transaction = new TransactionTemplate(context.getBean(PlatformTransactionManager.class));
            transaction.executeWithoutResult(status -> {
                status.setRollbackOnly();
                String id = "doi:10.18653/2026.findings-emnlp.1194";
                var originals = catalog.detail(id);
                sql.update("UPDATE catalog_paper SET pdf=? WHERE id=?",source.evidence.get(id).pdfUrl(),id);
                sql.update("DELETE FROM catalog_paper_evidence WHERE paper_id=?",id);
                sql.update("UPDATE catalog_import SET fingerprint=REPEAT('0',64) WHERE id=1");
                sessions.clearCache();
                assertNull(catalog.detail(id).sourceEvidence());

                importer.afterSingletonsInstantiated();
                assertEquals(originals,catalog.detail(id));
                assertTrue(originals.pdf().startsWith("papers/"));
                assertEquals(source.fingerprint,sql.queryForObject("SELECT fingerprint FROM catalog_import WHERE id=1",String.class));

                sql.update("UPDATE catalog_paper_evidence SET data=JSON_SET(data,'$.metadata.license',?) WHERE paper_id=?",
                        "verified database value",id);
                sessions.clearCache();
                assertEquals("verified database value",catalog.detail(id).sourceMetadata().license());
                assertNull(catalog.search(id).papers().getFirst().sourceMetadata());
            });
        }
    }

    @Test void repeatImportRemovesUnlistedPublicRowsAndKeepsExistingPrivateReading(@TempDir Path data) throws Exception {
        try (var context = new SpringApplicationBuilder(Application.class).run("--server.port=0","--debug=false","--javacam.data-dir="+data)) {
            var sql = context.getBean(JdbcTemplate.class);
            var catalog = context.getBean(CatalogService.class);
            var importer = context.getBean(CatalogImport.class);
            var history = context.getBean(ReadingHistoryMapper.class);
            var references = context.getBean(ReferenceMapper.class);
            var json = context.getBean(ObjectMapper.class);
            var mvc = MockMvcBuilders.webAppContextSetup((WebApplicationContext)context).build();
            var transaction = new TransactionTemplate(context.getBean(PlatformTransactionManager.class));
            transaction.executeWithoutResult(status -> {
                status.setRollbackOnly();
                String suffix = UUID.randomUUID().toString().replace("-","");
                String removed = "retired-catalog-"+suffix, owner = "reader_"+suffix, other = "other_"+suffix;
                String topic = catalog.taxonomy().topics().getFirst().id();
                String job = UUID.randomUUID().toString().replace("-","");
                String unobserved = UUID.randomUUID().toString().replace("-","");
                String missing = UUID.randomUUID().toString().replace("-","");
                String upload = UUID.randomUUID().toString().replace("-","");
                String personal = UUID.randomUUID().toString();
                String sourceKey = "job:"+job;
                var importedAt = sql.queryForObject("SELECT imported_at FROM catalog_import WHERE id=1", String.class);

                sql.update("INSERT INTO catalog_paper(id,title,year,url,pdf) VALUES (?, ?, 2021, '', '')", removed, removed);
                sql.update("INSERT INTO catalog_membership(topic_id,paper_id,direct,position_index) VALUES (?,?,TRUE,99)",topic,removed);
                sql.update("INSERT INTO catalog_recommendation(topic_id,paper_id,rank_index) VALUES (?,?,99)",topic,removed);
                sql.update("INSERT INTO catalog_paper_label(paper_id,label) VALUES (?,'retired-label')",removed);
                sql.update("INSERT INTO catalog_paper_evidence(paper_id,data) VALUES (?,JSON_OBJECT())",removed);
                sql.update("INSERT INTO library_user(username,password_hash) VALUES (?,'fixture'),(?,'fixture')",owner,other);
                context.getBean(JobMapper.class).observe(job,"Historical survey.pdf",removed,"ready","ready");
                sql.update("INSERT INTO reading_history(username,job_id) VALUES(?,?)",owner,job);
                sql.update("INSERT INTO reading_history_card(username,job_id,title,description) VALUES(?,?,?,?)",
                        owner,job,"我的阅读标题","私有简介");
                sql.update("INSERT INTO reading_record(username,job_id,document_version,physical_page,note) VALUES(?,?,?,?,?)",
                        owner,job,"0".repeat(64),3,"我的书签");
                sql.update("INSERT INTO reading_record(username,job_id,document_version,physical_page,note) VALUES(?,?,?,?,?)",
                        owner,missing,"1".repeat(64),2,"旧书签");
                sql.update("""
                    INSERT INTO personal_workbench(id,username,title,source_url,created_at,topic_count,paper_count,map_data)
                    VALUES(?,?,'私人地图','',CURRENT_TIMESTAMP(6),0,0,JSON_OBJECT())
                    """,personal,owner);
                sql.update("INSERT INTO reference_import(source_key,paper_id) VALUES(?,?)",sourceKey,removed);
                sql.update("""
                    INSERT INTO reference_edge(source_key,ordinal_no,target_id,group_id,group_label,title,entry,catalog_id,evidence)
                    VALUES(?,1,?,'all','全部','旧引用','原始书目条目',?,JSON_OBJECT())
                    """,sourceKey,removed,removed);
                assertEquals(1,catalog.search(removed).totalPapers());

                importer.afterSingletonsInstantiated();
                importer.afterSingletonsInstantiated();

                for (String table : List.of("catalog_membership","catalog_recommendation","catalog_paper_label","catalog_paper_evidence"))
                    assertEquals(0,sql.queryForObject("SELECT COUNT(*) FROM "+table+" WHERE paper_id=?",Integer.class,removed));
                assertEquals(0,sql.queryForObject("SELECT COUNT(*) FROM catalog_paper WHERE id=?",Integer.class,removed));
                assertEquals(1194,catalog.taxonomy().totalPapers());
                assertEquals(0,catalog.search(removed).totalPapers());
                assertEquals(importedAt,sql.queryForObject("SELECT imported_at FROM catalog_import WHERE id=1",String.class));
                var old = history.list(owner).getFirst();
                assertEquals(job,old.jobId());
                assertEquals("我的阅读标题",old.title());
                assertEquals("私有简介",old.description());
                assertEquals("我的书签",sql.queryForObject("SELECT note FROM reading_record WHERE username=? AND job_id=?",String.class,owner,job));
                assertEquals("私人地图",sql.queryForObject("SELECT title FROM personal_workbench WHERE id=?",String.class,personal));
                assertEquals(0,history.recordOpen(other,job));
                assertTrue(history.list(other).isEmpty());
                var citation = references.page(sourceKey,null,"",0,10).getFirst();
                assertEquals("原始书目条目",citation.get("entry"));
                assertNull(citation.get("catalogId"));
                assertDoesNotThrow(() -> {
                    mvc.perform(get("/api/jobs/"+job+"/pdf").header("Host","127.0.0.1:5173"))
                            .andExpect(status().isGone());
                    mvc.perform(get("/api/reading-records/"+job).principal(() -> owner))
                            .andExpect(status().isOk()).andExpect(result -> assertEquals("我的书签",
                                    json.readTree(result.getResponse().getContentAsByteArray()).path("note").asString()));
                    mvc.perform(get("/api/reading-records/"+job).principal(() -> other))
                            .andExpect(status().isGone());
                    mvc.perform(get("/api/reading-records/"+missing).principal(() -> owner))
                            .andExpect(status().isOk()).andExpect(result -> assertEquals("旧书签",
                                    json.readTree(result.getResponse().getContentAsByteArray()).path("note").asString()));
                    mvc.perform(get("/api/reading-records/"+missing).principal(() -> other))
                            .andExpect(status().isNotFound());

                    var workerOnly = Files.createDirectories(data.resolve("workspace").resolve(unobserved));
                    Files.writeString(workerOnly.resolve("job.json"),"""
                        {"id":"%s","paper_id":"%s","filename":"Retired PDF"}
                        """.formatted(unobserved,removed));
                    assertEquals(0,sql.queryForObject("SELECT COUNT(*) FROM library_job WHERE id=?",Integer.class,unobserved));
                    mvc.perform(get("/api/jobs/"+unobserved).header("Host","127.0.0.1:5173"))
                            .andExpect(status().isGone());
                    mvc.perform(get("/api/references/groups").param("jobId",unobserved))
                            .andExpect(status().isGone());

                    var uploaded = Files.createDirectories(data.resolve("workspace").resolve(upload));
                    var original = new ClassPathResource("sample.pdf").getContentAsByteArray();
                    var pdf = Files.write(uploaded.resolve("source.pdf"),original);
                    Files.writeString(uploaded.resolve("job.json"),"{\"id\":\""+upload+"\"}");
                    Files.writeString(uploaded.resolve("reader.json"),"{\"pages\":1}");
                    String version = LibraryFiles.documentVersion(pdf);
                    context.getBean(JobMapper.class).createUpload(upload,"user:"+owner,"My upload.pdf",version);
                    sql.update("INSERT INTO reading_record(username,job_id,document_version,physical_page,note) VALUES(?,?,?,?,?)",
                            owner,upload,version,1,"上传原件的笔记");
                    mvc.perform(get("/api/reading-records/"+upload).principal(() -> owner))
                            .andExpect(status().isOk()).andExpect(result -> assertEquals("上传原件的笔记",
                                    json.readTree(result.getResponse().getContentAsByteArray()).path("note").asString()));
                    mvc.perform(get("/api/reading-records/"+upload).principal(() -> other))
                            .andExpect(status().isNotFound());
                    assertArrayEquals(original,Files.readAllBytes(pdf));
                });
            });
        }
    }
}
