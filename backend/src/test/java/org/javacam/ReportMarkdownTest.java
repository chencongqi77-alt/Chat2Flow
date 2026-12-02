package org.javacam;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

import static org.junit.jupiter.api.Assertions.*;

class ReportMarkdownTest {
    @Test void exportsReviewedClaimsAndOnlyTheirSources() {
        var report = new ObjectMapper().readTree("""
            {
              "title": "位置偏差与检索噪声", "sourceTitle": "A Survey on RAG",
              "questions": [{"id":"Q1","question":"生成时为何忽略证据？"}],
              "sections": [{"title":"成因与机制", "paragraphs":[{"text":"1. 前处理 <x>","evidenceIds":["E1"]}],
                "table":{"headers":["方案 | 机制"],"rows":[{"cells":["过滤器"],"evidenceIds":["E2"]}]},
                "flow":{"steps":[{"text":"检索文档","evidenceIds":["E1"]},{"text":"生成回答","evidenceIds":["E2"]}]} }],
              "gaps": [{"description":"[E3] 未给出跨任务阈值。"}],
              "evidence": [
                {"id":"E1", "sectionTitle":"生成阶段", "page":31, "blockIndex":0, "quote":"Exact <quote> [19].",
                 "sourceContext":"The preceding source sentence.",
                 "papers":[{"title":"Paper A","year":2024}]},
                {"id":"E2", "sectionTitle":"方法比较", "page":32, "quote":"Model A", "table":{"row":2,"sourceRow":"| Model A |"}},
                {"id":"E3", "sectionTitle":"局限", "page":33, "quote":"Different settings."},
                {"id":"E4", "sectionTitle":"未引用材料", "quote":"Unused citation."}
              ]
            }
            """);
        String markdown = ReportMarkdown.render(report, "RAG", "比较适用条件");
        assertTrue(markdown.startsWith("# 位置偏差与检索噪声\n\n"));
        assertTrue(markdown.contains("来源综述**　A Survey on RAG"));
        assertTrue(markdown.contains("1\\. 前处理 &lt;x&gt; [E1](#e1)"));
        assertTrue(markdown.contains("| 方案 \\| 机制 | 依据 |\n| --- | --- |\n| 过滤器 | [E2](#e2) |"));
        assertTrue(markdown.contains("1. 检索文档 [E1](#e1)\n2. ↓ 生成回答 [E2](#e2)"));
        assertTrue(markdown.contains("[E3](#e3) 未给出跨任务阈值。"));
        assertTrue(markdown.contains("### E1\n\n生成阶段 · PDF 第 31 页 · 正文块 0"));
        assertTrue(markdown.contains("原文上文　The preceding source sentence.\n\n> Exact"));
        assertTrue(markdown.contains("> Exact &lt;quote&gt; \\[19\\]."));
        assertTrue(markdown.contains("Paper A（2024）"));
        assertTrue(markdown.contains("原表行　\\| Model A \\|"));
        assertFalse(markdown.contains("### E4"));
    }
}
