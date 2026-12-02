import json
from unittest import TestCase
from unittest.mock import patch

from deal_survey.server import RequestError

import workbench_classification as workbench


def _choice(payload):
    return {"finish_reason": "stop", "message": {"content": json.dumps(payload, ensure_ascii=False)}}


def _body(total):
    return workbench.WorkbenchClassification(
        title="Vision surveys",
        papers=[workbench.WorkbenchPaper(id=f"p{i}", title=f"Computer vision survey {i}",
                                         topics=["未分组"], summary="Source excerpt") for i in range(1, total + 1)],
    )


def _plan():
    return {"groups": [
        {"label": "视觉感知", "scope": "从图像中识别和定位场景中的元素", "children": [
            {"label": "目标检测", "scope": "检测图像中的不同类别对象"},
            {"label": "图像分割", "scope": "像素级区域和边界分割"},
        ]},
        {"label": "视觉部署", "scope": "资源受限的视觉系统", "children": [
            {"label": "端侧推理", "scope": "在设备本地推理部署"},
        ]},
    ]}


def _plan_options():
    return {"plans": [
        {"axis": "method", "label": "按技术方法", "description": "从模型承担的任务理解视觉方法。",
         "groups": _plan()["groups"]},
        {"axis": "application", "label": "按应用场景", "description": "按论文讨论的应用环境组织。",
         "groups": [{"label": "医学影像", "scope": "用于医学图像的视觉方法", "children": [
             {"label": "临床影像分析", "scope": "在临床图像上识别关键特征"},
         ]}]},
    ]}


def _guide_reply(labels):
    return {
        "intro": "视觉感知处理图像中的目标与区域，检测和分割是两种不同的任务。",
        "sections": [
            {"title": "目标检测怎么定位对象？", "text": "可以先读检测综述，了解检测任务中的类别和位置信息。",
             "topicLabels": labels},
            {"title": "分割怎样划定边界？", "text": "分割方向关注区域边界，可从像素粒度理解它与检测的不同。",
             "topicLabels": labels},
            {"title": "部署为何单独讨论？", "text": "部署类资料关注模型如何在真实运行条件下执行视觉任务。",
             "topicLabels": labels},
        ],
    }


class WorkbenchClassificationTest(TestCase):
    @patch.object(workbench.aliyun, "configured", return_value=True)
    @patch.object(workbench.aliyun, "model_name", return_value="test-model")
    def test_proposes_distinct_directories_without_assigning_papers(self, _model, _configured):
        repeated = _plan_options()
        repeated["plans"][1]["axis"] = "Methodology"
        good = _plan_options()
        good["plans"][1]["axis"] = "应用场景"
        body = workbench.WorkbenchMetadataRequest(**_body(2).model_dump(exclude={"plan"}))
        with patch.object(workbench.aliyun, "chat_choice", side_effect=[_choice(repeated), _choice(good)]) as transport:
            plans = workbench.propose_workbench_plans(body)["plans"]
        self.assertEqual(["按技术方法", "按应用场景"], [plan["label"] for plan in plans])
        self.assertEqual(_plan()["groups"], plans[0]["groups"])
        self.assertEqual({"label", "description", "groups"}, set(plans[0]))
        self.assertEqual(2, transport.call_count)
        for invocation in transport.call_args_list:
            self.assertIn("paperSample", json.loads(invocation.args[2]))

        same_tree = _plan_options()
        same_tree["plans"][1]["groups"] = list(reversed(_plan()["groups"]))
        with self.assertRaises(workbench.ModelFormat):
            workbench._decode_plan_options(same_tree)

    @patch.object(workbench.aliyun, "configured", return_value=True)
    @patch.object(workbench.aliyun, "model_name", return_value="test-model")
    def test_assigns_inside_confirmed_plan_without_redesigning_it(self, _model, _configured):
        body = _body(2)
        body.plan = workbench.PlanSelection(**_plan())

        def model(_name, _prompt, content, **_options):
            request = json.loads(content)
            if "topicGuide" in request:
                return _choice(_guide_reply(["图像分割"]))
            self.assertNotIn("paperSample", request)
            self.assertEqual(["视觉感知", "视觉部署"], [group["label"] for group in request["groups"]])
            self.assertEqual("像素级区域和边界分割", request["groups"][0]["children"][1]["scope"])
            return _choice({"assignments": [["p1", "T1.2"], ["p2", "T2.1"]]})

        with patch.object(workbench.aliyun, "chat_choice", side_effect=model) as transport:
            result = workbench.classify_workbench(body)
        self.assertEqual(2, transport.call_count)
        self.assertEqual([
            {"label": "视觉感知", "children": [{"label": "图像分割", "paperIds": ["p1"]}]},
            {"label": "视觉部署", "children": [{"label": "端侧推理", "paperIds": ["p2"]}]},
        ], result["groups"])

    @patch.object(workbench.aliyun, "configured", return_value=True)
    @patch.object(workbench.aliyun, "model_name", return_value="test-model")
    def test_keeps_each_paper_once_across_batches_and_drops_empty_branches(self, _model, _configured):
        total = workbench.BATCH_SIZE * 2 + 3

        def model(_name, _prompt, content, **_options):
            request = json.loads(content)
            if "paperSample" in request:
                self.assertEqual(total, request["paperCount"])
                self.assertLess(len(request["paperSample"]), total)
                self.assertEqual([], request["sourceTopics"])
                return _choice(_plan())
            if "topicGuide" in request:
                self.assertNotIn("paperCount", request)
                root, = request["topicGuide"]
                self.assertEqual("视觉感知", root["label"])
                child = root["children"][0]
                self.assertEqual("目标检测", child["label"])
                self.assertNotIn("paperCount", root)
                self.assertNotIn("paperCount", child)
                sample = child["samples"][0]
                self.assertEqual({"title", "summary"}, set(sample))
                return _choice(_guide_reply([child["label"]]))
            self.assertLessEqual(len(request["papers"]), workbench.BATCH_SIZE)
            self.assertEqual({"id", "title", "summary"}, set(request["papers"][0]))
            return _choice({"assignments": [
                [paper["id"], f"T1.{1 if int(paper['id'][1:]) % 2 else 2}"] for paper in reversed(request["papers"])
            ]})

        with patch.object(workbench.aliyun, "chat_choice", side_effect=model) as transport:
            result = workbench.classify_workbench(_body(total))
        self.assertEqual(5, transport.call_count)
        root, = result["groups"]
        self.assertEqual("视觉感知", root["label"])
        first, second = root["children"]
        self.assertEqual(["目标检测", "图像分割"], [first["label"], second["label"]])
        self.assertEqual([f"p{i}" for i in range(1, total + 1, 2)], first["paperIds"])
        self.assertEqual([f"p{i}" for i in range(2, total + 1, 2)], second["paperIds"])
        self.assertEqual(3, len(result["guide"]["sections"]))
        self.assertEqual({"title", "text"}, set(result["guide"]["sections"][0]))

    @patch.object(workbench.aliyun, "configured", return_value=True)
    @patch.object(workbench.aliyun, "model_name", return_value="test-model")
    def test_retries_invalid_assignment_without_publishing_partial_map(self, _model, _configured):
        with patch.object(workbench.aliyun, "chat_choice", side_effect=[
            _choice(_plan()),
            _choice({"assignments": [["p1", "T1.1"], ["p1", "T1.2"]]}),
            _choice({"assignments": [["p1", "T1.1"], ["p2", "other"]]}),
        ]) as transport:
            with self.assertRaises(RequestError) as caught:
                workbench.classify_workbench(_body(2))
        self.assertEqual(502, caught.exception.status)
        self.assertEqual(3, transport.call_count)

    @patch.object(workbench.aliyun, "configured", return_value=True)
    @patch.object(workbench.aliyun, "model_name", return_value="test-model")
    def test_keeps_complete_classification_when_only_the_guide_fails(self, _model, _configured):
        with patch.object(workbench.aliyun, "chat_choice", side_effect=[
            _choice(_plan()), _choice({"assignments": [["p1", "T1.1"]]}),
            _choice(_guide_reply(["missing"])), _choice(_guide_reply(["missing"])),
        ]):
            result = workbench.classify_workbench(_body(1))
        self.assertIsNone(result["guide"])
        self.assertIn("导读生成", result["guideError"])
        self.assertEqual(["p1"], result["groups"][0]["children"][0]["paperIds"])

    @patch.object(workbench.aliyun, "configured", return_value=False)
    @patch.object(workbench.aliyun, "chat_choice")
    def test_reports_unavailable_model_and_rejects_duplicate_input(self, transport, _configured):
        with self.assertRaises(RequestError) as caught:
            workbench.classify_workbench(_body(1))
        self.assertEqual(503, caught.exception.status)

        body = _body(1)
        body.papers.append(body.papers[0])
        with self.assertRaises(RequestError) as caught:
            workbench.classify_workbench(body)
        self.assertEqual(422, caught.exception.status)
        transport.assert_not_called()

    @patch.object(workbench.aliyun, "configured", return_value=True)
    @patch.object(workbench.aliyun, "model_name", return_value="test-model")
    def test_rebuilds_guide_only_and_rejects_unknown_topics(self, _model, _configured):
        body = workbench.WorkbenchGuideRequest(
            **_body(2).model_dump(exclude={"plan"}),
            groups=[{"label": "视觉感知", "children": [
                {"label": "目标检测", "paperIds": ["p1"]}, {"label": "图像分割", "paperIds": ["p2"]},
            ]}],
        )

        with patch.object(workbench.aliyun, "chat_choice",
                          side_effect=[_choice(_guide_reply(["unknown"])), _choice(_guide_reply(["图像分割"]))]) as transport:
            guide = workbench.write_workbench_guide(body)
        self.assertEqual(2, transport.call_count)
        self.assertEqual({"guide"}, set(guide))
        for invocation in transport.call_args_list:
            self.assertIn("topicGuide", json.loads(invocation.args[2]))

        leaked = _guide_reply(["图像分割"])
        leaked["sections"][0]["text"] = "通过p2的说明了解任务。"
        with self.assertRaises(workbench.ModelFormat):
            workbench._decode_guide(leaked, {"图像分割"})

        body.groups[0].children[1].paperIds = ["p1"]
        with patch.object(workbench.aliyun, "chat_choice") as transport:
            with self.assertRaises(RequestError) as caught:
                workbench.write_workbench_guide(body)
        self.assertEqual(422, caught.exception.status)
        transport.assert_not_called()

    def test_guide_rejects_corpus_counts_and_keeps_numeric_technical_terms(self):
        for phrase in ("涵盖四十三篇综述", "覆盖 431 surveys", "共有五个一级主题",
                       "organized in three sections", "四十三节内容", "with forty-three papers"):
            with self.subTest(phrase=phrase), self.assertRaises(workbench.ModelFormat):
                workbench._guide_text(phrase, 240)
        for phrase in ("3D 与四维重建", "3D object detection", "一阶段检测与两阶段检测",
                       "三节臂机器人", "一类检测器", "zero-shot and one-shot models"):
            with self.subTest(phrase=phrase):
                self.assertEqual(phrase, workbench._guide_text(phrase, 240))

    def test_guide_paragraphs_must_end_with_a_complete_sentence(self):
        guide = _guide_reply(["图像分割"])
        section = guide["sections"][0]
        section["title"] = "视觉识别的任务范围"
        section["text"] = "可按研究对象比较任务边界。"
        guide["intro"] = 'The guide explores "what makes detection useful."'
        self.assertEqual(section["title"], workbench._decode_guide(guide, {"图像分割"})["sections"][0]["title"])

        section["text"] = "例如，“Reconstructing 4D Spatial Intelligence"
        with self.assertRaises(workbench.ModelFormat):
            workbench._decode_guide(guide, {"图像分割"})
        section["text"] = "可按研究对象比较任务边界。"
        guide["intro"] = "这份导读介绍了"
        with self.assertRaises(workbench.ModelFormat):
            workbench._decode_guide(guide, {"图像分割"})
