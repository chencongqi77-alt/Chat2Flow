import {expect, test} from './authenticated'
import {pdfAt} from './pdf'

test('新账号从个人中心直接打开三篇示例的原文、架构解读和研究演进', async ({page}) => {
  const examples = [
    ['2604.15951','2604.15951v2.pdf'],
    ['2311.05232','2311.05232v2.pdf'],
    ['2601.17717','2601.17717v3.pdf'],
  ]
  for (const [paper, filename] of examples) {
    await page.goto('/?account=1')
    const links = page.getByRole('region',{name:'示例综述'}).getByRole('link')
    await expect(links).toHaveCount(3)
    const link = links.filter({hasText:filename})
    const href = new URL((await link.getAttribute('href'))!,page.url())
    expect(href.searchParams.get('surveyId')).toBe(paper)
    expect(href.searchParams.get('job')).toMatch(/^[0-9a-f]{32}$/)
    await link.click()
    await pdfAt(page,1)
    const tabs = page.getByRole('navigation',{name:'阅读视图'})
    await tabs.getByRole('button',{name:'综述导图'}).click()
    await expect(page.getByRole('button',{name:'导图概览'})).toBeVisible()
    const note = page.getByRole('article',{name:'架构解读'})
    await expect(note.locator('.architecture-note')).toHaveText(/\p{Script=Han}/u)
    const evidence = note.getByRole('region',{name:'原文依据'})
    await expect(evidence.getByRole('blockquote').first()).toHaveText(/\S/)
    await expect(evidence.getByRole('button',{name:/定位第 \d+ 页原文/}).first()).toBeVisible()
    await tabs.getByRole('button',{name:'研究演进'}).click()
    const timeline = page.getByRole('region',{name:'研究演进时间轴'})
    await timeline.getByRole('button',{name:/^展开分支/}).first().click()
    const years = timeline.getByRole('region',{name:'当前主题的研究演进'})
    await expect(years.getByRole('button',{name:/^\d{4}$/}).first()).toBeVisible()
    await expect(years.locator('[data-reference-id]').first()).toBeVisible()
  }
})
