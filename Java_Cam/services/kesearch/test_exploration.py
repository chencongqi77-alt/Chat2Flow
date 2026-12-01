import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from zipfile import ZipFile

from deal_survey.server import RequestError
from exploration import analyze_figure, document_manifest, file_digest


class ExplorationTest(TestCase):
    def test_author_rows_only_link_confirmed_citations_and_preserve_empty_figures(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_API_KEY": ""}):
            root = Path(tmp)
            (root / "source.pdf").write_bytes(b"immutable test input")
            (root / "cloud").mkdir()
            (root / "reading").mkdir()
            archive = root / "cloud/result.zip"
            with ZipFile(archive, "w") as z:
                z.writestr("blocks.json", json.dumps([{"table_body":
                    "<table><tr><th>Type</th><th>Study</th></tr><tr><td>Retrieval</td><td>A [1], B [2]</td></tr></table>"}]))
            (root / "reading/survey.json").write_text(json.dumps({"source": {"source_sha256": file_digest(root / "source.pdf"),
                "zip_sha256": file_digest(archive), "content_list_member": "blocks.json"},
                "mentions": [{"block_index": 0, "reference_ids":["r1"]}]}))
            reader = {"references":[{"number":1, "id":"r1"}, {"number":2, "id":"r2"}],
                      "sections":[{"id":"s1", "title":"Taxonomy", "level":1, "page":2, "blocks":[
                          {"type":"figure","kind":"table","src":"/api/example","block_index":0,"page":2,
                           "caption":"Table 1: Classifications of approaches."}]}]}
            (root / "reader.json").write_text(json.dumps(reader))
            result = document_manifest(root)
            row = next(n for n in result["taxonomy"]["nodes"] if n["type"] == "author-row")
            self.assertEqual((row["label"],row["page"],row["referenceIds"]), ("Retrieval",2,["r1"]))
            self.assertFalse(result["modelConfigured"])
            with self.assertRaisesRegex(RequestError, "请配置"):
                analyze_figure(root, "fig-0", result["documentVersion"], result["parserVersion"])
            with self.assertRaisesRegex(RequestError, "版本"):
                analyze_figure(root, "fig-0", "older", result["parserVersion"])
            reader["sections"][0]["blocks"] = []
            (root / "reader.json").write_text(json.dumps(reader))
            self.assertEqual(document_manifest(root)["figures"], [])
            (root / "source.pdf").write_bytes(b"a different input")
            with self.assertRaisesRegex(RequestError, "不一致"):
                document_manifest(root)
