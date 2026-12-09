import {readFile} from 'node:fs/promises'
import type {Viewer} from '@embedpdf/viewer-react'
import {strFromU8, unzipSync} from 'fflate'
import {test, expect, type Page} from './authenticated'
import {pdfAt, requireParsedSurvey} from './pdf'

const job = 'cd51f237d1dd5692ac87d11be4a5f2ce'

// Coordinates in the second page of the bundled graph/LLM survey, independent of zoom.
async function select(page:Page, from:[number, number], to:[number, number]) {
  const points = await page.locator('.note-lens').evaluate((el, coords) => {
    const {viewer} = document.querySelector('embedpdf-viewer') as HTMLElement & {viewer:Viewer}
    const stage = viewer.forDocument(viewer.documents.getActive()!.id).get('stage')
    const rect = el.getBoundingClientRect()
    return coords.map(([x,y]) => {
      const point = stage.pageToViewport(1,{x,y})!
      return {x:rect.left+point.x,y:rect.top+point.y}
    })
  }, [from,to])
  await page.mouse.move(points[0].x,points[0].y)
  await page.mouse.down()
  await page.mouse.move(points[1].x,points[1].y,{steps:12})
  await page.mouse.up()
  await expect(page.getByRole('toolbar',{name:'选区操作'})).toBeVisible()
}

test('文字和区域摘录同步颜色，个人中心可下载和追加笔记', async ({page,request}) => {
  await requireParsedSurvey(request,job,'图与语言模型综述')
  await page.goto('/reader.html?job='+job+'&page=2&notes=1')
  await pdfAt(page,2)
  await expect(page.getByRole('textbox',{name:'编辑阅读笔记'})).toBeVisible()
  await select(page,[52,408],[185,443])
  await page.getByRole('button',{name:'蓝色',exact:true}).click()
  await expect(page.locator('.note-excerpt[data-color=blue]')).toContainText('software engineering')
  await expect(page.locator('.note-mark[data-color=blue] span').first()).toBeVisible()
  await page.getByTitle('区域摘录',{exact:true}).click()
  await select(page,[53,58],[291,156])
  await expect(page.getByRole('button',{name:'黄色',exact:true})).toHaveAttribute('aria-pressed','true')
  await page.getByRole('button',{name:'摘录',exact:true}).click()
  await expect(page.locator('.note-excerpt[data-color=yellow] img')).toHaveJSProperty('complete',true)
  await page.locator('.note-change').last().click()
  await page.getByRole('button',{name:'绿色',exact:true}).click()
  await expect(page.locator('.note-mark.area')).toHaveAttribute('data-color','green')
  const eye = page.getByRole('navigation',{name:'阅读视图'}).getByRole('button',{name:'原文标记'})
  await eye.click()
  await expect(eye).toHaveAttribute('title','显示原文标记')
  await expect(page.locator('.note-mark')).toHaveCount(0)
  await expect(page.locator('.note-excerpt')).toHaveCount(2)
  await eye.click()
  await expect(page.locator('.note-mark.area')).toHaveAttribute('data-color','green')
  await expect(page.locator('.note-mark[data-color=blue] span').first()).toBeVisible()
  await expect(page.locator('.note-footer')).toContainText('已保存')
  await page.goto('/?account=1')
  const notes = page.getByRole('region',{name:'我的笔记'})
  await notes.getByRole('button',{name:/^导出 /}).first().click()
  const download = page.waitForEvent('download')
  await notes.getByText('Obsidian 压缩包').click()
  const files = unzipSync(await readFile(await (await download).path()))
  const paths = Object.keys(files)
  const md = strFromU8(files[paths.find(p=>p.endsWith('.md'))!])
  expect(md).toContain('.pdf#page=2|第 2 页]]')
  expect(md).toContain('![['+paths.find(p=>p.endsWith('.png'))!.split('/').pop()+']]')
  expect(paths.some(p=>p.endsWith('.pdf'))).toBe(true)
  await notes.getByRole('button',{name:'导入笔记'}).click()
  const dialog = page.getByRole('dialog',{name:'导入笔记'})
  await dialog.locator('select').selectOption(job)
  await dialog.locator('input[type=file]').setInputFiles({
    name:'想法.md', mimeType:'text/markdown', buffer:Buffer.from('# 讨论\n\n**后续阅读** [[GraphRAG]]'),
  })
  await dialog.getByRole('button',{name:'导入',exact:true}).click()
  await expect(dialog).not.toBeVisible()
  await notes.locator('[data-kind=note]').first().click()
  await expect(page.locator('.note-excerpt')).toHaveCount(2)
  await expect.poll(() => page.locator('.note-excerpt[data-color=green] img').evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await expect(page.locator('.note-prose strong')).toHaveText('后续阅读')
  await expect(page.locator('.note-wiki')).toHaveText('[[GraphRAG]]')
  await page.getByTitle('定位原文',{exact:true}).first().click()
  await pdfAt(page,2)
})
