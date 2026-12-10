package org.javacam.workbench;

import org.javacam.Application;
import org.javacam.Browser;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.beans.factory.support.BeanDefinitionRegistry;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.config.TaskManagementConfigUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

class PersonalWorkbenchTest {
    private static final String GUIDE = """
            {"intro":"从综述题名看这个领域的主要研究方向。","sections":[
              {"title":"识别图像内容","text":"目标检测关心物体的位置和类别。"},
              {"title":"还原三维结构","text":"三维重建关注从观测恢复场景形状。"},
              {"title":"关注临床场景","text":"医学图像分析围绕诊断和术中导航。"}
            ]}
            """;

    @Test void sourceTopicsDeduplicateIdenticalArxivPapersWithoutPdfLinks() {
        var map = PersonalWorkbenchMap.parse("""
                # My surveys

                ## First group
                ### Subgroup

                - [A research survey](https://arxiv.org/pdf/2505.02448v1) — Source summary.
                - [An external survey](https://publisher.example/direct.pdf)
                - [Compressed Video Quality Enhancement(https://arxiv.org/abs/2509.10407)<BR>[2025-09-15]

                ## Second group

                | Title | Year |
                | --- | --- |
                | [A research survey](http://arxiv.org/abs/2505.02448) | 2025 |
                """, "surveys.md", "");
        assertEquals("My surveys", map.title());
        assertEquals(2, map.topics().size());
        assertEquals(3, map.papers().size());
        assertEquals("Subgroup", map.topics().getFirst().children().getFirst().name());
        var paper = map.papers().getFirst();
        assertEquals("https://arxiv.org/abs/2505.02448", paper.url());
        assertEquals("Source summary.", paper.summary());
        assertEquals(4, paper.topics().size());
        assertEquals("", map.papers().get(1).url());
        var repaired = map.papers().get(2);
        assertEquals("Compressed Video Quality Enhancement", repaired.title());
        assertEquals("https://arxiv.org/abs/2509.10407", repaired.url());
        assertEquals(2025, repaired.year());
        assertTrue(map.papers().stream().allMatch(item -> item.pdf().isEmpty()));
    }

    @Test void csvKeepsQuotedMetadataAndCanGroupByYear() {
        var map = PersonalWorkbenchMap.parse("""
                标题,链接,年份,主题,摘要
                "A survey, with commas",https://doi.org/10.1234/example,2025,视觉,"An abstract
                wraps to the next line."
                Earlier survey,,2023,视觉,
                """, "surveys.csv", "按年份分组");
        assertEquals(2, map.papers().size());
        assertEquals("2025", map.topics().getFirst().name());
        assertEquals("视觉", map.topics().getFirst().children().getFirst().name());
        assertEquals("A survey, with commas", map.papers().getFirst().title());
        assertEquals("An abstract wraps to the next line.", map.papers().getFirst().summary());
    }

    @Test void semanticDirectoryRequiresEveryKnownPaperAndKeepsBibliography() {
        var source = PersonalWorkbenchMap.parse("""
                ## Unknown
                - [Image-Guided Surgery: A Survey](https://arxiv.org/abs/2505.02448) — Original abstract.
                - [Explainability for Vision Foundation Models](https://doi.org/10.1234/example)
                """, "surveys.md", "");
        var json = new ObjectMapper();
        String plan = """
                {"groups":[
                  {"label":"医学影像","children":[{"label":"术中影像导航","paperIds":["p1"]}]},
                  {"label":"可信视觉","children":[{"label":"基础模型可解释性","paperIds":["p2"]}]}
                ]}
                """;
        var result = PersonalWorkbenchClassifier.apply(source.title(), source.papers(), json.readTree(plan));
        assertEquals(2, result.topics().size());
        var root = result.topics().getFirst();
        var branch = root.children().getFirst();
        assertEquals("术中影像导航", branch.nameZh());
        assertEquals(root.id(), branch.parentId());
        assertEquals(1, branch.paperCount());
        var original = source.papers().getFirst();
        var classified = result.papers().getFirst();
        assertEquals(original.id(), classified.id());
        assertEquals(original.title(), classified.title());
        assertEquals(original.url(), classified.url());
        assertEquals(original.summary(), classified.summary());
        assertEquals(List.of(root.id(), branch.id()), classified.topics());
        assertThrows(PersonalWorkbenchClassifier.Failed.class, () -> PersonalWorkbenchClassifier.apply(
                source.title(), source.papers(), json.readTree(plan.replace("p2", "p1"))));
        assertThrows(PersonalWorkbenchClassifier.Failed.class, () -> PersonalWorkbenchClassifier.apply(
                source.title(), source.papers(), json.readTree(plan.replace("p2", "invented"))));
        assertThrows(PersonalWorkbenchClassifier.Failed.class, () -> PersonalWorkbenchClassifier.apply(
                source.title(), source.papers(), json.readTree("""
                        {"groups":[{"label":"医学影像","children":[{"label":"影像导航","paperIds":["p1"]}]}]}
                        """)));
    }

    @Test void guideRequiresThreeDistinctReadableSections() {
        var json = new ObjectMapper();
        assertEquals(3, PersonalWorkbenchClassifier.readGuide(json.readTree(GUIDE)).sections().size());
        assertThrows(PersonalWorkbenchClassifier.Failed.class, () -> PersonalWorkbenchClassifier.readGuide(
                json.readTree(GUIDE.replace("还原三维结构", "识别图像内容"))));
        assertThrows(PersonalWorkbenchClassifier.Failed.class, () -> PersonalWorkbenchClassifier.readGuide(
                json.readTree(GUIDE.replace("从综述题名看这个领域的主要研究方向。", "这四十三篇综述介绍视觉方向。"))));
        assertThrows(PersonalWorkbenchClassifier.Failed.class, () -> PersonalWorkbenchClassifier.readGuide(
                json.readTree(GUIDE.replace("目标检测关心物体的位置和类别。", "例如，目标检测中"))));
    }

    @Test void classifierSendsOnlyTheConfirmedPlanAndRejectsDifferentLabels() throws Exception {
        var json = new ObjectMapper();
        var source = PersonalWorkbenchMap.parse("title,year\nPrivate survey,2025", "survey.csv", "");
        var options = offeredPlans();
        var selected = options.getFirst();
        var other = options.getLast();
        var request = new AtomicReference<JsonNode>();
        var reply = new AtomicReference<>(classification(json, selected).set("guide",json.readTree(GUIDE)));
        var worker = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        worker.createContext("/internal/personal-workbenches/classify", exchange -> {
            try (exchange) {
                request.set(json.readTree(exchange.getRequestBody().readAllBytes()));
                byte[] body = json.writeValueAsBytes(reply.get());
                exchange.sendResponseHeaders(200, body.length);
                exchange.getResponseBody().write(body);
            }
        });
        worker.start();
        try {
            var classifier = new PersonalWorkbenchClassifier(json, "http://127.0.0.1:" + worker.getAddress().getPort());
            var result = classifier.organize("test-reader", source.title(), "", "", source.papers(), Map.of(), selected);
            assertEquals(json.valueToTree(selected.groups()), request.get().path("plan").path("groups"));
            assertEquals(selected.groups().getFirst().label(), result.directory().topics().getFirst().nameZh());
            reply.set(classification(json, other).set("guide",json.readTree(GUIDE)));
            assertThrows(PersonalWorkbenchClassifier.Failed.class, () ->
                    classifier.organize("test-reader", source.title(), "", "", source.papers(), Map.of(), selected));
            var wrongChild = reply.get().deepCopy();
            ((ObjectNode)wrongChild.path("groups").get(0)).put("label", selected.groups().getFirst().label());
            reply.set(wrongChild);
            assertThrows(PersonalWorkbenchClassifier.Failed.class, () ->
                    classifier.organize("test-reader", source.title(), "", "", source.papers(), Map.of(), selected));
        } finally {
            worker.stop(0);
        }
    }

    @Test @EnabledIfEnvironmentVariable(named = "JAVACAM_GITHUB_TEST", matches = "1")
    void publicCvSurveysImportsAndFindsArxivAbstract() {
        var source = new PersonalWorkbenchSources("", new ObjectMapper());
        var github = source.github("https://github.com/52CV/CV-Surveys");
        var map = PersonalWorkbenchMap.parse(github.content(), github.filename(), "");
        assertTrue(map.papers().size() >= 400, String.valueOf(map.papers().size()));
        assertTrue(map.topics().size() <= 12);
        var paper = map.papers().stream().filter(item -> item.url().endsWith("/2505.02448")).findFirst().orElseThrow();
        var preview = source.preview(paper);
        assertEquals(2025, preview.year());
        assertEquals("arXiv", preview.venue());
        assertFalse(preview.authors().isBlank());
        assertTrue(preview.summary().length() > 150);
    }

    @Test @EnabledIfEnvironmentVariable(named = "JAVACAM_DB_TEST", matches = "1")
    void personalMapsAndPreviewsRemainPrivateAndSeparate(@TempDir Path data) throws Exception {
        try (var app = testApplication(data)) {
            String base = "http://127.0.0.1:" + ((WebServerApplicationContext)app).getWebServer().getPort();
            var json = app.getBean(ObjectMapper.class);
            var db = app.getBean(JdbcTemplate.class);
            var owner = new Browser(base, json);
            var other = new Browser(base, json);
            String username = "qa_" + UUID.randomUUID(), visitor = "qa_" + UUID.randomUUID();
            String api = "/api/personal-workbenches";
            var plans = offeredPlans();
            var selected = plans.getFirst();
            String selection = json.writeValueAsString(Map.of("planId", selected.id()));
            try {
                assertEquals(401, owner.get(api).statusCode());
                assertEquals(401, owner.post(api + "/" + UUID.randomUUID() + "/plan", selection, "application/json", true).statusCode());
                owner.registerAndLogin(username, UUID.randomUUID().toString());
                other.registerAndLogin(visitor, UUID.randomUUID().toString());
                long catalog = db.queryForObject("SELECT COUNT(*) FROM catalog_paper", Long.class);
                long jobs = db.queryForObject("SELECT COUNT(*) FROM library_job", Long.class);
                String input = json.writeValueAsString(Map.of("title", "Private workspace", "filename", "test.csv",
                        "content", "title,year,category,summary\nPrivate survey,2025,Private topic,Private excerpt"));
                assertEquals(403, owner.post(api, input, "application/json", false).statusCode());
                var created = owner.post(api, input, "application/json", true);
                assertEquals(201,  created.statusCode(), created.body());
                var map = json.readTree(created.body());
                assertEquals("queued", map.path("organization").asString());
                assertFalse(map.path("directoryReady").asBoolean());
                assertEquals(0, map.path("topicCount").asInt());
                assertEquals(1, map.path("paperCount").asInt());
                assertTrue(map.path("topics").isEmpty());
                assertTrue(map.path("papers").isEmpty());
                String id = map.path("id").asString(), detail = api + "/" + id, plan = detail + "/plan";
                String preview = detail + "/papers/p1/preview";
                assertEquals(409, owner.get(preview).statusCode());
                assertEquals(404, other.post(detail + "/organize", "{}", "application/json", true).statusCode());
                assertEquals(403, owner.post(detail + "/organize", "{}", "application/json", false).statusCode());

                seedPlanDraft(app, id, plans);
                var waiting = json.readTree(owner.get(detail).body());
                assertEquals("awaiting_selection", waiting.path("organization").asString());
                assertEquals(json.valueToTree(plans), waiting.path("plans"));
                assertTrue(waiting.path("papers").isEmpty());
                assertEquals(409, owner.get(preview).statusCode());
                assertEquals(403, owner.post(plan, selection, "application/json", false).statusCode());
                assertEquals(404, other.post(plan, selection, "application/json", true).statusCode());
                assertEquals(400, owner.post(plan, "{}", "application/json", true).statusCode());
                assertEquals(409, owner.post(plan, json.writeValueAsString(Map.of("planId", UUID.randomUUID())),
                        "application/json", true).statusCode());
                assertEquals(202, owner.post(plan, selection, "application/json", true).statusCode());
                assertEquals(202, owner.post(plan, selection, "application/json", true).statusCode());
                assertEquals(409, owner.post(plan, json.writeValueAsString(Map.of("planId", plans.getLast().id())),
                        "application/json", true).statusCode());
                var confirmed = json.readTree(owner.get(detail).body());
                assertEquals(selected.id(), confirmed.path("selectedPlanId").asString());
                assertTrue(confirmed.path("topics").isEmpty());
                assertEquals(409, owner.get(preview).statusCode());

                seedFinishedDirectory(app, id, selected);
                db.update("UPDATE personal_workbench SET map_data=JSON_REMOVE(map_data,'$.description'," +
                        "'$.instructions','$.attachmentCount') WHERE id=?", id);
                assertEquals("Private excerpt", json.readTree(owner.get(preview).body()).path("summary").asString());
                var restored = json.readTree(owner.get(detail).body());
                assertTrue(restored.path("directoryReady").asBoolean());
                assertEquals("Private topic", restored.path("topics").get(0).path("nameZh").asString());
                assertEquals("Private survey", restored.path("papers").get(0).path("title").asString());
                assertEquals("", restored.path("description").asString());
                assertEquals(0, restored.path("attachmentCount").asInt());
                assertEquals(1, json.readTree(owner.get(api).body()).size());
                assertEquals(0, json.readTree(other.get(api).body()).size());
                assertEquals(404, other.get(detail).statusCode());
                assertEquals(404, other.get(preview).statusCode());
                String edits = "{\"title\":\"Renamed workspace\",\"description\":\"A new introduction\"}";
                assertEquals(403, owner.mutate("PATCH",detail,edits,"application/json",false).statusCode());
                assertEquals(404, other.mutate("PATCH",detail,edits,"application/json",true).statusCode());
                assertEquals(204, owner.mutate("PATCH",detail,edits,"application/json",true).statusCode());
                var renamed = json.readTree(owner.get(detail).body());
                assertEquals("Renamed workspace", renamed.path("title").asString());
                assertEquals("A new introduction", renamed.path("description").asString());
                assertEquals(restored.path("papers"), renamed.path("papers"));
                assertEquals(404, delete(other, base, detail).statusCode());
                assertEquals(204, delete(owner, base, detail).statusCode());
                assertEquals(404, owner.get(detail).statusCode());
                assertEquals(catalog, db.queryForObject("SELECT COUNT(*) FROM catalog_paper", Long.class));
                assertEquals(jobs, db.queryForObject("SELECT COUNT(*) FROM library_job", Long.class));
            } finally {
                db.update("DELETE FROM library_user WHERE username IN (?,?)", username, visitor);
            }
        }
    }

    @Test @EnabledIfEnvironmentVariable(named = "JAVACAM_DB_TEST", matches = "1")
    void requirementsAndMultipleAttachmentsAreStoredAndDeletedWithThePrivateWorkbench(@TempDir Path data) throws Exception {
        try (var app = testApplication(data)) {
            String base = "http://127.0.0.1:" + ((WebServerApplicationContext)app).getWebServer().getPort();
            var json = app.getBean(ObjectMapper.class);
            var db = app.getBean(JdbcTemplate.class);
            var owner = new Browser(base, json);
            var other = new Browser(base, json);
            String username = "qa_" + UUID.randomUUID(), visitor = "qa_" + UUID.randomUUID();
            String api = "/api/personal-workbenches";
            byte[] pdf = new ClassPathResource("sample.pdf").getContentAsByteArray();
            try {
                owner.registerAndLogin(username, UUID.randomUUID().toString());
                other.registerAndLogin(visitor, UUID.randomUUID().toString());
                long jobs = db.queryForObject("SELECT COUNT(*) FROM library_job", Long.class);
                var markdown = new TestAttachment("list.md", "text/markdown", utf8("""
                        # Vision surveys

                        - [A computer vision survey](https://example.org/survey)
                        """));
                var file = new TestAttachment("requirement.pdf", "application/pdf", pdf);
                var opaque = new TestAttachment("notes.dat", "text/plain", utf8("An opaque export."));
                var created = multipart(owner, base, api, Map.of("title", "视觉综述工作台", "description", "视觉资料",
                        "instructions", "结合附件看研究趋势"), List.of(markdown, file, opaque));
                assertEquals(201, created.statusCode(), created.body());
                var map = json.readTree(created.body());
                String id = map.path("id").asString(), detail = api + "/" + id;
                assertEquals("视觉综述工作台", map.path("title").asString());
                assertEquals("视觉资料", map.path("description").asString());
                assertEquals("结合附件看研究趋势", map.path("instructions").asString());
                assertEquals(1, map.path("paperCount").asInt());
                assertEquals(3, map.path("attachmentCount").asInt());
                assertEquals("list.md", map.path("attachments").get(0).path("name").asString());
                assertEquals("application/pdf", map.path("attachments").get(1).path("type").asString());
                assertEquals(pdf.length, map.path("attachments").get(1).path("size").asInt());
                assertEquals("application/octet-stream", map.path("attachments").get(2).path("type").asString());
                assertEquals(map.path("attachments"), json.readTree(owner.get(detail).body()).path("attachments"));
                var recent = json.readTree(owner.get(api).body()).get(0);
                assertEquals("视觉资料", recent.path("description").asString());
                assertEquals(3, recent.path("attachmentCount").asInt());
                assertEquals(404, other.get(detail).statusCode());
                assertEquals(404, delete(other, base, detail).statusCode());
                assertArrayEquals(pdf, db.queryForObject(
                        "SELECT content FROM personal_workbench_attachment WHERE workbench_id=? AND id=?",
                        byte[].class, id, map.path("attachments").get(1).path("id").asString()));
                assertEquals(204, delete(owner, base, detail).statusCode());
                assertEquals(0L, db.queryForObject(
                        "SELECT COUNT(*) FROM personal_workbench_attachment WHERE workbench_id=?", Long.class, id));
                assertEquals(jobs, db.queryForObject("SELECT COUNT(*) FROM library_job", Long.class));

                var tooMany = multipart(owner, base, api, Map.of(),
                        IntStream.range(0, 9).mapToObj(n -> new TestAttachment(n + ".dat", "application/octet-stream",
                                new byte[]{1})).toList());
                assertEquals(400, tooMany.statusCode(), tooMany.body());
                var oversized = multipart(owner, base, api, Map.of(), List.of(
                        new TestAttachment("large.dat", "application/octet-stream", new byte[8 * 1024 * 1024 + 1])));
                assertEquals(413, oversized.statusCode(), oversized.body());
                assertTrue(json.readTree(owner.get(api).body()).isEmpty());

                var pdfOnly = multipart(owner, base, api, Map.of(), List.of(file));
                assertEquals(201, pdfOnly.statusCode(), pdfOnly.body());
                var draft = json.readTree(pdfOnly.body());
                assertEquals("requirement", draft.path("title").asString());
                assertTrue(draft.path("topics").isEmpty());
                assertEquals(1, draft.path("attachmentCount").asInt());
            } finally {
                db.update("DELETE FROM library_user WHERE username IN (?,?)", username, visitor);
            }
        }
    }

    private static ConfigurableApplicationContext testApplication(Path data) {
        return new SpringApplicationBuilder(Application.class).initializers(context ->
                context.addBeanFactoryPostProcessor(factory -> ((BeanDefinitionRegistry)factory).removeBeanDefinition(
                        TaskManagementConfigUtils.SCHEDULED_ANNOTATION_PROCESSOR_BEAN_NAME)))
                .run("--server.port=0", "--debug=false", "--javacam.data-dir=" + data);
    }

    private static List<PersonalWorkbenchClassifier.Proposal> offeredPlans() {
        return List.of(proposal("Research method", "Private topic", "Computational methods"),
                proposal("Application", "Private applications", "Clinical applications"));
    }

    private static PersonalWorkbenchClassifier.Proposal proposal(String label, String root, String child) {
        var branch = new PersonalWorkbenchClassifier.PlanLeaf(child, "Review the methods relevant to the subtopic.");
        var group = new PersonalWorkbenchClassifier.PlanGroup(root, "Group surveys by " + label + ".", List.of(branch));
        return new PersonalWorkbenchClassifier.Proposal(UUID.randomUUID().toString(), label, group.scope(), List.of(group));
    }

    private static ObjectNode classification(ObjectMapper json, PersonalWorkbenchClassifier.Proposal plan) {
        var root = plan.groups().getFirst();
        var result = json.createObjectNode();
        var group = result.putArray("groups").addObject().put("label", root.label());
        group.putArray("children").addObject().put("label", root.children().getFirst().label()).putArray("paperIds").add("p1");
        return result;
    }

    private static void seedPlanDraft(ConfigurableApplicationContext app, String id,
                                      List<PersonalWorkbenchClassifier.Proposal> plans) {
        var db = app.getBean(JdbcTemplate.class);
        var queue = app.getBean(PersonalWorkbenchOrganizationMapper.class);
        var json = app.getBean(ObjectMapper.class);
        new TransactionTemplate(app.getBean(PlatformTransactionManager.class)).executeWithoutResult(status -> {
            db.update("UPDATE personal_workbench_organization SET state=?,error=NULL,lease_token=NULL,lease_until=NULL " +
                    "WHERE workbench_id=?", PersonalWorkbenchOrganizationMapper.AWAITING_CHOICE, id);
            queue.saveDraft(id, UUID.randomUUID().toString(), json.writeValueAsString(plans));
        });
    }

    private static void seedFinishedDirectory(ConfigurableApplicationContext app, String id,
                                              PersonalWorkbenchClassifier.Proposal plan) {
        var db = app.getBean(JdbcTemplate.class);
        var json = app.getBean(ObjectMapper.class);
        new TransactionTemplate(app.getBean(PlatformTransactionManager.class)).executeWithoutResult(status -> {
            String data = db.queryForObject("SELECT map_data FROM personal_workbench WHERE id=? FOR UPDATE", String.class, id);
            var map = (ObjectNode)json.readTree(data);
            var papers = List.of(json.readValue(map.path("papers").toString(), PersonalWorkbenchMap.Paper[].class));
            var directory = PersonalWorkbenchClassifier.apply(map.path("title").asString(), papers, classification(json, plan));
            map.set("topics", json.valueToTree(directory.topics()));
            map.set("papers", json.valueToTree(directory.papers()));
            map.set("guide", json.readTree(GUIDE));
            db.update("UPDATE personal_workbench SET topic_count=?,map_data=? WHERE id=?",
                    directory.topics().size(), json.writeValueAsString(map), id);
            db.update("UPDATE personal_workbench_organization SET state='semantic',error=NULL,lease_token=NULL,lease_until=NULL " +
                    "WHERE workbench_id=?", id);
        });
    }

    private record TestAttachment(String name, String type, byte[] content) {}

    private static HttpResponse<String> multipart(Browser browser, String base, String path,
                                                   Map<String, String> fields, List<TestAttachment> attachments)
            throws Exception {
        String csrf = browser.json().readTree(browser.get("/api/session").body()).path("csrf").asString();
        String boundary = UUID.randomUUID().toString();
        var body = new ArrayList<byte[]>();
        fields.forEach((name, value) -> body.add(utf8("--" + boundary + "\r\nContent-Disposition: form-data; name=\"" +
                name + "\"\r\n\r\n" + value + "\r\n")));
        for (var attachment : attachments) {
            body.add(utf8("--" + boundary + "\r\nContent-Disposition: form-data; name=\"attachments\"; filename=\"" +
                    attachment.name() + "\"\r\nContent-Type: " + attachment.type() + "\r\n\r\n"));
            body.add(attachment.content());
            body.add(utf8("\r\n"));
        }
        body.add(utf8("--" + boundary + "--\r\n"));
        var request = HttpRequest.newBuilder(URI.create(base + path)).header("X-CSRF-TOKEN", csrf)
                .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                .POST(HttpRequest.BodyPublishers.ofByteArrays(body)).build();
        return browser.client().send(request, HttpResponse.BodyHandlers.ofString());
    }

    private static byte[] utf8(String value) {
        return value.getBytes(StandardCharsets.UTF_8);
    }

    private static HttpResponse<String> delete(Browser browser, String base, String path)
            throws Exception {
        String csrf = browser.json().readTree(browser.get("/api/session").body()).path("csrf").asString();
        var request = HttpRequest.newBuilder(URI.create(base + path)).header("X-CSRF-TOKEN", csrf).DELETE().build();
        return browser.client().send(request, HttpResponse.BodyHandlers.ofString());
    }
}
