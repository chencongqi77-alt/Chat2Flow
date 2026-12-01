from unittest import TestCase

from reference_sources import _publisher_entries, apply_reference_sources


class PublisherConferenceTest(TestCase):
    def test_missing_year_requires_matching_authors_venue_and_a_unique_edition(self):
        doi = "10.1000/graph"
        edition = {"DOI": "10.1000/survey", "reference": [{
            "unstructured": "Zeng J, Xie P (2021) A graph model. In: AAAI, pp 10–20", "DOI": doi,
        }]}
        records = _publisher_entries(edition)

        def result(entry, sources):
            row = {"id": "r", "title": "A graph model", "entry": entry}
            apply_reference_sources({"references": [row]}, sources)
            return row

        entry = '[30] J. Zeng and P. Xie, “A graph model,” in AAAI.'
        self.assertEqual(result(entry, records)["url"], "https://doi.org/" + doi)
        for wrong in (entry.replace("P. Xie", "P. Wei"), entry.replace("AAAI", "ICLR"), entry + " 2019."):
            self.assertEqual(result(wrong, records)["link_kind"], "arxiv_search")
        self.assertEqual(result(entry, records + [{**records[0], "year": "2019"}])["link_kind"], "arxiv_search")
        self.assertEqual(result(entry, records + [{**records[0], "url": "https://doi.org/10.1000/other"}])["link_kind"],
                         "arxiv_search")
