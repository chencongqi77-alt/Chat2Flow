package org.javacam.catalog;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.net.URI;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.Year;
import java.time.YearMonth;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/** One record from the public SurveyLibrary index. */
@JsonIgnoreProperties(ignoreUnknown = true)
record CatalogEntry(String id, String title, int year, String url, String pdf, List<String> topics,
                    List<String> labels, String pdfUrl, String arxivId, List<String> alternateTitles,
                    String published, String updated, String doi, Publication publication, String sourceRecordId,
                    List<String> identifiers, List<SourceLink> sourceUrls, String yearBasis, String publicVersionDate,
                    List<String> authors, @JsonProperty("abstract") String abstractText, String abstractLanguage,
                    String access, String license, String curationNote) {
    private static final Pattern ARXIV_ID = Pattern.compile("\\d{2}(?:0[1-9]|1[0-2])\\.\\d{4,5}");
    private static final Pattern SOURCE_ID = Pattern.compile("(?:arxiv|doi|acl|openreview|author):[^\\s]+");
    private static final Set<String> PUBLICATION_STATUSES = Set.of(
            "publisher_verified", "publisher_unverified", "publisher_mismatch", "author_reported", "preprint");

    CatalogEntry {
        if ("".equals(pdfUrl)) pdfUrl = null;
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Publication(String status, String claim, String url, String venue, String published,
                       String publishedOnline, String publishedPrint, String publicationType, String evidenceUrl,
                       Boolean surveyCertification, String authorNote) {}
    record SourceLink(String kind, String url, String label) {}

    CatalogSource.Paper paper() {
        return new CatalogSource.Paper(id,title,year,url,pdf,List.copyOf(topics),labels);
    }

    CatalogEvidence evidence() {
        var summary = publication == null ? null : new CatalogEvidence.Summary(arxivId,published,updated,doi,
                alternateTitles,publication,sourceRecordId == null ? null : url,yearBasis,publicVersionDate,access);
        var metadata = sourceRecordId == null ? null : new CatalogEvidence.Metadata(sourceRecordId,identifiers,sourceUrls,
                authors,abstractText,abstractLanguage,license,curationNote);
        return summary == null && metadata == null && pdfUrl == null ? null : new CatalogEvidence(summary,metadata,pdfUrl);
    }

    void validate() {
        if (blank(id) || id.length() > 191 || blank(title) || title.length() > 1024 || year < 1 || year > 9999
                || !secureUrl(url) || !validPdf()
                || !validValues(topics) || topics.isEmpty() || labels != null && !validValues(labels)
                || alternateTitles != null && !validValues(alternateTitles)
                || publication != null && !validPublication()
                || arxivId != null && !validArxiv()
                || sourceRecordId != null && !validSources())
            throw new IllegalStateException("无效的馆藏题录 " + id);
    }

    private boolean validPdf() {
        if (pdf == null) return false;
        if (pdf.isEmpty()) return "source_only".equals(access) && pdfUrl == null;
        if (access != null && !"open_pdf".equals(access) || pdfUrl != null && !secureUrl(pdfUrl)
                || !pdf.startsWith("papers/") || !pdf.endsWith(".pdf")) return false;
        String filename = pdf.substring("papers/".length());
        return filename.length() > ".pdf".length() && filename.indexOf('/') < 0 && filename.indexOf('\\') < 0
                && filename.chars().noneMatch(Character::isISOControl);
    }

    private boolean validArxiv() {
        if (!ARXIV_ID.matcher(arxivId).matches() || !("https://arxiv.org/abs/" + arxivId).equals(url)
                || pdfUrl != null && !pdfUrl.matches("https://arxiv\\.org/pdf/"
                    + Pattern.quote(arxivId) + "(?:v[1-9]\\d*)?") || blank(published)) return false;
        try {
            var submitted = LocalDate.parse(published);
            return submitted.getYear() == year && (updated == null || !LocalDate.parse(updated).isBefore(submitted));
        } catch (DateTimeException badDate) {
            return false;
        }
    }

    private boolean validSources() {
        if (!SOURCE_ID.matcher(sourceRecordId).matches() || !validValues(identifiers)
                || sourceUrls == null || sourceUrls.isEmpty()
                || sourceUrls.stream().anyMatch(link -> link == null || !secureUrl(link.url()) || blank(link.kind()))
                || !validValues(authors) || authors.isEmpty() || blank(yearBasis)) return false;
        if (publicVersionDate != null && !dateInYear(publicVersionDate,year)) return false;
        return switch (yearBasis) {
            case "arxiv_submission" -> arxivId != null;
            case "public_version" -> arxivId == null && published == null && publicVersionDate != null;
            case "publication" -> arxivId == null && published == null && publication != null
                    && "publisher_verified".equals(publication.status()) && dateInYear(publication.published(),year);
            default -> false;
        };
    }

    private boolean validPublication() {
        if (blank(publication.status()) || !PUBLICATION_STATUSES.contains(publication.status())
                || blank(publication.claim())) return false;
        if (!"publisher_verified".equals(publication.status()))
            return publication.url() == null && publication.evidenceUrl() == null;
        return secureUrl(publication.url()) && (publication.evidenceUrl() == null || secureUrl(publication.evidenceUrl()));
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
        return values != null && values.stream().noneMatch(CatalogEntry::blank)
                && new HashSet<>(values).size() == values.size();
    }

    private static boolean blank(String value) { return value == null || value.isBlank(); }
}
