import {expect, test} from './authenticated'

test('同一组页签随馆藏、领域和子主题切换，引用数对应可打开的综述', async ({page,request}, info) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  const tab = page.getByRole('tab', {name:'高频引用文献'})
  const panel = page.getByRole('tabpanel', {name:'高频引用文献'})
  await page.goto('/')
  await tab.click()
  for (const scope of ['', 'trustworthiness', 'safety-robustness']) {
    if (scope === 'trustworthiness') {
      await page.goto('/?topicId=' + scope)
    } else if (scope) {
      await page.locator('.ex-local-graph button[data-topic="safety-robustness"]').click()
    }
    await expect(tab).toHaveAttribute('aria-selected','true')
    const response = await request.get('/api/catalog/citations', {params:scope ? {topicId:scope} : {}})
    expect(response.ok()).toBe(true)
    const [work] = await response.json()
    const first = panel.getByRole('button').first()
    await expect(panel.locator('.ex-cited-title').first()).toContainText(work.title)
    await expect(first).toContainText(String(work.surveyCount) + ' 篇')
    await first.click()
    await expect(panel.locator('.ex-citing-surveys').getByRole('link')).toHaveCount(work.surveyCount)
    expect(await panel.locator('.ex-citing-surveys').getByRole('link').first().getAttribute('href')).toContain('surveyId=')
    await first.click()
  }
  await page.screenshot({path:info.outputPath('domain-citations.png')})
  await page.setViewportSize({width:390,height:844})
  await page.getByRole('link',{name:'进入专题工作台',exact:true}).filter({visible:true}).click()
  await expect(panel.getByRole('button').first()).toContainText('篇本主题综述引用')
  await tab.focus()
  await tab.press('ArrowLeft')
  await expect(page.getByRole('figure',{name:'综述发表趋势'})).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  expect(errors).toEqual([])
})

test('文献标题打开外部来源，篇数独立展开综述', async ({page,context}) => {
  await page.goto('/?topicId=foundations')
  await page.getByRole('tab', {name:'高频引用文献'}).click()
  const title = page.getByRole('link', {name:/^Attention is all you need$/i})
  const destination = 'https://arxiv.org/abs/1706.03762'
  await expect(title).toHaveAttribute('href', destination)
  await context.route(destination, route => route.fulfill({body:'arXiv'}))
  const popupEvent = page.waitForEvent('popup')
  await title.click()
  const popup = await popupEvent
  await expect(popup).toHaveURL(destination)
  await popup.close()
  const item = page.getByRole('listitem').filter({has:title})
  const count = item.getByRole('button')
  await expect(count).toHaveAttribute('aria-expanded','false')
  await count.click()
  await expect(item.locator('.ex-citing-surveys a').first()).toBeVisible()
})
