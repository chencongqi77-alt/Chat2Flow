package org.javacam;

import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

import static org.junit.jupiter.api.Assertions.*;

class CatalogSupplementTest {
    private static final String MANIFEST = """
            {"papers":[{"id":"%s","arxivId":"2604.10098","title":"Reviewed title","year":2026,
            "url":"https://arxiv.org/abs/2604.10098","pdf":"%s","topics":["new-branch"],
            "labels":["mechanistic-interpretability"],"alternateTitles":[],"published":"2026-04-11","updated":"2026-04-13",
            "publication":{"status":"publisher_verified","claim":"TMLR","url":"https://openreview.net/forum?id=paper",
            "surveyCertification":true}}]}
            """;
    private static final String PDF = "https://arxiv.org/pdf/2604.10098v2";

    @Test void addsVerifiedPaperAndRejectsMismatchedPdfOrBranch() {
        var entries = read("2604.10098", PDF);
        var inserted = CatalogSupplement.apply(List.of(), taxonomy(), entries).getFirst();
        assertEquals(PDF, inserted.pdf());
        assertEquals(List.of("new-branch"), inserted.topics());
        assertTrue(entries.getFirst().publication().surveyCertification());
        assertThrows(IllegalStateException.class, () -> read("2604.10098", "https://arxiv.org/pdf/2604.10099v2"));
        assertThrows(IllegalStateException.class, () -> CatalogSupplement.apply(List.of(), List.of(), entries));
    }

    @Test void duplicateKeepsOriginalIdAndPinnedPdfWhileMergingMemberships() {
        String id = "doi:10.1234/old";
        var original = new CatalogSource.Paper(id, "Original title", 2025, "https://doi.org/10.1234/old",
                "papers/old.pdf", List.of("old-branch"), List.of("existing-label"));
        var updated = CatalogSupplement.apply(List.of(original), taxonomy(), read(id, PDF));
        assertEquals(1, updated.size());
        assertEquals(id, updated.getFirst().id());
        assertEquals(2025, updated.getFirst().year());
        assertEquals(original.pdf(), updated.getFirst().pdf());
        assertEquals(List.of("new-branch", "old-branch"), updated.getFirst().topics());
        assertEquals(List.of("existing-label", "mechanistic-interpretability"), updated.getFirst().labels());
    }

    @Test void acceptsPublisherOnlyDateWithoutInventingAnArxivRecord() {
        String manifest = """
                {"papers":[{"id":"doi:10.18653/2026.findings-emnlp.1194","title":"Hybrid model survey","year":2026,
                "sourceRecordId":"acl:2026.findings-emnlp.1194","identifiers":["doi:10.18653/2026.findings-emnlp.1194"],
                "url":"https://aclanthology.org/2026.findings-emnlp.1194/","access":"source_only",
                "sourceUrls":[{"kind":"record","url":"https://aclanthology.org/2026.findings-emnlp.1194/"}],
                "topics":["new-branch"],"labels":[],"alternateTitles":[],"authors":["Zhuangfei Hu"],
                "yearBasis":"publication","publication":{"status":"publisher_verified","claim":"ACL Anthology",
                "url":"https://aclanthology.org/2026.findings-emnlp.1194/","published":"2026-10"}}]}
                """;
        var entries = CatalogSupplement.read(manifest.getBytes(StandardCharsets.UTF_8), new ObjectMapper());
        assertNull(entries.getFirst().arxivId());
        assertNull(entries.getFirst().published());
        assertEquals("2026-10", entries.getFirst().publication().published());
        assertEquals("", CatalogSupplement.apply(List.of(), taxonomy(), entries).getFirst().pdf());
        assertThrows(IllegalStateException.class, () -> CatalogSupplement.read(
                manifest.replace("2026-10", "2025-10").getBytes(StandardCharsets.UTF_8), new ObjectMapper()));
    }

    private static List<CatalogSupplement.Entry> read(String id, String pdf) {
        return CatalogSupplement.read(MANIFEST.formatted(id, pdf).getBytes(StandardCharsets.UTF_8), new ObjectMapper());
    }

    private static List<CatalogSource.Topic> taxonomy() {
        var branch = new CatalogSource.Topic("new-branch", "Branch", "分支", "1.1", null, null, List.of());
        var root = new CatalogSource.Topic("root", "Root", "主题", "01", null, List.of(branch), List.of());
        return List.of(root);
    }
}
