import {readFile} from 'node:fs/promises'
import {expect,test} from '@playwright/test'
import {registerReader} from './authenticated'
import {mockParsedSurvey,pdfAt} from './pdf'

const job='cd51f237d1dd5692ac87d11be4a5f2ce'
const route='/reader/'+job+'?notes=1'
const notebook='/api/reading-records/'+job+'/notebook'

test('两个窗口竞争首版时保留冲突草稿，刷新后可导出并重新载入',async({page,context})=>{
  await registerReader(context.request)
  const other=await context.newPage()
  await Promise.all([page.goto(route),other.goto(route)])
  const first=page.getByRole('textbox',{name:'编辑阅读笔记'})
  const second=other.getByRole('textbox',{name:'编辑阅读笔记'})
  await expect(first).toBeVisible()
  await expect(second).toBeVisible()
  await first.press('End')
  await first.pressSequentially(' winner')
  await expect(page.locator('.note-footer')).toContainText('已保存')
  await second.press('End')
  await second.pressSequentially(' losing draft')
  await expect(other.locator('.note-footer')).toContainText('版本冲突')
  let writes=0
  other.on('request',r=>{if(r.method()==='POST' && r.url().endsWith(notebook))writes++})
  await second.pressSequentially(' retained')
  await expect(other.locator('.note-footer')).toContainText('版本冲突')
  other.once('dialog',dialog=>dialog.accept())
  await other.reload()
  await expect(second).toContainText('losing draft retained')
  await expect(other.locator('.note-footer')).toContainText('版本冲突')
  await other.getByTitle('导出笔记').click()
  const download=other.waitForEvent('download')
  await other.getByText('Markdown 文件',{exact:true}).click()
  expect(await readFile(await (await download).path(),'utf8')).toContain('losing draft retained')
  const remote=await (await context.request.get(notebook)).json()
  expect(remote.revision).toBe(1)
  expect(JSON.stringify(remote.body)).toContain('winner')
  expect(JSON.stringify(remote.body)).not.toContain('losing draft')
  other.once('dialog',dialog=>dialog.accept())
  await other.getByRole('button',{name:'版本冲突'}).click()
  await expect(second).toContainText('winner')
  await expect(second).not.toContainText('losing draft')
  expect(writes).toBe(0)
})

test('架构区域摘录导出后可导回同版 PDF 并重新定位',async({page,context})=>{
  await registerReader(context.request)
  const {documentVersion}=await (await context.request.get(notebook)).json()
  const {csrf}=await (await context.request.get('/api/session')).json()
  const clip={id:'ar-123-456',area:true,text:'合成图注',color:'yellow',parts:[{page:2,boxes:[{x:12,y:12,width:24,height:24}]}]}
  const data={documentVersion,revision:0,title:'架构摘录',links:[],body:{mode:'cursor',doc:{type:'doc',content:[
    {type:'heading',attrs:{level:1},content:[{type:'text',text:'架构摘录'}]}, {type:'excerpt',attrs:clip},
  ]}}}
  expect((await context.request.post(notebook,{data,headers:{'X-CSRF-TOKEN':csrf}})).status()).toBe(200)
  await page.goto('/?account=1')
  const notes=page.getByRole('region',{name:'我的笔记'})
  await notes.getByRole('button',{name:/^导出 /}).click()
  const download=page.waitForEvent('download')
  await notes.getByText('下载 Markdown').click()
  const text=await readFile(await (await download).path(),'utf8')
  const file={name:'round-trip.md',mimeType:'text/markdown',buffer:Buffer.from(text)}
  await notes.getByRole('button',{name:'导入笔记'}).click()
  const dialog=page.getByRole('dialog',{name:'导入笔记'})
  await dialog.locator('select').selectOption(job)
  await dialog.locator('input[type=file]').setInputFiles({...file,buffer:Buffer.from(text.replace(documentVersion,'different-version'))})
  await dialog.getByRole('button',{name:'导入',exact:true}).click()
  await expect(dialog).toContainText('摘录来自另一份 PDF')
  await dialog.locator('input[type=file]').setInputFiles(file)
  await dialog.getByRole('button',{name:'导入',exact:true}).click()
  await expect(dialog).toBeHidden()
  const saved=await (await context.request.get(notebook)).json()
  const clips=saved.body.doc.content.filter((n:{type:string})=>n.type==='excerpt')
  expect(clips).toHaveLength(2)
  expect(clips[0].attrs.id).toBe(clip.id)
  expect(clips[1].attrs).toMatchObject({...clip,id:expect.stringMatching(/^ext-/)})
  await page.goto(route)
  await page.getByTitle('定位原文',{exact:true}).last().click()
  await pdfAt(page,2)
})

test('旧标签漏收账号通知时，点击导图重试会复核当前账号且不发送写入',async({page,context})=>{
  await registerReader(context.request)
  await mockParsedSurvey(page,job,'账号边界')
  let posts=0
  await page.route('**/api/jobs/'+job+'/survey-map',r=>{
    if(r.request().method()==='POST') posts++
    return r.fulfill({json:{status:'failed',message:'解析失败',canRefine:true,nodes:[],figures:[]}})
  })
  await page.goto('/reader/'+job+'?tab=references')
  const retry=page.getByRole('alert').getByRole('button',{name:'重试',exact:true})
  await expect(retry).toBeVisible()
  // An API login in the shared cookie jar does not broadcast a localStorage event.
  const second=await context.newPage()
  const account=await registerReader(second.request)
  const reloaded=page.waitForEvent('domcontentloaded')
  await retry.click()
  await reloaded
  await expect(retry).toBeVisible()
  expect((await (await page.request.get('/api/session')).json()).username).toBe(account.username)
  expect(posts).toBe(0)
})
