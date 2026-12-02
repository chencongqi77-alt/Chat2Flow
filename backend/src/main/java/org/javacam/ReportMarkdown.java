package org.javacam;

import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.StreamSupport;
import tools.jackson.databind.JsonNode;

/** Serialize the reviewed report, using the same evidence IDs as the reader. */
final class ReportMarkdown {
    private static final Pattern EVIDENCE_ID = Pattern.compile("E[1-9]\\d*");
    private static final Pattern INLINE_EVIDENCE = Pattern.compile("\\[(E[1-9]\\d*)]|\\b(E[1-9]\\d*)\\b");

    private ReportMarkdown() {}

    static String render(JsonNode report, String topic, String intent) {
        var evidence = new LinkedHashMap<String, JsonNode>();
        for (var card : report.path("evidence")) {
            String id = card.path("id").asString("");
            if (EVIDENCE_ID.matcher(id).matches()) evidence.putIfAbsent(id, card);
        }
        var cited = new LinkedHashSet<String>();
        var out = new StringBuilder("# ").append(plain(report.path("title").asString(topic))).append("\n\n");
        String source = report.path("sourceTitle").asString("");
        if (!source.isBlank()) out.append("**来源综述**　").append(plain(source)).append("\n\n");
        if (!topic.isBlank() && !topic.equals(report.path("title").asString("")))
            out.append("**研究主题**　").append(plain(topic)).append("\n\n");
        if (!intent.isBlank()) out.append("**研究意图**　").append(plain(intent)).append("\n\n");

        if (!report.path("questions").isEmpty()) {
            out.append("## 研究问题\n\n");
            for (var question : report.path("questions"))
                out.append("- ").append(plain(question.path("question").asString(""))).append('\n');
            out.append('\n');
        }
        for (var section : report.path("sections")) {
            out.append("## ").append(plain(section.path("title").asString(""))).append("\n\n");
            for (var paragraph : section.path("paragraphs")) {
                out.append(plain(paragraph.path("text").asString("")))
                   .append(citations(paragraph, evidence, cited)).append("\n\n");
            }
            var table = section.path("table");
            if (!table.path("rows").isEmpty()) {
                out.append("| ").append(cells(table.path("headers"))).append(" | 依据 |\n|");
                out.append(" --- |".repeat(table.path("headers").size() + 1)).append('\n');
                for (var row : table.path("rows"))
                    out.append("| ").append(cells(row.path("cells"))).append(" |")
                       .append(citations(row, evidence, cited)).append(" |\n");
                out.append('\n');
            }
            var steps = section.path("flow").path("steps");
            if (!steps.isEmpty()) {
                out.append("**技术流程**\n\n");
                for (int index = 0; index < steps.size(); index++) {
                    var step = steps.get(index);
                    out.append(index + 1).append(". ");
                    if (index > 0) out.append("↓ ");
                    out.append(plain(step.path("text").asString("")))
                       .append(citations(step, evidence, cited)).append('\n');
                }
                out.append('\n');
            }
        }
        if (!report.path("gaps").isEmpty()) {
            out.append("## 尚待研究的问题\n\n");
            for (var gap : report.path("gaps")) {
                out.append("- ").append(linkGap(gap.path("description").asString(""), evidence, cited)).append('\n');
            }
            out.append('\n');
        }
        if (!cited.isEmpty()) out.append("## 原文依据\n\n");
        evidence.forEach((id, card) -> {
            if (!cited.contains(id)) return;
            out.append("### ").append(id).append("\n\n").append(plain(card.path("sectionTitle").asString("")));
            int page = card.path("page").asInt(0);
            if (page > 0) out.append(" · PDF 第 ").append(page).append(" 页");
            int block = card.path("blockIndex").asInt(-1);
            if (block >= 0) out.append(" · 正文块 ").append(block);
            var table = card.path("table");
            if (table.isObject()) {
                String caption = table.path("caption").asString("");
                out.append(" · ").append(caption.isBlank() ? "原文表格" : plain(caption))
                   .append(" · 第 ").append(table.path("row").asInt()).append(" 行");
            }
            out.append("\n\n");
            String lead = card.path("sourceLead").asString("");
            if (!lead.isBlank()) out.append("原段开头　").append(plain(lead)).append("\n\n");
            String context = card.path("sourceContext").asString("");
            if (!context.isBlank() && !context.equals(lead)) out.append("原文上文　").append(plain(context)).append("\n\n");
            out.append("> ").append(plain(card.path("quote").asString(""))).append("\n\n");
            String sourceRow = table.path("sourceRow").asString("");
            if (!sourceRow.isBlank()) out.append("原表行　").append(plain(sourceRow)).append("\n\n");
            for (var paper : card.path("papers")) {
                out.append("- ").append(plain(paper.path("title").asString("")));
                int year = paper.path("year").asInt(0);
                if (year > 0) out.append("（").append(year).append("）");
                out.append('\n');
            }
            if (!card.path("papers").isEmpty()) out.append('\n');
        });
        return out.toString().stripTrailing() + '\n';
    }

    private static String cells(JsonNode values) {
        return StreamSupport.stream(values.spliterator(), false)
                .map(value -> plain(value.asString(""))).collect(Collectors.joining(" | "));
    }

    private static String citations(JsonNode claim, Map<String, JsonNode> evidence, Set<String> cited) {
        var links = new StringBuilder();
        for (var reference : claim.path("evidenceIds")) {
            String id = reference.asString("");
            if (evidence.containsKey(id)) {
                cited.add(id);
                links.append(' ').append(link(id));
            }
        }
        return links.toString();
    }

    private static String linkGap(String gap, Map<String, JsonNode> evidence, Set<String> cited) {
        var out = new StringBuilder();
        var matcher = INLINE_EVIDENCE.matcher(gap);
        int start = 0;
        while (matcher.find()) {
            String id = matcher.group(1) == null ? matcher.group(2) : matcher.group(1);
            if (!evidence.containsKey(id)) continue;
            out.append(plain(gap.substring(start, matcher.start()))).append(link(id));
            cited.add(id);
            start = matcher.end();
        }
        return out.append(plain(gap.substring(start))).toString();
    }

    private static String link(String id) {
        return "[" + id + "](#e" + id.substring(1) + ")";
    }

    private static String plain(String text) {
        return text.replaceAll("\\s+", " ").replace("\\", "\\\\").replace("&", "&amp;").replace("<", "&lt;")
                .replace(">", "&gt;").replace("*", "\\*").replace("_", "\\_").replace("`", "\\`")
                .replace("[", "\\[").replace("]", "\\]").replace("|", "\\|").replace("#", "\\#")
                .replaceFirst("^([-+])(?= |$)", "\\\\$1")
                .replaceFirst("^(\\d+)([.)])(?= )", "$1\\\\$2");
    }
}
