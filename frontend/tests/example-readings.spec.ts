import {expect, test} from './authenticated'
import {pdfAt} from './pdf'

test('新账号从综述记录打开三篇缓存读本的原文、架构解读和研究演进', async ({page}) => {
  await page.goto('/?account=1')
  await expect(page.getByRole('heading',{name:'个人中心'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'示例综述'})).toHaveCount(0)
  await page.getByRole('link',{name:'精读综述',exact:true}).click()
  await page.getByRole('dialog',{name:'上传综述'}).getByRole('button',{name:'取消'}).click()
  for (const filename of ['2604.15951v2.pdf','2311.05232v2.pdf','2601.17717v3.pdf']) {
    await page.getByRole('button',{name:'综述记录',exact:true}).click()
    const record = page.getByRole('dialog',{name:'综述记录'}).getByRole('button').filter({hasText:filename})
    await expect(record).toContainText('可阅读')
    await record.click()
    await pdfAt(page,1)
    const tabs = page.getByRole('navigation',{name:'阅读视图'})
    await tabs.getByRole('button',{name:'综述导图'}).click()
    await expect(page.getByRole('button',{name:'导图概览'})).toBeVisible()
    const note = page.getByRole('article',{name:'架构解读'})
    await expect(note.locator('.architecture-note')).toHaveText(/\p{Script=Han}/u)
    const sourceToggle=note.locator('details > summary').filter({hasText:'原文依据'})
    if(await sourceToggle.count()) await sourceToggle.click()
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
