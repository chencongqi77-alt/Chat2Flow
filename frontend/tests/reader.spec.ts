import {dragGraphNode} from './graphDrag'
import { expect, test } from './authenticated'

test('Spring SQL and services, rendered section graph and PDF physical pages', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  const status = page.waitForResponse((res) => res.url().endsWith('/api/status') && res.ok())
  const pdf = page.waitForResponse((res) => res.url().endsWith('/api/sample.pdf') && res.ok())
  await page.goto('/fixtures/integration.html')
  await expect(page).toHaveTitle('文献阅读台 · Chat2Flow')
  await expect(page.getByRole('heading', { name: '章节图' })).toBeVisible()
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)
  const backend = await (await status).json()
  expect(backend.database.status).toBe('up')
  expect(backend.database.version).toBeTruthy()
  expect(backend.kesearch.status).toBe('up')
  if (process.env.REQUIRE_PAGEINDEX === '1') expect(backend.pageindex.status).toBe('up')
  for (const key of ['database', 'kesearch', 'pageindex']) {
    await expect(page.locator(`[data-service="${key}"]`)).toHaveAttribute('data-state', backend[key].status)
  }
  expect((await pdf).headers()['content-type']).toContain('application/pdf')
  const graphNodes = page.locator('.react-flow__node')
  await expect(graphNodes).toHaveCount(3)
  await expect(page.locator('.react-flow__edge')).toHaveCount(2)
  const current = page.getByLabel('当前物理页')
  await expect(current).toHaveText('物理页 1 / 3')
  await dragGraphNode(graphNodes.filter({hasText:'Methods'}),11,-8,
    page.locator('.react-flow__edge[data-id="overview-methods"] .react-flow__edge-path'))
  await expect(current).toHaveText('物理页 1 / 3')
  for (const target of [3, 2, 1]) {
    await graphNodes.filter({ hasText: ['Overview', 'Methods', 'Evidence'][target - 1] }).click()
    await expect(current).toHaveText(`物理页 ${target} / 3`)
  }
  // The PDF engine paints page tiles into object-URL images in its shadow DOM.
  await expect.poll(async () => page.locator('.reader img[src^="blob:"]').evaluateAll((items) =>
    items.some((img) => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 80),
  )).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('reader-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await expect.poll(() => page.locator('.flow').evaluate((panel) => {
    const box = panel.getBoundingClientRect()
    return [...panel.querySelectorAll('.react-flow__node')].every((node) => {
      const rect = node.getBoundingClientRect()
      return rect.top >= box.top && rect.bottom <= box.bottom && rect.left >= box.left && rect.right <= box.right
    })
  })).toBe(true)
  await graphNodes.filter({ hasText: 'Methods' }).click()
  await expect(current).toHaveText('物理页 2 / 3')
  await page.screenshot({ path: testInfo.outputPath('reader-mobile.png'), fullPage: true })
  expect(errors).toEqual([])
})
