from pathlib import Path
import runpy
from unittest import TestCase


task = runpy.run_path(str(Path(__file__).with_name("import-surveys-2026.py")))
ROOT = task["ROOT"]


class Batch2ImportTest(TestCase):
    @classmethod
    def setUpClass(cls):
        candidates = task["read_batch2"](ROOT / "KESearch_2026_Surveys_Batch2.md", ROOT / "KESearch_Taxonomy_v2.md")
        cls.candidates = {candidate.number: candidate for candidate in candidates}

    def test_reads_only_formal_entries_and_keeps_branch_order(self):
        self.assertEqual(len(self.candidates), 83)
        self.assertEqual(self.candidates["B2-001"].topics, ("comprehensive-surveys", "interpretability", "scaling-laws"))
        self.assertEqual(self.candidates["B2-014"].claimed_date, "2026-07")

    def test_publisher_only_record_does_not_invent_a_public_date_or_pdf(self):
        candidate = self.candidates["B2-002"]
        evidence = {
            "status": "verified", "title": candidate.title, "authors": ["Zhuangfei Hu"],
            "sourceUrl": "https://aclanthology.org/2026.findings-emnlp.1194/",
            "doi": "10.18653/2026.findings-emnlp.1194", "publicationDate": "2026/10",
            "publication": {"status": "publisher_verified", "url": "https://aclanthology.org/2026.findings-emnlp.1194/"},
            "pdfUrl": "https://aclanthology.org/2026.findings-emnlp.1194.pdf", "pdfStatus": "unavailable",
        }
        entry, issue = task["build_batch2"](candidate, evidence)
        self.assertIsNone(issue)
        self.assertEqual(entry["id"], "doi:10.18653/2026.findings-emnlp.1194")
        self.assertIn("acl:2026.findings-emnlp.1194", entry["identifiers"])
        self.assertEqual(entry["publication"]["published"], "2026-10")
        self.assertIsNone(entry["arxivId"])
        self.assertIsNone(entry["published"])
        self.assertIsNone(entry["publicVersionDate"])
        self.assertIsNone(entry["pdf"])
        self.assertEqual(entry["access"], "source_only")

    def test_duplicate_preserves_existing_id_and_conflicts_require_review(self):
        candidate = self.candidates["B2-001"]
        verified = {candidate.number: {
            "status": "verified", "title": candidate.title, "authors": ["Zeyu Gan"],
            "sourceUrl": "https://arxiv.org/abs/2601.02907", "arxivId": "2601.02907", "published": "2026-01-06",
            "publication": {"status": "preprint"}, "pdfStatus": "verified", "pdfUrl": "https://arxiv.org/pdf/2601.02907v2",
        }}
        original = {"id": "doi:10.1234/abc", "title": "Earlier title", "url": "https://arxiv.org/abs/2601.02907v1"}
        manifest, report = task["reconcile_batch2"]([candidate], [original], verified)
        self.assertEqual(report["updated"], 1)
        self.assertEqual(manifest["papers"][0]["id"], original["id"])
        self.assertIn("Earlier title", manifest["papers"][0]["alternateTitles"])
        conflict = {"id": "doi:10.1234/def", "title": candidate.title, "url": "https://doi.org/10.1234/def"}
        manifest, report = task["reconcile_batch2"]([candidate], [original, conflict], verified)
        self.assertFalse(manifest["papers"])
        self.assertEqual(report["items"][0]["reason"], "ambiguous_duplicate")
