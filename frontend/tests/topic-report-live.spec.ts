import {expect, registerReader, test} from './authenticated'
import {randomUUID} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'

// This acceptance run uses the configured model and a parsed, real survey.
// Enable it explicitly so normal UI regression tests never spend model credits here.
const topic = '为什么 RAG 已经检索到材料，仍会产生幻觉？'
const intent = '面向了解 RAG 的工程师，联系检索阶段与生成阶段，比较无关段落干扰和长上下文中部证据被忽略的机制、缓解方法及代价。综述能否给出对所有任务都适用的噪声过滤阈值？'

type Evidence = {
  id:string; documentId:string; page:number; blockIndex:number; sectionId:string; sectionTitle:string
  quote:string; sourceLead?:string; sourceContext?:string; table?:{row:number; sourceRow:string}; claim:string; papers:{id:string; title:string}[]
}
type Report = {
  title:string; sourceTitle:string; markdown:string; evidence:Evidence[]; questions:{id:string; question:string}[]
  sections:{title:string; questionIds:string[]; paragraphs:{text:string; evidenceIds:string[]}[]
    table?:{rows:{cells:string[]; evidenceIds:string[]}[]}; flow?:{steps:{text:string; evidenceIds:string[]}[]}}[]
  gaps:{questionId:string; description:string}[]
}
type SourceSection = {
  id:string; blocks:{page:number; block_index:number; text?:string; caption?:string; kind?:string}[]
  references:{id:string; title:string; quotes:{page:number; block_index:number}[]}[]
}

const normalize = (text:string) => text.replace(/\s+/gu,' ').trim()

function checkSources(report:Report, job:string, original:SourceSection[], markdown:string) {
  const evidenceIds = new Set(report.evidence.map(item => item.id))
  const questionIds = new Set(report.questions.map(item => item.id))
  const covered = new Set(report.gaps.map(gap => gap.questionId))
  expect(evidenceIds.size).toBe(report.evidence.length)
  expect(questionIds.size).toBeGreaterThan(0)
  expect(report.sections.length).toBeGreaterThan(0)
  const used = new Set<string>()
  for (const section of report.sections) {
    for (const id of section.questionIds) covered.add(id)
    const claims = [...section.paragraphs,...(section.table?.rows || []),...(section.flow?.steps || [])]
    expect(claims.length).toBeGreaterThan(0)
    for (const claim of claims) {
      expect(claim.evidenceIds.length).toBeGreaterThan(0)
      for (const id of claim.evidenceIds) {
        expect(evidenceIds.has(id)).toBe(true)
        used.add(id)
      }
    }
  }
  expect(covered).toEqual(questionIds)

  const fullText = normalize(markdown)
  for (const e of report.evidence) {
    expect(e.documentId).toBe(job)
    const section = original.find(item => item.id === e.sectionId)
    const block = section?.blocks.find(b => b.page === e.page && b.block_index === e.blockIndex)
    expect(block, e.id + ' could not be located in the source').toBeDefined()
    expect(normalize(e.quote).length).toBeGreaterThan(0)
    if (e.sourceLead) expect(normalize(block!.text || '').startsWith(normalize(e.sourceLead))).toBe(true)
    if (e.sourceContext) expect(normalize(block!.text || '')).toContain(normalize(e.sourceContext + ' ' + e.quote))
    if (e.table) {
      expect(block?.kind).toBe('table')
      expect(fullText).toContain(normalize(e.table.sourceRow))
      expect(e.table.row).toBeGreaterThan(1)
    } else {
      expect(normalize(block!.text || block!.caption || '')).toContain(normalize(e.quote))
      expect(fullText).toContain(normalize(e.quote))
    }
    for (const paper of e.papers) {
      if (e.table) {
        expect(e.quote.toLowerCase()).toContain(paper.title.toLowerCase())
        continue
      }
      const ref = section?.references.find(r => r.id === paper.id)
      expect(ref?.title).toEqual(paper.title)
      expect(ref?.quotes.some(q => q.page === e.page && q.block_index === e.blockIndex)).toBe(true)
    }
  }
  return report.evidence.filter(e => used.has(e.id)).map(e => e.quote).join(' ')
}

test.skip(process.env.LIVE_TOPIC_REPORT !== '1', '按需运行真实模型验收')

test('阅读器生成并下载真实专题报告，证据可定位且仅本人可读', async ({page,request,playwright,baseURL}, info) => {
  test.setTimeout(15 * 60_000)
  const jobs = await (await request.get('/api/jobs')).json()
  const job = jobs.jobs.find((j:{paper_id:string; has_reader:boolean}) => j.paper_id === '2311.05232' && j.has_reader)?.id
  expect(job, '请先在本机解析馆藏综述 2311.05232').toBeTruthy()
  const base = '/api/jobs/' + job
  const consoleErrors:string[] = []
  page.on('pageerror', error => consoleErrors.push(error.message))
  await page.goto('/reader.html?surveyId=2311.05232')
  await expect(page).toHaveTitle(/Chat2Flow/)
  const chat = page.getByRole('tab',{name:'AI 对话'})
  await chat.click()
  await page.getByRole('button',{name:'添加内容',exact:true}).click()
  await page.screenshot({path:info.outputPath('report-menu.png')})
  await page.getByRole('button',{name:'生成报告',exact:true}).click()
  const form = page.getByRole('form',{name:'报告需求'})
  await form.getByRole('textbox',{name:'研究主题'}).fill(topic)
  await form.getByRole('textbox',{name:'研究意图（可选）'}).fill(intent)
  const submitted = page.waitForResponse(response => response.url().endsWith(base + '/reports')
    && response.request().method() === 'POST')
  await form.getByRole('button',{name:'生成报告',exact:true}).click()
  const created = await submitted
  expect(created.status(),await created.text()).toBe(202)
  const {id} = await created.json()
  const detailPath = base + '/reports/' + id
  await expect.poll(async () => {
    const record = await (await request.get(detailPath)).json()
    if (record.status === 'failed') throw new Error(record.error || '生成失败')
    return record.status
  }, {timeout:12*60_000, intervals:[2000,4000,5000]}).toBe('ready')
  const saved = await (await request.get(detailPath)).json()
  expect(saved.topic).toBe(topic)
  expect(saved.intent).toBe(intent)
  const report:Report = saved.report
  await writeFile(info.outputPath('report.json'), JSON.stringify(report,null,2))
  expect(report.sourceTitle).toMatch(/A Survey on Hallucination/)
  expect(report.markdown).toMatch(/^# .+\n\n/)
  await writeFile(info.outputPath('report.md'),report.markdown)
  expect(report.markdown).toContain(report.sourceTitle)
  expect(report.markdown).toContain('## 尚待研究的问题')
  for (const link of report.markdown.matchAll(/\[E(\d+)\]\(#e\1\)/g)) {
    expect(report.markdown).toContain('\n### E' + link[1] + '\n')
  }
  const source = await (await request.get(base + '/reader')).json()
  const markdown = await request.get(base + '/markdown')
  expect(markdown.ok()).toBe(true)
  const cited = checkSources(report, job, source.sections, await markdown.text())
  expect(cited).toMatch(/irrelevant|noisy context/i)
  expect(cited).toMatch(/middle of|lost.in.the.middle|middle.curse/i)
  expect(cited).toMatch(/Ms-PoE|hierarchical and incremental summarization|index of supporting documents/i)
  const explanation = report.sections.flatMap(section => section.paragraphs.map(p => p.text)).join('\n')
  expect(explanation).toMatch(/(?:位置索引|Ms-PoE|增量摘要|支持文档的?索引)/i)
  expect(explanation).not.toMatch(/(?:上下文感知解码|\bCAD\b)\s*(?:通过|利用)[^。\n]*(?:KL\s*散度|动态调整采样温度)/i)
  expect(report.gaps.some(g => /阈值|threshold/i.test(g.description))).toBe(true)

  const reportView = page.getByRole('article',{name:'专题报告正文'})
  await expect(reportView.getByRole('heading',{name:report.title,exact:true})).toBeVisible()
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button',{name:'下载 Markdown'}).click()
  const download = await downloaded
  expect(download.suggestedFilename()).toMatch(/\.md$/)
  const exportedPath = info.outputPath('专题报告.md')
  await download.saveAs(exportedPath)
  expect(await readFile(exportedPath,'utf8')).toBe(report.markdown)
  await page.screenshot({path:info.outputPath('report-desktop.png')})

  const citation = reportView.getByRole('button',{name:/^查看原文依据 E\d+$/}).first()
  const citationId = (await citation.innerText()).slice(1,-1)
  const evidence = report.evidence.find(item => item.id === citationId)!
  await citation.click()
  await reportView.getByRole('button',{name:'定位第 '+evidence.page+' 页原文'}).first().click()
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe(String(evidence.page))
  await page.reload()
  await page.getByRole('tab',{name:'AI 对话'}).click()
  await page.getByRole('button',{name:'添加内容',exact:true}).click()
  await page.getByRole('button',{name:'生成报告',exact:true}).click()
  await page.getByRole('button',{name:'历史报告',exact:true}).click()
  await page.getByRole('button',{name:new RegExp('已完成')}).filter({hasText:topic}).click()
  await expect(page.getByRole('article',{name:'专题报告正文'})).toBeVisible()
  expect(consoleErrors).toEqual([])

  const other = await playwright.request.newContext({baseURL,storageState:{cookies:[],origins:[]}})
  try {
    expect((await other.get(detailPath)).status()).toBe(401)
    await registerReader(other)
    expect((await other.get(detailPath)).status()).toBe(404)
    expect((await (await other.get(base+'/reports')).json()).reports).toEqual([])
  } finally { await other.dispose() }
})

test('PFM 综述报告对比 BERT 与 GPT 的预测机制并标记同等算力证据缺口', async ({request}, info) => {
  test.setTimeout(15 * 60_000)
  const jobs = await (await request.get('/api/jobs')).json()
  const job = jobs.jobs.find((j:{paper_id:string; has_reader:boolean}) => j.paper_id === '2302.09419' && j.has_reader)?.id
  expect(job, '请先在本机解析馆藏综述 2302.09419').toBeTruthy()
  const base = '/api/jobs/' + job
  const session = await (await request.get('/api/session')).json()
  const create = await request.post(base + '/reports', {
    headers:{'X-CSRF-TOKEN':session.csrf},
    data:{
      topic:'从 BERT 的掩码预测到 GPT 的自回归生成，训练目标改变了什么？',
      intent:'比较两者各自预测什么、能看见目标词哪一侧的上下文，以及这种差异如何影响自然语言生成。区分预训练、微调和零样本或少样本提示用法。综述能否支持相同训练算力下的生成质量或推理延迟排名？',
      requestId:randomUUID(),
    },
  })
  expect(create.status()).toBe(202)
  const {id} = await create.json()
  const detail = base + '/reports/' + id
  await expect.poll(async () => {
    const record = await (await request.get(detail)).json()
    if (record.status === 'failed') throw new Error(record.error || '生成失败')
    return record.status
  }, {timeout:12*60_000, intervals:[2000,4000,5000]}).toBe('ready')
  const {report}:{report:Report} = await (await request.get(detail)).json()
  await writeFile(info.outputPath('report.json'),JSON.stringify(report,null,2))
  await writeFile(info.outputPath('report.md'),report.markdown)
  expect(report.sourceTitle).toMatch(/A Comprehensive Survey on Pretrained Foundation Models/)
  const source = await (await request.get(base + '/reader')).json()
  const markdown = await (await request.get(base + '/markdown')).text()
  const cited = checkSources(report, job, source.sections, markdown)
  expect(cited).toMatch(/bidirectional|masked language model|MLM/i)
  expect(cited).toMatch(/autoregressive|next word|preceding word/i)
  const explanation = report.sections.flatMap(section => [
    ...section.paragraphs.map(p => p.text), ...section.table?.rows.flatMap(row => row.cells) ?? [],
    ...section.flow?.steps.map(step => step.text) ?? [],
  ]).join('\n')
  expect(explanation).toMatch(/BERT[^\n]*(?:双向|左右|掩码)|(?:双向|左右|掩码)[^\n]*BERT/i)
  expect(explanation).toMatch(/GPT[^\n]*(?:前文|前缀|自回归|下一个)|(?:前文|前缀|自回归|下一个)[^\n]*GPT/i)
  expect(explanation).toMatch(/微调|fine.tun/i)
  expect(explanation).toMatch(/零样本|少样本|zero.shot|few.shot/i)
  expect(report.gaps.some(g => /同等|相同|等算力|等量|算力/.test(g.description))).toBe(true)
})
