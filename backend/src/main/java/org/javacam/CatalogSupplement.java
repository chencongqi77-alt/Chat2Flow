package org.javacam;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.net.URI;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.Year;
import java.time.YearMonth;
import java.util.*;
import java.util.regex.Pattern;
import tools.jackson.databind.ObjectMapper;

/** An independently verified batch layered over the pinned SurveyLibrary. */
final class CatalogSupplement {
    private static final Pattern ARXIV_ID = Pattern.compile("26(?:0[1-9]|1[0-2])\\.\\d{4,5}");
    private static final Set<String> PUBLICATION_STATUSES = Set.of(
            "publisher_verified", "publisher_unverified", "publisher_mismatch", "author_reported", "preprint");
    private static final Pattern SOURCE_ID = Pattern.compile("(?:arxiv|doi|acl|openreview|author):[^\\s]+");

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Publication(String status, String claim, String url, String venue, String published,
                       String publishedOnline, String publishedPrint, String publicationType, String evidenceUrl,
                       Boolean surveyCertification, String authorNote) {}
    record Entry(String id, String arxivId, String title, int year, String url, String pdf, List<String> topics,
                 List<String> labels, List<String> alternateTitles, String published, String updated, String doi,
                 Publication publication, String sourceRecordId, List<String> identifiers, List<SourceLink> sourceUrls,
                 String yearBasis, String publicVersionDate, List<String> authors, @JsonProperty("abstract") String abstractText,
                 String abstractLanguage, String access, String license, String curationNote) {}
    record SourceLink(String kind, String url, String label) {}
    record Manifest(List<Entry> papers) {}

    static List<Entry> read(byte[] manifest, ObjectMapper json) {
        var result = json.readValue(manifest, Manifest.class);
        if (result == null || result.papers() == null) throw invalid(null);
        var ids = new HashSet<String>();
        var arxivIds = new HashSet<String>();
        for (var entry : result.papers()) {
            if (entry == null || blank(entry.id()) || !ids.add(entry.id())
                    || (entry.arxivId() != null && !arxivIds.add(entry.arxivId()))
                    || entry.id().length() > 191 || blank(entry.title()) || entry.title().length() > 1024
                    || entry.year() != 2026 || !secureUrl(entry.url()) || !validPublication(entry.publication())
                    || !(entry.sourceRecordId() == null ? validArxiv(entry) : validSources(entry))
                    || !validValues(entry.topics()) || entry.topics().isEmpty() || entry.topics().size() > 3
                    || !validValues(entry.labels()) || !validValues(entry.alternateTitles())) throw invalid(entry);
        }
        return List.copyOf(result.papers());
    }

    static List<CatalogSource.Paper> apply(List<CatalogSource.Paper> papers, List<CatalogSource.Topic> taxonomy,
                                           List<Entry> entries) {
        var branches = new HashSet<String>();
        for (var root : taxonomy)
            for (var child : root.children()) branches.add(child.id());
        var result = new LinkedHashMap<String,CatalogSource.Paper>();
        for (var paper : papers) result.put(paper.id(), paper);
        for (var entry : entries) {
            if (!branches.containsAll(entry.topics())) throw invalid(entry);
            var existing = result.get(entry.id());
            if (existing == null) {
                if (!entry.id().equals(entry.arxivId()) && (entry.sourceRecordId() == null
                        || !entry.id().equals(entry.sourceRecordId()) && !entry.identifiers().contains(entry.id())))
                    throw invalid(entry);
                result.put(entry.id(), new CatalogSource.Paper(entry.id(), entry.title(), entry.year(), entry.url(),
                        Objects.toString(entry.pdf(), ""), List.copyOf(entry.topics()), List.copyOf(entry.labels())));
            } else {
                String title = entry.sourceRecordId() != null && "publisher_verified".equals(entry.publication().status())
                        ? entry.title() : existing.title();
                String pdf = existing.pdf().isEmpty() ? Objects.toString(entry.pdf(), "") : existing.pdf();
                result.put(entry.id(), new CatalogSource.Paper(existing.id(), title, existing.year(),
                        existing.url(), pdf, merge(entry.topics(), existing.topics()),
                        merge(existing.labels(), entry.labels())));
            }
        }
        return List.copyOf(result.values());
    }

    private static List<String> merge(List<String> first, List<String> second) {
        var merged = new LinkedHashSet<>(first);
        merged.addAll(second);
        return List.copyOf(merged);
    }

    private static boolean validArxiv(Entry entry) {
        if (blank(entry.arxivId()) || !ARXIV_ID.matcher(entry.arxivId()).matches()
                || !("https://arxiv.org/abs/" + entry.arxivId()).equals(entry.url())
                || (entry.pdf() != null && !entry.pdf().matches("https://arxiv\\.org/pdf/"
                    + Pattern.quote(entry.arxivId()) + "(?:v[1-9]\\d*)?"))
                || (entry.pdf() == null && entry.sourceRecordId() == null) || blank(entry.published())) return false;
        try {
            var published = LocalDate.parse(entry.published());
            return published.getYear() == entry.year()
                    && (entry.updated() == null || !LocalDate.parse(entry.updated()).isBefore(published));
        } catch (DateTimeException badDate) {
            return false;
        }
    }

    private static boolean validSources(Entry entry) {
        if (!SOURCE_ID.matcher(entry.sourceRecordId()).matches() || !validValues(entry.identifiers())
                || entry.sourceUrls() == null || entry.sourceUrls().isEmpty()
                || entry.sourceUrls().stream().anyMatch(link -> link == null || !secureUrl(link.url()) || blank(link.kind()))
                || !validValues(entry.authors()) || entry.authors().isEmpty() || blank(entry.yearBasis())) return false;
        if (!(entry.pdf() == null ? "source_only".equals(entry.access())
                : "open_pdf".equals(entry.access()) && secureUrl(entry.pdf()))) return false;
        if (entry.publicVersionDate() != null && !dateInYear(entry.publicVersionDate(), entry.year())) return false;
        return switch (entry.yearBasis()) {
            case "arxiv_submission" -> validArxiv(entry);
            case "public_version" -> entry.arxivId() == null && entry.published() == null
                    && entry.publicVersionDate() != null;
            case "publication" -> entry.arxivId() == null && entry.published() == null
                    && "publisher_verified".equals(entry.publication().status())
                    && dateInYear(entry.publication().published(), entry.year());
            default -> false;
        };
    }

    private static boolean dateInYear(String value, int year) {
        if (blank(value)) return false;
        try {
            return switch (value.length()) {
                case 4 -> Year.parse(value).getValue() == year;
                case 7 -> YearMonth.parse(value).getYear() == year;
                case 10 -> LocalDate.parse(value).getYear() == year;
                default -> false;
            };
        } catch (DateTimeException badDate) {
            return false;
        }
    }

    private static boolean validPublication(Publication publication) {
        if (publication == null || blank(publication.status()) || !PUBLICATION_STATUSES.contains(publication.status())
                || blank(publication.claim())) return false;
        if (!"publisher_verified".equals(publication.status()))
            return publication.url() == null && publication.evidenceUrl() == null;
        return secureUrl(publication.url()) && (publication.evidenceUrl() == null || secureUrl(publication.evidenceUrl()));
    }

    private static boolean secureUrl(String value) {
        if (blank(value)) return false;
        try {
            var uri = URI.create(value);
            return "https".equals(uri.getScheme()) && uri.getHost() != null && uri.getUserInfo() == null;
        } catch (IllegalArgumentException badUrl) {
            return false;
        }
    }

    private static boolean validValues(List<String> values) {
        return values != null && values.stream().noneMatch(CatalogSupplement::blank)
                && new HashSet<>(values).size() == values.size();
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }

    private static IllegalStateException invalid(Entry entry) {
        return new IllegalStateException("无效的 2026 综述入库记录" + (entry == null ? "" : " " + entry.id()));
    }
}
