package org.javacam.catalog;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

/** Source metadata for a public paper. Lists only load the summary. */
@JsonInclude(JsonInclude.Include.NON_NULL)
record CatalogEvidence(Summary summary, Metadata metadata, String pdfUrl) {
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Summary(String arxivId, String published, String updated, String doi, List<String> alternateTitles,
                   CatalogEntry.Publication publication, String sourceUrl, String yearBasis,
                   String publicVersionDate, String access) {}

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Metadata(String sourceRecordId, List<String> identifiers, List<CatalogEntry.SourceLink> sourceUrls,
                    List<String> authors, @JsonProperty("abstract") String abstractText, String abstractLanguage,
                    String license, String curationNote) {}
}
