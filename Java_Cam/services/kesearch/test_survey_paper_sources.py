import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch, Mock

from reference_sources import resolved_reference_catalogue
from survey_paper_sources import _body_passages, paper_link_signature, read_paper_sources


class PaperSourceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)
        self.row = {"id": "ref-0183", "number": 182, "title": "A benchmark", "link_kind": "doi",
                    "url": "https://doi.org/10.18653/V1/2022.ACL-LONG.229"}
        self.text = "We collect questions from many domains. Each question is checked by two annotators."

    def acl(self, title):
        return (f'<html><meta name=citation_title content="{title}"><meta property="og:description" '
                f'content="Metadata teaser"><div class="acl-abstract"><h5>Abstract</h5><p>{self.text}'
                '</p></div><main>Another paper not in the abstract.</main></html>').encode()

    @patch("survey_paper_sources.fetch_bounded")
    def test_acl_doi_keeps_original_abstract_and_actual_reference_id(self, fetch):
        fetch.return_value = self.acl("A benchmark")
        result = read_paper_sources(self.folder, [self.row])
        source = result["ref-0183"]
        self.assertEqual(source["text"], self.text)
        self.assertEqual(source["url"], "https://aclanthology.org/2022.acl-long.229/")
        self.assertEqual(fetch.call_args_list[0].args[0].full_url, source["url"])
        self.assertEqual(read_paper_sources(self.folder, [dict(self.row, id="other")])["other"]["text"], self.text)
        self.assertEqual(fetch.call_count, 2)

    @patch("survey_paper_sources.fetch_bounded")
    def test_unmatched_title_skipped_and_transient_failure_retried(self, fetch):
        self.row.update(link_kind="arxiv", url="https://arxiv.org/pdf/2109.07958.pdf")
        wrong = self.acl("Another paper")
        good = f'<meta name=citation_title content="A benchmark"><meta name=citation_abstract content="{self.text}">'
        fetch.side_effect = [OSError("reset"), wrong, good.encode()]
        self.assertEqual(read_paper_sources(self.folder, [self.row]), {})
        self.assertEqual(read_paper_sources(self.folder, [self.row]), {})
        self.assertEqual(read_paper_sources(self.folder, [self.row])["ref-0183"]["text"], self.text)
        self.assertEqual(fetch.call_args_list[2].args[0].full_url, "https://arxiv.org/abs/2109.07958")

    @patch("survey_paper_sources.fetch_bounded")
    def test_publisher_deposit_requires_matching_doi_and_title(self, fetch):
        self.row.update(url="https://doi.org/10.1234/abc", title="A benchmark: A study")
        metadata = {"title": ["A benchmark"], "subtitle": ["A study"], "abstract":
                    "<jats:p><jats:title>Abstract</jats:title>" + self.text + "</jats:p>"}
        fetch.side_effect = [json.dumps({"message": dict(metadata, DOI=doi)}).encode()
                             for doi in ["10.1234/another", "10.1234/abc"]]
        self.assertEqual(read_paper_sources(self.folder, [self.row]), {})
        source = read_paper_sources(self.folder, [self.row])["ref-0183"]
        self.assertEqual(source["text"], self.text)
        self.assertEqual(source["url"], self.row["url"])

    @patch("survey_paper_sources.fetch_bounded")
    def test_unknown_hosts_search_links_and_resources_are_skipped(self, fetch):
        rows = [dict(self.row, url=url) for url in ("https://arxiv.org/search?query=foo",
                "https://doi.org.example.net/10.1234/a", "https://localhost/foo", "file:///tmp/paper")]
        rows.append(dict(self.row, link_kind="resource"))
        self.assertTrue(all(not paper_link_signature(row) for row in rows))
        self.assertEqual(read_paper_sources(self.folder, rows), {})
        fetch.assert_not_called()

    @patch("survey_paper_sources.fetch_bounded")
    def test_alternate_verified_editions_are_tried_after_a_failed_primary(self, fetch):
        self.row.update(url="https://doi.org/10.1234/abc", alternate_urls=["https://openreview.net/pdf?id=validID"])
        note = {"id": "validID", "content": {"title": {"value": "A benchmark"}, "abstract": {"value": self.text}}}
        fetch.side_effect = [OSError(), json.dumps({"notes": [dict(note, id="wrongID"), note]}).encode()]
        found = read_paper_sources(self.folder, [self.row])["ref-0183"]
        self.assertEqual(found["url"], "https://openreview.net/forum?id=validID")
        self.assertEqual(found["text"], self.text)
        self.assertNotEqual(paper_link_signature(self.row), paper_link_signature(dict(self.row, alternate_urls=[])))

    def test_body_passages_keep_pdf_pages_and_omit_abstract_and_references(self):
        title = "Evaluating a benchmark"
        body = "We compare model predictions with answers from an independent panel of qualified experts."
        citation = "We evaluate the performance of unspecified systems on a separate set of research articles."
        texts = [title + "\nAbstract\n" + self.text, "Methods. " + self.text + " " + body + "\nReferences\n" + citation, citation]
        reader = Mock(pages=[Mock(extract_text=Mock(return_value=t)) for t in texts])
        url = "https://arxiv.org/pdf/2109.07958"
        got = _body_passages(reader, {"title": title, "text": self.text}, url)
        self.assertEqual(got, [{"kind": "fulltext", "text": body, "page": 2, "url": url + "#page=2"}])
        self.assertEqual(_body_passages(reader, {"title": "Different work", "text": self.text}, url), [])

    def test_legacy_catalogues_use_the_readers_verified_alternate_editions(self):
        for key in ("sections", "bibliography", "references"):
            with self.subTest(key=key):
                ref = {"id": "attention", "title": "Attention is all you need",
                       "entry": "[38] A. Vaswani, “Attention is all you need,” 2017.",
                       "url": "https://proceedings.neurips.cc/a-paper", "link_kind": "source"}
                other = {"id": "other", "title": "Unidentified paper", "link_kind": "arxiv_search",
                         "url": "https://arxiv.org/search/?query=unidentified"}
                items = [ref, other]
                reader = {key: [{"references": items}] if key == "sections" else items}
                found = resolved_reference_catalogue(reader)
                self.assertTrue(paper_link_signature(found["attention"]))
                self.assertFalse(paper_link_signature(found["other"]))
                self.assertIn("https://arxiv.org/abs/1706.03762", found["attention"]["alternate_urls"])
