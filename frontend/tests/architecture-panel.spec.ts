import {test,expect} from './authenticated'
import {mockParsedSurvey} from './pdf'

test('按当前节点显示论文原图，切换节点后不会保留上一张图',async({page})=>{
  const job='abababababababababababababababae',prefix='**/api/jobs/'+job
  const evidence={sectionId:'s1',page:1,blockIndex:1,kind:'text',text:'Dense retrieval represents documents in a shared space.'}
  const node={id:'dense',parentId:null,label:'Dense retrieval',origin:'author',relation:'分类',evidence:[evidence],papers:[]}
  const map={title:'检索综述',status:'ready',mode:'extractive',nodes:[node],figures:[]}
  await mockParsedSurvey(page,job,map.title)
  await page.route(prefix+'/outline',r=>r.fulfill({json:{pages:3,sections:[
    {id:'s1',title:'1 Introduction',page:1,level:1},{id:'s2',title:'2 Dense retrieval',page:2,level:1}]}}))
  await page.route(prefix+'/survey-map',r=>r.fulfill({json:map}))
  const asset='a'.repeat(64)+'.png'
  await page.route(prefix+'/assets/'+asset,r=>r.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5ZkAAAAASUVORK5CYII=','base64')}))
  await page.route(prefix+'/architecture-reading*',r=>{
    const child=new URL(r.request().url()).searchParams.has('concept')
    const fig={asset,kind:'figure',number:'1',page:1,caption:'Figure 1. Overview of retrieval methods.',match:'全篇总览',
      crop:[.05,0,.95,1],spots:[{id:node.id,label:node.label,box:[.15,.15,.3,.8]},{id:node.id,label:node.label,box:[.45,.15,.8,.8]}]}
    return r.fulfill({json:{status:'unavailable',reason:'model-unavailable',panel:{
      title:child?node.label:map.title,chapterId:child?'s2':undefined,scope:child?'研究方向':'全篇总览',sourceMode:'excerpts',summary:child?'在同一空间表示文档。':'本文按表示方式分类。',
      guide:child?undefined:{title:map.title,original:'Retrieval survey',lead:'按**表示方式**比较检索方法。',relationFirst:true,relationHeading:'各方向如何关联',deep:['可分别比较查询与文档是如何表示的。']},
      figures:child?[]:[fig],passages:[evidence],related:child?[]:[{id:'dense',label:node.label,kind:'全篇分支',text:evidence.text,page:1}],
    }}})
  })
  await page.goto('/reader.html?job='+job+'&tab=references')
  const panel=page.getByRole('article',{name:'架构解读'})
  await expect(panel.getByRole('heading',{name:map.title})).toBeVisible()
  await expect(panel.locator('.ar-original')).toHaveText('Retrieval survey')
  await expect(panel.locator('.ar-lead strong')).toHaveText('表示方式')
  await panel.locator('.ar-relations > button').hover()
  await expect(panel.locator('.ar-frame .ar-spot.is-hot')).toHaveCount(2)
  await expect(page.locator('[data-concept="dense"]')).toHaveClass(/ar-linked/)
  const footer=panel.locator('.ar-bottom')
  const top=(await footer.boundingBox())!.y
  await panel.locator('.ar-sheet').evaluate(el=>el.scrollTop=el.scrollHeight)
  expect(Math.abs((await footer.boundingBox())!.y-top)).toBeLessThan(2)
  await panel.getByRole('button',{name:'放大原图'}).click()
  const dialog=page.getByRole('dialog',{name:'论文原图'})
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button',{name:'放大细节'}).click()
  await dialog.getByRole('button',{name:'图中定位 '+node.label}).first().click()
  await expect(dialog).toHaveCount(0)
  await expect(panel.getByRole('heading',{name:node.label})).toBeVisible()
  await expect(page.locator('[aria-current="location"]').filter({hasText:'2 Dense retrieval'})).toBeVisible()
  await expect(panel.locator('.ar-figure')).toHaveCount(0)
  await expect(panel).toContainText(evidence.text)
})

test('逐条核对解读证据，切换图表只保留当前图的讲解',async({page})=>{
  const job='abababababababababababababababaf',prefix='**/api/jobs/'+job,title='检索方法综述'
  const a={sectionId:'sec',page:1,blockIndex:1,kind:'text',text:'Lexical retrieval matches query terms against document terms.'}
  const b={...a,blockIndex:2,text:'Semantic retrieval compares vector representations of queries and documents.'}
  const figs=[1,2].map(i=>({asset:String(i).repeat(64)+'.png',caption:'Figure '+i+'. Retrieval taxonomy.',kind:'figure',number:String(i),page:1,match:'全篇总览',spots:[]}))
  await mockParsedSurvey(page,job,title)
  await page.route(prefix+'/survey-map*',r=>r.fulfill({json:{title,status:'ready',mode:'extractive',nodes:[],figures:[]}}))
  await page.route(prefix+'/assets/*',r=>r.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5ZkAAAAASUVORK5CYII=','base64')}))
  await page.route(prefix+'/architecture-reading*',r=>r.fulfill({json:{status:'ready',text:'按文档表示方式划分。',sources:[a,b],
    panel:{title,scope:'全篇总览',sourceMode:'local',summary:title,passages:[a,b],related:[],figures:figs,parts:{lead:'generated',contrast:'generated',figure:'generated'},guide:{title,v1:true,lead:'按文档表示方式划分。',
      claims:[{kind:'lead',text:'按文档表示方式划分。',sources:[a]},{kind:'contrast',heading:'两个分支的区别',text:'词项匹配与向量表示。',sources:[a,b]},
        {kind:'figure',heading:'对照论文原图表',text:'图一展示两类方法。',sources:[{...a,kind:'figure',text:figs[0].caption},a]}]}}}}))
  await page.goto('/reader.html?job='+job+'&tab=references')
  const panel=page.getByRole('article',{name:'架构解读'})
  const comparison=panel.locator('.ar-study').filter({hasText:'两个分支的区别'})
  await comparison.locator('summary').click()
  await expect(comparison.locator('blockquote')).toHaveText([a.text,b.text])
  await panel.locator('.ar-alternatives summary').click()
  await panel.getByRole('button',{name:'图 2 · 第 1 页'}).click()
  await expect(panel.getByText('图一展示两类方法。')).toHaveCount(0)
  await expect(panel.locator('.ar-part-states dd')).toHaveText(['已生成','已生成','仅供对照'])
  await expect(comparison).toBeVisible()
  await comparison.getByRole('button',{name:'原文 · 第 1 页'}).last().click()
  await expect(page.getByRole('navigation',{name:'阅读视图'}).getByRole('button',{name:'原文阅读'})).toHaveAttribute('aria-current','page')
})

test('同一节点的已生成、生成中、原文对照与无图状态分别显示',async({page})=>{
  const job='abababababababababababababababc1',prefix='**/api/jobs/'+job,title='表示方法综述'
  const source={kind:'text',sectionId:'s1',blockIndex:1,page:1,text:'Lexical models count matching terms [12, 13].'}
  const lead='作者按文档表示方式区分了两个方向。'
  await mockParsedSurvey(page,job,title)
  await page.route(prefix+'/survey-map*',r=>r.fulfill({json:{title,status:'ready',mode:'extractive',nodes:[],figures:[]}}))
  let finish!:()=>void
  const held=new Promise<void>(resolve=>{finish=resolve})
  await page.route(prefix+'/architecture-reading*',async r=>{
    const generate=new URL(r.request().url()).searchParams.has('explain')
    if(generate)await held
    await r.fulfill({json:{status:'ready',text:lead,sources:[source],canExplain:true,panel:{title,scope:'全篇总览',sourceMode:'local',summary:lead,
      parts:{lead:'generated',contrast:generate?'excerpt':'pending',figure:'no-figure'},guide:{title,lead,v1:true,claims:[]},figures:[],passages:[source],related:[]}}})
  })
  await page.goto('/reader.html?job='+job+'&tab=references')
  const states=page.locator('dl[aria-label="分项解读状态"] dd')
  try{await expect(states).toHaveText(['已生成','生成中','无对应图表'])}finally{finish()}
  await expect(states).toHaveText(['已生成','原文对照','无对应图表'])
  await expect(page.getByRole('button',{name:'补充解读'})).toBeVisible()
})
