import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from architecture_figures import caption_id, label
from architecture_draft import draft
from architecture_guide import reviewed, section_survey
from architecture_panel import _choose, present


class ArchitecturePanelTests(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.paper_text = "Dense retrieval indexes queries and documents in a shared space."
        self.evidence = dict(sectionId="s", blockIndex=3, page=4, kind="text", text=self.paper_text)
        node = dict(id="d", label="Dense retrieval", parentId=None, evidence=[self.evidence], papers=[])
        self.survey = dict(status="ready", title="Retrieval", nodes=[node])
        blocks = [dict(type="text", page=4, block_index=3, text=self.paper_text)]
        (self.folder/"reader.json").write_text(json.dumps(dict(sections=[dict(id="s",title="2 Dense retrieval",blocks=blocks)])))
        self.note = dict(status="unavailable", reason="model-unavailable")
        self.figure = dict(kind="figure",number="2",page=4,caption="Fig. 2. Dense retrieval architectures.",spots=[],asset="sample.png")

    def test_offline_scope_is_bound_to_the_document_and_has_no_invented_figure(self):
        with patch("architecture_panel.catalog",return_value=[]):
            enriched = present(self.folder,self.survey,"d",None,self.note)["panel"]
        self.assertEqual((enriched["title"],enriched["passages"][0]["text"]),("Dense retrieval",self.paper_text))
        self.assertEqual(enriched["figures"],[])
        self.assertNotIn("panel",present(self.folder,self.survey,"unknown",None,self.note))
        self.assertNotIn("panel",present(self.folder,self.survey,"d","unknown",self.note))
        self.assertEqual(caption_id("Table IV. Results by domain."),("table","IV"))
        self.assertEqual(label("Dense retrieval. Since the index"),"Dense retrieval")

    def test_edited_guide_requires_exact_pdf_and_calibrated_figure(self):
        from hashlib import sha256
        pdf=self.folder/"source.pdf";pdf.write_bytes(b"edition one")
        digest=sha256(pdf.read_bytes()).hexdigest(); guides=self.folder/"guides";guides.mkdir()
        sc={"zh":"检索导读","en":"Retrieval","section":"","page":1,"figure":"f","parent":"","lead":"作者比较两种检索表示。",
            "why":"留意查询与索引的位置。","deep":[],"related":[["d","稠密检索","使用向量表示。"]]}
        fig={**self.figure,"page":1,"box":[0,0,600,300]}
        guide={"source":digest,"nodes":{"root":sc,"d":{**sc,"zh":"稠密检索","en":"Dense retrieval","parent":"root"}},
            "figures":{"f":{**fig,"crop":[0,0,.8,1],"zones":{"d":[[.1,.3,.6,.9]]}}}}
        (guides/(digest+".json")).write_text(json.dumps(guide))
        resp={**self.note,"panel":{"passages":[self.evidence],"figures":[],"related":[]}}
        with patch("architecture_guide.GUIDES",guides), patch("architecture_guide.catalog",return_value=[fig]):
            view=reviewed(self.folder,self.survey,None,None,resp)["panel"]
            self.assertEqual(view["guide"]["title"],"检索导读")
            self.assertEqual(view["figures"][0]["spots"][0]["id"],"d")
            with patch("architecture_guide.catalog",return_value=[{**fig,"box":[10,0,700,400]}]):
                mismatched=reviewed(self.folder,self.survey,None,None,resp)["panel"]["figures"][0]
                self.assertFalse(mismatched.get("crop") or mismatched["spots"])
            pdf.write_bytes(b"different PDF with identical title")
            self.assertEqual(reviewed(self.folder,self.survey,None,None,resp),resp)

    def test_printed_subsection_uses_its_own_reader_blocks(self):
        path=self.folder/"reader.json";doc=json.loads(path.read_text())
        doc["sections"].append({"id":"sub","title":"2.1 Index construction","blocks":[{"type":"text","page":5,
            "block_index":6,"text":"Documents are indexed before any queries arrive."}]})
        path.write_text(json.dumps(doc))
        s=section_survey(self.folder,self.survey,"ar-section:sub")
        self.assertEqual(s["nodes"][-1]["parentId"],"d")
        self.assertEqual(s["nodes"][-1]["evidence"][0]["page"],5)
        self.assertIs(section_survey(self.folder,self.survey,"ar-section:bad"),self.survey)

    def test_figure_requires_positive_evidence_and_records_its_origin(self):
        focus=self.survey["nodes"][0]
        other={**self.figure,"number":"3","caption":"Fig. 3. Evaluation benchmarks."}
        result=_choose([other,self.figure],focus,None,{},None,"Readers can inspect Fig. 2.",{4})
        self.assertEqual([(x["number"],x["match"]) for x in result],[("2","正文引用")])
        child={**focus,"id":"child","label":"Dual encoders"}
        self.assertEqual(_choose([self.figure],child,None,{},focus,"",{4})[0]["match"],"上级主题参考图")
        self.assertEqual(_choose([other],child,None,{},focus,"",{4}),[])

    def test_matching_printed_heading_excludes_unrelated_sections_attached_by_map(self):
        path=self.folder/"reader.json"
        doc=json.loads(path.read_text())
        extra={"sectionId":"s3","kind":"text","blockIndex":8,"page":9,"text":"Another chapter discusses runtime costs."}
        doc["sections"] += [{"id":"s2","title":"2.1 Index construction","blocks":[{"type":"text","page":5,
            "block_index":6,"text":"The document index is prepared before query processing."}]},
            {"id":"s3","title":"3 Evaluation","blocks":[{**extra,"type":"text","block_index":8}]}]
        path.write_text(json.dumps(doc))
        self.survey["nodes"][0]["evidence"].append(extra)
        panel=present(self.folder,self.survey,"d",None,self.note)["panel"]
        self.assertEqual([p["sectionId"] for p in panel["passages"]],["s","s2"])
        self.assertTrue(any(r["kind"]=="原文小节" and r["page"]==5 for r in panel["related"]))

    def test_local_model_is_optional_and_cached_per_source(self):
        resp=present(self.folder,self.survey,"d",None,self.note)
        with patch.dict(os.environ,{"ARCHITECTURE_LOCAL_URL":"","ALIYUN_API_KEY":""}):
            self.assertEqual(draft(self.folder,resp,True),resp)
        with patch.dict(os.environ,{"ARCHITECTURE_LOCAL_URL":"http://local/v1"}),patch("architecture_draft.build_opener") as http:
            self.assertTrue(draft(self.folder,resp)["canExplain"])
            http.assert_not_called()
            out={"标题":"稠密检索","导读":"稠密检索将查询和文档表示在共享空间中。","读图提示":""}
            choice={"finish_reason":"stop","message":{"content":json.dumps(out)}}
            http.return_value.open.return_value.__enter__.return_value.read.return_value=json.dumps({"choices":[choice]}).encode()
            fresh=draft(self.folder,resp,True)
            self.assertEqual(fresh["sources"][0]["text"],self.paper_text)
            self.assertEqual(fresh["panel"]["sourceMode"],"local")
            self.assertEqual(draft(self.folder,resp),fresh)
            self.assertEqual(http.call_count,1)

    def test_each_local_completion_sees_only_its_own_evidence(self):
        second={**self.evidence,"text":"Each document vector is computed independently.","page":5}
        panel={"title":"Retrieval","scope":"全篇总览","passages":[self.evidence,second]}
        resp={**self.note,"panel":panel}
        seen=[]
        with patch.dict(os.environ,{"ARCHITECTURE_LOCAL_URL":"http://local/v1"}),patch("architecture_draft.build_opener") as http:
            from io import BytesIO
            def complete(request,timeout):
                seen.append(json.loads(request.data)["messages"][-1]["content"].split("可引用的论文原文：")[-1])
                part={"finish_reason":"stop","message":{"content":json.dumps({"标题":"检索","导读":"这是一条关联当前原句的中文说明。","读图提示":""})}}
                return BytesIO(json.dumps({"choices":[part]}).encode())
            http.return_value.open.side_effect=complete
            ready=draft(self.folder,resp,True)
        self.assertEqual(seen,[self.paper_text,second["text"]])
        self.assertIn(second,ready["sources"])
        self.assertNotIn("reason",ready)

    def test_linked_nodes_and_missing_map_sections_keep_the_printed_order(self):
        path=self.folder/"reader.json"
        doc=json.loads(path.read_text())
        for idx,name in enumerate(["LLM indexing","Query encoding","Ranking"],1):
            sid=f"part{idx}"
            b={"type":"text","block_index":idx+7,"page":idx+5,"text":name+" is a component of this system."}
            doc["sections"].append({"id":sid,"title":f"2.{idx} {name}","blocks":[b]})
            if idx!=2:
                ev={**self.evidence,"sectionId":sid,"text":b["text"]}
                self.survey["nodes"].append({"id":sid,"label":name,"parentId":"d","evidence":[ev],"papers":[]})
        path.write_text(json.dumps(doc))
        rows=present(self.folder,self.survey,"d",None,self.note)["panel"]["related"]
        self.assertEqual([r["label"] for r in rows],["LLM indexing","2.2 Query encoding","Ranking"])
