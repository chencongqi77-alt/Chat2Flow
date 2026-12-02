import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from zipfile import ZipFile

from deal_survey.prepare import prepare
from pypdf import PdfWriter


class SurveyReplayTest(TestCase):
    def test_section_and_citation_point_back_to_physical_page(self):
        blocks = [
            {"type": "text", "text": "Local Survey", "page_idx": 0, "text_level": 1},
            {"type": "text", "text": "1 Methods", "page_idx": 1, "text_level": 2},
            {"type": "text", "text": "The method uses an index [1].", "page_idx": 1},
            {"type": "text", "text": "References", "page_idx": 1, "text_level": 2},
            {"type": "ref_text", "text": "[1] A. Author, Example Study, 2024.", "page_idx": 1},
        ]
        with TemporaryDirectory() as work:
            root = Path(work)
            pdf = root / "survey.pdf"
            writer = PdfWriter()
            for _ in range(2):
                writer.add_blank_page(width=400, height=600)
            writer.write(pdf)
            archive = root / "reading.zip"
            with ZipFile(archive, "w") as bundle:
                bundle.writestr("fixture_origin.pdf", pdf.read_bytes())
                bundle.writestr("fixture_content_list.json", json.dumps(blocks))
            result, _ = prepare(pdf, root / "output", archive=archive)
            survey = json.loads((result / "survey.json").read_text())
        section = next(s for s in survey["sections"] if s["title"] == "1 Methods")
        mention, = survey["mentions"]
        reference, = survey["references"]
        self.assertEqual(section["page"], 2)
        self.assertEqual(mention["section_id"], section["id"])
        self.assertEqual(mention["reference_ids"], [reference["id"]])
        self.assertEqual((mention["marker"], mention["page"], mention["status"]), ("[1]", 2, "matched"))


class LocalWorkbenchTest(TestCase):
    def test_text_pdf_to_native_reader_with_evidence_and_original_markdown(self):
        from offline import process_document
        from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

        with TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "job.json").write_text(json.dumps({"filename": "study.pdf"}))
            writer = PdfWriter()
            writer.add_metadata({"/Title": "Local Research"})
            font = DictionaryObject({NameObject("/Type"): NameObject("/Font"),
                                     NameObject("/Subtype"): NameObject("/Type1"),
                                     NameObject("/BaseFont"): NameObject("/Helvetica")})
            for lines in (["1 Methods", "A text layer cites evidence [1]."],
                          ["References", "[1] A. Author. Offline Research. 2020."]):
                page = writer.add_blank_page(width=400, height=500)
                page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({
                    NameObject("/F1"): writer._add_object(font)})})
                stream = DecodedStreamObject()
                stream.set_data(("BT /F1 12 Tf 30 470 Td 15 TL " + " T* ".join(f"({line}) Tj" for line in lines)
                                 + " ET").encode())
                page[NameObject("/Contents")] = writer._add_object(stream)
            writer.add_outline_item("1 Methods", 0)
            writer.add_outline_item("References", 1)
            writer.write(root / "source.pdf")
            self.assertEqual(process_document(root, lambda *args: None), "Local Research")
            reader = json.loads((root / "reader.json").read_text())
            method = next(s for s in reader["sections"] if s["title"] == "1 Methods")
            self.assertEqual(method["page"], 1)
            self.assertEqual(method["references"][0]["quotes"][0]["page"], 1)
            self.assertIn("evidence [1]", (root / "cloud/full.md").read_text())
            self.assertEqual(reader["pages"], 2)


class AuthorYearLayoutTest(TestCase):
    def test_separates_hanging_entries_and_keeps_numbered_bibliographies_on_the_normal_path(self):
        from offline import _hanging_entries
        from types import SimpleNamespace

        lines = ["References", "Anna Li, Min Liu, and T. Park.", "2022. A first study.",
                 "Bo Wu, Min Liu, and Z. Wang.", "2023a. A second study."]
        x = [10, 10, 20, 10, 20]

        def extract(visitor_text):
            for i, line in enumerate(lines):
                visitor_text(line, (1, 0, 0, 1, 0, 0), (1, 0, 0, 1, x[i], 100-i*10), None, 10)

        page = SimpleNamespace(extract_text=extract)
        entries = _hanging_entries(page, lines, 1)
        self.assertEqual(entries, {1: (3, "Anna Li, Min Liu, and T. Park. 2022. A first study."),
                                   3: (5, "Bo Wu, Min Liu, and Z. Wang. 2023a. A second study.")})
        lines[1], lines[3] = "[1] " + lines[1], "[2] " + lines[3]
        self.assertEqual(_hanging_entries(page, lines, 1), {})
