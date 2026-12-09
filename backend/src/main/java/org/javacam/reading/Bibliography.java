package org.javacam.reading;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Identity comes from printed/provider identifiers. Only excerpts tied to a reference are evidence. */
final class Bibliography {
    private static final Pattern DOI = Pattern.compile("(?i)\\b(10\\.\\d{4,9}/[-._;()/:A-Z0-9]+)");
    private static final String ARXIV_NUMBER = "(\\d{4}\\.\\d{4,5}|[a-z.-]+/\\d{7})(?:v\\d+)?(?![a-z0-9])";
    private static final Pattern ARXIV = Pattern.compile("(?i)(?<![a-z0-9.-])(?:arxiv\\s*:\\s*|(?:www\\.|export\\.)?arxiv\\.org/(?:abs|pdf)/)" + ARXIV_NUMBER);
    private static final Pattern ARXIV_DOI = Pattern.compile("(?i)10\\.48550/arxiv\\." + ARXIV_NUMBER);
    private static final Pattern S2 = Pattern.compile("(?i)(?<![a-z0-9.-])(?:www\\.)?semanticscholar\\.org/paper/(?:[^\\s/]+/)?([a-f0-9]{40})\\b");
    private static final Pattern YEAR = Pattern.compile("(?<![\\d./])(?:19|20)\\d{2}(?![\\d./])");

    record Row(int ordinal, String target, String groupId, String label, String title, String entry,
               String url, String catalogId, String evidence) {}
    record Evidence(String sectionId, String section, int page, Integer blockIndex, String text) {}
    private record Item(int ordinal, String title, String entry, LinkedHashSet<String> ids, String year,
                        List<Evidence> quotes, String sourceUrl) {}

    static String sha(byte[] bytes) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)); }
        catch (NoSuchAlgorithmException ex) { throw new IllegalStateException(ex); }
    }

    static String hash(String value) { return sha(value.getBytes(StandardCharsets.UTF_8)); }
    static String field(JsonNode node, String key) { return node.path(key).asString("").trim(); }

    static LinkedHashSet<String> ids(String value) {
        var out = new LinkedHashSet<String>();
        var doi = DOI.matcher(value);
        while (doi.find()) {
            String id = doi.group(1).toLowerCase(Locale.ROOT).replaceAll("[.,;:]+$", "");
            while (id.endsWith(")") && id.chars().filter(c -> c == ')').count() > id.chars().filter(c -> c == '(').count())
                id = id.substring(0, id.length()-1);
            if (id.length() > 500) continue;
            out.add("doi:" + id);
            var preprint = ARXIV_DOI.matcher(id);
            if (preprint.matches()) out.add("arxiv:" + preprint.group(1));
        }
        var arxiv = ARXIV.matcher(value);
        while (arxiv.find()) out.add("arxiv:" + arxiv.group(1).toLowerCase(Locale.ROOT));
        var s2 = S2.matcher(value);
        while (s2.find()) out.add("s2:" + s2.group(1).toLowerCase(Locale.ROOT));
        return out;
    }

    private static LinkedHashSet<String> aliases(JsonNode ref, String entry) {
        var asserted = ids(field(ref,"DOI"));
        var candidates = new LinkedHashSet<>(asserted);
        candidates.addAll(ids(entry));
        if (!"arxiv_search".equals(field(ref,"link_kind"))) candidates.addAll(ids(field(ref,"url")));
        // A single printed entry can cite multiple works. The publisher's explicit DOI can still be used.
        if (conflicting(candidates)) return conflicting(asserted) ? new LinkedHashSet<>() : asserted;
        return candidates;
    }

    private static boolean conflicting(Set<String> ids) {
        for (String prefix : List.of("doi:", "arxiv:", "s2:")) {
            long count = ids.stream().filter(id -> id.startsWith(prefix))
                    .filter(id -> !id.startsWith("doi:10.48550/arxiv.")).count();
            if (count > 1) return true;
        }
        return false;
    }

    private static String canonical(Set<String> ids) {
        return ids.stream().filter(id -> id.startsWith("doi:") && !id.startsWith("doi:10.48550/arxiv."))
                .findFirst().orElseGet(() -> ids.stream().sorted().findFirst().orElseThrow());
    }


    private static String year(String entry) {
        var matcher = YEAR.matcher(entry.replaceAll("(?i)(?:https?://|10\\.\\d{4,9}/)\\S+", ""));
        Set<String> years = new LinkedHashSet<>();
        while (matcher.find()) years.add(matcher.group());
        return years.size() == 1 ? years.iterator().next() : "";
    }

    private static Map<String,List<Evidence>> evidence(JsonNode doc) {
        var result = new HashMap<String,List<Evidence>>();
        int pages = doc.path("pages").asInt(0);
        for (var section : doc.path("sections")) {
            for (var ref : section.path("references")) {
                String referenceId = field(ref,"id");
                if (referenceId.isEmpty()) continue;
                for (var q : ref.path("quotes")) {
                    int page = q.path("page").asInt(0);
                    if (page < 1 || page > pages || field(q,"text").isBlank()) continue;
                    int block = q.path("block_index").asInt(-1);
                    result.computeIfAbsent(referenceId, k -> new ArrayList<>()).add(new Evidence(
                            field(section,"id"), field(section,"title"), page, block < 0 ? null : block, field(q,"text")));
                }
            }
        }
        return result;
    }

    private static String verifiedPaperUrl(JsonNode ref) {
        if (!"source".equals(field(ref,"link_kind"))) return null;
        try {
            var uri = URI.create(field(ref,"url"));
            if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && uri.getUserInfo() == null)
                return uri.toString();
        } catch (IllegalArgumentException ignored) {
            // The original bibliography remains available even if a link is malformed.
        }
        return null;
    }

    static List<Row> parse(String source, JsonNode doc, boolean publisher, Set<String> catalog, ObjectMapper json) {
        var quotes = publisher ? Map.<String,List<Evidence>>of() : evidence(doc);
        var items = new ArrayList<Item>();
        var parents = new HashMap<String,String>();
        for (var ref : doc.path(publisher ? "reference" : "references")) {
            int ordinal = items.size() + 1;
            String title = field(ref, publisher ? "article-title" : "title");
            if (publisher && title.isBlank()) title = field(ref,"volume-title");
            String raw = field(ref,publisher ? "unstructured" : "entry");
            if (raw.isBlank()) {
                var fields = new ArrayList<String>();
                for (String key : List.of("author","article-title","volume-title","journal-title","volume","first-page","year","DOI"))
                    if (!field(ref,key).isEmpty()) fields.add(field(ref,key));
                raw = fields.isEmpty() ? ref.toString() : String.join(" · ", fields);
            }
            var aliases = aliases(ref,raw);
            if (aliases.isEmpty()) aliases.add("raw:" + hash(source + "\n" + raw.strip().replaceAll("\\s+", " ")));
            String anchor = aliases.iterator().next();
            for (var alias : aliases) {
                String a = root(parents,anchor), b = root(parents,alias);
                if (!a.equals(b)) parents.put(b,a);
            }
            String date = field(ref,"year");
            if (!date.matches("(19|20)\\d{2}")) date = year(raw);
            items.add(new Item(ordinal, title.isBlank() ? raw : title, raw, aliases, date,
                    quotes.getOrDefault(field(ref,"id"),List.of()), verifiedPaperUrl(ref)));
        }
        var works = new LinkedHashMap<String,List<Item>>();
        for (var item : items)
            works.computeIfAbsent(root(parents,item.ids.iterator().next()), k -> new ArrayList<>()).add(item);
        // A preprint or provider ID shared by conflicting publisher records cannot prove they are the same work.
        var verified = new LinkedHashMap<String,List<Item>>();
        for (var component : works.values()) {
            var ids = new TreeSet<String>();
            component.forEach(item -> ids.addAll(item.ids));
            if (!conflicting(ids)) {
                verified.put(canonical(ids),component);
                continue;
            }
            for (var item : component) {
                String target = canonical(item.ids);
                var separated = new Item(item.ordinal,item.title,item.entry,new LinkedHashSet<>(List.of(target)),
                                         item.year,item.quotes,item.sourceUrl);
                verified.computeIfAbsent(target, key -> new ArrayList<>()).add(separated);
            }
        }
        var rows = new ArrayList<Row>();
        for (var copies : verified.values()) {
            var item = copies.getFirst();
            var aliases = new TreeSet<String>();
            var entries = new LinkedHashSet<String>();
            var contexts = new LinkedHashSet<Evidence>();
            for (var copy : copies) {
                aliases.addAll(copy.ids); entries.add(copy.entry); contexts.addAll(copy.quotes);
            }
            String target = canonical(aliases);
            String catalogId = aliases.stream().map(v -> v.startsWith("arxiv:") ? v.substring(6) : v)
                    .filter(catalog::contains).findFirst().orElse(null);
            String url = target.startsWith("doi:") ? "https://doi.org/" + target.substring(4) :
                    target.startsWith("arxiv:") ? "https://arxiv.org/abs/" + target.substring(6) :
                    target.startsWith("s2:") ? "https://www.semanticscholar.org/paper/" + target.substring(3) :
                    copies.stream().map(Item::sourceUrl).filter(Objects::nonNull).findFirst().orElse(null);
            var chapter = contexts.stream().filter(e -> !e.sectionId.isBlank() && !"document".equals(e.sectionId)).findFirst();
            String group = chapter.map(e -> "section:" + e.sectionId)
                    .orElse(item.year.isEmpty() ? "unknown" : "year:" + item.year);
            String label = chapter.map(Evidence::section).orElse(item.year.isEmpty() ? "未分类" : item.year);
            rows.add(new Row(item.ordinal,target,group,label,item.title,String.join("\n",entries),url,catalogId,
                    json.writeValueAsString(contexts)));
        }
        return rows;
    }

    private static String root(Map<String,String> parents, String id) {
        while (parents.containsKey(id)) {
            String next = parents.get(id);
            if (parents.containsKey(next)) parents.put(id,parents.get(next));
            id = next;
        }
        return id;
    }

    private Bibliography() {}
}
