package org.javacam.catalog;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

import static org.junit.jupiter.api.Assertions.*;

class CatalogEntryTest {
    private static final String ARXIV = """
        {"id":"2603.12345","title":"Survey of Topic Classification","year":2026,
         "url":"https://arxiv.org/abs/2603.12345","topics":["agents"],"labels":["agent-planning"],
         "pdf":"%s","pdfUrl":"%s","arxivId":"2603.12345","published":"2026-03-01",
         "alternateTitles":["A Survey of Topic Classification"],
         "publication":{"status":"preprint","claim":"预印本"}}
        """;
    private static final String DOCUMENT = "https://arxiv.org/pdf/2603.12345v1";
    private static final ObjectMapper JSON = new ObjectMapper();

    @Test void separatesLocalDocumentPathFromVerifiedUpstreamResource() {
        var entry = JSON.readValue(ARXIV.formatted("papers/2603.12345v1.pdf",DOCUMENT),CatalogEntry.class);
        entry.validate();
        assertEquals("papers/2603.12345v1.pdf",entry.paper().pdf());
        assertEquals(DOCUMENT,entry.evidence().pdfUrl());
        assertEquals("A Survey of Topic Classification",entry.evidence().summary().alternateTitles().getFirst());
        assertThrows(IllegalStateException.class, () -> JSON.readValue(
                ARXIV.formatted("papers/../2603.12345v1.pdf",DOCUMENT),CatalogEntry.class).validate());
        assertThrows(IllegalStateException.class, () -> JSON.readValue(
                ARXIV.formatted(DOCUMENT,DOCUMENT),CatalogEntry.class).validate());
        assertThrows(IllegalStateException.class, () -> JSON.readValue(
                ARXIV.formatted("papers/2603.12345v1.pdf","https://arxiv.org/pdf/2603.00000"),CatalogEntry.class).validate());
    }

    @Test void allowsVerifiedBibliographicRecordWithoutLocalFullText() {
        String citation = """
            {"id":"doi:10.18653/2026.example.1","title":"A Survey Published by a Society","year":2026,
             "url":"https://doi.org/10.18653/2026.example.1","pdf":"","topics":["agents"],
             "sourceRecordId":"acl:2026.example.1","authors":["Fang Li"],"yearBasis":"publication",
             "identifiers":["acl:2026.example.1"],"access":"source_only","abstract":"Article abstract.",
             "sourceUrls":[{"kind":"record","url":"https://aclanthology.org/2026.example.1/"}],
             "publication":{"status":"publisher_verified","claim":"出版方已核验","published":"2026-10",
                            "url":"https://aclanthology.org/2026.example.1/"}}
            """;
        var entry = JSON.readValue(citation,CatalogEntry.class);
        entry.validate();
        assertTrue(entry.paper().pdf().isEmpty());
        assertNull(entry.evidence().summary().arxivId());
        assertEquals("2026-10",entry.evidence().summary().publication().published());
        assertEquals("Article abstract.",entry.evidence().metadata().abstractText());
        assertThrows(IllegalStateException.class, () -> JSON.readValue(citation.replace("2026-10","2025-10"),
                CatalogEntry.class).validate());
    }

    @Test void enforcesPdfAvailabilityEvenForAnEntryWithoutSourceMetadata() {
        String entry = """
            {"id":"2603.12345","title":"Survey of Topic Classification","year":2026,
             "url":"https://arxiv.org/abs/2603.12345","topics":["agents"],
             "pdf":"%s","access":%s,"pdfUrl":%s}
            """;
        JSON.readValue(entry.formatted("papers/2603.12345v1.pdf","null","null"),CatalogEntry.class).validate();
        JSON.readValue(entry.formatted("","\"source_only\"","\"\""),CatalogEntry.class).validate();
        assertThrows(IllegalStateException.class, () -> JSON.readValue(
                entry.formatted("","null","null"),CatalogEntry.class).validate());
        assertThrows(IllegalStateException.class, () -> JSON.readValue(
                entry.formatted("","\"open_pdf\"","null"),CatalogEntry.class).validate());
        assertThrows(IllegalStateException.class, () -> JSON.readValue(
                entry.formatted("","\"source_only\"","\"" + DOCUMENT + "\""),CatalogEntry.class).validate());
        assertThrows(IllegalStateException.class, () -> JSON.readValue(
                entry.formatted("papers/2603.12345v1.pdf","\"source_only\"","null"),CatalogEntry.class).validate());
    }
}
