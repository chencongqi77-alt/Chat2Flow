from io import BytesIO
from unittest import TestCase

from PyPDF2 import PageObject, PdfWriter
from PyPDF2.generic import DecodedStreamObject, DictionaryObject, NameObject
from pageindex.flash import page_index_flash


def bookmarked_pdf() -> BytesIO:
    writer = PdfWriter()
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    font_ref = writer._add_object(font)
    for index, title in enumerate(("Introduction", "Methods", "Findings")):
        page = PageObject.create_blank_page(width=400, height=600)
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font_ref})
        })
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 20 Tf 40 520 Td ({title}) Tj 0 -40 Td /F1 12 Tf (Local test document.) Tj ET".encode())
        page[NameObject("/Contents")] = stream
        writer.add_page(page)
        writer.add_outline_item(title, index)
    pdf = BytesIO()
    writer.write(pdf)
    pdf.seek(0)
    return pdf


class FlashTest(TestCase):
    def test_raw_tree_with_physical_page_ranges(self):
        tree = page_index_flash(bookmarked_pdf(), summary=False, optimize=False)
        nodes = tree["structure"]
        self.assertEqual([(n["title"], n["start_index"], n["end_index"]) for n in nodes],
                         [("Introduction", 1, 2), ("Methods", 2, 3), ("Findings", 3, 3)])
        self.assertNotIn("summary", nodes[0])


class IndexContractTest(TestCase):
    def test_version_physical_ranges_and_page_text(self):
        from hashlib import sha256
        from pathlib import Path
        from tempfile import NamedTemporaryFile
        from app import build_index, PARSER

        document = bookmarked_pdf().getvalue()
        with NamedTemporaryFile(suffix=".pdf") as source:
            source.write(document)
            source.flush()
            result = build_index(Path(source.name), sha256(document).hexdigest())
        self.assertEqual(result["parserVersion"], PARSER)
        self.assertEqual(result["pages"][1]["page"], 2)
        self.assertIn("Methods", result["pages"][1]["text"])
        self.assertIn({"title": "Methods", "start": 2, "end": 3}, result["sections"])
