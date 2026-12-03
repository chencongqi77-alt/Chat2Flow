import {dragGraphNode} from './graphDrag'
import {mockArchitectureNotes} from './architectureNote'
import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect, test, type APIRequestContext, type Locator, type Page} from './authenticated'
import type {Viewer} from '@embedpdf/viewer-react'
import {mockParsedSurvey, pdfAt, requireParsedSurvey} from './pdf'
import type {SurveyMap, SurveyNode} from '../src/reading/surveyMap'
import type {Section} from '../src/reading/types'
import type {ReadingCitations} from '../src/reading/ReadingCitations'

const foundationJob = '50643c4e63cc5a01b43643d53d650a53'
const route = '/reader.html?' + new URLSearchParams({job:foundationJob,surveyId:'2302.09419',topicId:'history'})

const hallucinationJob = '70ae000faabf584bb6ef0bac08d87b8f'
const surveyApi = '/api/jobs/' + hallucinationJob
const mapRoute = '/reader.html?' + new URLSearchParams({job:hallucinationJob, tab:'references'})

async function exampleSurvey(request:APIRequestContext) {
  await requireParsedSurvey(request, hallucinationJob, '幻觉综述样本')
  let finalMap:SurveyMap|undefined
  await expect.poll(async () => {
    const response = await request.get(surveyApi + '/survey-map')
    expect(response.ok()).toBeTruthy()
    const map:SurveyMap = await response.json()
    if (map.status==='ready') finalMap=map
    return map.status
  }).toBe('ready')
  const map = finalMap!
  const target = map.nodes.find(node => /misinformation|错误信息/i.test(node.label) &&
    node.parentId && node.papers.length > 0 && node.evidence.some(e => e.kind === 'text'))
  if (!target) throw new Error('导图缺少带正文和代表文献的 misinformation 语义节点')
  return {map, target}
}

async function mockBiasNotes(page:Page,target:SurveyNode) {
  const first=target.papers[0]
  const supplement=target.papers.find(p=>String(p.number)==='226')!
  await mockArchitectureNotes(page,hallucinationJob,{
    [target.id]:{text:'综述从模型记忆训练数据的倾向解释错误信息和偏差为何可能延续到生成结果。',sources:[target.evidence.find(e=>e.kind==='text')!]},
    [first.referenceId]:{text:'分类图把这篇论文列为错误信息与偏差的例子，用它说明训练数据这一类幻觉来源。',sources:[first.evidence]},
    [supplement.referenceId]:{text:'综述在讨论训练数据中的偏差时，引用了文本生成表现出国籍偏差的研究。',sources:[supplement.evidence]},
  })
}

function pageFit(graph:Locator) {
  return graph.page().getByRole('group', {name:'图谱视图控制'}).getByRole('button', {name:'适应视图'})
}

async function blankPoint(graph:Locator) {
  return graph.evaluate(el => {
    const box=el.getBoundingClientRect()
    for (let y=box.top+60; y<box.bottom-80; y+=25) {
      for (let x=box.left+58; x<box.right-58; x+=25) {
        const clear=[x-18,x,x+18].every(cx=>{
          const hit=document.elementFromPoint(cx,y)
          return hit && el.contains(hit) && !hit.closest('button,a,input,nav,header')
        })
        if (clear) return {x,y}
      }
    }
    throw new Error('画布内找不到可开始平移和捏合的空白位置')
  })
}

async function dragMouse(page:Page, point:{x:number; y:number}, dx:number, dy:number) {
  await page.mouse.move(point.x,point.y)
  await page.mouse.down()
  await page.mouse.move(point.x+dx,point.y+dy,{steps:8})
  await page.mouse.up()
}

function nodeRect(node:Locator) {
  return node.evaluate(el=>{
    const {x,y,width,height}=el.getBoundingClientRect()
    return {x,y,width,height}
  })
}

test('PDF 原文、目录与翻页始终显示当前作者章节的引用', async ({page, request}, info) => {
  await requireParsedSurvey(request, foundationJob, '基础模型综述')
  await page.goto('/reader.html?job=' + foundationJob + '&page=5')
  await pdfAt(page, 5)
  const panel = page.getByRole('region', {name:'当前位置引用'})
  const outline = page.getByRole('navigation', {name:'文章章节'})
  const inSection = panel.getByRole('list', {name:'本节引用'})
  const citation = (number:number) => inSection.getByRole('listitem').filter({has:page.getByText(`[${number}]`, {exact:true})})
  const sectionTitle = '1.2 Contribution and Organization'
  const chapter = outline.getByRole('button', {name:sectionTitle, exact:true})
  await expect(panel).toContainText('1.1 PFMs and Pretraining')
  await expect(inSection.getByRole('listitem')).toHaveCount(27)
  await expect(citation(11).getByRole('link').first()).toHaveAttribute('href', 'https://www.jmlr.org/papers/v3/bengio03a.html')
  await expect(citation(12).getByRole('link').first()).toHaveAttribute('href', 'https://arxiv.org/abs/1301.3781')
  await expect(panel.getByRole('button', {name:'核对全篇链接'})).toHaveCount(0)
  await expect(panel.getByText(/全篇有.*仅有检索入口/)).toHaveCount(0)
  await expect(panel.getByRole('group', {name:'引用范围'})).toHaveCount(0)
  await expect(chapter).toBeVisible()

  // These coordinates are on the printed second paragraph of section 1.2.
  // Convert them using the PDF camera so the pointer hits it at any zoom.
  const host = page.locator('.knowledge-pdf embedpdf-viewer')
  const point = await host.evaluate(element => {
    const viewer = (element as HTMLElement & {viewer:Viewer}).viewer
    const doc = viewer.documents.getActive()!
    const stage = viewer.forDocument(doc.id).get('stage')
    const {width, height} = viewer.documents.getPage(4, doc.id)!.size
    const target = {x:width * 0.3, y:height * 0.57}
    stage.reveal(4, {rect:{...target, width:1, height:1}, align:{y:'center'}, behavior:'instant'})
    const position = stage.pageToViewport(4, target)!
    const viewport = element.shadowRoot!.querySelector('div.h-full.w-full[style*="--epdf-canvas"]')!.getBoundingClientRect()
    const earlier = stage.pageToViewport(4, {x:target.x, y:height*.405})!
    const later = stage.pageToViewport(4, {x:target.x, y:height*.655})!
    return {x:viewport.x + position.x, y:viewport.y + position.y,
      toEarlier:earlier.y - viewport.height*.4, toLater:later.y - earlier.y}
  })
  await page.mouse.click(point.x, point.y)
  await expect(chapter).toHaveAttribute('aria-current', 'location')
  await expect(panel).toContainText(sectionTitle)
  await expect(inSection.getByRole('listitem')).toHaveCount(6)
  await expect(citation(7).getByRole('link').first()).toHaveAttribute('href', 'https://arxiv.org/abs/2012.12556v1')
  await page.screenshot({path:info.outputPath('foundation-section-citations.png')})
  await page.mouse.wheel(0, point.toEarlier)
  await expect(inSection.getByRole('listitem')).toHaveCount(27)
  await pdfAt(page, 5)
  await page.mouse.wheel(0, point.toLater)
  await expect(chapter).toHaveAttribute('aria-current', 'location')
  await expect(inSection.getByRole('listitem')).toHaveCount(6)
  await pdfAt(page, 5)
  const ref = inSection.getByRole('listitem').filter({hasText:'On the opportunities and risks of foundation models'})
  await expect(ref.getByRole('link', {name:'arXiv 论文页'})).toHaveAttribute('href', 'https://arxiv.org/abs/2108.07258')
  await expect(ref.getByRole('blockquote')).toContainText('There are several survey studies')
  await ref.locator('summary').filter({hasText:'其余 1 处原文'}).click()
  await expect(ref.getByRole('blockquote')).toHaveCount(2)
  await expect(ref.getByRole('blockquote').nth(1)).toContainText('summarize the opportunities')
  await ref.locator('details').getByRole('button', {name:'定位第 5 页原文'}).click()
  await pdfAt(page, 5)
  await expect(inSection.getByRole('listitem')).toHaveCount(6)

  await host.getByRole('button', {name:'下一页'}).click()
  await pdfAt(page, 6)
  await expect(chapter).toHaveAttribute('aria-current', 'location')
  await expect(inSection.getByRole('listitem')).toHaveCount(6)
  await outline.getByRole('button', {name:'2 Basic Components', exact:true}).click()
  await pdfAt(page, 6)
  await expect(panel.getByText('这一节没有已匹配的参考论文。')).toBeVisible()
  await expect(inSection).toHaveCount(0)
  await panel.getByRole('button', {name:'前往 2.1 Transformer for PFMs'}).click()
  await pdfAt(page, 6)
  await expect(outline.getByRole('button', {name:'2.1 Transformer for PFMs', exact:true})).toHaveAttribute('aria-current','location')
  await expect(inSection.getByRole('listitem')).toHaveCount(7)
  await expect(inSection).toContainText('Attention is all you need')
  await expect(panel.getByRole('list', {name:/本页引用|本段引用/})).toHaveCount(0)
})

test('综述导图从分类图展开到正文概念和文献，并返回引文所在页', async ({page, request}, info) => {
  const {map, target} = await exampleSurvey(request)
  await mockBiasNotes(page,target)
  const {sections}:{sections:Section[]} = await (await request.get(surveyApi + '/outline')).json()
  const section = sections.find(item => item.id === 'section-009')!
  const figure = map.figures.find(item => item.page === 4 && /categorization/i.test(item.text))
  expect(figure).toBeTruthy()
  expect(sections.some(item => /misinformation/i.test(item.title))).toBe(false)
  const {references}:ReadingCitations = await (await request.get(surveyApi + '/reading-citations')).json()
  // The three axes and the numbered examples in the rightmost column are transcribed from Fig. 1.
  const parents = new Set(map.nodes.map(node=>node.parentId))
  const leaves = map.nodes.filter(node=>!parents.has(node.id))
  expect(map.structure).toBe('author-figure')
  expect(map.nodes).toHaveLength(32)
  expect(map.nodes.every(node=>node.origin==='author')).toBeTruthy()
  expect(map.nodes.filter(node=>!node.parentId).map(node=>node.label)).toEqual([
    'Hallucination Causes (§3)', 'Hallucination Detection and Benchmarks(§4)', 'Hallucination Mitigation (§5)',
  ])
  const originalExamples = [[20,159,182],[149,230,279],[98,168],[180,183,313],[269,341,362],[64,245,274,327],
    [118,283],[45,46,193,212],[38,212],[22,386],[74,205,216],[80,208,271],[182,49,168],[213,169,42],
    [1,107,300],[67,127,219],[94,255,358],[180,183,189,276],[264,274,327],[59,160,172],[36,275,309]]
  expect(leaves.map(node=>node.papers.filter(paper=>paper.origin==='figure').map(paper=>references[paper.referenceId].number))).toEqual(originalExamples)
  for (const [index,leaf] of leaves.entries()) {
    expect(leaf.papers.slice(0,originalExamples[index].length).every(p=>p.origin==='figure')).toBeTruthy()
    expect(new Set(leaf.papers.map(p=>p.referenceId)).size).toBe(leaf.papers.length)
  }
  const errors:string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {if (message.type() === 'error') errors.push(message.text())})
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto(mapRoute)
  const tabs = page.getByRole('navigation', {name:'阅读视图'})
  await expect(tabs.getByRole('button')).toHaveText(['原文阅读', '综述导图', '研究演进'])
  const graph = page.getByRole('region', {name:'综述导图', exact:true})
  await expect(page).toHaveTitle(/Chat2Flow/i)
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)
  const roots = map.nodes.filter(node=>node.parentId===null)
  await expect(graph.locator('[data-concept]')).toHaveCount(roots.length)
  await expect(graph.locator('[aria-expanded=false]')).toHaveCount(roots.length)
  await expect(graph.locator('[data-reference-id]')).toHaveCount(0)
  await expect(page.getByRole('region', {name:'导图概览', exact:true})).toHaveCount(0)
  expect(new URL(page.url()).searchParams.has('concept')).toBe(false)
  await page.screenshot({path:info.outputPath('survey-map-collapsed.png')})
  const path = [target]
  for (let parent = map.nodes.find(node=>node.id===target.parentId); parent; parent = map.nodes.find(node=>node.id===parent?.parentId)) {
    path.unshift(parent)
  }
  for (const node of path) await graph.getByRole('button', {name:node.label, exact:true}).click()
  const leaf = graph.getByRole('button', {name:target.label, exact:true})
  await expect(leaf).toHaveAttribute('aria-current','true')
  const column=graph.getByRole('group',{name:target.label+' 的关联文献',exact:true})
  const cards=column.locator('button[data-reference-id]')
  await expect(cards).toHaveCount(target.papers.length)
  await expect(cards.first()).toContainText('On the Dangers of Stochastic Parrots')
  await expect(cards.first()).toContainText('2021')
  await expect(cards.first()).toBeInViewport()
  const firstCard=await nodeRect(cards.first())
  const secondCard=await nodeRect(cards.nth(1))
  expect(secondCard.y).toBeGreaterThanOrEqual(firstCard.y+firstCard.height-1)
  expect(Math.abs(secondCard.x-firstCard.x)).toBeLessThan(2)
  await page.screenshot({path:info.outputPath('survey-map-overview.png')})
  const sibling=graph.getByRole('button',{name:'Knowledge Boundary',exact:true})
  await sibling.click()
  await expect(graph.getByRole('group',{name:'Knowledge Boundary 的关联文献'})).toBeVisible()
  await expect(column).toHaveCount(0)
  await leaf.click()
  const panel=page.getByRole('article',{name:'架构解读'})
  await expect(panel.locator('.architecture-note')).toContainText('模型记忆训练数据')
  const body = target.evidence.find(item => item.kind === 'text')!
  await expect(panel.getByRole('blockquote').filter({hasText:body.text}).first()).toBeVisible()
  await expect.poll(() => new URL(page.url()).searchParams.get('concept')).toBe(target.id)
  await page.reload()
  await expect(leaf).toBeInViewport({ratio:.85})
  await expect(panel.locator('.architecture-note')).toContainText('模型记忆训练数据')
  await page.screenshot({path:info.outputPath('survey-map-subconcept.png')})
  await panel.getByRole('figure').filter({has:page.getByRole('blockquote').filter({hasText:body.text})})
    .getByRole('button', {name:'定位第 ' + body.page + ' 页原文'}).first().click()
  await pdfAt(page, body.page)
  await page.goBack()
  await expect(leaf).toBeInViewport({ratio:.85})

  const paper = target.papers[0]
  await pageFit(graph).click()
  await graph.getByRole('group', {name:target.label+' 的关联文献',exact:true}).locator('[data-reference-id=' + JSON.stringify(paper.referenceId) + ']').click()
  const selectedPaper=panel.getByRole('region',{name:'原文依据'})
  await expect(selectedPaper.getByRole('blockquote').filter({hasText:paper.evidence.text})).toBeVisible()
  await selectedPaper.getByRole('button', {name:'定位第 ' + paper.evidence.page + ' 页原文'}).click()
  await pdfAt(page, paper.evidence.page)
  await expect(tabs.getByRole('button', {name:'原文阅读'})).toHaveAttribute('aria-current', 'page')

  await page.goto(mapRoute + '&chapter=' + section.id)
  const outline = page.getByRole('navigation', {name:'文章章节'})
  await expect(outline.getByRole('button', {name:section.title, exact:true})).toHaveAttribute('aria-current', 'location')
  await expect(panel).toBeVisible()
  const another = sections.find(item => item.id !== section.id && item.level > 0 &&
    map.nodes.some(n => n.evidence.some(e => e.sectionId === item.id)))!
  await outline.getByRole('button', {name:another.title, exact:true}).click()
  await expect(outline.getByRole('button', {name:another.title, exact:true})).toHaveAttribute('aria-current', 'location')
  await expect.poll(()=>new URL(page.url()).searchParams.get('chapter')).toBe(another.id)
  await tabs.getByRole('button', {name:'原文阅读', exact:true}).click()
  await expect(graph).toHaveCount(0)
  await tabs.getByRole('button', {name:'综述导图', exact:true}).click()
  await expect(graph.locator('[data-concept]')).toHaveCount(roots.length)
  await expect(graph.locator('[data-reference-id]')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('综述导图工具缩放、平移并适应当前分支', async ({page, request}) => {
  const {map} = await exampleSurvey(request)
  await mockArchitectureNotes(page,hallucinationJob,{})
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto(mapRoute)
  const graph = page.getByRole('region', {name:'综述导图', exact:true})
  const controls = page.getByRole('group', {name:'图谱视图控制'})
  const roots = map.nodes.filter(node => node.parentId === null)
  const first = graph.getByRole('button', {name:roots[0].label, exact:true})
  const last = graph.getByRole('button', {name:roots.at(-1)!.label, exact:true})
  await pageFit(graph).click()
  const start = await nodeRect(first)
  await controls.getByRole('button', {name:'放大'}).click()
  await expect.poll(async () => (await nodeRect(first)).width).toBeGreaterThan(start.width * 1.04)
  await controls.getByRole('button', {name:'缩小'}).click()
  await expect.poll(async () => (await nodeRect(first)).width).toBeCloseTo(start.width, 0)
  const before = await nodeRect(first)
  await dragMouse(page, await blankPoint(graph), 42, 28)
  const after = await nodeRect(first)
  expect(after.x - before.x).toBeCloseTo(42, 0)
  expect(after.y - before.y).toBeCloseTo(28, 0)
  await pageFit(graph).click()
  await expect(first).toBeInViewport()
  await expect(last).toBeInViewport()
})

test('真实综述的根、分类和文献可独立拖动，折叠后保留位置并可重置', async ({page,request},info) => {
  const {target} = await exampleSurvey(request)
  await mockBiasNotes(page,target)
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto(mapRoute+'&concept='+target.id)
  const graph = page.getByRole('region',{name:'综述导图',exact:true})
  const root = graph.getByRole('button',{name:'导图概览'})
  const leaf = graph.getByRole('button',{name:target.label,exact:true})
  const cards = graph.getByRole('group',{name:target.label+' 的关联文献'}).getByRole('button')
  const paper = cards.first()
  const neighbor = cards.nth(1)
  const edge = graph.locator('path[data-tone="0"]')
  await expect(paper).toBeInViewport()
  await pageFit(graph).click()
  const start = await nodeRect(neighbor)
  const origin = await nodeRect(paper)
  const dx = -16
  for (const node of [root,leaf,paper]) {
    await dragGraphNode(node,dx,12,edge)
    await expect(leaf).toHaveAttribute('aria-current','true')
    await expect(graph.locator('[data-reference-id][aria-current=true]')).toHaveCount(0)
    const stationary = await nodeRect(neighbor)
    expect(Math.abs(stationary.x-start.x)).toBeLessThan(1)
    expect(Math.abs(stationary.y-start.y)).toBeLessThan(1)
  }
  await page.screenshot({path:info.outputPath('survey-node-drag.png')})
  await graph.getByRole('button',{name:'Knowledge Boundary',exact:true}).click()
  await expect(paper).toHaveCount(0)
  await leaf.click()
  // Relative distances are independent of the camera panning to the revealed branch.
  expect((await nodeRect(paper)).x-(await nodeRect(neighbor)).x).toBeCloseTo(dx,0)
  await page.getByRole('button',{name:'重置节点位置'}).click()
  await pageFit(graph).click()
  expect((await nodeRect(paper)).x).toBeCloseTo(origin.x,0)
  await paper.click()
  await expect(paper).toHaveAttribute('aria-current','true')
  await expect(paper).toContainText('On the Dangers of Stochastic Parrots')
})

test('综述导图仅显示后台处理状态，失败后可重试并读取最终导图', async ({page}, info) => {
  const source = {sectionId:'section-009', page:7, blockIndex:69, kind:'text' as const,
    text:'This primarily manifests in three aspects.'}
  const concept:SurveyNode = {id:'data', parentId:null, label:'训练数据中的幻觉来源', relation:'分类',
    origin:'inferred', verifiedByAgent:true, evidence:[source], papers:[]}
  const draft = {...concept, id:'draft', label:'处理中产生的临时节点'}
  const base:SurveyMap = {title:'LLM Hallucinations', nodes:[], figures:[], mode:'agent',
    status:'ready', canRefine:false}
  await mockParsedSurvey(page, hallucinationJob, base.title)
  await mockArchitectureNotes(page,hallucinationJob,{[concept.id]:{text:'综述在这一节区分了三种表现。',sources:[source]}})
  await page.route('**/api/session', route => route.fulfill({json:{username:'test-reader',csrf:'fixture'}}))
  let reads = 0, attempts = 0
  await page.route('**' + surveyApi + '/survey-map', route => {
    if (route.request().method() === 'POST') {
      expect(route.request().headers()['x-csrf-token']).toBeTruthy()
      attempts++
      return route.fulfill({status:202, json:{...base, status:'building', stage:'survey'}})
    }
    reads++
    if (attempts === 1) return route.fulfill({json:{...base, nodes:[concept]}})
    if (reads <= 2) return route.fulfill({json:{...base, nodes:[draft], status:'building',
      stage:reads === 1 ? 'survey' : 'literature', canRefine:true}})
    return route.fulfill({json:{...base, nodes:[draft], status:'failed', message:'模型暂时不可用', canRefine:true}})
  })
  await page.goto(mapRoute.replace('tab=references','tab=pdf'))
  expect(reads).toBe(0)
  await page.getByRole('button', {name:'综述导图', exact:true}).click()
  const graph = page.getByRole('region', {name:'综述导图', exact:true})
  const provenance = page.getByRole('navigation', {name:'阅读视图'}).getByRole('status')
  await expect(page.getByText('正在生成综述导图…', {exact:true})).toBeVisible()
  await expect(page.getByText('正在核对关联文献…', {exact:true})).toBeVisible()
  await expect(graph).toHaveCount(0)
  await expect(page.getByText(draft.label)).toHaveCount(0)
  await page.screenshot({path:info.outputPath('survey-map-processing.png')})
  await expect(page.getByRole('alert')).toContainText('模型暂时不可用')
  await expect(graph).toHaveCount(0)
  expect(attempts).toBe(0)
  await page.getByRole('alert').getByRole('button', {name:'重试', exact:true}).click()
  await graph.getByRole('button', {name:concept.label, exact:true}).click()
  const panel=page.getByRole('article',{name:'架构解读'})
  await expect(provenance).toHaveText('Agent 已核对 1/1 个节点')
  await expect(panel.locator('.architecture-note')).toHaveText('综述在这一节区分了三种表现。')
  await expect(panel.getByRole('blockquote')).toHaveText(source.text)
  expect(attempts).toBe(1)
})

test('最右文献栏保留图示例文及正文引用，选中文献可从架构解读返回原页', async ({page,request},info) => {
  const {target} = await exampleSurvey(request)
  const {references}:ReadingCitations = await (await request.get(surveyApi+'/reading-citations')).json()
  const supplement = target.papers.find(p=>references[p.referenceId]?.number===226)
  expect(supplement, '第 8 页研究国籍偏差的文献应归入原图的 Misinformation and Biases 类别').toBeTruthy()
  const paper=supplement!
  await mockBiasNotes(page,target)
  expect(paper.origin).toBe('supplement')
  expect(paper.evidence.page).toBe(8)
  await page.goto(mapRoute+'&concept='+target.id)
  const row=page.getByRole('group',{name:target.label+' 的关联文献',exact:true})
  await expect(row).toBeVisible()
  const papers=row.locator('button[data-reference-id]')
  await expect(papers).toHaveCount(target.papers.length)
  expect(await papers.evaluateAll(els=>els.slice(0,3).map(el=>el.getAttribute('data-reference-id'))))
    .toEqual(target.papers.slice(0,3).map(p=>p.referenceId))
  const button=row.locator('[data-reference-id='+JSON.stringify(paper.referenceId)+']')
  await expect(row.getByRole('button',{name:/展开其余/})).toHaveCount(0)
  await pageFit(page.getByRole('region',{name:'综述导图',exact:true})).click()
  await button.click()
  const panel=page.getByRole('article',{name:'架构解读'})
  await expect(button).toHaveAttribute('aria-current','true')
  await expect(button).toContainText('正文补充')
  await expect(panel.locator('.architecture-note')).toContainText('国籍偏差')
  await expect(panel.getByRole('blockquote')).toHaveText(paper.evidence.text)
  await expect.poll(()=>new URL(page.url()).searchParams.get('paper')).toBe(paper.referenceId)
  await page.screenshot({path:info.outputPath('survey-paper-column.png')})
  const bookmark=page.url()
  await panel.getByRole('button',{name:'定位第 8 页原文'}).first().click()
  await pdfAt(page,8)
  await page.setViewportSize({width:390,height:844})
  await page.goto(bookmark)
  await page.getByRole('button',{name:'阅读辅助',exact:true}).click()
  await expect(panel.getByRole('blockquote')).toHaveText(paper.evidence.text)
  await page.screenshot({path:info.outputPath('survey-paper-mobile.png')})
})

test('退役视图的旧书签打开指定页，保留可用的分享地址',async({page})=>{
  await mockParsedSurvey(page, foundationJob, '示例综述')
  await page.goto(route+'&tab=figures&figure=fig-183&page=2')
  await pdfAt(page,2)
  await expect(page.getByRole('navigation',{name:'阅读视图'}).getByRole('button',{name:'原文阅读'})).toHaveAttribute('aria-current','page')
  const url=new URL(page.url())
  expect(url.searchParams.get('tab')).toBe('pdf')
  expect(url.searchParams.has('figure')).toBe(false)
})

async function foundationPublication(page:Page) {
  // Reuse the parsed survey without launching a new paid snapshot build for this fixture.
  const dataRoot=process.env.DATA_DIR || fileURLToPath(new URL('../../data/kesearch/',import.meta.url))
  const file=join(dataRoot,'workspace',foundationJob,'survey-map-expanded.json')
  test.skip(!existsSync(file),'本机尚未准备基础模型综述的真实分类图')
  const stored=JSON.parse(await readFile(file,'utf8'))
  const map:SurveyMap={...stored.map,status:'ready',mode:'extractive',canRefine:false,mapVersion:'foundation-fixture'}
  const papers=new Map(map.nodes.flatMap(node=>node.papers.map(p=>[p.referenceId,p] as const)))
  const word2vec=papers.get('ref-0012')!
  expect(word2vec.title).toMatch(/word representations in vector space/i)
  const note={headline:'用连续词袋模型学习词向量',text:'综述以这项工作说明，连续词袋模型得到的词向量也可用于后续的情感学习。',
    quote:word2vec.evidence.text,source:word2vec.evidence}
  await mockArchitectureNotes(page,foundationJob,{[word2vec.referenceId]:{text:note.text,sources:[note.source]}})
  const sourceOnly=Object.fromEntries([...papers.keys()].filter(id=>id!==word2vec.referenceId).map(id=>[id,'insufficient']))
  const prefix='**/api/jobs/'+foundationJob
  await page.route(prefix+'/survey-map',r=>r.fulfill({json:map}))
  await page.route(prefix+'/evolution-notes',r=>r.fulfill({json:{status:'ready',version:'foundation-test',mapVersion:map.mapVersion,
    progress:{total:papers.size,processed:papers.size,explained:1,sourceOnly:papers.size-1},notes:{[word2vec.referenceId]:note},sourceOnly}}))
  return map
}

async function openMappedWorkBranch(tree:Locator, map:SurveyMap, workId:string) {
  const owner=map.nodes.find(node=>node.papers.some(p=>p.referenceId===workId))
  expect(owner,'时间轴上的目标论文应在真实综述分类中有归属').toBeDefined()
  const path=[owner!]
  while (path[0].parentId) {
    const parent=map.nodes.find(n=>n.id===path[0].parentId)
    expect(parent).toBeDefined()
    path.unshift(parent!)
  }
  for (const node of path) await tree.locator('[data-tree-branch="'+node.id+'"]').click()
  await expect(tree.locator('.evolution-tree-root[data-focus-id="'+owner!.id+'"]')).toBeVisible()
  return owner!
}

test('研究演进从真实综述的一级主题逐层定位论文并返回原文',async({page,request},info)=>{
  await requireParsedSurvey(request, foundationJob, '基础模型综述')
  const map=await foundationPublication(page)
  const response=await request.get('/api/jobs/'+foundationJob+'/research-evolution?classify=false')
  expect(response.ok()).toBeTruthy()
  const data=await response.json()
  const work=data.works.find((w:{title:string})=>/efficient estimation of word representations in vector space/i.test(w.title))
  expect(work.year).toBe(2013)
  expect(work.page).toBeGreaterThan(0)
  await page.goto(route+'&tab=evolution')
  const tree=page.getByRole('region',{name:'研究演进时间轴'})
  await expect(tree.locator('[data-tree-branch]').first()).toBeVisible()
  await expect(tree.locator('[data-year], [data-reference-id], [data-outside-scope]')).toHaveCount(0)
  await expect(tree.getByRole('combobox')).toHaveCount(0)
  await openMappedWorkBranch(tree,map,work.id)
  await tree.locator('[data-choose-year="2013"]').click()
  await expect(tree.locator('[data-choose-year="2013"]')).toHaveAttribute('aria-pressed','true')
  const year=tree.locator('[data-year="2013"]')
  const paper=year.locator('[data-reference-id="'+work.id+'"]')
  if (!await paper.count()) await year.locator('[data-year-more]').click()
  await expect(paper).toHaveAccessibleName(/\p{Script=Han}/u)
  await expect(paper.locator('.evolution-contribution')).toContainText(/\p{Script=Han}/u)
  await expect(paper).not.toContainText(work.title,{ignoreCase:true})
  await paper.click()
  const detail=tree.getByRole('region',{name:'时间轴论文'})
  await expect(detail.getByRole('heading')).toHaveText(work.title,{ignoreCase:true})
  await expect(detail.getByRole('link',{name:'arXiv 论文页'})).toHaveAttribute('href','https://arxiv.org/abs/1301.3781')
  await expect(detail.locator('blockquote').first()).toBeVisible()
  await detail.getByRole('button',{name:/回到原文第/}).click()
  await pdfAt(page,work.page)
  await page.getByRole('navigation',{name:'阅读视图'}).getByRole('button',{name:'研究演进'}).click()
  await expect(tree.locator('[data-tree-branch]').first()).toBeVisible()
  await expect(tree.locator('[data-reference-id]')).toHaveCount(0)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false)
  await page.screenshot({path:info.outputPath('research-evolution.png')})
})

test('手机研究演进可重读失败请求、点开主题与年份并查看解读',async({page,request},info)=>{
  await requireParsedSurvey(request, foundationJob, '基础模型综述')
  const map=await foundationPublication(page)
  await page.setViewportSize({width:390,height:844})
  const response=await request.get('/api/jobs/'+foundationJob+'/research-evolution?classify=false')
  expect(response.ok()).toBeTruthy()
  const bibliography=await response.json()
  let retryAvailable=false
  await page.route('**/api/jobs/'+foundationJob+'/research-evolution?*',r=>{
    return retryAvailable ? r.fulfill({json:bibliography}) : r.fulfill({status:503,json:{error:'暂时无法读取书目'}})
  })
  await page.goto(route+'&tab=evolution')
  const tree=page.getByRole('region',{name:'研究演进时间轴'})
  await expect(tree.getByRole('alert')).toContainText('暂时无法读取书目')
  await expect(tree.locator('[data-tree-branch], [data-reference-id], [data-choose-year]')).toHaveCount(0)
  retryAvailable=true
  await tree.getByRole('button',{name:'重试',exact:true}).click()
  await expect(tree.getByRole('alert')).toHaveCount(0)
  const workBranch=await openMappedWorkBranch(tree,map,'ref-0012')
  const peer=tree.locator('[data-tree-peer]').first()
  const peerId=await peer.getAttribute('data-tree-peer')
  await peer.click()
  await expect(tree.locator('.evolution-tree-root[data-focus-id="'+peerId+'"]')).toBeInViewport()
  await tree.locator('[data-tree-peer="'+workBranch.id+'"]').click()
  await expect(tree.locator('.evolution-tree-root[data-focus-id="'+workBranch.id+'"]')).toBeInViewport()
  await expect(tree.getByRole('navigation')).toHaveCount(0)
  await expect(tree.locator('button[data-tree-root]')).toBeVisible()
  await tree.locator('[data-choose-year="2013"]').click()
  const paper=tree.locator('[data-year="2013"] [data-reference-id]').first()
  await paper.click()
  await expect(tree).toBeVisible()
  await expect(tree.getByRole('region',{name:'时间轴论文'})).toBeVisible()
  await paper.click()
  await expect(tree.getByRole('region',{name:'时间轴论文'})).toHaveCount(0)
  await page.screenshot({path:info.outputPath('research-evolution-mobile.png')})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390)
})

test('手机从语义节点的文献依据回到 PDF', async ({page, request}, info) => {
  const {target} = await exampleSurvey(request)
  await mockBiasNotes(page,target)
  await page.setViewportSize({width:390, height:844})
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto(mapRoute+'&concept='+target.id)
  const graph = page.getByRole('region', {name:'综述导图', exact:true})
  const paper = target.papers[0]
  const column=graph.getByRole('group',{name:target.label+' 的关联文献',exact:true})
  await expect(column.locator('button[data-reference-id]')).toHaveCount(target.papers.length)
  const button = graph.getByRole('group', {name:target.label+' 的关联文献',exact:true}).locator('[data-reference-id=' + JSON.stringify(paper.referenceId) + ']')
  await expect(button).toBeInViewport()
  await button.click()
  await expect(button).toHaveAttribute('aria-current','true')
  await page.getByRole('button',{name:'阅读辅助',exact:true}).click()
  const selected=page.getByRole('article',{name:'架构解读'}).getByRole('region',{name:'原文依据'})
  await expect(selected.getByRole('blockquote').filter({hasText:paper.evidence.text})).toBeVisible()
  await page.screenshot({path:info.outputPath('survey-map-mobile-evidence.png')})
  await selected.getByRole('button', {name:'定位第 ' + paper.evidence.page + ' 页原文'}).click()
  await pdfAt(page, paper.evidence.page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('去掉页首伪标题后，篇首仍能查看其物理页引文并进入原引言', async ({page}) => {
  const id = 'c'.repeat(32)
  const api = '**/api/jobs/' + id
  await mockParsedSurvey(page, id, 'Sample Survey')
  await page.route(api + '/outline', route => route.fulfill({json:{
    pages:3, aliases:{'metadata':'document'}, sections:[
      {id:'document', title:'Sample Survey', parent_id:null, level:0, page:1},
      {id:'intro', title:'1 Introduction', parent_id:'document', level:1, page:2},
    ],
  }}))
  const quote = {page:1, blockIndex:1, text:'Prior work is cited on this page [1].'}
  await page.route(api + '/reading-citations', route => route.fulfill({json:{
    references:{r1:{title:'Prior Work', number:1}},
    sections:{document:[], metadata:[{id:'r1', quotes:[quote]}], intro:[]},
    blocks:[{sectionId:'metadata', blockIndex:1, page:1, box:[5,5,90,20]}],
  }}))
  await page.goto('/reader.html?job=' + id + '&section=metadata')
  const toc = page.getByRole('navigation', {name:'文章章节'})
  await expect(toc.getByRole('button')).toHaveCount(2)
  await expect(toc.getByRole('button', {name:'篇首'})).toHaveAttribute('aria-current', 'location')
  await expect(page.getByText(quote.text)).toBeVisible()
  await toc.getByRole('button', {name:'1 Introduction'}).click()
  await pdfAt(page, 2)
  await expect(toc.getByRole('button', {name:'1 Introduction'})).toHaveAttribute('aria-current', 'location')
})
