import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from zipfile import ZipFile

from deal_survey.server import RequestError
from exploration import file_digest
from reading_citations import reading_citations


class ReadingCitationsTest(TestCase):
    def test_cited_and_uncited_paragraphs_share_a_page(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            pdf = folder / "source.pdf"
            pdf.write_bytes(b"original")
            (folder / "cloud").mkdir()
            (folder / "reading").mkdir()
            archive = folder / "cloud/result.zip"
            with ZipFile(archive, "w") as bundle:
                bundle.writestr("blocks.json", json.dumps([
                    {"type": "text", "page_idx": 4, "bbox": [10, 20, 500, 80]},
                    {"type": "text", "page_idx": 4, "bbox": [10, 90, 500, 160]},
                    {"type": "text", "page_idx": 3, "bbox": [10, 170, 500, 250]},
                ]))
            source = {"source_sha256": file_digest(pdf), "zip_sha256": file_digest(archive),
                      "content_list_member": "blocks.json"}
            (folder / "reading/survey.json").write_text(json.dumps({"source": source}))
            reader = {"sections": [{"id": "s", "blocks": [{"type": "text", "block_index": i, "page": 5}
                                                            for i in range(3)], "references": [
                {"id": "r", "number": 1, "quotes": [{"text": "One [1].", "page": 5, "block_index": 0}]}
            ]}], "references": [{"id": "r", "title": "A paper", "link_kind": "doi", "url": "https://doi.org/test"}]}
            (folder / "reader.json").write_text(json.dumps(reader))
            result = reading_citations(folder)
            self.assertEqual([b["blockIndex"] for b in result["blocks"]], [0, 1])
            self.assertEqual(result["sections"]["s"], [{"id": "r", "quotes": [{"text": "One [1].", "page": 5,
                                                                              "blockIndex": 0}]}])
            self.assertEqual(result["references"]["r"]["title"], "A paper")
            archive.unlink()
            self.assertEqual(reading_citations(folder)["blocks"], [])
            pdf.write_bytes(b"changed document")
            with self.assertRaisesRegex(RequestError, "PDF 版本不一致"):
                reading_citations(folder)

    def test_legacy_section_references_and_pdf_excerpt_without_block(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            entry = {"id": "r", "entry": "Full entry", "quotes": [{"text": "PDF excerpt", "source": "pdf", "page": 2}]}
            reader = {"sections": [{"id": "s", "references": [entry]}]}
            (folder / "reader.json").write_text(json.dumps(reader))
            result = reading_citations(folder)
            self.assertEqual(result["references"]["r"]["title"], "Full entry")
            self.assertEqual(result["blocks"], [])
            self.assertEqual(result["sections"]["s"][0]["quotes"], [
                {"text": "PDF excerpt", "source": "pdf", "page": 2, "blockIndex": None}])
