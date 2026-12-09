import {dragGraphNode} from './graphDrag'
import { expect, test, type Locator, type Page } from './authenticated'
import {mockParsedSurvey} from './pdf'

const subject = 'comprehensive-surveys'
const paperId = 'doi:10.1109/access.2025.3573955'

async function openSampleForPaper(page: Page, paper: {id:string; title:string}) {
  const job = await mockParsedSurvey(page, 'dddddddddddddddddddddddddddddddd', paper.title)
  await page.route('**/api/papers/read', route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({paper_id:paper.id})
    return route.fulfill({json:job})
  })
}

test('旧目录地址保留入口，合并后可以用标签筛选原分支论文', async ({page, request}) => {
  await page.goto('/?topicId=trustworthiness&focus=mechanistic-interpretability')
  await expect(page).toHaveURL('/?topicId=trustworthiness&focus=interpretability')
  await expect(page.getByRole('complementary', {name:'主题说明与综述预览'})).toContainText('可解释性与机制分析')

  await page.goto('/?topicId=mechanistic-interpretability')
  await expect(page).toHaveURL('/?topicId=interpretability')
  await expect(page.getByRole('heading', {name:'可解释性与机制分析'})).toBeVisible()
  const filters = page.getByRole('navigation', {name:'综述标签筛选'})
  await filters.getByRole('link', {name:'机制可解释性'}).click()
  await expect(page).toHaveURL('/?topicId=interpretability&label=mechanistic-interpretability')
  const mechanismPage = await (await request.get('/api/surveys?topicId=interpretability&label=mechanistic-interpretability&size=15')).json()
  expect(mechanismPage.total).toBeGreaterThanOrEqual(3)
  expect(mechanismPage.items.every((paper: {labels:string[]}) => paper.labels.includes('mechanistic-interpretability'))).toBe(true)
  await expect(page.locator('.ex-paper-row')).toHaveCount(mechanismPage.items.length)
  const paper = mechanismPage.items.find((paper: {id:string}) => paper.id === '2407.02646')
  await expect(page.getByRole('heading', {name:paper.title})).toBeVisible()

  await openSampleForPaper(page, paper)
  await page.goto('/reader.html?surveyId=2407.02646&topicId=mechanistic-interpretability')
  await expect(page).toHaveURL(/topicId=interpretability/)
  await expect(page.getByRole('navigation', {name:'面包屑'})).toContainText('可解释性与机制分析')

  await page.setViewportSize({width:390, height:844})
  await page.goto('/?topicId=omni-modal')
  await expect(page).toHaveURL('/?topicId=multimodal-modeling-fusion')
  await filters.getByRole('link', {name:'全模态'}).click()
  await expect(page).toHaveURL('/?topicId=multimodal-modeling-fusion&label=omni-modal')
  await expect(page.locator('[id="paper-2412.11694"]')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('2026 年综述按来源证据显示 arXiv 与已核验的出版方', async ({page}) => {
  await page.goto('/?q=2604.10098')
  const preprint = page.locator('[id="paper-2604.10098"]')
  await expect(preprint.getByRole('link', {name:'arXiv'})).toHaveAttribute('href', 'https://arxiv.org/abs/2604.10098')
  await expect(preprint.getByText('预印本')).toBeVisible()
  await expect(preprint.getByRole('link', {name:'出版方已核验'})).toHaveCount(0)

  await page.goto('/?q=2604.17312')
  const published = page.locator('[id="paper-2604.17312"]')
  await expect(published.getByRole('link', {name:'arXiv'})).toHaveAttribute('href', 'https://arxiv.org/abs/2604.17312')
  await expect(published.getByRole('link', {name:'出版方已核验'})).toHaveAttribute('href', 'https://aclanthology.org/2026.acl-long.1045/')
})

test('第二批会议综述使用原始出版记录和精读入口', async ({page}) => {
  await page.goto('/?q=2026.findings-emnlp.1194')
  const paper = page.locator('.ex-paper-row').filter({hasText:'Preserving Memory Function in Hybrid Language Models'})
  await expect(paper.getByRole('link', {name:'arXiv'})).toHaveCount(0)
  const source = paper.getByRole('link', {name:'出版方已核验'})
  await expect(source).toHaveAttribute('href', 'https://aclanthology.org/2026.findings-emnlp.1194/')
  await expect(source).toHaveAttribute('title', /2026-10.*最早公开时间未确认/)
  await expect(paper.getByRole('link', {name:'阅读 Preserving Memory Function', exact:false})).toHaveAttribute('href', /surveyId=doi%3A10.18653%2F2026.findings-emnlp.1194/)
})

test('第二批仅有题录的论文链接到原文来源', async ({page}) => {
  await page.goto('/?q=openreview%3AOIrJI53MvN')
  const title = 'A Survey of Hybrid Inference Systems for Large Language Models'
  const paper = page.locator('.ex-paper-row').filter({hasText:title})
  await expect(paper.getByRole('heading', {name:title}).getByRole('link'))
    .toHaveAttribute('href', 'https://openreview.net/forum?id=OIrJI53MvN')
  await expect(paper.getByRole('button', {name:'引用图谱'})).toHaveCount(0)
})

async function bubbleCenter(link: Locator) {
  return link.locator('circle').first().evaluate(circle => {
    const box = circle.getBoundingClientRect()
    return {x:box.left + box.width / 2, y:box.top + box.height / 2}
  })
}

async function screenGeometry(item: Locator) {
  return item.evaluate(async el => {
    // Allow ResizeObserver and the diagram's next paint to apply the new pane width.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const box = el.getBoundingClientRect()
    return [box.x + box.width / 2, box.y + box.height / 2, box.width, box.height]
  })
}

async function expectSameScreenGeometry(item: Locator, initial: number[]) {
  const current = await screenGeometry(item)
  for (const [i, axis] of ['centerX', 'centerY', 'width', 'height'].entries()) {
    expect(Math.abs(current[i] - initial[i]), axis).toBeLessThanOrEqual(1)
  }
}

async function desktopPaneTop(page: Page) {
  const regions = page.locator('.ex-layout #ex-directory, .ex-main-pane, #ex-side-pane')
  await expect(regions).toHaveCount(3)
  const [left, center, right] = await regions.evaluateAll(elements => elements.map(element => {
    const box = element.getBoundingClientRect()
    return {top: Math.round(box.top), left: box.left, right: box.right}
  }))
  expect([center.top, right.top]).toEqual([left.top, left.top])
  expect(center.left - left.right).toBeCloseTo(6, 0)
  expect(right.left - center.right).toBeCloseTo(6, 0)
  return left.top
}

test('从真实地图进入专题时间轴，按年份浏览并在阅读后返回原论文', async ({page,request}, info) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const catalog = await (await request.get('/api/taxonomy')).json()
  const paper = await (await request.get('/api/surveys/detail', {params:{id:paperId}})).json()
  const domain = catalog.topics.find((t:{id:string}) => t.id === 'general-surveys')
  const leaf = domain.children.find((t:{id:string}) => t.id === subject)
  await page.goto('/')
  await expect(page).toHaveTitle('全局知识地图 · Chat2Flow')
  const card = page.getByRole('main', {name:'全局知识地图'})
  const map = card.getByRole('region', {name:'全局气泡地图'})
  await expect(map.locator('svg a')).toHaveCount(catalog.topics.filter((t:{paperCount:number}) => t.paperCount > 0).length)
  const side = page.getByRole('complementary', {name:'认识大语言模型'})
  await expect(page.getByRole('navigation', {name:'面包屑'})).toHaveCount(0)
  await expect(card.getByText('按研究领域探索大语言模型综述。', {exact:false})).toHaveCount(0)
  await expect(side).toContainText('词元')
  await expect(side).toContainText('预训练')
  await expect(side.getByRole('link', {name:domain.nameZh})).toHaveCount(0)
  const surface = await side.evaluate(el => {
    const style = getComputedStyle(el)
    return {background:style.backgroundColor, radius:style.borderTopLeftRadius}
  })
  await expect(card).toHaveCSS('background-color', surface.background)
  await expect(card).toHaveCSS('border-top-left-radius', surface.radius)
  await expect(card).toHaveCSS('border-top-style', 'solid')
  await expect(map).toHaveCSS('border-top-left-radius', '0px')
  const homeTop = await desktopPaneTop(page)
  const back = page.getByRole('link', {name:'返回上一级'})
  await expect(back).toHaveCount(0)
  await page.screenshot({path:info.outputPath('global-map.png')})
  const entry = await bubbleCenter(map.getByRole('link', {name:domain.nameZh + '，' + domain.paperCount + ' 篇综述', exact:true}))
  await page.mouse.click(entry.x, entry.y)
  await expect(page.getByRole('heading', {name:domain.nameZh, exact:true}).first()).toBeVisible()
  const graph = page.getByRole('main', {name:domain.nameZh, exact:true}).locator('.ex-local-graph')
  await expect(graph.locator('.react-flow__edge')).toHaveCount(domain.children.length)
  const detailTop = await desktopPaneTop(page)
  expect(detailTop).toBeGreaterThan(homeTop)
  await expect(back).toHaveAttribute('href', '/')
  await page.screenshot({path:info.outputPath('local-tree.png')})
  await graph.getByRole('button', {name:new RegExp(leaf.nameZh)}).click()
  const preview = page.getByRole('complementary', {name:'主题说明与综述预览'})
  await expect(preview.getByRole('heading', {name:leaf.nameZh, exact:true})).toBeVisible()
  await preview.getByRole('link', {name:'进入专题工作台'}).click()
  await expect(page).toHaveURL(new RegExp('topicId=' + subject))
  await expect(page.getByRole('heading',{name:'发表时间轴'})).toBeVisible()
  expect(await desktopPaneTop(page)).toBe(detailTop)
  await expect(back).toHaveAttribute('href', '/?topicId=' + domain.id + '&focus=' + leaf.id)
  const timeline = page.locator('.ex-topic-papers .ex-main-pane')
  await expect(timeline.getByText(/专题文献工作台|\d+ 篇结果/)).toHaveCount(0)
  const yearGroup = timeline.locator('.ex-year-block').filter({has:page.getByText(String(paper.year), {exact:true})})
  await expect(yearGroup.locator('.ex-year-label')).toHaveText(String(paper.year))
  await expect(yearGroup.getByText(String(paper.year), {exact:true})).toHaveCount(1)
  const paperRow = yearGroup.locator('article').filter({has:page.getByRole('heading', {name:paper.title, exact:true})})
  const paperTitle = paperRow.getByRole('heading', {name:paper.title}).getByRole('link')
  const publisher = paperRow.getByRole('link', {name:'出版来源'})
  await expect(paperRow.getByRole('link')).toHaveCount(2)
  await expect(paperRow.getByRole('button', {name:'引用图谱'})).toHaveCount(0)
  await expect(publisher).toHaveAttribute('href', paper.url)
  await expect(publisher).toHaveAttribute('target', '_blank')
  const titleBox = (await paperTitle.boundingBox())!
  const publisherBox = (await publisher.boundingBox())!
  expect(publisherBox.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width)
  await page.screenshot({path:info.outputPath('topic-workspace.png')})
  await openSampleForPaper(page, paper)
  await paperTitle.click()
  await expect(page).toHaveURL(/reader\.html\?.*surveyId=/)
  await expect(page.getByRole('button', {name:'原文阅读',exact:true})).toBeVisible()
  await expect(page.getByRole('navigation',{name:'面包屑'})).toContainText(paper.title)
  await page.getByRole('navigation',{name:'面包屑'}).getByRole('link',{name:leaf.nameZh, exact:true}).click()
  const returnUrl = '/?topicId=' + subject + '#paper-' + encodeURIComponent(paperId)
  await expect(page).toHaveURL(returnUrl)
  await expect(paperRow).toBeInViewport()
  await page.reload()
  await expect(paperRow).toBeInViewport()
  await page.goto('/?surveyId=' + encodeURIComponent(paper.id))
  await expect(page.getByRole('navigation',{name:'面包屑'})).toContainText(leaf.nameZh)
  await page.getByRole('navigation',{name:'面包屑'}).getByRole('link',{name:leaf.nameZh, exact:true}).click()
  await expect(page.getByRole('heading',{name:leaf.nameZh,exact:true})).toBeVisible()
  expect(errors).toEqual([])
})

test('专题简介按整个专题统计年度发表量，分页与窄屏均能查看', async ({page,request}) => {
  const overview = page.getByRole('complementary', {name:'专题简介'})
  const bars = overview.getByRole('figure', {name:'综述发表趋势'}).getByRole('listitem')
  for (const topic of ['data-management', 'transformer-attention']) {
    const response = await request.get('/api/topics/' + topic + '/surveys')
    expect(response.ok()).toBe(true)
    const surveys: {year:number | null}[] = await response.json()
    const byYear = new Map<number, number>()
    for (const {year} of surveys) {
      if (year) byYear.set(year, (byYear.get(year) ?? 0) + 1)
    }
    const expectedBars: string[] = []
    for (let year = Math.min(...byYear.keys()); year <= Math.max(...byYear.keys()); year++) {
      expectedBars.push(year + ' 年，' + (byYear.get(year) ?? 0) + ' 篇')
    }
    await page.goto('/?topicId=' + topic)
    await expect(overview.getByRole('heading', {name:'专题简介'})).toBeVisible()
    await expect(overview.getByRole('definition')).toHaveText([String(surveys.length), String(byYear.size)])
    await expect(overview.getByRole('link')).toHaveCount(0)
    await expect(overview.locator('form, input, select')).toHaveCount(0)
    await expect(overview.getByText('筛选与排序')).toHaveCount(0)
    const barLabels = () => bars.evaluateAll(elements => elements.map(el => el.getAttribute('aria-label')))
    await expect.poll(barLabels).toEqual(expectedBars)
    if (topic === 'data-management') {
      const firstPaper = await page.locator('.ex-paper-row h3').first().innerText()
      await page.getByRole('navigation', {name:'文献分页'}).getByRole('link', {name:'下一页'}).click()
      await expect(page.locator('.ex-paper-row h3').first()).not.toHaveText(firstPaper)
      await expect.poll(barLabels).toEqual(expectedBars)
      await overview.getByRole('button', {name:'收起右栏'}).click()
      await expect(bars.first()).toBeHidden()
      await overview.getByRole('button', {name:'展开右栏'}).click()
      await expect(bars.first()).toBeVisible()
    } else {
      await page.setViewportSize({width:390, height:844})
      await overview.scrollIntoViewIfNeeded()
      await expect(bars.last()).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    }
  }
})

test('后退打断气泡过渡后仍可进入其他主题', async ({page}) => {
  await page.goto('/')
  const map = page.getByRole('region', {name:'全局气泡地图'})
  const first = map.locator('a[data-topic="general-surveys"]')
  await first.focus()
  await page.evaluate(() => { location.hash = 'topics' })
  // Trigger Back on the first animation frame, before the topic transition finishes.
  await first.evaluate(link => link.addEventListener('click', () => requestAnimationFrame(() => history.back()), {once:true}))
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/')
  await expect(map.getByRole('group', {name:'大语言模型综述气泡图'})).not.toHaveClass(/is-focusing/)
  await map.locator('a[data-topic="foundations"]').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('main', {name:'基础与架构', exact:true})).toBeVisible()
})

test('拖动气泡只移动节点，释放后回弹，再短按可进入领域', async ({page}) => {
  await page.goto('/')
  const map = page.getByRole('region', {name:'全局气泡地图'})
  const topicId = 'reasoning'
  const bubble = map.locator('a[data-topic="' + topicId + '"]')
  await expect(bubble).toBeInViewport()
  const start = await bubbleCenter(bubble)
  const bounds = await map.boundingBox()
  if (!bounds) throw new Error('未能读取地图范围')
  const dx = start.x < bounds.x + bounds.width / 2 ? 80 : -80
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + dx, start.y, {steps:12})
  const displacement = async () => {
    const point = await bubbleCenter(bubble)
    return Math.hypot(point.x - start.x, point.y - start.y)
  }
  await expect.poll(displacement).toBeGreaterThan(50)
  await page.mouse.up()
  await page.mouse.move(5,5)
  await expect.poll(displacement).toBeLessThan(15)
  await expect(page).toHaveURL('/')
  const end = await bubbleCenter(bubble)
  await page.mouse.click(end.x, end.y)
  await expect(page).toHaveURL('/?topicId=' + topicId)
  await expect(page.getByRole('heading', {name:'大模型推理', level:1})).toBeVisible()
})

test('鼠标接近气泡边缘时气泡让位，移开后回弹', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto('/')
  const bubble = page.locator('.ex-map a[data-topic="reasoning"]')
  const circle = bubble.locator('circle').first()
  await expect(circle).toBeInViewport()
  const rim = await circle.evaluate(el => {
    const box = el.getBoundingClientRect()
    return {right:box.right, x:box.x + box.width / 2, y:box.y + box.height / 2}
  })
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.mouse.move(rim.right + 48, rim.y)
  await page.mouse.move(rim.right + 8, rim.y, {steps:8})
  await expect.poll(async () => rim.x - (await bubbleCenter(bubble)).x, {timeout:2500}).toBeGreaterThan(6)
  await expect(bubble).not.toHaveClass(/is-active/)
  await expect(page).toHaveURL('/')
  await page.mouse.move(0, 0)
  await expect.poll(async () => Math.abs(rim.x - (await bubbleCenter(bubble)).x), {timeout:2500}).toBeLessThan(4)
})

test('真实馆藏数决定气泡面积，悬停放大时相邻气泡让位', async ({page,request}) => {
  const catalog = await (await request.get('/api/taxonomy')).json()
  const topics: {id: string; paperCount: number}[] = catalog.topics.filter((t: {paperCount: number}) => t.paperCount > 0)
  const largest = topics.reduce((a, b) => a.paperCount > b.paperCount ? a : b)
  await page.goto('/')
  const links = page.locator('.ex-map a[data-topic]')
  await expect(links).toHaveCount(topics.length)
  const geometry = () => links.evaluateAll(anchors => anchors.map(anchor => {
    const box = anchor.querySelector('circle')!.getBoundingClientRect()
    const r = box.width / 2
    return {id: anchor.getAttribute('data-topic'), r, x: box.x + r, y: box.y + r}
  }))
  const before = await geometry()
  const sizes = topics.map(topic => before.find(n => n.id === topic.id)!.r ** 2 / topic.paperCount)
  expect(Math.max(...sizes) / Math.min(...sizes)).toBeCloseTo(1, 3)
  const target = before.find(n => n.id === largest.id)!
  await page.mouse.move(target.x, target.y)
  await expect.poll(async () => (await geometry()).find(n => n.id === largest.id)!.r / target.r).toBeGreaterThan(1.08)
  const after = await geometry()
  const gaps = after.flatMap((a, i) => after.slice(i + 1).map(b => Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r))
  expect(Math.min(...gaps)).toBeGreaterThan(-.5)
  const neighbors = after.filter(n => n.id !== largest.id)
  expect(neighbors.some(n => {
    const old = before.find(b => b.id === n.id)!
    return Math.hypot(n.x - old.x, n.y - old.y) > 1
  })).toBe(true)
})

test('减少动态效果时气泡保持静止，焦点联动真实馆藏并支持键盘进入', async ({page,request}) => {
  await page.emulateMedia({reducedMotion:'reduce'})
  const catalog = await (await request.get('/api/taxonomy')).json()
  const topics: {id:string; nameZh:string; paperCount:number}[] = catalog.topics.filter((t:{paperCount:number}) => t.paperCount > 0)
  await page.goto('/')
  const map = page.getByRole('region', {name:'全局气泡地图'})
  await expect(map.locator('a[data-topic]')).toHaveCount(topics.length)
  for (const topic of topics) {
    const bubble = map.getByRole('link', {name:topic.nameZh + '，' + topic.paperCount + ' 篇综述', exact:true})
    await expect(bubble).toHaveAttribute('href', '/?topicId=' + topic.id)
  }
  const topic = topics.find(t => t.id === 'foundations')!
  const bubble = map.locator('a[data-topic="' + topic.id + '"]')
  const circle = bubble.locator('circle').first()
  const start = await circle.evaluate(el => {
    const {x, y, height} = el.getBoundingClientRect()
    return {x, y, height}
  })
  await page.mouse.move(start.x - 8, start.y + start.height / 2)
  const drift = await circle.evaluate(async (el, start) => {
    let maximum = 0
    for (let frame = 0; frame < 24; frame++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const current = el.getBoundingClientRect()
      maximum = Math.max(maximum, Math.hypot(current.x - start.x, current.y - start.y))
    }
    return maximum
  }, start)
  expect(drift).toBeLessThan(0.5)
  const directory = page.getByRole('complementary', {name:'全局目录'})
  await directory.getByRole('link', {name:'综合综述', exact:true}).hover()
  await expect(map.locator('a[data-topic="general-surveys"]')).toHaveClass(/is-active/)
  await page.mouse.move(5,5)
  await bubble.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(bubble).toBeFocused()
  await expect(map.locator('.ex-map-foot')).toContainText(topic.nameZh)
  const directoryLink = directory.getByRole('link', {name:topic.nameZh, exact:true})
  await expect(directoryLink).toHaveClass(/is-highlighted/)
  await page.keyboard.press('Enter')
  expect(new URL(page.url()).searchParams.get('topicId')).toBe(topic.id)
  await expect(page.getByRole('heading', {name:topic.nameZh, level:1})).toBeVisible()
})

test('领域图拖动更新连线，展开完整文献并在阅读后返回原分支', async ({page,request}, info) => {
  const domainId = 'general-surveys'
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.setViewportSize({width:1440, height:900})
  await page.goto('/?topicId=' + domainId)
  const card = page.getByRole('main', {name:'综合综述', exact:true})
  const graph = card.locator('.ex-local-graph')
  await expect(graph).toBeVisible()
  await expect(card.getByText(/\d+ 个子主题.*篇综述/)).toHaveCount(0)
  await expect(card.getByRole('heading', {name:'局部分类树'})).toHaveCount(0)
  await expect(card.getByText('点击子主题展开综述')).toHaveCount(0)
  const node = graph.locator('.react-flow__node[data-id="' + subject + '"]')
  const branch = node.getByRole('button')
  const edge = graph.locator('.react-flow__edge[data-id="' + domainId + '--' + subject + '"] .react-flow__edge-path')
  await expect(edge).toHaveAttribute('d', /\S/)
  await expect(branch).toBeInViewport()
  const path = await edge.getAttribute('d')
  const position = () => node.evaluate(el => (el as HTMLElement).style.transform)
  const initial = await position()
  const box = await branch.boundingBox()
  if (!box) throw new Error('未能读取领域图节点位置')
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 38, y + 26, {steps:8})
  await expect.poll(() => edge.getAttribute('d')).not.toBe(path)
  await page.mouse.up()
  expect(await position()).not.toBe(initial)
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await graph.getByRole('button', {name:'重置节点位置'}).click()
  await expect.poll(position).toBe(initial)

  const directory = page.getByRole('complementary', {name:'全局目录'})
  const crumbs = page.getByRole('navigation', {name:'面包屑'})
  const papers = graph.locator('a[data-paper]')
  const historyLength = await page.evaluate(() => history.length)
  const endpoint = '/api/topics/' + subject + '/surveys'
  await page.route(url => url.pathname === endpoint, route => route.fulfill({status:503, json:{error:'测试服务中断'}}), {times:1})
  await branch.click()
  await graph.getByRole('alert').getByRole('button', {name:'重试'}).click()

  const result = await request.get(endpoint)
  expect(result.ok()).toBe(true)
  const items: {id:string; title:string}[] = await result.json()
  const catalog = await (await request.get('/api/surveys', {params:{topicId:subject, size:1}})).json()
  expect(catalog.total).toBeGreaterThan(5)
  expect(items).toHaveLength(catalog.total)
  await expect(papers).toHaveCount(items.length)
  await expect(graph.getByRole('group', {name:'图谱文献分页'})).toHaveCount(0)
  await expect(graph.getByRole('button', {name:/[上下]一页文献/})).toHaveCount(0)
  const edges = graph.locator('.react-flow__edge[data-id^="' + subject + '--paper:"]')
  await expect(edges.locator('path.react-flow__edge-path')).toHaveCount(items.length)
  expect((await edges.evaluateAll(nodes => nodes.map(el => el.getAttribute('data-id')))).sort())
    .toEqual(items.map(paper => subject + '--paper:' + paper.id).sort())

  const focusUrl = '/?topicId=' + domainId + '&focus=' + subject
  await expect(page).toHaveURL(focusUrl)
  await expect(branch).toHaveAttribute('aria-expanded', 'true')
  await expect(crumbs.locator('[aria-current="page"]')).toHaveText('综合综述')
  await expect(directory.locator('a[aria-current="page"]')).toHaveText('综合综述')
  expect(await page.evaluate(() => history.length)).toBe(historyLength)
  const columns = graph.locator('[data-topic="' + domainId + '"], [data-topic="' + subject + '"], a[data-paper]')
  await expect.poll(() => columns.evaluateAll(nodes => {
    const canvas = nodes[0].closest('.ex-local-graph')!.getBoundingClientRect()
    return nodes.filter(node => {
      const {left, right} = node.getBoundingClientRect()
      return left < canvas.left - 1 || right > canvas.right + 1
    }).map(node => node.textContent)
  })).toEqual([])
  for (const paper of items) {
    const link = graph.getByRole('link', {name:'阅读 ' + paper.title, exact:true})
    await expect(link).toHaveAttribute('data-paper', paper.id)
    const url = new URL(await link.evaluate(el => (el as HTMLAnchorElement).href))
    expect([url.pathname, url.searchParams.get('surveyId'), url.searchParams.get('topicId'), url.searchParams.get('from')])
      .toEqual(['/reader.html', paper.id, subject, focusUrl])
  }

  await graph.getByRole('button', {name:'适应视图'}).click()
  const firstPaper = papers.first()
  const firstEdge = edges.locator('.react-flow__edge-path').first()
  const positionsBefore = await firstPaper.boundingBox()
  await dragGraphNode(branch,14,10,edge)
  const positionsAfter = await firstPaper.boundingBox()
  expect(positionsAfter!.x).toBeCloseTo(positionsBefore!.x,0)
  expect(positionsAfter!.y).toBeCloseTo(positionsBefore!.y,0)
  // Fit all leaves puts the first paper in React Flow's 40px edge-pan area.
  // Pan the canvas first so the next assertion measures a node drag in a fixed viewport.
  const panStart=await graph.evaluate(element=>{
    const rect=element.getBoundingClientRect()
    for (let y=rect.top+70; y<rect.bottom-150; y+=40) {
      for (let x=rect.left+60; x<rect.right-60; x+=40) {
        if (document.elementFromPoint(x,y)?.matches('.react-flow__pane')) return {x,y}
      }
    }
    throw new Error('领域图缺少可平移的画布空白')
  })
  const beforePan=await firstPaper.boundingBox()
  await page.mouse.move(panStart.x,panStart.y)
  await page.mouse.down()
  await page.mouse.move(panStart.x,panStart.y+80,{steps:8})
  await page.mouse.up()
  await expect.poll(async ()=>(await firstPaper.boundingBox())!.y-beforePan!.y).toBeCloseTo(80,0)
  await dragGraphNode(firstPaper,-15,11,firstEdge)
  await expect(page).toHaveURL(focusUrl)
  await page.screenshot({path:info.outputPath('domain-paper-branch.png')})
  await openSampleForPaper(page, items.find(item => item.id === paperId)!)
  await graph.locator('a[data-paper="' + paperId + '"]').click()
  await expect(page.getByRole('button', {name:'原文阅读',exact:true})).toBeVisible()
  await crumbs.getByRole('link', {name:'综合综述', exact:true}).click()
  await expect(page).toHaveURL(focusUrl)
  await expect(branch).toHaveAttribute('aria-expanded', 'true')
  await expect(papers).toHaveCount(items.length)
  await branch.click()
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await expect(papers).toHaveCount(0)
  await directory.getByRole('link', {name:'大模型综合综述', exact:true}).click()
  await expect(page).toHaveURL('/?topicId=' + subject)
  await expect(page.getByRole('heading', {name:'发表时间轴'})).toBeVisible()
  await page.goto(focusUrl + '&page=2')
  await expect(papers).toHaveCount(items.length)
  const sharedPaper = graph.locator('a[data-paper="' + paperId + '"]')
  expect(await sharedPaper.evaluate(el => new URL((el as HTMLAnchorElement).href).searchParams.get('from'))).toBe(focusUrl)
})

test('领域与子主题的右栏均列出全部综述，滚到底不移动画布或目录', async ({page,request}) => {
  const domainId = 'general-surveys'
  await page.goto('/?topicId=' + domainId)
  const header = page.locator('.ex-header')
  const brand = header.getByRole('link', {name:'Chat2Flow 首页'})
  await expect(brand).toHaveText('Chat2Flow')
  await expect(brand.locator('.ex-brand-mark, svg, img')).toHaveCount(0)
  await expect(header.getByRole('link', {name:/^(知识地图|原版主题树)$/})).toHaveCount(0)
  await expect(page.getByRole('navigation', {name:'面包屑'}).getByRole('link', {name:'知识地图'})).toBeVisible()

  const preview = page.getByRole('complementary', {name:'主题说明与综述预览'})
  const links = preview.getByRole('list').getByRole('link')
  const otherScrollPositions = () => page.evaluate(() => [
    window.scrollY, document.querySelector('.ex-main-pane')!.scrollTop, document.querySelector('.ex-directory nav')!.scrollTop,
  ])
  for (const id of [domainId, subject]) {
    if (id === subject) {
      await page.locator('.ex-local-graph button[data-topic="' + subject + '"]').click()
      const action = preview.getByRole('link', {name:'进入专题工作台'})
      await expect(action).toHaveAttribute('href', '/?topicId=' + subject)
      // The text itself must be on the right, even if the link occupies the full row.
      const onRight = await action.evaluate(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const label = range.getBoundingClientRect(), panel = el.closest('aside')!.getBoundingClientRect()
        return label.left + label.width / 2 > panel.left + panel.width / 2
      })
      expect(onRight).toBe(true)
    }
    const response = await request.get('/api/topics/' + id + '/surveys')
    expect(response.ok()).toBe(true)
    const catalog: {id:string}[] = await response.json()
    expect(catalog.length).toBeGreaterThan(4)
    await expect(links).toHaveCount(catalog.length)
    const readerLinks = await links.evaluateAll(anchors => anchors.map(el => {
      const params = new URL((el as HTMLAnchorElement).href).searchParams
      return {survey:params.get('surveyId'), from:params.get('from')}
    }))
    expect(readerLinks.map(link => link.survey).sort()).toEqual(catalog.map(paper => paper.id).sort())
    const from = '/?topicId=' + domainId + (id === subject ? '&focus=' + subject : '')
    expect([...new Set(readerLinks.map(link => link.from))]).toEqual([from])
    await expect(preview.getByText('返回领域', {exact:true})).toHaveCount(0)
    const before = await otherScrollPositions()
    await preview.hover()
    await page.mouse.wheel(0, 10000)
    await expect.poll(() => preview.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2)
    expect(await preview.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await expect(links.last()).toBeInViewport()
    expect(await otherScrollPositions()).toEqual(before)
  }
})

test('桌面侧栏独立收展，保留阅读位置、键盘焦点和已展开的目录', async ({page}, info) => {
  await page.setViewportSize({width:1536, height:620})
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto('/')
  const directory = page.getByRole('complementary', {name:'全局目录'})
  const guide = page.getByRole('complementary', {name:'认识大语言模型'})
  const closeLeft = page.getByRole('button', {name:'收起全局目录', exact:true})
  const openLeft = page.getByRole('button', {name:'展开全局目录', exact:true})
  const closeRight = page.getByRole('button', {name:'收起右栏', exact:true})
  const openRight = page.getByRole('button', {name:'展开右栏', exact:true})
  const center = page.getByRole('main', {name:'全局知识地图'})
  const width = () => center.evaluate(el => el.getBoundingClientRect().width)
  const verticalLayout = () => center.evaluate(el => {
    const header = document.querySelector('.ex-navigation-bar')!.getBoundingClientRect()
    const main = el.getBoundingClientRect()
    return [header.top, header.height, main.top, main.height, el.scrollTop, window.scrollY]
  })
  const branch = directory.getByRole('button', {name:/基础与架构/})
  await branch.click()
  await expect(branch).toHaveAttribute('aria-expanded', 'true')
  const tree = directory.getByRole('navigation')
  const scrollPane = (pane: Locator) => pane.evaluate(el => {
    el.scrollTop = 60
    return el.scrollTop
  })
  const treeScroll = await scrollPane(tree)
  const guideScroll = await scrollPane(guide)
  expect(treeScroll).toBeGreaterThan(0)
  expect(guideScroll).toBeGreaterThan(0)
  const initial = await verticalLayout()
  const full = await width()
  const bubble = center.locator('a[data-topic="reasoning"] circle').first()
  await expect(bubble).toBeInViewport()
  const bubbleGeometry = await screenGeometry(bubble)

  await closeLeft.press('Enter')
  await expect(openLeft).toBeFocused()
  await expect(openLeft.locator('svg')).toBeVisible()
  await expect(openLeft).toHaveAttribute('aria-expanded', 'false')
  await expect(branch).toBeHidden()
  await expect(page.getByRole('button', {name:'全局目录', exact:true})).toHaveCount(0)
  await expect(page.getByRole('separator', {name:'调整目录宽度'})).toBeHidden()
  await expect(page.getByRole('separator', {name:'调整右栏宽度'})).toBeVisible()
  await expect.poll(width).toBeGreaterThan(full + 100)
  const leftClosed = await width()
  expect(await verticalLayout()).toEqual(initial)
  await expectSameScreenGeometry(bubble, bubbleGeometry)
  expect(await guide.evaluate(el => el.scrollTop)).toBe(guideScroll)

  await closeRight.press('Space')
  await expect(openRight).toBeFocused()
  await expect(openRight.locator('svg')).toBeVisible()
  await expect(openRight).toHaveAttribute('aria-expanded', 'false')
  await expect(guide.getByRole('heading', {name:'认识大语言模型'})).toBeHidden()
  await expect(page.getByRole('separator')).toHaveCount(0)
  await expect.poll(width).toBeGreaterThan(leftClosed + 100)
  const [leftButton, main, rightButton] = await Promise.all([openLeft.boundingBox(), center.boundingBox(), openRight.boundingBox()])
  expect(leftButton!.x + leftButton!.width).toBeLessThanOrEqual(main!.x)
  expect(rightButton!.x).toBeGreaterThanOrEqual(main!.x + main!.width)
  expect(await verticalLayout()).toEqual(initial)
  await expectSameScreenGeometry(bubble, bubbleGeometry)
  await page.screenshot({path:info.outputPath('desktop-side-rails.png')})

  await openLeft.press('Space')
  await expect(closeLeft).toBeFocused()
  await expect(branch).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('separator', {name:'调整目录宽度'})).toBeVisible()
  await expect(page.getByRole('separator', {name:'调整右栏宽度'})).toBeHidden()
  expect(await tree.evaluate(el => el.scrollTop)).toBe(treeScroll)
  expect(await verticalLayout()).toEqual(initial)
  await expectSameScreenGeometry(bubble, bubbleGeometry)
  await openRight.press('Enter')
  await expect(closeRight).toBeFocused()
  await expect.poll(width).toBe(full)
  expect(await guide.evaluate(el => el.scrollTop)).toBe(guideScroll)
  expect(await verticalLayout()).toEqual(initial)
  await expectSameScreenGeometry(bubble, bubbleGeometry)
  await closeRight.click()
  const section = '怎样核对模型给出的结论？'
  await guide.getByRole('button', {name:section, exact:true}).press('Enter')
  await expect(guide.getByRole('heading', {name:section})).toBeFocused()
  await expect(guide.getByRole('heading', {name:section})).toBeInViewport()
})

test('已缩放的领域树在桌面侧栏收展时保留节点的屏幕位置和尺寸', async ({page}) => {
  await page.setViewportSize({width:1536, height:791})
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto('/?topicId=general-surveys')
  const graph = page.locator('.ex-local-graph')
  const node = graph.locator('.react-flow__node[data-id="' + subject + '"]')
  await expect(node).toBeInViewport()
  const initial = await screenGeometry(node)
  await graph.getByRole('button', {name:'放大', exact:true}).click()
  await expect.poll(async () => (await screenGeometry(node))[2]).toBeGreaterThan(initial[2] * 1.05)
  const zoomed = await screenGeometry(node)
  for (const name of ['收起全局目录', '收起右栏', '展开全局目录', '展开右栏']) {
    await page.getByRole('button', {name, exact:true}).press('Enter')
    await expectSameScreenGeometry(node, zoomed)
  }
})

test('桌面左右拖柄分别调节栏宽，中央随动且切换页面后保留', async ({page}) => {
  await page.setViewportSize({width:1440, height:900})
  await page.goto('/')
  const left = page.getByRole('separator', {name:'调整目录宽度'})
  const right = page.getByRole('separator', {name:'调整右栏宽度'})
  const widths = () => page.evaluate(() => ['.ex-directory', '.ex-main-pane', '.ex-side-pane'].map(selector => {
    const pane = document.querySelector(selector)
    return pane ? Math.round(pane.getBoundingClientRect().width) : 0
  }))
  async function drag(handle: Locator, delta: number) {
    await expect(handle).toHaveAttribute('aria-orientation', 'vertical')
    const box = await handle.boundingBox()
    if (!box) throw new Error('未能读取栏间拖柄的位置')
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + delta, y, {steps:8})
    await page.mouse.up()
  }
  await expect(left).toBeVisible()
  const initial = await widths()
  await drag(left, 54)
  const afterLeft = await widths()
  expect(afterLeft[0] - initial[0]).toBeGreaterThan(40)
  expect(initial[1] - afterLeft[1]).toBeGreaterThan(40)
  expect(afterLeft[2]).toBe(initial[2])
  await drag(right, -60)
  const resized = await widths()
  expect(resized[2] - afterLeft[2]).toBeGreaterThan(45)
  expect(afterLeft[1] - resized[1]).toBeGreaterThan(45)
  expect(resized[0]).toBe(afterLeft[0])

  const entry = await bubbleCenter(page.locator('.ex-map svg a[href*="general-surveys"]'))
  await page.mouse.click(entry.x, entry.y)
  await expect(page.getByRole('main', {name:'综合综述', exact:true})).toBeVisible()
  await expect.poll(widths).toEqual(resized)
  await page.getByRole('complementary', {name:'全局目录'}).getByRole('link', {name:'大模型综合综述', exact:true}).click()
  await expect(page.getByRole('heading', {name:'发表时间轴'})).toBeVisible()
  await expect.poll(widths).toEqual(resized)
  await page.getByRole('searchbox', {name:'全局搜索'}).fill('survey')
  await page.getByRole('button', {name:'搜索全馆'}).click()
  await expect(page.getByRole('heading', {name:'“survey”的搜索结果'})).toBeVisible()
  await expect.poll(widths).toEqual(resized)
  await page.reload()
  await expect.poll(widths).toEqual(resized)
  const results = page.locator('.ex-search-page .ex-main-pane')
  await expect(results.locator('.ex-paper-row').first()).toBeVisible()
  const readingPosition = await results.evaluate(el => {
    el.scrollTop = 72
    return el.scrollTop
  })
  expect(readingPosition).toBeGreaterThan(0)
  await page.getByRole('button', {name:'收起全局目录'}).click()
  await expect(left).toBeHidden()
  await expect(right).toBeVisible()
  const closed = await widths()
  expect(closed[1]).toBeGreaterThan(resized[1])
  expect(closed[2]).toBe(resized[2])
  expect(await results.evaluate(el => el.scrollTop)).toBe(readingPosition)
  await drag(right, 30)
  const adjusted = await widths()
  expect(closed[2] - adjusted[2]).toBeGreaterThan(20)
  expect(adjusted[1] - closed[1]).toBeGreaterThan(20)
  await page.getByRole('button', {name:'收起右栏'}).click()
  expect(await results.evaluate(el => el.scrollTop)).toBe(readingPosition)
  await page.reload()
  await expect(page.getByRole('button', {name:'展开全局目录'})).toBeVisible()
  await expect(page.getByRole('button', {name:'展开右栏'})).toBeVisible()
  const shortcuts = page.getByRole('navigation', {name:'主题快捷导航'})
  await shortcuts.getByRole('link', {name:'综合综述', exact:true}).press('Enter')
  await expect(page).toHaveURL('/?topicId=general-surveys')
  await page.locator('.ex-local-graph').getByRole('button', {name:/大模型综合综述/}).click()
  await page.getByRole('link', {name:'进入专题工作台', exact:true}).press('Enter')
  await expect(page).toHaveURL('/?topicId=' + subject)
  await page.getByRole('button', {name:'展开全局目录'}).click()
  await page.getByRole('button', {name:'展开右栏'}).click()
  await expect.poll(async () => {
    const [leftWidth, , rightWidth] = await widths()
    return [leftWidth, rightWidth]
  }).toEqual([resized[0], adjusted[2]])
})

test('桌面目录切换主题，重复点击当前标题或独立点击箭头收展子项', async ({page}) => {
  await page.goto('/')
  const directory = page.getByRole('complementary', {name:'全局目录'})
  const parent = directory.getByRole('link', {name:'基础与架构', exact:true})
  const otherParent = directory.getByRole('link', {name:'综合综述', exact:true})
  const toggle = directory.getByRole('button', {name:/基础与架构/})
  const otherToggle = directory.getByRole('button', {name:/综合综述/})
  const manualToggle = directory.getByRole('button', {name:/提示与上下文/})
  const child = directory.getByRole('link', {name:'Transformer 与注意力机制', exact:true})
  const otherChild = directory.getByRole('link', {name:'大模型综合综述', exact:true})
  const current = directory.locator('[aria-current="page"]')

  await otherParent.click()
  await expect(otherToggle).toHaveAttribute('aria-expanded', 'true')
  await manualToggle.click()
  await expect(manualToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page).toHaveURL('/?topicId=general-surveys')
  await expect(current).toHaveText('综合综述')

  await parent.click()
  await expect(page).toHaveURL('/?topicId=foundations')
  await expect(current).toHaveText('基础与架构')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(otherToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(otherChild).toBeHidden()
  await expect(manualToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(child).toBeVisible()
  await expect(directory.getByText('领域概览', {exact:true})).toHaveCount(0)

  await parent.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(child).toBeHidden()
  await expect(page).toHaveURL('/?topicId=foundations')
  await expect(current).toHaveText('基础与架构')
  await parent.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(child).toBeVisible()
  await expect(page).toHaveURL('/?topicId=foundations')
  await expect(current).toHaveText('基础与架构')

  await otherToggle.click()
  await expect(otherToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(otherChild).toBeVisible()
  await expect(child).toBeVisible()
  await expect(page).toHaveURL('/?topicId=foundations')
  await expect(current).toHaveText('基础与架构')
  await otherToggle.click()
  await expect(otherToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(otherChild).toBeHidden()
  await expect(page).toHaveURL('/?topicId=foundations')
  await expect(current).toHaveText('基础与架构')

  await toggle.click()
  await expect(child).toBeHidden()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await parent.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(child).toBeVisible()
  await expect(page).toHaveURL('/?topicId=foundations')
  await child.click()
  await expect(page).toHaveURL('/?topicId=transformer-attention')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(current).toHaveText('Transformer 与注意力机制')
  await expect(page.getByRole('heading', {level:1, name:'Transformer 与注意力机制'})).toBeVisible()

  await otherParent.click()
  await parent.click()
  await otherParent.click()
  await expect(page).toHaveURL('/?topicId=general-surveys')
  await expect(current).toHaveText('综合综述')
  await expect(otherToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(manualToggle).toHaveAttribute('aria-expanded', 'true')
})

test('全馆搜索定位主题和跨分类论文，可翻页、回退并打开引用', async ({page,request}) => {
  const result = await (await request.get('/api/search', {params:{q:'survey'}})).json()
  await page.goto('/')
  await page.getByRole('searchbox',{name:'全局搜索'}).fill('survey')
  await page.getByRole('button',{name:'搜索全馆'}).click()
  await expect(page.getByRole('heading',{name:'“survey”的搜索结果'})).toBeVisible()
  await expect(page.locator('.ex-search-topics li')).toHaveCount(result.topics.length)
  await expect(page.locator('.ex-paper-row')).toHaveCount(result.papers.length)
  const original = await page.locator('.ex-paper-row h3').first().innerText()
  await page.getByRole('link',{name:'下一页'}).click()
  await expect(page.locator('.ex-paper-row h3').first()).not.toHaveText(original)
  await page.goBack()
  await expect(page.locator('.ex-paper-row h3').first()).toHaveText(original)
  await page.getByRole('button',{name:'引用图谱'}).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page).toHaveURL(/references=/)
  const referenceUrl = page.url()
  await page.getByRole('button',{name:'关闭引用图谱'}).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.ex-paper-row h3').first()).toHaveText(original)
  await page.getByRole('searchbox',{name:'全局搜索'}).fill('zzzzzzzz-no-such-example-3230')
  await page.getByRole('button',{name:'搜索全馆'}).click()
  await expect(page.getByText('没有匹配的综述。',{exact:false})).toBeVisible()
  const previousUrl = page.url()
  await page.goto(referenceUrl)
  await page.getByRole('dialog').getByRole('button', {name:'关闭引用图谱'}).click()
  await expect(page).toHaveURL('/?q=survey')
  await page.goBack()
  await expect(page).toHaveURL(previousUrl)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
test('馆藏请求失败可重试、未知路径可返回地图', async ({page}) => {
  await page.route('**/api/taxonomy', route => route.fulfill({status:503,json:{error:'暂时无法读取'}}), {times:1})
  await page.goto('/?topicId=not-in-catalog')
  await expect(page.getByRole('alert')).toContainText('503')
  await page.getByRole('button',{name:'重新读取'}).click()
  await expect(page.getByRole('heading',{name:'未找到该主题'})).toBeVisible()
  await page.getByRole('link',{name:'返回全局知识地图'}).click()
  await expect(page.getByRole('region',{name:'全局气泡地图'})).toBeVisible()
})
test('手机可用键盘从气泡进入主题并收展目录', async ({page},info) => {
  await page.setViewportSize({width:390,height:844})
  await page.goto('/')
  await expect(page.getByRole('region',{name:'全局气泡地图'})).toBeVisible()
  const toggle = page.getByRole('button',{name:'全局目录',exact:true})
  const directory = page.getByRole('complementary',{name:'全局目录'})
  await expect(page.getByRole('button', {name:/^(展开|收起)右栏$/})).toHaveCount(0)
  await expect(page.getByRole('complementary', {name:'认识大语言模型'}).getByRole('heading', {level:2})).toBeVisible()
  const togglePosition = () => toggle.evaluate(element => {
    const {x, y} = element.getBoundingClientRect()
    return [Math.round(x), Math.round(y)]
  })
  const homeToggle = await togglePosition()
  await expect(directory).toBeHidden()
  await toggle.click()
  await expect(directory).toBeVisible()
  await expect(directory.getByRole('button',{name:'收起全局目录'})).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(directory).toBeHidden()
  await expect(toggle).toBeFocused()
  await page.screenshot({path:info.outputPath('map-mobile.png')})
  await expect(page.getByRole('navigation', {name:'面包屑'})).toHaveCount(0)
  await page.getByRole('region',{name:'全局气泡地图'}).getByRole('link', {name:/^综合综述，/}).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.ex-local-graph')).toBeVisible()
  expect(await togglePosition()).toEqual(homeToggle)
  await toggle.click()
  await expect(directory).toBeVisible()
  const current = directory.locator('a[aria-current="page"]')
  await expect(current).toHaveAttribute('aria-expanded', 'true')
  await current.click()
  await expect(directory).toBeVisible()
  await expect(current).toHaveAttribute('aria-expanded', 'false')
  await current.click()
  await expect(current).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('button',{name:'收起全局目录'}).click()
  await expect(toggle).toBeVisible()
  await page.locator('.ex-context').getByRole('link', {name:/返回/}).click()
  await expect(page.getByRole('region',{name:'全局气泡地图'})).toBeVisible()
  expect(await togglePosition()).toEqual(homeToggle)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})
