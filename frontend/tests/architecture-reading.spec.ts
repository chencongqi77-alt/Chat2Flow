import {expect, test, type Locator} from './authenticated'
import {mockParsedSurvey, pdfAt} from './pdf'
import type {SurveyMap, SurveyNode, SurveyPaper} from '../src/reading/surveyMap'

async function expectChineseCard(card:Locator,paper:SurveyPaper) {
  const headline=card.locator('.evolution-paper-heading strong')
  const body=card.locator('.evolution-contribution')
  await expect(headline).toContainText(/\p{Script=Han}/u)
  await expect(body).toContainText(/\p{Script=Han}/u)
  expect(await body.innerText()).not.toEqual(await headline.innerText())
  await expect(card).toHaveAccessibleName((await headline.innerText()).trim())
  for (const english of [paper.title,paper.methodLabel,paper.evidence.text]) {
    if (!english) continue
    await expect(card).not.toContainText(english)
    expect(await card.getAttribute('title') || '').not.toContain(english)
  }
}

type PublishedNote={headline:string;text:string;quote:string;source?:SurveyPaper['evidence'];url?:string;context?:{quote:string;source:SurveyPaper['evidence']}}
function published(notes:Record<string,PublishedNote>,sourceOnly:Record<string,string>={}) {
  const explained=Object.keys(notes).length, sources=Object.keys(sourceOnly).length
  return {status:'ready',version:'test-publication',progress:{total:explained+sources,processed:explained+sources,explained,sourceOnly:sources},notes,sourceOnly}
}

test('两种视图共享当前焦点的一段架构解读与原文，加载和重试期间不展示旧文字',async ({page},info)=>{
  const job='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeee7', prefix='**/api/jobs/'+job
  const overview={sectionId:'overview',page:1,blockIndex:0,kind:'figure' as const,text:'The taxonomy compares sparse and dense retrieval using the representation of the query.'}
  const branch={sectionId:'dense',page:2,blockIndex:3,kind:'text' as const,text:'Dense retrieval represents queries and documents in a shared embedding space.'}
  const passage={sectionId:'models',page:3,blockIndex:6,kind:'text' as const,text:'Dual encoders map questions and passages independently before comparing their vectors.'}
  const paper={referenceId:'encoders',title:'Dual encoders for retrieval',year:2020,evidence:passage}
  const map:SurveyMap={title:'检索综述',status:'ready',mode:'extractive',canRefine:false,figures:[overview],
    nodes:[{id:'dense',parentId:null,label:'Dense retrieval',origin:'author',relation:'分类',evidence:[branch],papers:[paper]}]}
  const notes={
    overview:{text:'作者用查询的表示方式区分稀疏检索与稠密检索，让两类方法能够按同一标准比较。',sources:[overview]},
    dense:{text:'稠密检索把查询和文档放进同一个向量空间，从而将相关性比较转化为向量之间的比较。',sources:[branch,overview]},
    encoders:{text:'双编码器分别表示问题和段落，再比较两者的向量，是综述解释稠密检索的一种具体实现。',sources:[passage]},
  }
  await mockParsedSurvey(page,job,map.title)
  await page.route(prefix+'/survey-map',r=>r.fulfill({json:map}))
  await page.route(prefix+'/outline',r=>r.fulfill({json:{pages:3,sections:[overview,branch,passage].map(e=>({id:e.sectionId,title:e.sectionId,level:1,page:e.page,parent_id:null}))}}))
  await page.route(prefix+'/research-evolution?*',r=>r.fulfill({json:{works:[],undatedCount:0,resourceCount:0}}))
  await page.route(prefix+'/evolution-notes',r=>r.fulfill({json:published({encoders:{
    headline:'分别编码问题与段落',text:'双编码器独立计算两组向量。',quote:passage.text,source:passage,
  }})}))
  let releaseOverview!:()=>void,releasePaper!:()=>void,repair=false
  const waitForOverview=new Promise<void>(resolve=>{releaseOverview=resolve})
  const waitForPaper=new Promise<void>(resolve=>{releasePaper=resolve})
  const requests:string[]=[]
  await page.route(prefix+'/architecture-reading*',async r=>{
    const params=new URL(r.request().url()).searchParams
    const scope=params.get('paper') || params.get('concept') || 'overview'
    requests.push(scope)
    if (scope==='overview') await waitForOverview
    if (scope==='encoders') await waitForPaper
    if (scope==='dense' && !repair) return r.fulfill({status:503,json:{error:'解读服务暂时不可用'}})
    return r.fulfill({json:{status:'ready',...notes[scope as keyof typeof notes],version:scope+'-v1'}})
  })
  await page.goto('/reader.html?job='+job+'&tab=references')
  const panel=page.getByRole('article',{name:'架构解读'})
  const title=panel.getByRole('heading',{level:2})
  const body=panel.locator('.architecture-note')
  const sources=panel.getByRole('region',{name:'原文依据'})
  const tabs=page.getByRole('navigation',{name:'阅读视图'})
  const graph=page.getByRole('region',{name:'综述导图',exact:true})
  const timeline=page.getByRole('region',{name:'研究演进时间轴'})
  async function checkNote(note:{text:string;sources:typeof notes.dense.sources}) {
    await expect(body).toHaveCount(1)
    await expect(body).toHaveText(note.text)
    await expect(sources.locator('blockquote')).toHaveText(note.sources.map(s=>s.text))
    await expect(panel.getByRole('navigation')).toHaveCount(0)
    await expect(panel.getByRole('combobox')).toHaveCount(0)
    await expect(panel.getByRole('link')).toHaveCount(0)
    await expect(panel.getByRole('button')).toHaveCount(note.sources.length)
    await expect(sources.getByRole('button')).toHaveCount(note.sources.length)
    await expect(panel).not.toContainText(/在综述导图中查看|在研究演进中查看|沿分支细读|从发表年份看|选中文献/)
  }
  try {
    await expect(panel.getByRole('status')).toBeVisible()
    await expect(title).toHaveText(map.title)
    await expect(body).toHaveCount(0)
    await expect(panel.locator('blockquote')).toHaveCount(0)
  } finally { releaseOverview() }
  await checkNote(notes.overview)
  await graph.locator('[data-concept="dense"]').click()
  const retry=panel.getByRole('button',{name:/重试|重新/})
  await expect(retry).toBeVisible()
  await expect(title).toHaveText(map.nodes[0].label)
  await expect(body).toHaveCount(0)
  await expect(panel).not.toContainText(notes.overview.text)
  repair=true
  await retry.click()
  await checkNote(notes.dense)
  await tabs.getByRole('button',{name:'研究演进'}).click()
  await expect(timeline.locator('[data-focus-id="dense"]')).toBeVisible()
  await timeline.locator('[data-choose-year="2020"]').click()
  await checkNote(notes.dense)
  await timeline.locator('[data-reference-id="encoders"]').click()
  try {
    await expect(panel.getByRole('status')).toBeVisible()
    await expect(title).toHaveText(paper.title)
    await expect(body).toHaveCount(0)
    await expect(panel).not.toContainText(branch.text)
  } finally { releasePaper() }
  await checkNote(notes.encoders)
  const paperRequests=requests.filter(s=>s==='encoders').length
  await tabs.getByRole('button',{name:'综述导图'}).click()
  await expect(graph.locator('[data-reference-id="encoders"]')).toHaveAttribute('aria-current','true')
  await checkNote(notes.encoders)
  expect(requests.filter(s=>s==='encoders').length).toBe(paperRequests)
  await page.screenshot({path:info.outputPath('architecture-paragraph.png')})
  await page.setViewportSize({width:390,height:844})
  await graph.locator('[data-concept="dense"]').click()
  await expect(graph).toBeVisible()
  await page.getByRole('button',{name:'阅读辅助',exact:true}).click()
  await checkNote(notes.dense)
  await page.getByRole('button',{name:'阅读区',exact:true}).click()
  await tabs.getByRole('button',{name:'研究演进'}).click()
  await timeline.locator('[data-reference-id="encoders"]').click()
  await expect(timeline.getByRole('region',{name:'时间轴论文'})).toBeVisible()
  await page.getByRole('button',{name:'阅读辅助',exact:true}).click()
  await checkNote(notes.encoders)
  await page.screenshot({path:info.outputPath('architecture-paragraph-mobile.png')})
  await sources.getByRole('button',{name:/第 3 页/}).click()
  await pdfAt(page,3)
})

test('缺少已核验的中文解读时只提供真实出处，仍可打开 PDF 原页',async ({page})=>{
  const job='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeee8',prefix='**/api/jobs/'+job
  const source={sectionId:'results',page:2,blockIndex:4,kind:'table' as const,text:'Table 1. Retrieval results grouped by dataset.'}
  const map:SurveyMap={title:'检索实验综述',status:'ready',mode:'extractive',canRefine:false,figures:[source],
    nodes:[{id:'results',parentId:null,label:'Retrieval results',origin:'author',relation:'分类',evidence:[source],papers:[]}]}
  await mockParsedSurvey(page,job,map.title)
  await page.route(prefix+'/survey-map',r=>r.fulfill({json:map}))
  await page.route(prefix+'/research-evolution?*',r=>r.fulfill({json:{works:[],undatedCount:0,resourceCount:0}}))
  await page.route(prefix+'/architecture-reading*',r=>r.fulfill({json:{
    status:'unavailable',reason:'model-unavailable',retryable:false,sources:[source],
  }}))
  await page.goto('/reader.html?job='+job+'&tab=references&concept=results')
  const panel=page.getByRole('article',{name:'架构解读'})
  await expect(panel.getByRole('status')).toBeVisible()
  await expect(panel.locator('.architecture-note')).toHaveCount(0)
  await expect(panel.getByRole('blockquote')).toHaveText(source.text)
  const action=panel.getByRole('button')
  await expect(action).toHaveCount(1)
  await expect(action).toHaveAccessibleName(/第 2 页/)
  await action.click()
  await pdfAt(page,2)
})

test('全篇准备完毕才发布演进，阅读不同分支、年份和来源时直接使用同一份结果',async ({page},info)=>{
  const job='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeee4', prefix='**/api/jobs/'+job
  const source={sectionId:'ranking',page:2,blockIndex:8,kind:'text' as const,
    text:'Context scoring combines local word frequencies with the relevance of surrounding passages.'}
  const finding={text:'The model learns separate weights for a word appearing in different passages.',
    title:'Local context for passage scoring',url:'https://example.org/context-scoring',label:'Context scoring',relation:'贡献',section:'abstract' as const}
  const paper={referenceId:'context',number:17,title:finding.title,methodLabel:'Context scoring',year:2020,evidence:source,findings:[finding]}
  const lexical={...paper,referenceId:'terms',number:18,title:'Term weighting',methodLabel:'Term weighting',findings:[],
    evidence:{...source,text:'Term weighting learns sparse query weights.'}}
  const scoring={...lexical,referenceId:'scoring',number:19,title:'Passage scores',methodLabel:'Passage scores',
    evidence:{...source,text:'The scoring function combines evidence across passages.'}}
  const outsideYear={...lexical,referenceId:'limited',number:20,year:2018,title:'Archived scoring experiments',methodLabel:undefined,
    evidence:{...source,text:'Prior work [20] also considered ranking.'}}
  const index={...lexical,referenceId:'index',number:21,year:2022,title:'Index pruning',methodLabel:'Index pruning',
    evidence:{...source,text:'Index pruning removes rare candidates before ranking.'}}
  const simpleNote=(p:SurveyPaper,headline:string,text:string)=>({headline,text,quote:p.evidence.text,source:p.evidence})
  const headline='把段落上下文纳入相关性评分'
  const summary='这种方法把词频与周围段落的相关性结合起来，使同一个词在不同语境下获得不同的权重。'
  const ready=published({
    context:{headline,text:summary,quote:finding.text,url:finding.url,context:{quote:source.text,source}},
    terms:simpleNote(lexical,'按查询学习词项权重','根据查询重新确定每个词项的权重。'),
    scoring:simpleNote(scoring,'综合多个段落的证据','文中通过评分函数合并候选段落之间的证据。'),
    index:simpleNote(index,'在排序前缩减候选集合','索引先删除罕见候选，再进入段落排序。'),
  },{limited:'insufficient'})
  const map:SurveyMap={title:'检索模型综述',status:'ready',structure:'synthesized',mode:'agent',canRefine:false,figures:[],nodes:[
    {id:'retrieval',parentId:null,label:'Retrieval models',origin:'author',relation:'分类',evidence:[],papers:[]},
    {id:'ranking',parentId:'retrieval',label:'Ranking passages',origin:'author',relation:'分类',evidence:[source],papers:[paper,lexical,scoring,outsideYear]},
    {id:'indexing',parentId:'retrieval',label:'Indexing',origin:'author',relation:'分类',evidence:[],papers:[index]},
  ]}
  await mockParsedSurvey(page,job,map.title)
  await page.route(prefix+'/outline',r=>r.fulfill({json:{pages:3,sections:[{id:'ranking',title:'Passage scoring',page:2,level:1,parent_id:null}]}}))
  await page.route(prefix+'/survey-map',r=>r.fulfill({json:map}))
  await page.route(prefix+'/research-evolution?*',r=>r.fulfill({json:{works:[],undatedCount:0,resourceCount:0}}))
  await page.route(prefix+'/architecture-reading*',r=>r.fulfill({json:{status:'unavailable'}}))
  let processed=0
  let releaseInitial!:()=>void
  const initialResponse=new Promise<void>(resolve=>{releaseInitial=resolve})
  const calls:string[]=[]
  page.on('request',r=>{
    const path=new URL(r.url()).pathname
    if (path.endsWith('/milestone-notes') || path.endsWith('/evolution-notes')) calls.push(r.method()+' '+path.split('/').pop())
  })
  await page.route(prefix+'/evolution-notes',async r=>{
    await initialResponse
    return r.fulfill({json:processed===5 ? ready :
      {status:'building',progress:{total:5,processed,explained:processed,sourceOnly:0}}})
  })
  await page.clock.install()
  await page.goto('/reader.html?job='+job+'&tab=evolution&concept=ranking')
  const timeline=page.getByRole('region',{name:'研究演进时间轴'})
  const progress=timeline.getByRole('progressbar',{name:'研究演进生成进度'})
  const completion=()=>progress.evaluate(el=>el instanceof HTMLProgressElement ? el.value/el.max :
    Number(el.getAttribute('aria-valuenow'))/Number(el.getAttribute('aria-valuemax') || 100))
  const closed='[data-focus-id], [data-tree-branch], [data-tree-root], [data-year], [data-reference-id]'
  try {
    await expect(timeline.getByRole('status')).toBeVisible()
    await expect(timeline.locator(closed)).toHaveCount(0)
  } finally { releaseInitial() }
  await expect(progress).toBeVisible()
  await expect.poll(completion).toBe(0)
  await expect(timeline.locator(closed)).toHaveCount(0)
  processed=2
  await expect.poll(completion).toBeCloseTo(2/5)
  await expect(timeline.locator(closed)).toHaveCount(0)
  await expect(timeline).not.toContainText(headline)
  await expect(timeline).not.toContainText(paper.title)
  await page.screenshot({path:info.outputPath('whole-survey-progress.png')})
  processed=5
  const card=timeline.getByRole('button',{name:headline,exact:true})
  await expect(card).toBeVisible()
  await expect(progress).toHaveCount(0)
  await expectChineseCard(card,paper)
  await expect(card.locator('.evolution-contribution')).toHaveText(summary)
  const callsAtPublication=calls.slice()
  expect(callsAtPublication).not.toContain('POST milestone-notes')
  expect(callsAtPublication).not.toContain('POST evolution-notes')
  await timeline.locator('[data-choose-year="2020"]').click()
  await timeline.locator('[data-year-more]').click()
  for (const note of [ready.notes.terms,ready.notes.scoring]) {
    await expect(timeline.getByRole('button',{name:note.headline,exact:true})).toContainText(note.text)
  }
  await card.click()
  const original=timeline.getByRole('region',{name:'时间轴论文'})
  await expect(original.getByRole('heading',{name:paper.title,exact:true})).toBeVisible()
  await expect(original.locator('blockquote')).toHaveText([finding.text,source.text])
  await expect(original.getByRole('link',{name:'论文原文',exact:true})).toHaveAttribute('href',finding.url)
  await card.click()
  await expect(timeline).not.toContainText(paper.title)
  await timeline.getByRole('button',{name:'全部年份'}).click()
  const chip=timeline.locator('[data-source-only][data-reference-id="limited"]')
  await expect(chip).toBeVisible()
  await expect(chip).not.toContainText(outsideYear.title)
  await chip.scrollIntoViewIfNeeded()
  await chip.click()
  await expect(original.getByRole('heading')).toHaveText(outsideYear.title)
  await expect(original).toContainText('现有引文不足以核对这项工作的具体贡献')
  await expect(original.locator('blockquote')).toHaveText(outsideYear.evidence.text)
  await timeline.locator('[data-tree-peer="indexing"]').click()
  await expect(timeline.getByRole('button',{name:ready.notes.index.headline})).toContainText(ready.notes.index.text)
  await timeline.locator('[data-tree-peer="ranking"]').click()
  await card.scrollIntoViewIfNeeded()
  await card.click()
  await page.clock.fastForward(6500)
  expect(calls).toEqual(callsAtPublication)
  await page.screenshot({path:info.outputPath('published-evolution.png')})
  await original.getByRole('button',{name:'查看综述第 2 页'}).click()
  await pdfAt(page,2)
})

test('失败的全篇准备只在主动重试后发布，证据不足的文献保留原文入口',async ({page})=>{
  const job='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeee5',prefix='**/api/jobs/'+job
  const source={sectionId:'methods',page:2,blockIndex:3,kind:'text' as const,text:'The survey cites the earlier experiments [9].'}
  const paper={referenceId:'early',number:9,title:'Preliminary ranking experiments',year:1998,evidence:source}
  const map:SurveyMap={title:'综述',status:'ready',mode:'extractive',canRefine:false,figures:[],nodes:[
    {id:'methods',parentId:null,label:'实验方法',origin:'author',relation:'分类',evidence:[source],papers:[paper]},
  ]}
  await mockParsedSurvey(page,job,map.title)
  await page.route(prefix+'/survey-map',r=>r.fulfill({json:map}))
  await page.route(prefix+'/research-evolution?*',r=>r.fulfill({json:{works:[],undatedCount:0,resourceCount:0}}))
  let retries=0,finished=false
  const progress={total:1,processed:0,explained:0,sourceOnly:0}
  await page.route(prefix+'/evolution-notes',r=>{
    if (r.request().method()==='POST') retries++
    return r.fulfill({json:finished ? published({},{early:'model-unavailable'}) :
      retries ? {status:'building',progress} : {status:'failed',message:'后台生成中断',progress}})
  })
  await page.goto('/reader.html?job='+job+'&tab=evolution&concept=methods')
  const timeline=page.getByRole('region',{name:'研究演进时间轴'})
  const error=timeline.getByRole('alert')
  await expect(error).toBeVisible()
  await expect(timeline.locator('[data-tree-root], [data-reference-id]')).toHaveCount(0)
  expect(retries).toBe(0)
  await error.getByRole('button',{name:'重新生成研究演进'}).click()
  await expect.poll(()=>retries).toBe(1)
  await expect(timeline.getByRole('progressbar')).toBeVisible()
  finished=true
  const chip=timeline.locator('[data-source-only][data-reference-id="early"]')
  await expect(chip).toBeVisible()
  await expect(timeline.locator('.evolution-contribution')).toHaveCount(0)
  await expect(timeline).not.toContainText(/正在整理中文解读|暂时无法读取|重试中文解读/)
  await chip.click()
  const original=timeline.getByRole('region',{name:'时间轴论文'})
  await expect(original.getByRole('heading')).toHaveText(paper.title)
  await expect(original).toContainText('未配置中文解读服务')
  await expect(original.locator('blockquote')).toHaveText(source.text)
  await original.getByRole('button',{name:/说明出处.*第 2 页/}).click()
  await pdfAt(page,2)
  expect(retries).toBe(1)
})

test('未完成的发布不能打开，切换到新版分类前也不展示旧版节点',async ({page})=>{
  const job='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeee6',prefix='**/api/jobs/'+job
  const source={sectionId:'s',page:1,blockIndex:0,kind:'text' as const,text:'Experiments use separate encoders.'}
  const paper={referenceId:'one',title:'Separate encoders',year:2020,evidence:source}
  const map:SurveyMap={title:'编码方法综述',status:'ready',mode:'extractive',canRefine:false,figures:[],nodes:[
    {id:'encoders',parentId:null,label:'原版分类',origin:'author',relation:'分类',evidence:[source],papers:[paper]},
  ]}
  const ready=published({one:{headline:'使用独立编码器',text:'该实验使用两个独立编码器。',quote:source.text,source}})
  let updated=false
  let allowMap!:()=>void
  const holdMap=new Promise<void>(resolve=>{allowMap=resolve})
  await mockParsedSurvey(page,job,map.title)
  await page.route(prefix+'/survey-map',async r=>{
    if (!updated) return r.fulfill({json:{...map,mapVersion:'v1'}})
    await holdMap
    return r.fulfill({json:{...map,mapVersion:'v2',nodes:[{...map.nodes[0],label:'新版分类'}]}})
  })
  await page.route(prefix+'/research-evolution?*',r=>r.fulfill({json:{works:[],undatedCount:0,resourceCount:0}}))
  const methods:string[]=[]
  await page.route(prefix+'/evolution-notes',r=>{
    methods.push(r.request().method())
    return r.fulfill({json:updated ? {...ready,mapVersion:'v2'} :
      {...ready,mapVersion:'v1',progress:{...ready.progress,total:2}}})
  })
  await page.goto('/reader.html?job='+job+'&tab=evolution')
  const timeline=page.getByRole('region',{name:'研究演进时间轴'})
  await expect(timeline.getByRole('alert')).toContainText('完整性')
  await expect(timeline.locator('[data-tree-branch], [data-reference-id]')).toHaveCount(0)
  updated=true
  const reloading=page.waitForRequest(r=>new URL(r.url()).pathname.endsWith('/survey-map'))
  try {
    await timeline.getByRole('button',{name:'重新读取研究演进'}).click()
    await reloading
    await expect(page.locator('[data-tree-branch], .evolution-paper')).toHaveCount(0)
  } finally { allowMap() }
  await expect(timeline.locator('[data-tree-branch="encoders"]')).toHaveText('新版分类')
  expect(methods.every(method=>method==='GET')).toBe(true)
})

test('演进图逐层展开，切换同级后可定位同年各项成果的 PDF 原页', async ({page})=>{
  const job='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeee2'
  const prefix='**/api/jobs/'+job
  const evidence=(sectionId:string,page:number,text:string)=>({sectionId,page,blockIndex:page+1,kind:'text' as const,text})
  const retrieval=evidence('retrieval',1,'Retrieval models can use sparse term matches or learned dense representations.')
  const sparse=evidence('sparse',2,'Term-based retrieval scores lexical overlap between queries and documents.')
  const dense=evidence('dense',3,'Embedding-based retrieval compares learned representations of queries and documents.')
  function paper(id:string,title:string,label:string,year:number,source:typeof dense):SurveyPaper {
    return {referenceId:id,title,methodLabel:label,origin:'survey',year,evidence:source}
  }
  const early=paper('early','Probabilistic retrieval models','Probabilistic retrieval',1994,
    evidence('sparse',2,'Probabilistic retrieval assigns weights to matching terms in a document.'))
  const lexical=paper('lexical','A learned sparse retriever','Term weighting',2020,
    evidence('sparse',2,'Term weighting learns how to weight individual query terms.'))
  const index=paper('inverted','An inverted index for learned term weights','Learned index',2020,
    evidence('sparse',2,'Learned index stores term weights for efficient retrieval.'))
  const expansion=paper('expansion','Query expansion with lexical feedback','Lexical expansion',2020,
    evidence('sparse',2,'Lexical expansion adds terms recovered from first-pass documents.'))
  const vector=paper('vector','Dual encoders for passage retrieval','Dual encoders',2020,
    evidence('dense',3,'Dual encoders represent questions and passages separately for vector search.'))
  function node(id:string,parentId:string|null,label:string,source:typeof dense,papers:SurveyPaper[]):SurveyNode {
    return {id,parentId,label,evidence:[source],papers,origin:'author',relation:'分类'}
  }
  const map:SurveyMap={title:'A survey of retrieval models',rootLabel:'Retrieval models',mode:'extractive',
    status:'ready',canRefine:false,structure:'synthesized',figures:[],nodes:[
      node('retrieval',null,'Retrieval models',retrieval,[]),node('evaluation',null,'Evaluation',dense,[]),node('sparse','retrieval','Sparse retrieval',sparse,[early,lexical,index,expansion]),
      node('dense','retrieval','Dense retrieval',dense,[vector])]}
  const sections=[retrieval,sparse,dense].map(source=>({id:source.sectionId,
    title:map.nodes.find(n=>n.id===source.sectionId)!.label,page:source.page,level:1,parent_id:null}))
  await mockParsedSurvey(page,job,map.title)
  await page.route(prefix+'/survey-map',r=>r.fulfill({json:map}))
  await page.route(prefix+'/outline',r=>r.fulfill({json:{pages:3,sections}}))
  const captions=[
    [early,'为匹配的词项分配权重','该检索方法为文档中匹配的词计算权重。'],
    [lexical,'学习查询词的权重','模型学习各个查询词在匹配时应占的比重。'],
    [index,'将词项权重写入索引','检索时通过索引读取预先存储的词项权重。'],
    [expansion,'从首轮结果扩展查询','先检索一轮文档，再用所得词项扩展查询。'],
    [vector,'分别表示问题和段落','两个编码器将问题和段落表示成向量并进行匹配。'],
  ] as const
  await page.route(prefix+'/evolution-notes',r=>r.fulfill({json:published(Object.fromEntries(
    captions.map(([p,headline,text])=>[p.referenceId,{headline,text,quote:p.evidence.text,source:p.evidence}])))}))
  // These examples exist only in the survey map, simulating a taxonomy whose papers
  // were omitted from the body citation timeline.
  await page.route(prefix+'/research-evolution?*',r=>r.fulfill({json:{works:[],undatedCount:0,resourceCount:0}}))
  await page.goto('/reader.html?job='+job+'&tab=evolution')
  const tree=page.getByRole('region',{name:'研究演进时间轴'})
  const opener=(id:string)=>tree.locator('[data-tree-branch="'+id+'"]')
  const focus=(id:string)=>tree.locator('.evolution-tree-root[data-focus-id="'+id+'"]')
  const peer=(id:string)=>tree.locator('[data-tree-peer="'+id+'"]')
  await expect(tree.locator('[data-tree-branch]')).toHaveCount(2)
  await expect(opener('retrieval')).toBeVisible()
  await expect(opener('evaluation')).toBeVisible()
  await expect(opener('sparse')).toHaveCount(0)
  await expect(tree.locator('[data-year], [data-reference-id], [data-outside-scope]')).toHaveCount(0)
  await expect(tree.getByRole('combobox')).toHaveCount(0)

  await opener('retrieval').click()
  await expect(focus('retrieval')).toBeVisible()
  await expect(peer('evaluation')).toBeVisible()
  await expect(tree.locator('[data-tree-branch]')).toHaveCount(2)
  const parentPaper=tree.locator('[data-reference-id="early"]')
  await parentPaper.click()
  await expect(tree.getByRole('region',{name:'时间轴论文'}).locator('blockquote')).toHaveText(early.evidence.text)
  await page.reload()
  await expect(focus('retrieval')).toBeVisible()
  await expect(parentPaper).toHaveAttribute('aria-current','true')
  await expect(tree.getByRole('region',{name:'时间轴论文'}).locator('blockquote')).toHaveText(early.evidence.text)
  await opener('sparse').click()
  const selected=focus('sparse')
  const sibling=peer('dense')
  await expect(selected).toContainText('1994')
  await expect(selected).not.toContainText(/首次提出|首创|最先提出/)
  await expect(sibling).toBeVisible()
  const [canvas,current,other]=await Promise.all([tree.boundingBox(),selected.boundingBox(),sibling.boundingBox()])
  expect(Math.abs(current!.x+current!.width/2-canvas!.x-canvas!.width/2)).toBeLessThan(canvas!.width*.12)
  expect(current!.width*current!.height).toBeGreaterThan(other!.width*other!.height)
  const rgb=await sibling.evaluate(button=>{
    const context=document.createElement('canvas').getContext('2d')!
    context.fillStyle=getComputedStyle(button).backgroundColor
    context.fillRect(0,0,1,1)
    return [...context.getImageData(0,0,1,1).data].slice(0,3)
  })
  expect(Math.max(...rgb)-Math.min(...rgb)).toBeLessThan(25)
  await expect(tree.getByRole('combobox')).toHaveCount(0)
  await expectChineseCard(tree.locator('[data-reference-id="early"]'),early)
  await tree.locator('[data-choose-year="2020"]').click()
  await expect(tree.locator('[data-choose-year="2020"]')).toHaveAttribute('aria-pressed','true')
  await expect(tree.locator('[data-reference-id="early"]')).toHaveCount(0)
  const year=tree.locator('[data-year="2020"]')
  await expect(year.locator('[data-reference-id]')).toHaveCount(2)
  await year.locator('[data-year-more]').click()
  await expect(year.locator('[data-reference-id]')).toHaveCount(3)
  const headings=await year.locator('.evolution-paper-heading strong').allTextContents()
  expect(new Set(headings).size).toBe(3)
  for (const work of [lexical,index,expansion]) {
    const point=year.locator('[data-reference-id="'+work.referenceId+'"]')
    await expectChineseCard(point,work)
    await point.click()
    await expect(point).toHaveAttribute('aria-current','true')
    const original=tree.getByRole('region',{name:'时间轴论文'})
    await expect(original.getByRole('heading',{name:work.title,exact:true})).toBeVisible()
    await expect(original.locator('blockquote')).toHaveText(work.evidence.text)
  }
  await sibling.click()
  await expect(focus('dense')).toBeVisible()
  await expect(peer('sparse')).toBeVisible()
  await expect(tree.locator('[data-reference-id="lexical"]')).toHaveCount(0)
  const point=tree.locator('[data-reference-id="vector"]')
  await expectChineseCard(point,vector)
  await point.click()
  const detail=tree.getByRole('region',{name:'时间轴论文'})
  await expect(detail.locator('blockquote')).toHaveText(vector.evidence.text)
  await detail.getByRole('button',{name:/说明出处.*第 3 页/}).click()
  await pdfAt(page,3)
  await expect(page.getByRole('navigation',{name:'文章章节'}).getByRole('button',{name:'Dense retrieval'})).toHaveAttribute('aria-current','location')
})

test('导图例文可在演进中定位，旧版未归类书签返回全篇，引文可在 PDF 中核对', async ({page})=>{
  const job='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeee1'
  const prefix='**/api/jobs/'+job
  const source={sectionId:'methods', page:2, blockIndex:3, text:'Retrieval before decoding.',kind:'text' as const}
  const item={referenceId:'mapped', title:'Index-guided decoding', year:2022, evidence:source}
  const map:SurveyMap={title:'Retrieval',structure:'synthesized',mode:'extractive',status:'ready',canRefine:false,figures:[],
    nodes:[{id:'retrieve',parentId:null,label:'Retrieval',relation:'分类',origin:'author',papers:[item],evidence:[source]}]}
  const outside={id:'outside',title:'Evaluation examples',year:2021,sectionId:'measure',sectionIds:['intro','measure'],
    quote:'Metrics used here.',page:3,blockIndex:5}
  const sections=['intro','methods','measure'].map((id,index)=>({id,title:id,page:index+1,level:1,parent_id:null}))
  await mockParsedSurvey(page,job,map.title)
  await page.route(prefix+'/survey-map',r=>r.fulfill({json:map}))
  await page.route(prefix+'/outline',r=>r.fulfill({json:{pages:3,sections}}))
  await page.route(prefix+'/evolution-notes',r=>r.fulfill({json:published({mapped:{
    headline:'在解码前检索',text:'文中把检索安排在模型开始解码之前。',quote:source.text,source,
  }})}))
  await page.route(prefix+'/research-evolution?*',r=>r.fulfill({json:{works:[outside],undatedCount:0,resourceCount:0}}))
  await page.route(prefix+'/reading-citations',r=>r.fulfill({json:{blocks:[],references:{outside},sections:{
    intro:[{id:outside.id,quotes:[{text:'Background only.',page:1,blockIndex:0}]}],
    measure:[{id:outside.id,quotes:[{text:outside.quote,page:3,blockIndex:5}]}],
  }}}))
  await page.goto('/reader.html?job='+job+'&tab=references')
  const tabs=page.getByRole('navigation',{name:'阅读视图'})
  const mapView=page.getByRole('region',{name:'综述导图',exact:true})
  await mapView.locator('[data-concept="retrieve"]').click()
  await tabs.getByRole('button',{name:'研究演进'}).click()
  const timeline=page.getByRole('region',{name:'研究演进时间轴'})
  await expect(timeline.locator('.evolution-tree-root[data-focus-id="retrieve"]')).toBeVisible()
  const milestone=timeline.locator('[data-reference-id="mapped"]')
  await expectChineseCard(milestone,item)
  await milestone.click()
  await expect(timeline.getByRole('region',{name:'时间轴论文'}).getByRole('heading')).toHaveText(item.title)
  await tabs.getByRole('button',{name:'综述导图'}).click()
  await expect(page.locator('.roadmap-paper[data-reference-id=mapped]')).toHaveAttribute('aria-current','true')
  await tabs.getByRole('button',{name:'研究演进'}).click()
  // The bibliography can arrive before the map when opening an old bookmark.
  // Its unassigned point must never become a temporary evolution topic.
  let release!:()=>void
  const holdMap=new Promise<void>(resolve=>{release=resolve})
  await page.route(prefix+'/survey-map',async r=>{
    await holdMap
    return r.fulfill({json:map})
  })
  await Promise.all([
    page.waitForRequest(r=>new URL(r.url()).pathname.endsWith('/survey-map')),
    page.goto('/reader.html?job='+job+'&tab=evolution&paper=outside&chapter=measure'),
  ])
  try {
    await expect(page.locator('#knowledge-inspector')).toBeVisible()
    await expect(page.locator('#panel-citations')).not.toContainText(outside.title)
    await expect(page.locator('#panel-citations')).not.toContainText(outside.quote)
    await expect(page.locator('[data-outside-scope], [data-reference-id="outside"]')).toHaveCount(0)
  } finally { release() }
  await expect(timeline.locator('[data-tree-branch="retrieve"]')).toBeVisible()
  await expect(timeline.locator('[data-year], [data-outside-scope], [data-reference-id]')).toHaveCount(0)
  await expect(timeline).not.toContainText(outside.title)
  await expect(page.locator('#panel-citations')).not.toContainText(outside.quote)
  await expect.poll(()=>{
    const params=new URL(page.url()).searchParams
    return ['paper','chapter','focus','concept','scope'].filter(key=>params.has(key))
  }).toEqual([])
  await page.reload()
  await expect(timeline.locator('[data-tree-branch="retrieve"]')).toBeVisible()
  await page.getByRole('navigation',{name:'阅读视图'}).getByRole('button',{name:'原文阅读'}).click()
  await page.getByRole('navigation',{name:'文章章节'}).getByRole('button',{name:'measure',exact:true}).click()
  await pdfAt(page,3)
  const citation=page.getByRole('region',{name:'当前位置引用'})
  await expect(citation).toContainText(outside.title)
  await expect(citation).toContainText(outside.quote)
  await expect(citation).not.toContainText('Background only.')
})

test('深层演进图在同一画布上保留综述根、历史分支和同级节点，可沿连线返回',async ({page},info)=>{
  const job='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeee3'
  const prefix='**/api/jobs/'+job
  const reading={sectionId:'encoders',page:2,blockIndex:3,kind:'text' as const,text:'Dual encoders learn separate representations of passages and questions.'}
  const work:SurveyPaper={referenceId:'dual-work',title:'Dual encoders for question answering',year:2020,evidence:reading}
  const topics=[
    ['generation',null,'Generation'],['retrieval',null,'Retrieval'],
    ['datasets',null,'Datasets'],['evaluation',null,'Evaluation'],['applications',null,'Applications'],['efficiency',null,'Efficiency'],
    ['sparse','retrieval','Sparse matching'],['dense','retrieval','Dense retrieval'],
    ['dual','dense','Dual encoders'],['cross','dense','Cross encoders'],
  ] as const
  const map:SurveyMap={title:'A survey of question answering',rootLabel:'Question answering',mode:'extractive',
    status:'ready',canRefine:false,structure:'synthesized',figures:[],
    nodes:topics.map(([id,parentId,label])=>({id,parentId,label,origin:'author',relation:'分类',evidence:[reading],papers:id==='dual'?[work]:[]}))}
  await mockParsedSurvey(page,job,map.title)
  await page.route(prefix+'/survey-map',r=>r.fulfill({json:map}))
  await page.route(prefix+'/evolution-notes',r=>r.fulfill({json:published({'dual-work':{
    headline:'分开表示段落和问题',text:'双编码器独立学习问题与候选段落的表示。',quote:reading.text,source:reading,
  }})}))
  await page.route(prefix+'/research-evolution?*',r=>r.fulfill({json:{works:[],undatedCount:0,resourceCount:0}}))
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto('/reader.html?job='+job+'&tab=references')
  const tabs=page.getByRole('navigation',{name:'阅读视图'})
  const graph=page.getByRole('region',{name:'综述导图',exact:true})
  const timeline=page.getByRole('region',{name:'研究演进时间轴'})
  const surface=(element:Locator)=>element.evaluate(el=>{
    const style=getComputedStyle(el)
    return {color:style.backgroundColor,dots:style.backgroundImage,spacing:style.backgroundSize}
  })
  const paint=(element:Locator)=>element.evaluate(el=>{
    const style=getComputedStyle(el)
    return {fill:style.backgroundColor,rail:style.borderInlineStartColor}
  })
  await expect(graph.locator('[data-concept="retrieval"]')).toBeVisible()
  const mapGround=await surface(graph)
  expect(mapGround.dots).toContain('radial-gradient')
  const rootColor=await paint(graph.getByRole('button',{name:'导图概览'}))
  const firstColor=await paint(graph.locator('[data-concept="generation"]'))
  const secondColor=await paint(graph.locator('[data-concept="retrieval"]'))
  const roots=topics.filter(topic=>topic[1]===null)
  const mapPalette=await Promise.all(roots.map(([id])=>paint(graph.locator('[data-concept="'+id+'"]'))))
  expect(new Set(mapPalette.map(p=>p.rail)).size).toEqual(roots.length)
  for (const id of ['retrieval','dense','dual']) await graph.locator('[data-concept="'+id+'"]').click()
  await page.mouse.move(0,0)
  const leafColor=await paint(graph.locator('[data-concept="dual"]'))
  await graph.locator('[data-reference-id="dual-work"]').click()
  await tabs.getByRole('button',{name:'研究演进'}).click()
  const diagram=timeline.getByRole('region',{name:'演进主题',exact:true})
  const root=diagram.locator('button[data-tree-root]')
  const ancestor=(id:string)=>diagram.locator('button[data-tree-ancestor="'+id+'"]')
  const pathPeer=(id:string)=>diagram.locator('button[data-tree-context="'+id+'"]')
  const child=(id:string)=>diagram.locator('button[data-tree-branch="'+id+'"]')
  const focus=(id:string)=>diagram.locator('[data-focus-id="'+id+'"]')
  const currentPeer=diagram.locator('button[data-tree-peer="cross"]')
  await expect(root).toContainText('Question answering')
  await expect(ancestor('retrieval')).toBeVisible()
  await expect(ancestor('dense')).toBeVisible()
  await expect(pathPeer('generation')).toBeVisible()
  await expect(pathPeer('efficiency')).toBeVisible()
  await expect(pathPeer('sparse')).toBeVisible()
  await expect(currentPeer).toBeVisible()
  await expect(focus('dual')).toBeVisible()
  await expect(timeline.getByRole('navigation')).toHaveCount(0)
  const evoGround=timeline.locator('.survey-graph-surface').first()
  expect(await surface(evoGround)).toEqual(mapGround)
  expect(await paint(root)).toEqual(rootColor)
  expect(await paint(focus('dual'))).toEqual(leafColor)
  expect((await paint(pathPeer('generation'))).rail).toBe(firstColor.rail)
  expect((await paint(currentPeer)).rail).toBe(secondColor.rail)
  await expect(timeline.locator('[data-reference-id="dual-work"]')).toHaveAttribute('aria-current','true')
  await expect(timeline.getByRole('region',{name:'时间轴论文'}).locator('blockquote')).toHaveText(reading.text)

  const edges=diagram.locator('svg.evolution-lines path')
  const linkedPairs=()=>edges.evaluateAll(paths=>paths.flatMap(el=>{
    const line=el as SVGPathElement
    const matrix=line.getScreenCTM()
    if (!matrix || getComputedStyle(line).stroke==='none' || !line.getTotalLength()) return []
    const frame=line.ownerSVGElement!.parentElement!
    function touchesCard(id:string,distance:number) {
      const card=frame.querySelector('[data-graph-node="'+id+'"]')
      if (!card) return false
      const {x,y}=line.getPointAtLength(distance).matrixTransform(matrix!)
      const {left,right,top,bottom}=card.getBoundingClientRect()
      return x>=left-2 && x<=right+2 && y>=top-2 && y<=bottom+2 &&
        Math.min(Math.abs(x-left),Math.abs(x-right),Math.abs(y-top),Math.abs(y-bottom))<=2
    }
    return touchesCard(line.dataset.from!,0) && touchesCard(line.dataset.to!,line.getTotalLength())
      ? [line.dataset.from+'>'+line.dataset.to] : []
  }))
  const branches=expect.arrayContaining([
    ':survey>generation',':survey>retrieval','retrieval>sparse','retrieval>dense','dense>dual','dense>cross',
  ])
  await expect.poll(linkedPairs).toEqual(branches)
  const [activeBox,contextBox]=await Promise.all([focus('dual').boundingBox(),pathPeer('generation').boundingBox()])
  expect(contextBox!.width*contextBox!.height).toBeLessThan(activeBox!.width*activeBox!.height)
  await page.screenshot({path:info.outputPath('evolution-connected-history.png')})
  const desktop=page.viewportSize()!
  await page.setViewportSize({width:390,height:844})
  await expect(focus('dual')).toBeVisible()
  await expect.poll(linkedPairs).toEqual(branches)
  await expect.poll(()=>diagram.evaluate(el=>{
    const {left,right}=el.getBoundingClientRect()
    const nodes=el.querySelectorAll('[data-tree-root], [data-tree-ancestor], [data-tree-context], [data-focus-id], [data-tree-peer]')
    return [...nodes].every(node=>{
      const bounds=node.getBoundingClientRect()
      return bounds.width>0 && bounds.left>=left-1 && bounds.right<=right+1
    })
  })).toBe(true)
  await page.screenshot({path:info.outputPath('evolution-connected-history-mobile.png')})
  await page.setViewportSize(desktop)
  await ancestor('retrieval').press('Enter')
  await expect(focus('retrieval')).toBeVisible()
  await expect(child('dense')).toBeVisible()
  await expect(focus('dual')).toHaveCount(0)
  await expect(timeline.locator('[data-reference-id][aria-current=true]')).toHaveCount(0)
  await child('dense').click()
  await child('dual').click()
  await pathPeer('generation').click()
  await expect(focus('generation')).toBeVisible()
  await root.press('Space')
  await expect(diagram.locator('button[data-tree-branch]')).toHaveCount(roots.length)
  await expect(timeline.locator('[data-year], [data-reference-id]')).toHaveCount(0)
  expect(await Promise.all(roots.map(([id])=>paint(child(id))))).toEqual(mapPalette)
})
