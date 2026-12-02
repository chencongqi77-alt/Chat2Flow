import { expect, test, type Locator, type Page } from './authenticated'
import type { Viewer } from '@embedpdf/viewer-react'
import { pdfAt, ragSurveyJob as job, requireRagSurvey } from './pdf'

const survey = '/reader.html?job=' + job
const title = 'Retrieval-Augmented Generation for Large Language Models: A Survey'
const width = (pane: Locator) => pane.evaluate(node => Math.round(node.getBoundingClientRect().width))

test.beforeEach(requireRagSurvey)

test('PDF 阅读器在页边使用普通指针', async ({ page }) => {
  await page.goto(survey + '&page=4')
  await pdfAt(page, 4)
  const viewer = page.locator('.knowledge-pdf embedpdf-viewer')
  await expect(viewer.getByRole('button', { name: /^(平移|选择)$/ })).toHaveCount(0)

  const canvas = viewer.locator('div.h-full.w-full[style*="--epdf-canvas"]')
  const gutter = await canvas.evaluate(element => {
    const root = element.getRootNode() as ShadowRoot
    const { viewer } = root.host as HTMLElement & { viewer: Viewer }
    const stage = viewer.get('stage')
    stage.zoomTo(0.5)
    const rect = element.getBoundingClientRect()
    const point = { x: 12, y: rect.height / 2 }
    const x = rect.left + point.x, y = rect.top + point.y
    if (stage.getPageAt(point) || root.elementFromPoint(x, y) !== element) {
      throw new Error('未找到可悬停的 PDF 页边空白')
    }
    return { x, y }
  })
  await page.mouse.move(gutter.x, gutter.y)
  await expect(canvas).toHaveCSS('cursor', 'default')
})

test('旧正文书签在同篇 PDF 打开指定页，保留来源与返回入口', async ({ page }) => {
  await page.goto('/?source=archive&job=' + job + '&view=text&page=4#main')
  await expect(page).toHaveTitle(title + ' · Chat2Flow')
  await pdfAt(page, 4)
  const url = new URL(page.url())
  expect(url.pathname).toBe('/reader.html')
  expect(url.searchParams.get('job')).toBe(job)
  expect(url.searchParams.get('source')).toBe('archive')
  expect(url.hash).toBe('#main')
  await expect(page.locator('.knowledge-pdf embedpdf-viewer')).toHaveCount(1)
  await expect(page.getByRole('link', { name: '精读正文' })).toHaveCount(0)
  await page.goto(survey + '&view=text&section=section-006')
  await pdfAt(page, 5)
  await expect(page.getByRole('navigation', {name:'文章章节'}).getByRole('button', {name:'D. RAG vs Fine-tuning', exact:true})).toHaveAttribute('aria-current','location')
  await page.getByRole('navigation', {name:'面包屑'}).getByRole('link', {name:'知识地图'}).click()
  await expect(page.getByRole('heading', {name:'全局知识地图'})).toBeVisible()
})

async function drag(page: Page, handle: Locator, distance: number) {
  const rect = await handle.boundingBox()
  if (!rect) throw new Error('分隔线不可见')
  const x = rect.x + rect.width / 2
  const y = rect.y + rect.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + distance, y, { steps: 8 })
  await page.mouse.up()
}

test('任务记录共用 PDF 阅读器，调节两侧分隔线保留当前物理页和栏宽', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(survey)
  await expect(page).toHaveTitle(title + ' · Chat2Flow')
  const outline = page.getByRole('navigation', { name: '文章章节' })
  await expect(outline.getByRole('button')).toHaveCount(34)
  await outline.getByRole('button', { name:'D. RAG vs Fine-tuning', exact:true }).click()
  await pdfAt(page, 5)
  const viewer = await page.locator('.knowledge-pdf embedpdf-viewer').elementHandle()
  const leftPane = page.locator('.knowledge-outline')
  const rightPane = page.locator('.knowledge-inspector')
  await expect(rightPane.getByRole('heading', {name:'本节引用'})).toBeVisible()
  await expect(rightPane).toContainText('D. RAG vs Fine-tuning')
  await expect(rightPane).toContainText(/fine-tuning or retrieval/i)
  const center = page.locator('.knowledge-main')
  const left = page.getByRole('separator', { name: '调整文章目录宽度' })
  const right = page.getByRole('separator', { name: '调整阅读辅助宽度' })
  await expect(left).toBeVisible()
  await expect(right).toBeVisible()
  const panes = await Promise.all([leftPane, center, rightPane].map(pane => pane.evaluate(el => {
    const {left, right} = el.getBoundingClientRect()
    return {left, right}
  })))
  for (const gap of [panes[1].left - panes[0].right, panes[2].left - panes[1].right]) {
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThanOrEqual(8)
  }
  const widths = () => Promise.all([width(leftPane), width(center), width(rightPane)])
  const [l, c, r] = await widths()
  await drag(page, left, 74)
  const afterLeft = await widths()
  expect(afterLeft[0]).toBeCloseTo(l + 74, 0)
  expect(afterLeft[1]).toBeCloseTo(c - 74, 0)
  expect(afterLeft[2]).toBe(r)
  await pdfAt(page, 5)
  await drag(page, right, -48)
  const adjusted = await widths()
  expect(adjusted[0]).toBe(afterLeft[0])
  expect(adjusted[1]).toBeCloseTo(afterLeft[1] - 48, 0)
  expect(adjusted[2]).toBeCloseTo(r + 48, 0)
  await pdfAt(page, 5)
  await page.getByRole('button', {name:'收起文章目录'}).click()
  await expect(left).toBeHidden()
  await expect(right).toBeVisible()
  await page.getByRole('button', {name:'收起阅读辅助'}).click()
  await expect(right).toBeHidden()
  await pdfAt(page, 5)
  await page.getByRole('button', {name:'展开文章目录'}).click()
  await page.getByRole('button', {name:'展开阅读辅助'}).click()
  await expect.poll(widths).toEqual(adjusted)
  await pdfAt(page, 5)
  expect(await viewer!.evaluate(el => el.isConnected)).toBe(true)
  await page.screenshot({ path: info.outputPath('workbench-desktop.png') })
  await page.reload()
  await pdfAt(page, 5)
  await expect.poll(widths).toEqual(adjusted)
  await right.press('ArrowLeft')
  expect(await width(rightPane)).toBeGreaterThan(adjusted[2])
  await left.dblclick()
  await right.dblclick()
  await expect.poll(widths).toEqual([l, c, r])
  await pdfAt(page, 5)
  await expect(page.locator('.knowledge-page')).toHaveCount(0)
  await expect(page.getByRole('heading', {name:title, exact:true})).toHaveCount(0)
  await expect(page.getByRole('link', {name:/^(?:下载\s*)?(?:原始 PDF|Markdown)$/})).toHaveCount(0)
  await expect(page.locator('.knowledge').getByText('原始 PDF', {exact:true})).toHaveCount(0)
  await expect(page.getByRole('link', {name:'返回上一级', exact:true})).toHaveCount(0)
  await expect(page.getByRole('button', {name:'全局目录', exact:true})).toHaveCount(0)

  await page.getByRole('button', { name: '综述记录' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.locator('#library-list button').filter({ hasText: title }).click()
  await expect(page.locator('.knowledge-pdf embedpdf-viewer')).toHaveCount(1)
  await page.getByRole('button', { name: '上传 PDF' }).click()
  await expect(page.getByRole('button', { name: '上传并解析' })).toBeDisabled()
  await page.getByRole('button', { name: '取消' }).click()
  expect(errors).toEqual([])
})

test('手机打开任务后从文章目录定位 PDF，再切换阅读辅助', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(survey)
  await expect(page).toHaveTitle(title + ' · Chat2Flow')
  await expect(page.getByRole('separator')).toHaveCount(0)
  await page.getByRole('button', {name:'文章目录', exact:true}).click()
  await page.getByRole('navigation', { name:'文章章节' }).getByRole('button', { name:'A. Naive RAG', exact:true }).click()
  await pdfAt(page, 2)
  await expect(page.locator('.knowledge-pdf img[src^="blob:"]').first()).toBeVisible()
  await page.getByRole('button', {name:'阅读辅助',exact:true}).click()
  const citations = page.locator('.knowledge-inspector')
  await expect(citations).toContainText('A. Naive RAG')
  await expect(citations).toContainText(/query rewriting for retrieval-augmented/i)
  await expect(citations.getByRole('list', {name:'本节引用'}).getByRole('blockquote')).toBeVisible()
  await citations.getByRole('button', {name:'定位第 2 页原文'}).click()
  await pdfAt(page, 2)
  await expect(page.locator('.knowledge-pdf')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.screenshot({ path: info.outputPath('workbench-mobile.png') })
})
