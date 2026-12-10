"""Evidence boundaries and caching for generic right-hand survey interpretations."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
import architecture_v1 as v


class NodeReadingTests(TestCase):
    def setUp(self):
        tmp=TemporaryDirectory();self.addCleanup(tmp.cleanup);self.folder=Path(tmp.name)
        titles=["Abstract","1 Retrieval","1.1 Sparse retrieval","1.2 Dense retrieval"]
        text=["This survey classifies retrieval by the representation of the query and the document.",
              "As shown in Fig. 2, retrieval is divided by representation. The two approaches use counts and vectors respectively.",
              "Sparse retrieval counts matching terms and computes a weight for each term.",
              "Dense retrieval maps the query and documents into a shared vector space."]
        self.reader={"sections":[{"id":str(i),"title":t,"blocks":[{"type":"text","page":i+1,"block_index":i,"text":text[i]}]} for i,t in enumerate(titles)]}
        (self.folder/"reader.json").write_text(json.dumps(self.reader));(self.folder/"source.pdf").write_bytes(b"specific edition")
        self.ev=[dict(page=i+1,blockIndex=i,sectionId=str(i),text=s,kind="text") for i,s in enumerate(text)]
        self.nodes=[dict(id=str(i),label=t.split(" ",1)[1],parentId=None if i==1 else "1",papers=[],evidence=[self.ev[i]]) for i,t in enumerate(titles) if i]
        self.survey=dict(title="Survey of retrieval",nodes=self.nodes,mapVersion="m1")
        self.fig=dict(caption="Figure 2: Retrieval strategies by representation.",number="2",kind="figure",page=2,sectionId="1",blockIndex=8,asset="x.png")
        self.raw={"panel":dict(title="Retrieval",related=[dict(id=str(i),label=self.nodes[i-1]["label"],kind="下级主题") for i in [2,3]],passages=[self.ev[1]],figures=[self.fig],summary="这是由原文章节得出的概括。")}
        self.vis={"panel":{**self.raw["panel"],"guide":{"lead":"MANUAL_CANARY","deep":["MANUAL_CANARY"]}}}
        self.doc=v.Document(self.reader)

    def test_claim_requires_both_real_sources(self):
        refs=self.ev[2:];raw={"讲解":"摘要中提到了词项与向量表示的区别。","标题":"比较","依据":[1,2]}
        self.assertIsNotNone(v.check(raw,refs,[1,2]))
        for invalid in ([1],[0,2],[1,3],[True,2]):
            self.assertIsNone(v.check({**raw,"依据":invalid},refs,[1,2]))
        self.assertIsNone(v.check({**raw,"讲解":"这个图中的箭头表示两种方法的先后。"},refs,[1,2]))
        self.assertIsNone(v.check({**raw,"讲解":"向量表示在每个任务上都优于词项检索。"},refs,[1,2]))
        self.assertIsNone(self.doc.bind({**self.ev[2],"sectionId":"3"}))
        self.assertIsNone(self.doc.bind({**self.ev[2],"text":"an invented and unsupported quote"}))

    def test_plans_bind_contrast_and_figure_to_their_sources(self):
        _,jobs,_=v.plans(self.doc,self.survey,"1",None,self.raw,self.fig,v.document_context(self.doc,self.survey))
        tasks={j[0]:j for j in jobs}
        self.assertEqual([s["sectionId"] for s in tasks["contrast"][3]],["2","3"])
        self.assertEqual([s["kind"] for s in tasks["figure"][3]],["figure","text"])
        self.assertIn("counts and vectors",tasks["figure"][3][1]["text"])
        _,jobs,_=v.plans(self.doc,self.survey,"1",None,self.raw,{**self.fig,"number":"9"},v.document_context(self.doc,self.survey))
        self.assertNotIn("figure",[j[0] for j in jobs])

    def test_wrong_reference_scope_abstains(self):
        self.nodes[0]["papers"]=[{"referenceId":"r","evidence":{**self.ev[1],"text":"a statement from another article"}}]
        _,jobs,_=v.plans(self.doc,self.survey,"1","r",self.raw,self.fig,v.document_context(self.doc,self.survey))
        self.assertEqual(jobs,[])

    def test_figure_reference_recovers_only_printed_body_citations(self):
        ref={"referenceId":"work","number":12,"evidence":{**self.ev[1],"kind":"figure"}}
        self.reader["references"]=[{"id":"work","number":12},{"id":"other","number":13}]
        self.nodes[0]["papers"]=[ref]
        def add(sid,title,page,text,**extra):
            self.reader["sections"].append(dict(id=sid,title=title,blocks=[
                dict(type="text",page=page,block_index=page,text=text,**extra)]))
        add("unrelated","Background",4,"Separate research [12] explored a different setting.")
        first="Language models often lack specialist training."
        claim="This limitation is apparent in legal questions [12–13]."
        add("s","Knowledge Boundary",9,first+" "+claim)
        add("bib","9 References",16,"A very long bibliography record about the legal work [12].")
        add("cap","Illustrations",11,"Figure 3: Sources for the legal task [12].")
        add("math","Metrics",12,"The vector is defined by the expression $x = [12]$.")
        add("other","Examples",13,"Separate work [112] studied legal knowledge.")
        add("entries","More entries",17,"List of papers on the legal task [12].",kind="ref_text")
        self.nodes[0]["label"]="Knowledge Boundary"
        doc=v.Document(self.reader);ev=doc.paper_evidence(ref,self.nodes[0])
        self.assertEqual([(e["page"],e["sharedCitation"]) for e in ev],[(9,True),(4,False)])
        self.assertEqual(ev[0]["text"],first+" "+claim)
        self.assertEqual(doc.paper_evidence({k:v for k,v in ref.items() if k!="number"},self.nodes[0]),ev)
        self.assertFalse(doc.paper_evidence({**ref,"number":112},self.nodes[0]))
        (self.folder/"reader.json").write_text(json.dumps(self.reader))
        with patch.object(v,"model_config",return_value=("","")):
            r=v.generate_v1(self.folder,self.survey,"1","work",self.raw,self.vis)
        self.assertEqual(r["panel"]["guide"]["citation"],{"number":12,"shared":True})
        self.assertEqual(r["panel"]["partSources"]["lead"][0]["blockIndex"],9)
        self.assertEqual(r["panel"]["parts"]["contrast"],"not-applicable")
        def grouped(cfg,prompt,single=False):
            if not single:return {}
            self.assertIn("不给单篇论文归功",prompt)
            return {"讲解":"综述用法律问题举例说明模型缺乏专业训练时的局限。","依据":[1]}
        with patch.object(v,"model_config",return_value=("local","test")),patch.object(v,"infer",side_effect=grouped):
            r=v.generate_v1(self.folder,self.survey,"1","work",self.raw,self.vis,True)
        self.assertEqual(r["panel"]["parts"]["lead"],"generated")
        self.reader["references"].append({"id":"ambiguous","number":12})
        self.assertEqual(v.Document(self.reader).paper_evidence(ref,self.nodes[0]),[])

    def test_chinese_number_and_range_without_spaces(self):
        self.reader["references"]=[{"id":"work","number":12}]
        s=self.reader["sections"][1]
        s["blocks"][0]["text"]="作者比较相关研究［11–13，20］在不同语料上的检索表现。"
        ev=v.Document(self.reader).paper_evidence({"referenceId":"work"},self.nodes[0])
        self.assertTrue(ev[0]["sharedCitation"])
        self.assertIn("［11–13，20］",ev[0]["text"])

    def test_parts_distinguish_partial_generation_no_figure_and_missing_evidence(self):
        def fake(cfg,prompt,single=False):
            if "Sparse retrieval counts" in prompt or "图注" in prompt:return {}
            return {"讲解":"作者按查询与文档的表示方式组织各个分支。","依据":[1]}
        with patch.object(v,"model_config",return_value=("local","fixture")),patch.object(v,"infer",side_effect=fake):
            def run(gen):return v.generate_v1(self.folder,self.survey,"1",None,self.raw,self.vis,gen)
            self.assertEqual(set(run(False)["panel"]["parts"].values()),{"pending"})
            result=run(True)
            self.assertEqual(result["panel"]["parts"],dict(lead="generated",contrast="excerpt",figure="excerpt"))
            self.assertTrue(result["canExplain"])
            self.assertEqual(run(False)["panel"]["parts"]["lead"],"generated")
            self.vis["panel"]["figures"]=[]
            self.assertEqual(run(False)["panel"]["parts"]["figure"],"no-figure")
            self.nodes[0]["papers"]=[{"referenceId":"lost","evidence":{**self.ev[1],"kind":"figure"}}]
            result=v.generate_v1(self.folder,self.survey,"1","lost",self.raw,self.vis)
            self.assertEqual(result["panel"]["parts"],dict(lead="no-evidence",contrast="not-applicable",figure="no-figure"))
            self.assertFalse(result["canExplain"])

    def test_parent_reads_its_printed_chapter_opening_even_if_figure_is_elsewhere(self):
        self.nodes[0].update(label="Retrieval (§1)",evidence=[{**self.ev[0],"kind":"figure"}])
        s=self.reader["sections"][1]
        s["blocks"]+= [dict(type="text",page=3,block_index=i,text=phrase) for i,phrase in enumerate([
            "Some experiments on this topic are discussed below.",
            "We describe the dataset and the evaluation procedure.",
            "Retrieval is categorized into many unrelated benchmark datasets and groups."],10)]
        doc=v.Document(self.reader)
        _,jobs,_=v.plans(doc,self.survey,"1",None,self.raw,None,v.document_context(doc,self.survey))
        ref=next(x[3][0] for x in jobs if x[0]=="lead")
        self.assertEqual((ref["sectionId"],ref["page"],ref["blockIndex"]),("1",2,1))
        self.assertIn("divided by representation",ref["text"])
        self.nodes[0]["label"]="Unmatched diagram node"
        _,jobs,_=v.plans(doc,self.survey,"1",None,self.raw,None,v.document_context(doc,self.survey))
        self.assertNotIn("lead",[x[0] for x in jobs])

    def test_chapter_locators_and_ambiguous_titles(self):
        sections=[dict(id="a",title="III. Protocols"),dict(id="b",title="IV. Protocols"),dict(id="c",title="第二章 检索方法")]
        for n,sid in [("Protocols (Sec. IV)","b"),("Protocols (§III)","a"),("检索方法（第二章）","c")]:
            with self.subTest(label=n):self.assertEqual(v.node_section(sections,{"label":n})["id"],sid)
        self.assertIsNone(v.node_section(sections,{"label":"Protocols","evidence":[{"kind":"figure","sectionId":"a"}]}))
        self.assertIsNone(v.node_section(sections,{"label":"Protocols (§V)"}))

    def test_immediate_previous_sentence_in_english_and_chinese(self):
        for first,second in [("Use a causal objective.","While simplifying training, it limits contextual information."),
                             ("模型首先建立索引。","这种方法通过索引提高检索效率。")]:
            full=first+(" " if first.endswith(".") else "")+second
            sec=dict(id="s",title="Method",blocks=[dict(type="text",page=1,block_index=1,text=full)])
            doc=v.Document({"sections":[sec]})
            e=dict(sectionId="s",page=1,blockIndex=1,kind="text",text=second)
            self.assertEqual(doc.bind(e,context=True)["text"],full)
            self.assertEqual(doc.bind(e)["text"],second)
            self.assertEqual(doc.best(["s"],second)["text"],full)

    def test_cross_block_context_retains_both_locations_and_stops_at_boundaries(self):
        first="An encoder constructs a representation of the entire query."
        second="This method uses those representations to pick the nearest matching documents."
        blocks=[dict(type="text",page=2,block_index=5,text=first),dict(type="text",page=3,block_index=6,text=second)]
        sec=dict(id="s",title="Matching",blocks=blocks)
        addr=dict(sectionId="s",page=3,blockIndex=6,kind="text",text=second)
        ev=v.Document({"sections":[sec]}).bind(addr,context=True)
        refs=v.sources_of(ev)
        self.assertEqual([(e["page"],e["blockIndex"],e["text"]) for e in refs],[(2,5,first),(3,6,second)])
        mock={"讲解":"编码器先表示查询，然后根据表示匹配文档。","依据":[1]}
        with patch.object(v,"infer",return_value=mock) as infer:
            result=v.cached_claim(self.folder,"comparison-sentence","edition",("local","fixture"),"节","比较",[ev],[1],True)
            self.assertIn(first+" "+second,infer.call_args.args[1])
            self.assertEqual(result["sources"],refs)
        for interrupted in [[blocks[1]],[{**blocks[0],"type":"figure"},blocks[1]],[{**blocks[0],"block_index":1},blocks[1]]]:
            self.assertIsNone(v.Document({"sections":[{**sec,"blocks":interrupted}]}).bind(addr,context=True))

    def test_unnumbered_children_and_unsupported_quantities(self):
        for s in self.reader["sections"][2:]:s["parent_id"]="1"
        raw={"panel":{**self.raw["panel"],"related":[]}}
        _,jobs,_=v.plans(v.Document(self.reader),self.survey,"1",None,raw,None,v.document_context(self.doc,self.survey))
        self.assertIn("contrast",[j[0] for j in jobs])
        self.assertIsNone(v.check({"讲解":"这一系统将耗时缩短了百分之六十，准确率达到90%。","依据":[1]},self.ev,[1]))

    def test_figure_observations_require_same_image_edition_and_parser(self):
        import exploration as x
        graph={"nodes":[{"id":n,"label":n,"evidenceId":"image","certainty":"observed"} for n in ("A","B")],
               "edges":[{"source":"A","target":t,"type":"flow","certainty":c,"evidenceId":"image"}
                        for t,c in [("B","observed"),("A","uncertain"),("Z","observed")]]}
        self.assertEqual(["A 流向 B"],x.observed_labels(graph))
        with patch.object(x.aliyun,"model_name",return_value="model"):
            path=x._observation_path(self.folder,"v",x.RECIPE+"/model","x.png",2,self.fig["caption"])
            path.parent.mkdir(parents=True);path.write_text(json.dumps(x.observed_labels(graph)))
            self.assertEqual(x.cached_observations(self.folder,"v",self.fig),["A 流向 B"])
            for version,fig in [("new",self.fig),("v",{**self.fig,"asset":"other.png"}),("v",{**self.fig,"page":8})]:
                self.assertFalse(x.cached_observations(self.folder,version,fig))

    def test_generic_generator_reuses_overview_and_invalidates_edition(self):
        prompts=[]
        def infer(cfg,prompt,single=False):
            prompts.append(prompt)
            return {"标题":"检索","讲解":"作者按查询和文档使用的表示方式区分研究方向。","依据":[1,2] if "\n2. " in prompt else [1]}
        with patch.object(v,"model_config",return_value=("local","test")),patch.object(v,"infer",side_effect=infer):
            def run(c="1",gen=True):return v.generate_v1(self.folder,self.survey,c,None,self.raw,self.vis,gen)
            result=run()
            self.assertEqual(result["status"],"ready");self.assertTrue(result["panel"]["guide"]["v1"])
            self.assertEqual(3,len(result["panel"]["guide"]["claims"]))
            n=len(prompts);self.assertEqual(result,run(gen=False));self.assertEqual(n,len(prompts))
            run("2")
            self.assertEqual(1,sum("概括这篇综述" in p for p in prompts))
            self.assertNotIn("MANUAL_CANARY","".join(prompts)+json.dumps(result))
            (self.folder/"source.pdf").write_bytes(b"new edition");run()
            self.assertEqual(2,sum("概括这篇综述" in p for p in prompts))

    def test_no_model_keeps_excerpts(self):
        with patch.object(v,"model_config",return_value=("","")),patch.object(v,"infer") as infer:
            r=v.generate_v1(self.folder,self.survey,"1",None,self.raw,self.vis,True)
            self.assertFalse(r["canExplain"]);self.assertEqual(r["panel"]["sourceMode"],"excerpts")
            self.assertEqual(r["panel"]["guide"]["lead"],self.raw["panel"]["summary"])
            self.assertEqual(r["panel"]["parts"]["lead"],"excerpt")
            source,=r["panel"]["partSources"]["lead"]
            self.assertEqual((source["sectionId"],source["page"],source["blockIndex"]),("1",2,1))
            self.assertTrue(source["text"] and source["text"] in self.ev[1]["text"])
            self.assertIn(self.ev[1],r["sources"]);infer.assert_not_called()
            contrast=next(c for c in r["panel"]["guide"]["claims"] if c["kind"]=="contrast")
            self.assertEqual(contrast["mode"],"excerpt")
            self.assertEqual(contrast["sources"],self.ev[2:])
