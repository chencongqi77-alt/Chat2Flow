import { expect, test } from './authenticated'
import { mockEmptyNotebook, mockParsedSurvey, pdfAt } from './pdf'

test('清理缓存后，带馆藏编号的旧书签可以重新打开论文', async ({page}) => {
  const id = '87044c41784c53eeae34b49dba2b31e9'
  const paper = '2401.01313'
  let reads = 0
  await page.route('**/api/jobs/' + id, route => route.fulfill({status:404, body:''}))
  await page.route('**/api/papers/read', route => {
    expect(route.request().postDataJSON()).toEqual({paper_id:paper})
    reads++
    return route.fulfill({json:{id, paper_id:paper, title:'Hallucination Mitigation', status:'running',
      stage:'download', message:'正在获取馆藏 PDF', has_reader:false, has_pdf:false}})
  })
  await page.goto('/reader.html?' + new URLSearchParams({job:id, surveyId:paper, page:'2'}))
  await expect(page.locator('.status-filename')).toHaveText('Hallucination Mitigation')
  expect(new URL(page.url()).searchParams.get('page')).toBe('2')
  expect(reads).toBe(1)
})

test('任务查询暂时失败时，旧书签保留原任务并提示重连', async ({page}) => {
  const id = '87044c41784c53eeae34b49dba2b31e9'
  let reads = 0
  await page.route('**/api/jobs/' + id, route => route.fulfill({status:503, json:{error:'解析服务暂时离线'}}))
  await page.route('**/api/papers/read', route => { reads++; return route.abort() })
  await page.goto('/reader.html?' + new URLSearchParams({job:id, surveyId:'2401.01313'}))
  await expect(page.locator('.landing-message')).toHaveText('解析服务暂时离线')
  await expect(page.getByRole('button', {name:'重新连接'})).toBeVisible()
  expect(reads).toBe(0)
})

test('单篇精读箭头打开同篇任务，失败可重试，解析完成可查看引用', async ({ page, request }, info) => {
  const paperId = 'doi:10.1002/widm.1534'
  const topic = 'mathematical-logical-reasoning'
  const params = new URLSearchParams({topic, paper: paperId})
  const id = '1d92387bda8e47638e497495bfb7fcba'
  const requests: string[] = []
  const searchUrl = 'https://arxiv.org/search/?query=Word+problem+solvers'
  const doiUrl = 'https://doi.org/10.1002/widm.1534'
  const pdfUrl = 'https://arxiv.org/pdf/2301.12345'
  const publisherUrl = 'https://research.example.org/articles/math-reasoning'
  const repositoryUrl = 'https://arxiv.org/abs/2301.12345'
  const sample = await request.get('/api/sample.pdf')
  expect(sample.ok()).toBeTruthy()
  const pdfBody = await sample.body()
  let reference = {id:'ref-1', link_kind:'arxiv_search', url:searchUrl}
  let resourceUrl:string|null = null
  const initialCheck:{status:string; message?:string; checked_at?:number; next_check_at?:number} = {status:'idle'}
  let job = {
    id, paper_id: paperId, title: 'Does a language model “understand” high school math? A survey of deep learning based word problem solvers',
    filename: 'catalogue-paper.pdf', status: 'running', stage: 'download', parser: 'mineru',
    message: '正在获取馆藏 PDF', has_reader: false, has_pdf: false, has_markdown: false,
    link_check: initialCheck,
  }
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    const method = route.request().method()
    if (path === '/api/session' || path === '/api/catalog/topic-aliases' || path.startsWith('/api/catalog/legacy/')) return route.continue()
    requests.push(method + ' ' + path)
    if (path === '/api/papers/read' && method === 'POST') {
      expect(route.request().postDataJSON()).toEqual({paper_id: paperId})
      return route.fulfill({json: job})
    }
    const prefix = '/api/jobs/' + id
    if (path === prefix && method === 'GET') return route.fulfill({json: job})
    if (path === prefix + '/retry' && method === 'POST') {
      job = {...job, status: 'running', stage: 'mineru', message: 'MinerU 已处理 1 / 2 页'}
      return route.fulfill({json: job})
    }
    if (path === prefix + '/pdf') {
      return route.fulfill({contentType:'application/pdf', body:pdfBody})
    }
    if (path === prefix + '/outline') {
      return route.fulfill({json: {pages:3, sections:[
        {id:'abstract', title:'Abstract', level:1, page:1, parent_id:null},
        {id:'method', title:'Methods', level:1, page:2, parent_id:null},
      ]}})
    }
    if (path === prefix + '/reading-citations') {
      return route.fulfill({json: {
        references: {
          'ref-1': {title:'Word problem solvers', number:1, linkKind:reference.link_kind, url:reference.url,
            alternateUrls:reference.link_kind === 'doi' ? [pdfUrl, pdfUrl+'#page=1', doiUrl.toUpperCase()] : []},
          'ref-2': {title:'Methods for A & B?', url:resourceUrl, linkKind:resourceUrl ? 'resource' : null,
            alternateUrls:['javascript:void(0)', 'https://user@doi.org/10.1002/invalid']},
          'ref-3': {title:'Problem representations', url:searchUrl, alternateUrls:[pdfUrl]},
          'ref-4': {title:'Paths to math reasoning', url:publisherUrl,
            alternateUrls:[pdfUrl, repositoryUrl, doiUrl]},
        },
        sections: {abstract:[], method:[
          {id:'ref-1', quotes:[{text:'Survey of math word problem solvers.', page:2, blockIndex:0}]},
          {id:'ref-2', quotes:[]}, {id:'ref-3', quotes:[]}, {id:'ref-4', quotes:[]},
        ]},
        blocks: [],
      }})
    }
    return route.fulfill({status: 404, json: {error: '测试中没有这个任务操作'}})
  })
  await mockEmptyNotebook(page, id)

  await page.goto('/?' + params)
  const arrow = page.locator('.detail-paper.located .detail-read')
  await expect(arrow).toHaveAccessibleName('进入精读：' + job.title)
  expect(requests).toEqual([])
  await arrow.click()
  await expect(page).toHaveURL(new RegExp('/reader\\.html\\?job=' + id + '$'))
  await expect(page.locator('.status-filename')).toHaveText(job.title)
  await expect(page.getByRole('heading', {name: '获取馆藏 PDF'})).toBeVisible()
  await expect(page.locator('.knowledge-pdf')).toHaveCount(0)
  await page.screenshot({path: info.outputPath('paper-reading-progress.png')})

  await page.reload()
  await expect(page.locator('.status-filename')).toHaveText(job.title)
  expect(requests.filter(value => value === 'POST /api/papers/read')).toHaveLength(1)
  job = {...job, status: 'failed', stage: 'failed', message: 'MinerU 暂时不可用'}
  await expect(page.locator('.landing-message')).toHaveText(job.message)
  await page.getByRole('button', {name: '重试解析'}).click()
  await expect(page.locator('.landing-message')).toHaveText('MinerU 已处理 1 / 2 页')
  job = {...job, has_pdf:true}
  await pdfAt(page, 1)
  const viewer = await page.locator('.knowledge-pdf embedpdf-viewer').elementHandle()
  job = {...job, status:'ready', stage:'ready', has_reader:true, link_check:{status:'running', message:'正在核对引文链接'}}
  await expect(page).toHaveTitle(job.title + ' · Chat2Flow')
  const citations = page.getByRole('region', {name:'当前位置引用'})
  const outline = page.getByRole('navigation', {name:'文章章节'})
  await outline.getByRole('button', {name:'Abstract', exact:true}).click()
  await expect(citations).toContainText('没有')
  expect(requests.some(value => value.endsWith('/recheck-links'))).toBe(false)
  await outline.getByRole('button', {name:'Methods', exact:true}).click()
  await pdfAt(page, 2)
  expect(await viewer!.evaluate(el => el.isConnected)).toBe(true)
  await expect(citations).toContainText('Methods')
  const ref = citations.getByRole('listitem').filter({hasText:'Word problem solvers'})
  await expect(ref.getByRole('link', {name:'按题名检索'})).toHaveAttribute('href',
    'https://scholar.google.com/scholar?q=Word+problem+solvers')
  await expect(ref.getByRole('blockquote')).toBeVisible()
  const legacy = citations.getByRole('listitem').filter({hasText:'Methods for A & B?'})
  await expect(legacy.getByRole('link')).toHaveCount(1)
  await expect(legacy.getByRole('link', {name:'按题名检索'})).toHaveAttribute('href',
    'https://scholar.google.com/scholar?q=Methods+for+A+%26+B%3F')
  const alternate = citations.getByRole('listitem').filter({hasText:'Problem representations'})
  await expect(alternate.getByRole('link')).toHaveCount(1)
  await expect(alternate.getByRole('link', {name:'原文 PDF', exact:true})).toHaveAttribute('href', pdfUrl)
  const sources = citations.getByRole('listitem').filter({hasText:'Paths to math reasoning'}).getByRole('link')
  await expect(sources).toHaveCount(2)
  const destinations = await sources.evaluateAll(links => links.map(link => link.getAttribute('href')))
  expect(new Set(destinations).size).toBe(2)
  for (const href of destinations) expect([publisherUrl, repositoryUrl, doiUrl]).toContain(href)
  await expect(citations).not.toContainText(/核对|待确认/)
  reference = {...reference, link_kind:'doi', url:doiUrl}
  job = {...job, link_check:{status:'partial', checked_at:1, next_check_at:Date.now()/1000+3}}
  await expect(ref.getByRole('link', {name:'DOI 论文页'})).toHaveAttribute('href', doiUrl)
  await expect(ref.getByRole('link')).toHaveCount(1)
  // The next background pass resolves this entry between two job polls.
  resourceUrl = 'https://www.image-net.org/'
  job = {...job, link_check:{status:'partial', checked_at:2}}
  await expect(legacy.getByRole('link', {name:'原文网址'})).toHaveAttribute('href', resourceUrl)
  await expect(legacy.getByRole('link')).toHaveCount(1)
  expect(requests).not.toContain('GET /api/jobs/' + id + '/reader')
  const readingTabs = page.locator('.knowledge-inspector').getByRole('tab')
  await expect(readingTabs).toHaveText(['引用', '笔记', 'AI 对话'])
  const citationTab = readingTabs.filter({hasText:'引用'})
  const notesTab = readingTabs.filter({hasText:'笔记'})
  const chatTab = readingTabs.filter({hasText:'AI 对话'})
  await expect(citationTab).toHaveAttribute('aria-selected', 'true')
  await citationTab.press('ArrowRight')
  await expect(notesTab).toBeFocused()
  await expect(page.getByRole('tabpanel', {name:'笔记'}).getByRole('textbox', {name:'编辑阅读笔记'})).toBeVisible()
  await notesTab.press('ArrowRight')
  await expect(chatTab).toBeFocused()
  await expect(page.getByRole('tabpanel', {name:'AI 对话'})).toBeVisible()
  await chatTab.press('Home')
  await expect(citations).toBeVisible()
  await pdfAt(page, 2)
  await page.getByRole('link', {name: '返回主题图谱'}).click()
  await expect(arrow).toBeInViewport()
  await arrow.click()
  await expect(page).toHaveTitle(job.title + ' · Chat2Flow')
  await expect(page.locator('#landing')).toBeHidden()
  expect(requests.filter(value => value === 'POST /api/papers/read')).toHaveLength(2)
  expect(requests.filter(value => value.endsWith('/retry'))).toHaveLength(1)
  expect(requests.some(value => value.endsWith('/summary'))).toBe(false)
  expect(requests.some(value => value.endsWith('/recheck-links'))).toBe(false)
  expect(requests).not.toContain('GET /api/jobs')
})

test.describe('手机精读入口', () => {
  test.use({ viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true })

  test('阅读辅助将引用、笔记和 AI 对话放在同一行', async ({page}) => {
    const job = await mockParsedSurvey(page, 'ce61d8679de1448ebbe802e2da593c81', '示例综述')
    await page.goto('/reader.html?job=' + job.id)
    await page.getByRole('button', {name:'阅读辅助', exact:true}).tap()
    const tabs = page.getByRole('tablist', {name:'阅读辅助'})
    await expect(tabs.getByRole('tab')).toHaveText(['引用', '笔记', 'AI 对话'])
    const citations = tabs.getByRole('tab', {name:'引用'})
    const notes = tabs.getByRole('tab', {name:'笔记'})
    const chat = tabs.getByRole('tab', {name:'AI 对话'})
    const [left, middle, right] = await Promise.all([citations.boundingBox(), notes.boundingBox(), chat.boundingBox()])
    expect(left!.y).toBe(middle!.y)
    expect(middle!.y).toBe(right!.y)
    expect(left!.x + left!.width).toBeLessThanOrEqual(middle!.x)
    expect(middle!.x + middle!.width).toBeLessThanOrEqual(right!.x)
    expect(Math.min(left!.height, middle!.height, right!.height)).toBeGreaterThanOrEqual(44)
    await notes.tap()
    await expect(page.getByRole('tabpanel', {name:'笔记'}).getByRole('textbox', {name:'编辑阅读笔记'})).toBeVisible()
    await chat.tap()
    await expect(page.getByRole('tabpanel', {name:'AI 对话'})).toBeVisible()
    await citations.tap()
    await expect(page.getByRole('tabpanel', {name:'引用'})).toBeVisible()
  })

  test('点击右侧箭头遇到错误时显示原因，可返回同一主题和论文', async ({page}) => {
    await page.route('**/api/papers/read', route => route.fulfill({status: 404, json: {error: '目录中没有这篇论文'}}))
    await page.goto('/?topic=rag&paper=2312.10997')
    const arrow = page.locator('.detail-paper.located .detail-read')
    await expect(arrow).toBeInViewport()
    const target = await arrow.boundingBox()
    expect(target?.width).toBeGreaterThanOrEqual(44)
    expect(target?.height).toBeGreaterThanOrEqual(44)
    await arrow.tap()
    await expect(page.locator('.landing-message')).toHaveText('目录中没有这篇论文')
    await expect(page.locator('.knowledge-pdf')).toHaveCount(0)
    await expect(page.getByRole('button', {name: '重新连接'})).toBeVisible()
    await page.getByRole('link', {name: '返回主题图谱'}).tap()
    await expect(page.getByRole('heading', {name: '检索增强生成', exact: true})).toBeVisible()
    await expect(arrow).toBeInViewport()
  })
})

test('状态暂时离线后重新连接保留已打开的 PDF 与聊天草稿',async ({page})=>{
  const id='ddddddddddddddddddddddddddddecaf'
  const job=await mockParsedSurvey(page,id,'恢复阅读')
  let reads=0
  await page.route('**/api/jobs/'+id,route=>{
    reads++
    if (reads===2) return route.fulfill({status:503,json:{error:'解析进度暂时离线'}})
    return route.fulfill({json:{...job,link_check:{status:reads===1?'running':'ready'}}})
  })
  await page.route('**/api/jobs/'+id+'/chats',route=>route.fulfill({json:{chats:[]}}))
  await page.goto('/reader/'+id)
  await pdfAt(page,1)
  const original=await page.locator('.knowledge-pdf embedpdf-viewer').elementHandle()
  await page.getByRole('tab',{name:'AI 对话'}).click()
  const draft=page.getByRole('textbox',{name:'消息',exact:true})
  await draft.fill('保留这段尚未发送的问题')
  await page.getByRole('button',{name:'重新连接'}).click()
  await expect(page.locator('#notice')).toHaveCount(0)
  await expect(draft).toHaveValue('保留这段尚未发送的问题')
  await expect.poll(()=>reads).toBe(3)
  expect(await original!.evaluate(el=>el===document.querySelector('.knowledge-pdf embedpdf-viewer'))).toBe(true)
})
