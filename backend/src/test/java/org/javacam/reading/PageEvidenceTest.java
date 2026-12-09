package org.javacam.reading;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;

class PageEvidenceTest {
    private final PageEvidence.Index index = new PageEvidence.Index("version",PageIndexService.PARSER,
            List.of(new PageEvidence.Page(1,"目录与收录标准。"),new PageEvidence.Page(2,"检索增强生成使用全文索引。"),
                    new PageEvidence.Page(3,"Dense retrieval uses embeddings. Traceable original text.")),
            List.of(new PageEvidence.Section("目录",1,3),new PageEvidence.Section("Retrieval",2,3)));

    @Test void returnsPhysicalPagesAndOriginalTextInBothLanguages() {
        PageIndexService.validate(index,"version");
        var english = PageEvidence.find(index,"How does dense retrieval work?");
        assertEquals(1,english.size());
        assertEquals("Retrieval",english.getFirst().section());
        assertEquals(3,english.getFirst().page());
        assertTrue(index.pages().get(2).text().contains(english.getFirst().text()));
        var chinese = PageEvidence.find(index,"什么是检索增强生成？");
        assertEquals(2,chinese.getFirst().page());
        assertTrue(index.pages().get(1).text().contains(chinese.getFirst().text()));
    }

    @Test void stopWordsAndUnknownTermsDoNotBecomeAnswers() {
        assertTrue(PageEvidence.find(index,"what is the").isEmpty());
        assertTrue(PageEvidence.find(index,"请问是什么？").isEmpty());
        assertTrue(PageEvidence.find(index,"neuroplasticity").isEmpty());
        assertTrue(PageEvidence.find(index,"embedding").isEmpty());
    }

    @Test void favorsDefinitionsAndDoesNotInventASectionOnBoundaryPages() {
        String page = "abcdefghijklmnopqrst ".repeat(15) + "Naive RAG consists of these stages. ".repeat(8);
        var phrases = new PageEvidence.Index("version",PageIndexService.PARSER,
                List.of(new PageEvidence.Page(1,"Examples include naive, advanced and modular RAG."),
                        new PageEvidence.Page(2,page)),
                List.of(new PageEvidence.Section("Abstract",1,1),new PageEvidence.Section("Naive RAG",2,2),
                        new PageEvidence.Section("Advanced RAG",2,2)));
        var best = PageEvidence.find(phrases,"What is Naive RAG?").getFirst();
        assertEquals(2,best.page());
        assertTrue(best.section().isEmpty());
        assertTrue(page.contains(best.text()));
        assertFalse(best.text().startsWith("lmnopqrst"));
    }

    @Test void requiresSameVersionAndContiguousPhysicalPages() {
        assertThrows(ResponseStatusException.class,() -> PageIndexService.validate(index,"different"));
        var missing = new PageEvidence.Index("version",PageIndexService.PARSER,
                List.of(new PageEvidence.Page(2,"text")),List.of());
        assertThrows(ResponseStatusException.class,() -> PageIndexService.validate(missing,"version"));
    }
}
