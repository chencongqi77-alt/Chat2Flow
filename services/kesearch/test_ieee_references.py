from copy import deepcopy
from unittest import TestCase
from urllib.parse import parse_qs, urlsplit

from ieee_references import restore_ieee_titles


class IeeePrintedTitlesTest(TestCase):
    def test_numbered_quotes_correct_display_and_search_without_reassigning_evidence(self):
        rows = [
            (1, "[1] A. Author, ‘‘A reader’s guide to models,’’ J. Comp., vol. 27, no. 4.", "27, no"),
            (2, "[2] B. Another, ‘‘How do we evaluate models?’ Technical Press, 2022.", "Press, vol"),
            (3, "[3] C. Third, ‘‘Lost closing mark. J. Comp. 32, no. 6.", "32, no"),
            (4, "[4] D. Fourth. An ordinary title. Proceedings. 2000.", "An ordinary title"),
            (5, "[5] E. Author, “Efﬁcient estimation across\ntwo columns,” in Proc. ABC, 2021.\n69", "ABC, 2021. 69"),
        ]
        refs = [{"id": str(n), "number": n, "entry": entry, "title": title,
                 "link_kind": "arxiv_search", "url": "https://arxiv.org/search/?query=wrong"}
                for n, entry, title in rows]
        local = deepcopy(refs)
        local[0].update(link_kind="doi", url="https://doi.org/10.1000/example")
        local[0]["quotes"] = [{"text": "Models [1].", "page": 7}]
        summary = {"source": "aliyun", "text": "An existing summary."}
        reader = {"references": refs, "sections": [{"references": local}], "summary": deepcopy(summary)}

        restore_ieee_titles(reader)
        self.assertEqual([r["title"] for r in refs], ["A reader’s guide to models", "How do we evaluate models?",
                                                     rows[2][1], "An ordinary title", "Efficient estimation across two columns"])
        self.assertEqual([r["title"] for r in refs], [r["title"] for r in local])
        self.assertEqual(parse_qs(urlsplit(refs[0]["url"]).query)["query"], [refs[0]["title"]])
        self.assertEqual(parse_qs(urlsplit(refs[2]["url"]).query)["searchtype"], ["all"])
        self.assertEqual(local[0]["url"], "https://doi.org/10.1000/example")
        self.assertEqual(local[0]["quotes"], [{"text": "Models [1].", "page": 7}])
        self.assertEqual(reader["summary"], summary)
        previous = deepcopy(reader)
        self.assertEqual(restore_ieee_titles(reader), previous)
