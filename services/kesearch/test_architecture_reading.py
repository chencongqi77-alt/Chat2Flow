import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import patch

from architecture_reading import architecture_reading, _sentences


def source(text, page, block):
    return {"kind": "text", "page": page, "blockIndex": block, "text": text, "sectionId": "retrieval"}


def branch(key, title, evidence, *, parent=None, papers=()):
    return {"id": key, "label": title, "parentId": parent, "origin": "author", "relation": "分类",
            "evidence": [evidence], "papers": list(papers)}


def reply(support):
    content = {"text": "综述按照检索的时机划分方法，进一步比较了推理过程中的检索机制。", "support": support}
    return {"finish_reason": "stop", "message": {"content": json.dumps(content)}}


class ArchitectureReadingTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.paper_source = source("In contrast, Alpha retrieves during token generation [1].", 5, 2)
        self.paper_quote = "Alpha retrieves during token generation"
        paper = {"referenceId": "r1", "methodLabel": "Alpha", "title": "Dynamic Retrieval",
                 "year": 2023, "evidence": self.paper_source}
        self.parent = source("We distinguish strategies by the timing of retrieval.", 2, 7)
        self.child = source("Online methods retrieve while producing an answer.", 4, 1)
        self.other = source("This branch adapts the parameters of a model.", 8, 3)
        self.survey = {"title": "Survey", "status": "ready", "figures": [], "nodes": [
            branch("retrieval", "Retrieval", self.parent),
            branch("online", "Online", self.child, parent="retrieval", papers=[paper]),
            branch("training", "Training", self.other)]}
        config = patch("aliyun.configured", return_value=True)
        self.configured = config.start()
        self.addCleanup(config.stop)
        model = patch("aliyun.chat_choice")
        self.model = model.start()
        self.addCleanup(model.stop)

    def read(self, concept=None, paper=None):
        return architecture_reading(self.folder, self.survey, concept, paper)

    def test_each_scope_receives_its_own_branch_or_paper_evidence(self):
        packets = []

        def answer(model, instructions, payload, **kwargs):
            packet = json.loads(payload)
            packets.append(packet)
            last = packet["sources"][-1]
            return reply([{"id": last["id"], "quote": last["text"]}])

        self.model.side_effect = answer
        for scope in [(), ("retrieval",), ("online", "r1")]:
            self.assertEqual(self.read(*scope)["status"], "ready")
        root, subtree, paper = packets
        self.assertEqual([p["scope"] for p in packets], ["全篇", "分支", "论文"])
        self.assertEqual([n["branch"] for n in root["branches"]], ["Retrieval", "Training"])
        self.assertEqual(subtree["focus"]["divisions"], ["Online"])
        self.assertIn(self.child["text"], [e["text"] for e in subtree["sources"]])
        self.assertEqual(paper["paper"]["method"], "Alpha")
        self.assertEqual(paper["sources"][paper["paper"]["evidence"] - 1]["text"], self.paper_source["text"])
        for packet in [subtree, paper]:
            self.assertNotIn(self.other["text"], [s["text"] for s in packet["sources"]])

    def test_paper_note_needs_paper_support_and_exposes_the_exact_cited_phrase(self):
        self.model.return_value = reply([{"id": 1, "quote": self.child["text"]}])
        self.assertEqual(self.read("online", "r1")["status"], "unavailable")
        self.model.return_value = reply([{"id": 2, "quote": self.paper_quote}])
        confirmed = self.read("online", "r1")
        self.assertEqual(confirmed["sources"], [{**self.paper_source, "text": self.paper_quote}])

    def test_extra_passages_must_belong_to_the_selected_reference(self):
        fragment = "Another use of Alpha is to revise an incomplete query"
        adjacent = "An unrelated comparator trains a planning network instead."
        reader = {"sections": [{"id": "experiments", "references": [
            {"id": "r1", "quotes": [{"text": fragment + " [1].", "page": 9, "block_index": 16}]},
            {"id": "r2", "quotes": [{"text": adjacent, "page": 9, "block_index": 17}]}]}]}
        (self.folder / "reader.json").write_text(json.dumps(reader))

        def answer(model, instructions, payload, **kwargs):
            packet = json.loads(payload)
            self.assertNotIn(adjacent, [s["text"] for s in packet["sources"]])
            passage, = packet["paper"]["passages"]
            return reply([{"id": passage, "quote": fragment}])

        self.model.side_effect = answer
        result = self.read("online", "r1")
        self.assertEqual(result["sources"], [{"sectionId": "experiments", "kind": "text", "page": 9,
                                              "blockIndex": 16, "text": fragment}])

    def test_unverifiable_or_incomplete_model_answers_are_retried(self):
        for bad in [[{"id": 99, "quote": self.parent["text"]}],
                    [{"id": True, "quote": self.parent["text"]}],
                    [{"id": 1, "quote": self.other["text"]}],
                    [{"id": 1, "quote": "123"}], [], None]:
            with self.subTest(support=bad):
                self.model.return_value = reply(bad)
                self.assertEqual(self.read()["status"], "unavailable")
        self.model.return_value = {"finish_reason": "length", "message": {"content": "{}"}}
        self.assertEqual(self.read()["status"], "unavailable")
        self.model.return_value = reply([{"id": 1, "quote": self.parent["text"]}])
        self.assertEqual(self.read()["status"], "ready")

    def test_cache_reuses_checked_result_and_refreshes_after_source_relocation(self):
        self.model.return_value = reply([{"id": 2, "quote": self.paper_quote}])
        first = self.read("online", "r1")
        self.assertEqual(self.read("online", "r1"), first)
        self.model.assert_called_once()
        self.paper_source["page"] = 12
        self.paper_source["blockIndex"] = 9
        relocated = self.read("online", "r1")
        self.assertEqual(self.model.call_count, 2)
        self.assertEqual((relocated["sources"][0]["page"], relocated["sources"][0]["blockIndex"]), (12, 9))

    def test_empty_scope_unready_map_and_unconfigured_model_do_not_request_generation(self):
        self.configured.return_value = False
        self.assertEqual(self.read()["status"], "unavailable")
        self.configured.return_value = True
        self.assertEqual(self.read("missing")["status"], "unavailable")
        self.assertEqual(self.read("training", "r1")["status"], "unavailable")
        self.survey["status"] = "building"
        self.assertEqual(self.read()["status"], "unavailable")
        self.survey.update(status="ready", nodes=[])
        self.assertEqual(self.read()["status"], "unavailable")
        self.model.assert_not_called()

    def test_retry_after_timeout_and_repair_of_damaged_cache(self):
        good = reply([{"id": 1, "quote": self.parent["text"]}])
        self.model.side_effect = [TimeoutError(), good, good]
        with self.assertLogs("architecture_reading", level="WARNING"):
            self.assertEqual(self.read()["status"], "unavailable")
        self.assertEqual(self.read()["status"], "ready")
        cache, = self.folder.rglob("*.json")
        cache.write_text("{")
        self.assertEqual(self.read()["status"], "ready")
        self.assertEqual(self.model.call_count, 3)
        self.assertEqual(self.read()["status"], "ready")
        self.assertEqual(self.model.call_count, 3)

    def test_miss_is_read_only_and_concurrent_calls_publish_one_paragraph(self):
        def lookup():
            return architecture_reading(self.folder, self.survey, "online", "r1", generate=False)
        self.assertEqual(lookup()["status"], "missing")
        self.assertFalse((self.folder / "reading").exists())
        self.model.assert_not_called()
        entered, release = Event(), Event()
        def answer(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(3))
            return reply([{"id": 2, "sentence": 1}])
        self.model.side_effect = answer
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(self.read, "online", "r1")
            self.assertTrue(entered.wait(2))
            second = pool.submit(self.read, "online", "r1")
            self.assertEqual(lookup()["status"], "missing")
            release.set()
            note = first.result(3)
            self.assertEqual(note, second.result(3))
        self.assertEqual(note["sources"], [self.paper_source])
        self.configured.return_value = False
        self.assertEqual(lookup(), note)
        self.model.assert_called_once()

    def test_original_sentences_keep_separate_pages_of_a_split_paragraph(self):
        before = "We compare benchmarks for generated text and for"
        after = "checking those benchmarks against existing detectors."
        (self.folder / "reader.json").write_text(json.dumps({"sections": [{"id": "retrieval", "blocks": [
            {"type": "text", "page": 2, "block_index": 7, "text": before},
            {"type": "text", "page": 3, "block_index": 9,
             "text": after + " Collectively, these benchmarks establish a unified framework."},
        ]}]}))
        self.parent["text"] = before[:24]
        def answer(_model, _instructions, payload, **kwargs):
            packet = json.loads(payload)
            first, second = packet["focus"]["evidence"]
            self.assertEqual(packet["sources"][first-1]["sentences"], [before])
            self.assertEqual(packet["sources"][second-1]["sentences"], [after])
            return reply([{"id": second, "sentence": 1}])
        self.model.side_effect = answer
        note = self.read("retrieval")
        self.assertEqual(note["sources"], [source(after, 3, 9)])

    def test_only_verified_chinese_paragraph_or_explicit_insufficiency_is_persisted(self):
        for bad_text in ["This English title is not a Chinese explanation.", "分支方法简介\n这不是单一段落的内容。"]:
            raw = {"text": bad_text, "support": [{"id": 1, "sentence": 1}]}
            self.model.return_value = {"finish_reason": "stop", "message": {"content": json.dumps(raw)}}
            result = self.read()
            self.assertEqual(result["reason"], "unverified")
            self.assertTrue(result["retryable"])
            self.assertNotIn("text", result)
        self.model.return_value = {"finish_reason": "stop", "message": {"content": '{"status":"insufficient"}'}}
        note = self.read("online", "r1")
        self.assertEqual(note["reason"], "no-evidence")
        self.assertFalse(note["retryable"])
        self.assertNotIn("text", note)
        self.assertEqual(note["sources"], [self.paper_source])
        self.assertEqual(self.read("online", "r1"), note)
        self.assertEqual(self.model.call_count, 5)

    def test_format_retry_keeps_ordinary_parentheses_and_hides_internal_ordinals(self):
        bad = reply([{"id": 1, "sentence": 14}])
        text = "作者按检索的时机（生成前或生成中）区分方法（依据句3），并比较两者的作用（依据句5、6）。"
        good = {"finish_reason": "stop", "message": {"content": json.dumps(
            {"text": text, "support": [{"id": 1, "sentence": 1}]})}}
        self.model.side_effect = [bad, good]
        note = self.read("retrieval")
        self.assertEqual(note["text"], "作者按检索的时机（生成前或生成中）区分方法，并比较两者的作用。")
        self.assertEqual(self.model.call_count, 2)
        self.assertEqual(self.read("retrieval"), note)
        self.assertEqual(self.model.call_count, 2)

    def test_excerpt_does_not_end_with_an_unfinished_name_from_the_next_page(self):
        definition = "Evaluation Benchmarks, which assess the extent of hallucinations generated by LLMs"
        full = "We discuss two domains: " + definition + ", and Hallucination"
        self.assertEqual(_sentences(full, continues=True), [definition])
        self.assertEqual(_sentences(full), [full])
