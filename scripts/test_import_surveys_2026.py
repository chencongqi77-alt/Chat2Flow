from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
from unittest import TestCase


task = runpy.run_path(str(Path(__file__).with_name("import-surveys-2026.py")))
ROOT = task["ROOT"]
CATALOG = ROOT / "backend/src/main/resources/catalog"


def candidate_markdown(papers):
    dates = {
        "arxiv_submission": ("arXiv 首次提交", lambda paper: paper["published"]),
        "public_version": ("已核验的非 arXiv 公开版本", lambda paper: paper["publicVersionDate"]),
        "publication": ("正式发表记录", lambda paper: paper["publication"]["published"]),
    }
    sections = ["## 3. 草案\n#### B2-000. 不在正式清单内", "## 4. 完整推荐清单"]
    for number, paper in enumerate(papers, 1):
        primary, *secondary = paper["topics"]
        keys = dict.fromkeys((paper["sourceRecordId"], *paper["identifiers"]))
        basis, date_value = dates[paper["yearBasis"]]
        fields = {
            "主分支": f"`{primary}`",
            "辅分支": "、".join(f"`{branch}`" for branch in secondary) or "无",
            "记录键": "、".join(f"`{key}`" for key in keys),
            "年份依据": f"{basis} **{date_value(paper)}**",
            "发表状态": paper["publication"]["claim"],
            "推荐理由": paper["curationNote"],
            "来源": f"[论文记录]({paper['url']})",
        }
        if paper["alternateTitles"]:
            fields["已知题名别名"] = "；".join(paper["alternateTitles"])
        heading = f"#### B2-{number:03}. {paper['title']}"
        sections.append("\n".join([heading, *(f"- **{key}**：{' '.join(value.split())}" for key, value in fields.items())]))
    sections.append("## 5. 附录\n#### B2-084. 不在正式清单内")
    return "\n\n".join(sections) + "\n"


def taxonomy_markdown():
    catalogue = task["read_json"](ROOT / "data/SurveyLibrary/taxonomy.json")
    refinements = task["read_json"](CATALOG / "refinements.json")["topics"]
    topics = [topic for root in catalogue for topic in (root, *root["children"])]
    return "".join(f"| {topic['id']} | `{topic['id']}` |\n" for topic in [*topics, *refinements])


class Batch2ImportTest(TestCase):
    @classmethod
    def setUpClass(cls):
        papers = task["read_json"](CATALOG / "surveys-2026-batch2.json")["papers"]
        with TemporaryDirectory() as directory:
            batch = Path(directory) / "batch.md"
            taxonomy = Path(directory) / "taxonomy.md"
            batch.write_text(candidate_markdown(papers), encoding="utf-8")
            taxonomy.write_text(taxonomy_markdown(), encoding="utf-8")
            candidates = task["read_batch2"](batch, taxonomy)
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
