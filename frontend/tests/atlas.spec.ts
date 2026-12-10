import { expect, test } from './authenticated'
import type { Page } from '@playwright/test'
import type { Taxonomy } from '../src/explore/data'

async function expectRootLabel(page:Page) {
  const root = page.locator('.survey-root')
  const chars = root.locator('.survey-root-label > span')
  const text = await chars.allTextContents()
  expect(text.length).toBeGreaterThan(1)
  await expect(root).toHaveAccessibleName(text.join(''))
  const contained = () => root.evaluate(button => {
    const bounds = button.getBoundingClientRect()
    let bottom = bounds.top
    for(const span of button.querySelectorAll('.survey-root-label > span')){
      const box = span.getBoundingClientRect()
      if(box.height <= 0 || box.top < bottom - 0.1 || box.bottom > bounds.bottom + 0.1) return false
      bottom = box.bottom
    }
    return true
  })
  expect(await contained()).toBe(true)
  await root.evaluate(el=>el.style.fontFamily='monospace')
  expect(await contained()).toBe(true)
  await root.evaluate(el=>el.style.removeProperty('font-family'))
}

test('拖动主题后，连线即时更新、位置跨刷新保留，也可恢复自动布局', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  // Compare saved coordinates with the settled layout on each load.
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto('/?view=tree')
  await expect(page.getByRole('link', { name: 'Chat2Flow 首页' })).toBeVisible()
  await expect(page.getByRole('search')).toBeVisible()
  await expect(page.locator('.atlas-toolbar, .atlas-product, .atlas-brand-icon')).toHaveCount(0)
  const graph = page.locator('.react-flow')
  await expect(graph.locator('.react-flow__edge[data-id^="root--"]')).toHaveCount(12)
  await expect(graph.locator('.react-flow__edge[data-id^="general-surveys--"]')).toHaveCount(3)
  const node = page.locator('.react-flow__node[data-id="general-surveys"]')
  const edge = page.locator('.react-flow__edge[data-id="root--general-surveys"] .react-flow__edge-path')
  const edgeGeometry = () => edge.evaluate(element => {
    const path = element as SVGPathElement
    const length = path.getTotalLength()
    return [length, ...[0, 0.25, 0.5, 0.75, 1].flatMap(fraction => {
      const point = path.getPointAtLength(length * fraction)
      return [point.x, point.y]
    })]
  })
  await expect(node).toBeVisible()
  await expect(edge).toHaveAttribute('d', /\S/)
  await expectRootLabel(page)
  await page.screenshot({ path: info.outputPath('atlas-desktop.png') })

  const initialPosition = await node.evaluate(el => (el as HTMLElement).style.transform)
  const initialPath = await edge.getAttribute('d')
  const bounds = await node.boundingBox()
  if (!bounds) throw new Error('未能读取节点位置')
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 62, y + 34, { steps: 12 })
  await expect.poll(() => edge.getAttribute('d')).not.toBe(initialPath)
  await page.mouse.up()

  const movedPosition = await node.evaluate(el => (el as HTMLElement).style.transform)
  expect(movedPosition).not.toBe(initialPosition)
  const movedPath = await edgeGeometry()
  await page.reload()
  await expect.poll(() => node.evaluate(el => (el as HTMLElement).style.transform)).toBe(movedPosition)
  // SVG handle measurements vary at subpixel precision across reloads.
  await expect.poll(async () => Math.max(...(await edgeGeometry()).map((n, i) => Math.abs(n - movedPath[i]))))
    .toBeLessThan(0.1)
  await page.getByRole('button', { name: '重置节点位置' }).click()
  await expect.poll(() => node.evaluate(el => (el as HTMLElement).style.transform)).toBe(initialPosition)
  expect(errors).toEqual([])
})

test('从 SurveyLibrary 主题树展开分支并按实际归属查看收录论文', async ({ page, request }) => {
  const catalog: Taxonomy = await (await request.get('/api/taxonomy')).json()
  const knowledge = catalog.topics.find(topic => topic.id === 'knowledge-rag')!
  await page.goto('/?view=tree')
  const topic = page.locator('.react-flow__node[data-id="knowledge-rag"]')
  await topic.click()
  await expect(page.locator('.react-flow__node[data-id="rag"]')).toBeVisible()
  const detail = page.locator('#details')
  await expect(detail).toBeVisible()
  const all = detail.getByRole('button', { name: '含下级 ' + knowledge.paperCount })
  const direct = detail.getByRole('button', { name: '直接 ' + knowledge.directCount })
  await expect(all).toHaveAttribute('aria-pressed', 'true')
  await expect(detail.locator('.detail-paper')).toHaveCount(knowledge.paperCount)
  await direct.click()
  await expect(direct).toHaveAttribute('aria-pressed', 'true')
  await expect(detail.locator('.detail-paper')).toHaveCount(0)
  await all.click()
  const paper = detail.locator('.detail-paper').filter({ has: page.locator('a[href="https://arxiv.org/abs/2312.10997"]') })
  await expect(paper.locator('.detail-source')).toHaveAttribute('target', '_blank')
  await expect(paper.getByRole('link', { name: /进入精读/ })).toHaveAttribute('href', '/reader.html?paper=2312.10997&topic=knowledge-rag')
  await expect(detail.getByText('馆藏 PDF')).toHaveCount(0)
  await detail.getByRole('button', { name: '关闭详情' }).click()
  await expect(detail).toBeHidden()
})

test('已有分享链接仍能定位目录中的论文', async ({ page }) => {
  await page.goto('/?topic=rag&paper=2312.10997')
  const paper = page.locator('#details [data-paper-id="2312.10997"].located')
  await expect(paper).toBeInViewport()
  await expect(paper.locator('.detail-paper-title')).toHaveAttribute('href', 'https://arxiv.org/abs/2312.10997')
  await page.reload()
  await expect(paper.locator('.detail-paper-title')).toBeFocused()
  await expect(page.locator('.react-flow__node[data-id="rag"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('#details')).toBeHidden()
  expect(new URL(page.url()).search).toBe('')
  await expect(page.getByRole('heading',{name:'原版主题树',exact:true})).toHaveCount(1)
  await page.getByRole('link',{name:'知识地图',exact:true}).click()
  await expect(page.getByRole('heading',{name:'全局知识地图',exact:true})).toBeVisible()
})

test('旧智能体分支分享链接按论文的实际归类恢复位置', async ({ page }) => {
  await page.goto('/?topic=agent-evaluation-trustworthiness&paper=2503.16416')
  await expect(page).toHaveURL('/?topic=agent-evaluation&paper=2503.16416')
  await expect(page.locator('#details [data-paper-id="2503.16416"].located')).toBeInViewport()
})

test.describe('手机主题图谱', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('单指拖动节点会重绘连线，在空白处滑动会平移画布', async ({ page, context }) => {
    await page.goto('/?view=tree')
    const node = page.locator('.react-flow__node[data-id="general-surveys"]')
    const edge = page.locator('.react-flow__edge[data-id="root--general-surveys"] .react-flow__edge-path')
    await expect(node).toBeInViewport()
    await expect(edge).toHaveAttribute('d', /\S/)
    await expectRootLabel(page)
    const session = await context.newCDPSession(page)
    async function swipe(x: number, y: number, dx: number, dy: number) {
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', fraction: number) =>
        session.send('Input.dispatchTouchEvent', {
          type, touchPoints: type === 'touchEnd' ? [] : [{ id: 1, x: x + fraction * dx, y: y + fraction * dy }],
        })
      await touch('touchStart', 0)
      for (let step = 1; step <= 6; step++) await touch('touchMove', step / 6)
      await touch('touchEnd', 1)
    }
    const initialPath = await edge.getAttribute('d')
    const bounds = await node.boundingBox()
    if (!bounds) throw new Error('触屏主题节点不可见')
    const position = () => node.evaluate(el => (el as HTMLElement).style.transform)
    const before = await position()
    await swipe(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, 40, 48)
    await expect.poll(position).not.toBe(before)
    await expect.poll(() => edge.getAttribute('d')).not.toBe(initialPath)
    await expect(page.locator('#details')).toBeHidden()

    const canvas = page.locator('.react-flow__pane')
    const blank = await canvas.evaluate(el => {
      const area = el.getBoundingClientRect()
      for (let y = area.bottom - 100; y > area.top + 100; y -= 24) {
        const x = area.right - 32
        if (document.elementFromPoint(x, y) === el) return { x, y }
      }
    })
    if (!blank) throw new Error('未找到用于平移的画布空白位置')
    const viewport = page.locator('.react-flow__viewport')
    const pan = () => viewport.evaluate(el => (el as HTMLElement).style.transform)
    const beforePan = await pan()
    const movedNode = await position()
    await swipe(blank.x, blank.y, -50, -45)
    await expect.poll(pan).not.toBe(beforePan)
    expect(await position()).toBe(movedNode)
  })

  test('触屏可选择图谱主题、关闭详情及进入个人中心', async ({ page }, info) => {
    await page.goto('/?view=tree')
    await page.getByRole('button', { name: '发展历史与演进' }).tap()
    const detail = page.locator('#details')
    await expect(detail.getByRole('heading', { name: '发展历史与演进' })).toBeVisible()
    await expect(detail.locator('.detail-paper').first()).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await page.screenshot({ path: info.outputPath('atlas-mobile.png') })
    await detail.getByRole('button', { name: '关闭详情' }).tap()
    await expect(detail).toBeHidden()
    await page.getByRole('link', { name: '个人中心' }).tap()
    await expect(page).toHaveURL(/account=1/)
    await expect(page.getByRole('heading', { name: '个人中心' })).toBeVisible()
  })
})
