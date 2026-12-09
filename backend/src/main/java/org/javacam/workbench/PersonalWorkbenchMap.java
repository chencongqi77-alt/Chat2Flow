package org.javacam.workbench;

import java.net.URI;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Pattern;
import org.commonmark.ext.gfm.tables.TableHead;
import org.commonmark.ext.gfm.tables.TableRow;
import org.commonmark.ext.gfm.tables.TablesExtension;
import org.commonmark.node.*;
import org.commonmark.parser.Parser;
import org.springframework.web.server.ResponseStatusException;

final class PersonalWorkbenchMap {
    private static final int MAX_BUBBLES = 12;
    private static final int MAX_ROWS = 3000;
    private static final String DEFAULT_ROOT = "未分组";
    private static final String DEFAULT_CHILD = "综述条目";
    private static final Pattern YEAR = Pattern.compile("(?<![0-9])((?:19|20)[0-9]{2})(?![0-9])");
    private static final Pattern TEXT_LINK = Pattern.compile("https?://[^\\s<>]+");
    private static final Pattern UNCLOSED_LINK_LABEL = Pattern.compile("^\\[([^\\[\\]]+?)\\((https?://[^\\s()]+)\\)\\s*(.*)$");
    private static final Parser MARKDOWN = Parser.builder().extensions(List.of(TablesExtension.create())).build();

    record Topic(String id, String name, String nameZh, String number, String parentId, int paperCount,
                 int directCount, List<Topic> children) {}
    record Paper(String id, String title, int year, String url, String pdf, List<String> topics, String summary,
                 String authors, String venue) {}
    record Snapshot(String title, List<Topic> topics, List<Paper> papers) {}
    record TextSource(String filename, String content) {}
    private record Group(String root, String child) {}
    private record Row(String title, String url, int year, String summary, String authors, String venue, Group group) {}
    private record LinkLabel(String title, String url) {}

    private static class Entry {
        final String id;
        final Row row;
        final LinkedHashSet<String> topics = new LinkedHashSet<>();

        Entry(String id, Row row) {
            this.id = id;
            this.row = row;
        }

        Paper paper() {
            return new Paper(id, row.title(), row.year(), row.url(), "", List.copyOf(topics), row.summary(),
                    row.authors(), row.venue());
        }
    }

    static Snapshot parse(String content, String filename, String instructions) {
        var parsed = sourceRows(content, filename);
        if (parsed.rows.isEmpty())
            throw PersonalWorkbenchService.bad("没有识别到综述条目，请选择带条目标题的清单");
        return snapshot(parsed.title, parsed.rows, instructions);
    }

    static Snapshot fromAttachments(List<TextSource> sources, String instructions) {
        String title = "";
        var rows = new ArrayList<Row>();
        for (var source : sources) {
            SourceRows parsed;
            try {
                parsed = sourceRows(source.content(), source.filename());
            } catch (ResponseStatusException invalidList) {
                // Requirements files can contain notes or table data that cannot be interpreted as a survey list.
                continue;
            }
            if (parsed.rows.size() > MAX_ROWS - rows.size()) continue;
            if (title.isEmpty() && !parsed.rows.isEmpty()) title = parsed.title;
            rows.addAll(parsed.rows);
        }
        return snapshot(title, rows, instructions);
    }

    private static SourceRows sourceRows(String content, String filename) {
        if (content.startsWith("\uFEFF")) content = content.substring(1);
        var parsed = new SourceRows();
        if (filename.toLowerCase(Locale.ROOT).endsWith(".csv")) {
            parsed.csv(content);
        } else {
            parsed.markdown(MARKDOWN.parse(content));
            if (parsed.rows.isEmpty() && (filename.isEmpty() || filename.toLowerCase(Locale.ROOT).endsWith(".txt")))
                parsed.text(content);
        }
        if (parsed.title.isEmpty() && !filename.isEmpty()) {
            int slash = filename.lastIndexOf('/');
            parsed.title = filename.substring(slash + 1).replaceFirst("\\.[^.]+$", "");
        }
        return parsed;
    }

    private static Snapshot snapshot(String title, List<Row> rows, String instructions) {
        boolean byYear = instructions.contains("按年份") || instructions.contains("按发表年") ||
                instructions.toLowerCase(Locale.ROOT).contains("by year");
        return assemble(title, rows, byYear);
    }

    private static Snapshot assemble(String title, List<Row> rows, boolean byYear) {
        var entries = new LinkedHashMap<String, Entry>();
        var groups = new LinkedHashMap<String, Branch>();
        for (Row row : rows) {
            String key = row.url().isEmpty() ? row.title().toLowerCase(Locale.ROOT) : row.url();
            Entry entry = entries.computeIfAbsent(key, ignored -> new Entry("p" + (entries.size() + 1), row));
            Group group = row.group();
            String root = byYear ? row.year() == 0 ? "年份未注明" : Integer.toString(row.year()) : group.root();
            String child = byYear && !DEFAULT_ROOT.equals(group.root()) ? nestedLabel(group.root(), group.child())
                    : group.child();
            groups.computeIfAbsent(root, ignored -> new Branch()).add(child, entry);
        }
        if (groups.size() > MAX_BUBBLES) groups = combineOverflow(groups);
        if (byYear && !groups.containsKey("更多主题")) {
            var sorted = new TreeMap<String, Branch>(Comparator.reverseOrder());
            sorted.putAll(groups);
            groups.clear();
            for (var group : sorted.entrySet()) {
                if (!group.getKey().equals("年份未注明")) groups.put(group.getKey(), group.getValue());
            }
            if (sorted.containsKey("年份未注明")) groups.put("年份未注明", sorted.get("年份未注明"));
        }

        var topics = new ArrayList<Topic>();
        for (var group : groups.entrySet()) {
            String number = Integer.toString(topics.size() + 1);
            String rootId = "t" + number;
            var children = new ArrayList<Topic>();
            for (var child : group.getValue().children.entrySet()) {
                String childNumber = number + "." + (children.size() + 1);
                String childId = "t" + childNumber;
                for (Entry entry : child.getValue()) {
                    entry.topics.add(rootId);
                    entry.topics.add(childId);
                }
                int count = child.getValue().size();
                children.add(topic(childId, child.getKey(), childNumber, rootId, count, count, List.of()));
            }
            topics.add(topic(rootId, group.getKey(), number, null, group.getValue().entries.size(), 0, children));
        }
        return new Snapshot(title, topics, entries.values().stream().map(Entry::paper).toList());
    }

    private static LinkedHashMap<String, Branch> combineOverflow(LinkedHashMap<String, Branch> groups) {
        var ordered = new ArrayList<>(groups.entrySet());
        ordered.sort(Comparator.comparingInt((Map.Entry<String, Branch> item) -> item.getValue().entries.size()).reversed());
        var reduced = new LinkedHashMap<String, Branch>();
        for (var group : ordered.subList(0, MAX_BUBBLES - 1)) reduced.put(group.getKey(), group.getValue());
        String extraLabel = "更多主题";
        while (reduced.containsKey(extraLabel)) extraLabel += "（其余）";
        var overflow = new Branch();
        for (var group : ordered.subList(MAX_BUBBLES - 1, ordered.size())) {
            for (var child : group.getValue().children.entrySet()) {
                for (Entry entry : child.getValue()) overflow.add(nestedLabel(group.getKey(), child.getKey()), entry);
            }
        }
        reduced.put(extraLabel, overflow);
        return reduced;
    }

    private static class Branch {
        final LinkedHashSet<Entry> entries = new LinkedHashSet<>();
        final LinkedHashMap<String, LinkedHashSet<Entry>> children = new LinkedHashMap<>();

        void add(String child, Entry entry) {
            entries.add(entry);
            children.computeIfAbsent(child, ignored -> new LinkedHashSet<>()).add(entry);
        }
    }

    private static Topic topic(String id, String label, String number, String parent, int total, int direct,
                               List<Topic> children) {
        return new Topic(id, label, label, number, parent, total, direct, children);
    }

    private static String nestedLabel(String root, String child) {
        return child.equals(DEFAULT_CHILD) ? root : shortText(root + " / " + child, 140);
    }

    private static class SourceRows {
        private String title = "";
        private final List<Row> rows = new ArrayList<>();
        private final TreeMap<Integer, String> headings = new TreeMap<>();

        void markdown(Node node) {
            if (node instanceof Heading heading) {
                heading(heading);
                return;
            }
            if (node instanceof TableRow tableRow) {
                if (!(tableRow.getParent() instanceof TableHead)) markdownRow(tableRow);
                return;
            }
            if (node instanceof Paragraph paragraph) {
                if (paragraph.getParent() instanceof ListItem || paragraph.getParent() instanceof Document)
                    markdownRow(paragraph);
                return;
            }
            for (Node child = node.getFirstChild(); child != null; child = child.getNext()) markdown(child);
        }

        void heading(Heading heading) {
            String label = shortText(plain(heading), 140);
            if (label.isEmpty()) return;
            if (heading.getLevel() == 1 && title.isEmpty() && rows.isEmpty()) {
                title = label;
                headings.clear();
                return;
            }
            int level = Math.max(2, heading.getLevel());
            headings.tailMap(level, true).clear();
            headings.put(level, label);
        }

        void markdownRow(Node node) {
            Group group = currentGroup();
            if (group == null) return;
            var candidates = new ArrayList<LinkLabel>();
            links(node, candidates);
            var link = candidates.stream().filter(SourceRows::entryLink).findFirst().orElse(null);
            String line = plain(node);
            if (link != null) {
                URI destination = PersonalWorkbenchSources.httpUri(link.url());
                if (node instanceof Paragraph && node.getParent() instanceof Document &&
                        !line.stripLeading().startsWith(link.title()) &&
                        PersonalWorkbenchSources.arxivId(link.url()).isEmpty()) return;
                add(link.title(), destination.toASCIIString(), year(line), description(line, link.title()), "", "", group);
            } else if (candidates.isEmpty() && node instanceof Paragraph && node.getParent() instanceof ListItem &&
                    node.getNext() == null && line.strip().length() >= 8 && !line.stripLeading().startsWith(":")) {
                var unclosedLabel = UNCLOSED_LINK_LABEL.matcher(line.strip());
                if (unclosedLabel.matches() && entryLink(new LinkLabel(unclosedLabel.group(1), unclosedLabel.group(2)))) {
                    add(unclosedLabel.group(1), unclosedLabel.group(2), year(unclosedLabel.group(3)), "", "", "", group);
                } else {
                    add(line, "", year(line), "", "", "", group);
                }
            }
        }

        private static String description(String text, String label) {
            if (!text.strip().startsWith(label)) return "";
            var suffix = text.strip().substring(label.length()).strip();
            var matcher = Pattern.compile("^(?:[:：]|[-–—])\\s+(.+)").matcher(suffix);
            return matcher.find() ? matcher.group(1) : "";
        }

        private static boolean entryLink(LinkLabel candidate) {
            String label = candidate.title().strip();
            URI uri = PersonalWorkbenchSources.httpUri(candidate.url());
            if (uri == null || label.length() < 7) return false;
            String host = uri.getHost().toLowerCase(Locale.ROOT);
            return !host.matches("(?:www\\.)?github\\.com|(?:user-images|avatars)\\.githubusercontent\\.com")
                    && !label.toLowerCase(Locale.ROOT).matches("(?:pdf|paper|abstract|project|homepage|website|source|repo|download|代码|原文|下载)(?:\\s*[:：].*)?");
        }

        private Group currentGroup() {
            if (headings.values().stream().anyMatch(SourceRows::nonContentHeading)) return null;
            if (headings.isEmpty()) return new Group(DEFAULT_ROOT, DEFAULT_CHILD);
            var root = headings.firstEntry();
            String child = String.join(" / ", headings.tailMap(root.getKey(), false).values());
            return new Group(root.getValue(), child.isEmpty() ? DEFAULT_CHILD : shortText(child, 140));
        }

        private static boolean nonContentHeading(String heading) {
            return heading.toLowerCase(Locale.ROOT).matches(
                    "(?:目录|链接|致谢|如何引用|许可|contents|table of contents|outline|license|how to cite|citation|acknowledg(?:e)?ments?)");
        }

        void text(String content) {
            for (String line : content.split("\\R")) {
                String value = line.strip().replaceFirst("^(?:[-+*]|[0-9]+\\.)\\s+", "");
                if (value.isBlank()) continue;
                var url = TEXT_LINK.matcher(value);
                if (!url.find()) {
                    add(value, "", year(value), "", "", "", new Group(DEFAULT_ROOT, DEFAULT_CHILD));
                } else {
                    String label = value.substring(0, url.start()).replaceFirst("[\\s|:;—-]+$", "");
                    String destination = url.group().replaceFirst("[.,;]+$", "");
                    add(label.isEmpty() ? destination : label, destination, year(value), "", "", "",
                            new Group(DEFAULT_ROOT, DEFAULT_CHILD));
                }
            }
        }

        void csv(String content) {
            List<List<String>> table = readCsv(content);
            if (table.isEmpty()) return;
            var header = table.getFirst().stream().map(value -> value.strip().toLowerCase(Locale.ROOT)).toList();
            int titleAt = column(header, "title", "paper", "paper title", "name", "题名", "标题", "论文");
            int linkAt = column(header, "url", "link", "paper url", "doi", "链接", "来源");
            int yearAt = column(header, "year", "date", "publication year", "年份", "发表年份", "日期");
            int rootAt = column(header, "topic", "category", "主题", "分类");
            int childAt = column(header, "subtopic", "subcategory", "子主题", "子分类");
            int abstractAt = column(header, "summary", "abstract", "摘要", "简介");
            int authorsAt = column(header, "authors", "author", "作者");
            int venueAt = column(header, "venue", "journal", "期刊", "会议");
            boolean hasHeader = titleAt >= 0;
            if (!hasHeader) {
                titleAt = 0;
                linkAt = 1;
                yearAt = 2;
                rootAt = 3;
            }
            for (List<String> row : table.subList(hasHeader ? 1 : 0, table.size())) {
                String root = shortText(cell(row, rootAt), 140);
                String child = shortText(cell(row, childAt), 140);
                String url = cell(row, linkAt);
                if (url.matches("10\\.[0-9]{4,9}/\\S+")) url = "https://doi.org/" + url;
                add(cell(row, titleAt), url, year(cell(row, yearAt)), cell(row, abstractAt), cell(row, authorsAt),
                        cell(row, venueAt), new Group(root.isEmpty() ? DEFAULT_ROOT : root,
                                child.isEmpty() ? DEFAULT_CHILD : child));
            }
        }

        void add(String title, String url, int year, String description, String authors, String venue, Group group) {
            String label = shortText(title, 600);
            if (label.isEmpty()) return;
            String id = PersonalWorkbenchSources.arxivId(url);
            URI destination = PersonalWorkbenchSources.httpUri(url);
            String paperUrl = !id.isEmpty() ? "https://arxiv.org/abs/" + id
                    : destination == null || destination.getPath().toLowerCase(Locale.ROOT).endsWith(".pdf")
                        ? "" : destination.toASCIIString();
            rows.add(new Row(label, paperUrl, year, shortText(description, 5000), shortText(authors, 1200),
                    shortText(venue, 200), group));
            if (rows.size() > MAX_ROWS) throw PersonalWorkbenchService.bad("每个工作台最多导入 3000 条清单记录");
        }
    }

    private static List<List<String>> readCsv(String content) {
        var rows = new ArrayList<List<String>>();
        var row = new ArrayList<String>();
        var field = new StringBuilder();
        boolean quoted = false;
        for (int i = 0; i < content.length(); i++) {
            char character = content.charAt(i);
            if (character == '"' && (quoted || field.isEmpty())) {
                if (quoted && i + 1 < content.length() && content.charAt(i + 1) == '"') {
                    field.append('"');
                    i++;
                } else {
                    quoted = !quoted;
                }
            } else if (!quoted && (character == ',' || character == '\r' || character == '\n')) {
                row.add(field.toString());
                field.setLength(0);
                if (character != ',') {
                    if (character == '\r' && i + 1 < content.length() && content.charAt(i + 1) == '\n') i++;
                    if (row.stream().anyMatch(value -> !value.isBlank())) rows.add(row);
                    row = new ArrayList<>();
                }
            } else {
                field.append(character);
            }
        }
        if (quoted) throw PersonalWorkbenchService.bad("CSV 中有未闭合的引号");
        row.add(field.toString());
        if (row.stream().anyMatch(value -> !value.isBlank())) rows.add(row);
        return rows;
    }

    private static int column(List<String> header, String... names) {
        for (String name : names) {
            int index = header.indexOf(name);
            if (index >= 0) return index;
        }
        return -1;
    }

    private static String cell(List<String> row, int index) {
        return index < 0 || index >= row.size() ? "" : row.get(index).strip();
    }

    private static int year(String text) {
        var match = YEAR.matcher(text);
        return match.find() ? Integer.parseInt(match.group(1)) : 0;
    }

    private static void links(Node node, List<LinkLabel> values) {
        if (node instanceof Link link) values.add(new LinkLabel(plain(link), link.getDestination()));
        else for (Node child = node.getFirstChild(); child != null; child = child.getNext()) links(child, values);
    }

    private static String plain(Node node) {
        if (node instanceof Text text) return text.getLiteral();
        if (node instanceof Code code) return code.getLiteral();
        if (node instanceof SoftLineBreak || node instanceof HardLineBreak || node instanceof HtmlInline) return " ";
        var text = new StringBuilder();
        for (Node child = node.getFirstChild(); child != null; child = child.getNext()) {
            if (!text.isEmpty() && node instanceof TableRow) text.append(' ');
            text.append(plain(child));
        }
        return text.toString();
    }

    static String shortText(String value, int max) {
        String text = value.replaceAll("[\\s\\p{Z}\\p{Cc}]+", " ").strip();
        return text.length() > max ? text.substring(0,
                Character.isHighSurrogate(text.charAt(max - 1)) ? max - 1 : max).stripTrailing() : text;
    }

    private PersonalWorkbenchMap() {}
}
