import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from catalog_jobs import WorkbenchStore
from reference_sources import _publisher_entries, apply_reference_sources, publisher_sources


def reference(author="A. Vaswani", year=2017):
    return {"id": "r", "title": "Attention is all you need", "number": 38,
            "entry": f"[38] {author}, “Attention is all you need,” {year}.",
            "link_kind": "arxiv_search", "url": "https://arxiv.org/search/?query=attention"}


class ReferenceSourcesTest(TestCase):
    def test_pdf_ligature_and_line_wrap_preserve_author_and_year_checks(self):
        entry = "[12] T. Mikolov, K. Chen, “Efﬁcient Estimation of Word Representations in Vector\nSpace,” in Proc. ICLR, 2013."
        title = "Efficient Estimation of Word Representations in Vector Space"
        ref = {**reference(), "entry": entry, "title": title, "number": 12}
        unrelated = {**ref, "entry": entry.replace("Mikolov", "Smith")}
        apply_reference_sources({"references": [ref]})
        apply_reference_sources({"references": [unrelated]})
        self.assertEqual(ref["url"], "https://arxiv.org/abs/1301.3781")
        self.assertEqual(ref["entry"], entry)
        self.assertEqual(unrelated["link_kind"], "arxiv_search")

    def test_unquoted_books_in_legacy_and_new_bibliographies(self):
        books = [
            ("[3] D. Forsyth and J. Ponce, Computer vision: A modern approach. 2011.",
             "Computer vision: A modern approach", "www.pearson.com"),
            ("[4] J. A. Bondy, U. S. R. Murty, et al., Graph theory with applications. 1976.",
             "Graph theory with applications", "www.zib.de"),
        ]
        for raw, title, host in books:
            for key in ("bibliography", "references"):
                with self.subTest(raw=raw, key=key):
                    row = {"id": "r", "title": raw, "entry": raw, "link_kind": "arxiv_search",
                           "url": "https://arxiv.org/search/?query=bad"}
                    local = {**row, "quotes": [{"text": "An example [3,4].", "page": 4}]}
                    reader = {key: [row], "sections": [{"references": [local]}]}
                    apply_reference_sources(reader)
                    self.assertEqual((row["title"], row["entry"]), (title, raw))
                    self.assertEqual(urlsplit(row["url"]).hostname, host)
                    self.assertEqual((local["title"], local["url"]), (title, row["url"]))
                    self.assertEqual(local["quotes"][0]["page"], 4)

        for raw in ("D. Forsyth and J. Ponce, Computer vision: A modern approach. 2002.",
                    "Q. Other, Computer vision: A modern approach. 2011."):
            row = {"id": "r", "entry": raw}
            apply_reference_sources({"references": [row]})
            self.assertEqual(row["link_kind"], "arxiv_search")
            self.assertEqual(parse_qs(urlsplit(row["url"]).query)["query"], ["Computer vision: A modern approach"])

    def test_identity_and_legacy_copies_preserve_quotes_and_explicit_links(self):
        row = reference()
        quote = {"text": "evidence", "block_index": 2, "page": 1}
        local = {**row, "quotes": [quote]}
        reader = {"sections": [{"id": "s", "references": [local]}], "bibliography": [row]}
        apply_reference_sources(reader)
        self.assertEqual(row["url"], "https://arxiv.org/abs/1706.03762")
        self.assertEqual(local["alternate_urls"], ["https://arxiv.org/pdf/1706.03762"])
        self.assertEqual(local["quotes"], [quote])
        for mismatch in (reference(author="Q. Vaswani"), reference(year=2022)):
            apply_reference_sources({"references": [mismatch]})
            self.assertEqual(mismatch["link_kind"], "arxiv_search")
        old = {**reference(), "url": "https://publisher.example/study", "alternate_urls": ["https://publisher.example/pdf"]}
        del old["link_kind"]
        apply_reference_sources({"references": [old]})
        self.assertEqual(old["url"], "https://publisher.example/study")
        self.assertIn("https://publisher.example/pdf", old["alternate_urls"])

    def test_publisher_requires_both_source_identity_and_individual_match(self):
        work = {"title": "Survey", "ids": {"arxiv": "https://arxiv.org/abs/2302.09419", "doi": "https://doi.org/10.1000/survey"}}
        published = {"message": {"DOI": "10.1000/survey", "title": ["Survey"], "reference": [
            {"unstructured": "Smith Q (2020) A different paper. Journal 28:41–75", "DOI": "10.1000/example"}]}}
        with patch("reference_sources._metadata", side_effect=[work, published]):
            candidates = publisher_sources("2302.09419", "Survey")
        ref = {"id": "r", "title": "A different paper", "entry": "Q. Smith, “A different paper,” 2020.",
               "url": "https://arxiv.org/search/", "link_kind": "arxiv_search"}
        ambiguous = {**ref}
        apply_reference_sources({"references": [ref]}, candidates)
        self.assertEqual(ref["url"], "https://doi.org/10.1000/example")
        self.assertTrue(ref["link_record"].endswith("10.1000/survey"))
        apply_reference_sources({"references": [ambiguous]}, [*candidates, {**candidates[0], "url": "https://doi.org/10.1000/other"}])
        self.assertEqual(ambiguous["link_kind"], "arxiv_search")
        with patch("reference_sources._metadata", return_value=work):
            self.assertFalse(publisher_sources("2302.11111", "Survey"))
        with patch("reference_sources._metadata", side_effect=[work, {"message": {**published["message"], "title": ["Other"]}}]):
            self.assertFalse(publisher_sources("2302.09419", "Survey"))

    def test_publisher_printed_preprint_and_doi_identify_one_work(self):
        entries = _publisher_entries({"DOI": "10.1000/citing", "reference": [
            {"unstructured": "Liu Y, Ott M (2019) A paper. CoRR arXiv:1907.11692", "DOI": "10.1000/paper"},
            {"unstructured": "Liu Y, Ott M (2019) A paper. Some venue", "DOI": "10.1000/paper"},
            {"unstructured": "Smith Q (2021) Only a preprint. CoRR arXiv:2104.08821"},
            {"unstructured": "Smith Q (2021) Mixed identifiers. arXiv:2104.08821 and arXiv:1907.11692"}]})
        self.assertEqual(len(entries), 3)
        self.assertEqual(entries[2]["url"], "https://arxiv.org/abs/2104.08821")
        row = {"id": "r", "title": "A paper", "entry": "Y. Liu, M. Ott, “A paper,” 2019."}
        apply_reference_sources({"references": [row]}, entries)
        self.assertEqual(row["url"], "https://arxiv.org/abs/1907.11692")
        self.assertEqual(row["alternate_urls"], ["https://doi.org/10.1000/paper"])

    def test_missing_year_requires_unique_title_two_authors_and_exact_venue(self):
        record = {"title": "A paper", "author": "Mary Smith", "second_author": "Jane Wong", "year": "2019",
                  "venue": "ACL", "url": "https://publisher.example/record", "link_kind": "source"}
        for text, expected in [("M. Smith, J. Wong, “A paper,” in ACL.", True),
                               ("M. Smith, J. Wong, “A paper,” in EMNLP.", False),
                               ("M. Smith, K. Wong, “A paper,” in ACL.", False),
                               ("M. Smith, J. Wong, “A paper,” in ACL, 2021.", False)]:
            with self.subTest(text=text), patch("reference_sources.verified_sources", return_value=[record]):
                row = {"id": "r", "title": "A paper", "entry": text}
                apply_reference_sources({"references": [row]})
                self.assertEqual(row["link_kind"] == "source", expected)
                if expected:
                    self.assertEqual(row["link_evidence"], "verified_title_two_authors_venue")
        with patch("reference_sources.verified_sources", return_value=[record, {**record, "year": "2020"}]):
            row = {"id": "r", "title": "A paper", "entry": "M. Smith, J. Wong, “A paper,” in ACL."}
            apply_reference_sources({"references": [row]})
            self.assertEqual(row["link_kind"], "arxiv_search")

    def test_queued_recheck_persists_offline_matches(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            job_id = "1" * 32
            folder = root / job_id
            folder.mkdir()
            (folder / "job.json").write_text(json.dumps({"id": job_id, "status": "ready", "stage": "ready", "title": "survey"}))
            path = folder / "reader.json"
            path.write_text(json.dumps({"title": "survey", "sections": [], "references": [reference()]}))
            store = WorkbenchStore(root, {})
            try:
                with patch("catalog_jobs.publisher_sources", return_value=[]) as lookup:
                    result = store.recheck_links(job_id)
                    self.assertEqual(result["link_check"]["status"], "queued")
                    from time import monotonic, sleep
                    deadline = monotonic() + 5
                    while store.get(job_id)["link_check"]["status"] in {"queued", "running"} and monotonic() < deadline:
                        sleep(.01)
                lookup.assert_not_called()
                state = store.get(job_id)["link_check"]
                self.assertEqual((state["status"], state["remaining"], state["resolved"]), ("complete", 0, 1))
                self.assertEqual(json.loads(path.read_text())["references"][0]["link_kind"], "arxiv")
            finally:
                store.close()
