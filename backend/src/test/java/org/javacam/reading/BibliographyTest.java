package org.javacam.reading;

import org.javacam.document.LibraryFiles;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.FileTime;
import java.time.Instant;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

class BibliographyTest {
    private final JsonMapper json = JsonMapper.builder().build();

    @Test void bridgesReportedIdentifiersAcrossCopiesAndKeepsTheirOriginalEntries() {
        var doc = json.readTree("""
            {"reference":[
              {"DOI":"10.9999/EXAMPLE","unstructured":"Publisher citation. arXiv:2401.12345v3."},
              {"unstructured":"https://doi.org/10.48550/arXiv.2401.12345"},
              {"unstructured":"https://arxiv.org/abs/2401.12345v2 https://www.semanticscholar.org/paper/T/1234567890abcdef1234567890abcdef12345678"},
              {"unstructured":"https://www.semanticscholar.org/paper/1234567890abcdef1234567890abcdef12345678"}]}
            """);
        var rows = Bibliography.parse("paper",doc,true,Set.of("2401.12345"),json);
        assertEquals(1,rows.size());
        assertEquals("doi:10.9999/example",rows.getFirst().target());
        assertEquals("2401.12345",rows.getFirst().catalogId());
        assertEquals(4,rows.getFirst().entry().lines().count());
    }

    @Test void conflictingPublisherIdentitiesRemainSeparate() {
        var doc = json.readTree("""
            {"reference":[{"DOI":"10.9999/A","unstructured":"arXiv:2401.12345"},
                          {"DOI":"10.9999/B","unstructured":"arXiv:2401.12345"},
                          {"unstructured":"Combined ambiguous record: 10.9999/A and 10.9999/B"}]}
            """);
        var rows = Bibliography.parse("paper",doc,true,Set.of("2401.12345"),json);
        assertEquals(3,rows.size());
        assertTrue(rows.stream().allMatch(row -> row.catalogId() == null));
        assertTrue(rows.get(2).target().startsWith("raw:"));
    }

    @Test void unverifiedSearchUrlsDoNotBecomeTargetsAndEveryEvidencePageIsRetained() {
        var doc = json.readTree("""
            {"pages":4, "references":[
              {"id":"ref-A","entry":"Original record","link_kind":"arxiv_search","url":"https://arxiv.org/search/?query=arXiv:2401.12345"},
              {"id":"ref-B","entry":"Archive record","link_kind":"source","url":"https://aclanthology.org/2022.acl-long.1/"}],
             "sections":[
              {"id":"sec-A","title":"First","references":[{"id":"ref-A","quotes":[{"page":1,"block_index":5,"text":"First occurrence."}]}]},
              {"id":"sec-B","title":"Second","references":[{"id":"ref-A","quotes":[{"page":4,"block_index":12,"text":"Second occurrence."},
                                                                                   {"page":8,"text":"Out of bounds"}]}]}]}
            """);
        var rows = Bibliography.parse("reader",doc,false,Set.of("2401.12345"),json);
        var item = rows.getFirst();
        assertTrue(item.target().startsWith("raw:"));
        assertEquals("Original record",item.entry());
        assertNull(item.url());
        assertNull(item.catalogId());
        assertEquals("section:sec-A",item.groupId());
        var evidence = json.readTree(item.evidence());
        assertEquals(2,evidence.size());
        assertEquals(1,evidence.get(0).path("page").asInt());
        assertEquals(4,evidence.get(1).path("page").asInt());
        assertEquals("sec-B",evidence.get(1).path("sectionId").asString());
        assertEquals("https://aclanthology.org/2022.acl-long.1/",rows.get(1).url());
    }

    @Test void rejectsChangesToThePdfOrOriginalBibliography() {
        var pack = json.readTree("""
            {"source":{"source_sha256":"correct","pdf_pages":5},"references":[{"id":"r","entry":"First"}]}
            """);
        var reader = json.readTree("""
            {"pages":5,"references":[{"id":"r","entry":"First","title":"Display title"}]}
            """);
        assertDoesNotThrow(() -> ReferenceService.verifyPack(reader,pack,"correct"));
        assertThrows(ResponseStatusException.class,() -> ReferenceService.verifyPack(reader,pack,"other"));
        var stale = json.readTree(reader.toString().replace("First","Different original"));
        assertThrows(ResponseStatusException.class,() -> ReferenceService.verifyPack(stale,pack,"correct"));
    }

    @Test void findsAnExistingCatalogueJobWhenItsFilesBecomeReady(@TempDir Path temp) throws Exception {
        var jobs = new CatalogJobIndex(new LibraryFiles(temp.toString()),json);
        String id = "abcdef0123456789abcdef0123456789";
        Path directory = Files.createDirectories(temp.resolve("workspace").resolve(id));
        Files.writeString(directory.resolve("job.json"),"{\"id\":\""+id+"\",\"paper_id\":\"paper\"}");
        assertNull(jobs.ready("paper"));
        Files.writeString(directory.resolve("reader.json"),"{}");
        Files.writeString(directory.resolve("source.pdf"),"%PDF-");
        assertEquals(directory,jobs.ready("paper"));
        assertNull(jobs.ready("another paper"));
    }

    @Test void refreshesCachedReferencesAfterReplacingTheReader(@TempDir Path temp) throws Exception {
        var jobs = new CatalogJobIndex(new LibraryFiles(temp.toString()),json);
        Path reader = Files.writeString(temp.resolve("reader.json"), "{\"references\":[  ]}");
        Path update = Files.writeString(temp.resolve("update.json"), "{\"references\":[{}]}");
        var timestamp = FileTime.from(Instant.parse("2026-01-01T00:00:00Z"));
        Files.setLastModifiedTime(reader, timestamp);
        Files.setLastModifiedTime(update, timestamp);
        var original = Files.readAttributes(reader, BasicFileAttributes.class);
        var replacement = Files.readAttributes(update, BasicFileAttributes.class);
        assumeTrue(original.fileKey() != null && replacement.fileKey() != null);
        assertFalse(jobs.hasReferences(temp));

        Files.move(update, reader, StandardCopyOption.REPLACE_EXISTING);

        assertTrue(jobs.hasReferences(temp));
    }
}
