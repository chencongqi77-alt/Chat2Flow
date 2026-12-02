import {expect, test, type Locator, type Page} from '@playwright/test'
import {readFile} from 'node:fs/promises'
import {mockParsedSurvey} from './pdf'

const job = 'cccccccccccccccccccccccccccccc45'
const base = '/api/jobs/'+job
const chapters = [
  {id:'section-1',level:1,parent_id:null,page:1,title:'1 检索方法'},
  {id:'section-2',level:2,parent_id:'section-1',page:2,title:'1.1 稠密检索'},
  {id:'section-3',level:2,parent_id:'section-1',page:3,title:'1.2 稀疏检索'},
]
const png = {
  name:'检索实验.png', mimeType:'image/png',
  buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQadgPAAIXAVwlyppcAAAAAElFTkSuQmCC', 'base64'),
}

async function reader(page:Page, account:{username:string}) {
  await mockParsedSurvey(page, job, '检索增强生成综述')
  await page.route('**'+base+'/outline', route => route.fulfill({json:{pages:3,sections:chapters}}))
  await page.route('**/api/session', route => route.fulfill({json:{username:account.username,csrf:'chat-csrf'}}))
}

async function openChat(page:Page, mobile=false, survey=job) {
  await page.goto('/reader.html?job='+survey)
  if (mobile) await page.getByRole('button',{name:'阅读辅助',exact:true}).click()
  await page.getByRole('tab',{name:'AI 对话'}).click()
  return page.getByRole('tabpanel',{name:'AI 对话'})
}

type Submission = {
  requestId:string; chatId?:string; text:string; skill?:'brief'|null; sectionIds?:string[]
  images?:{name:string; mimeType:string; data:string}[]
}
type SavedImage = {id:string; name:string; mimeType:string; url:string}
type Message = {
  id:string; role:'user'|'assistant'; text:string; skill:'brief'|null; sectionIds:string[]
  images:SavedImage[]; sources:unknown[]; status:'queued'|'ready'; error:null; createdAt:string
}
const titles = ['稠密检索的机制','切分粒度的选择','混合检索的评估','稀疏检索的优点']
const stamp = '2026-11-30T10:00:00Z'
function uuid(index:number) {return '02000000-0000-4000-a000-'+String(index).padStart(12,'0')}
function message(index:number, role:Message['role'], text:string):Message {
  return {id:uuid(index),role,text,status:'ready',error:null,skill:null,images:[],sectionIds:[],sources:[],createdAt:stamp}
}

async function chatApi(page:Page, turns=1) {
  const account = {username:'reader'}
  await reader(page, account)
  const records = titles.map((title,index) => ({
    id:uuid(index+1),title,createdAt:stamp,updatedAt:stamp,sourceCurrent:true,
    messages:Array.from({length:turns}, (_,i) => [
      message(100+2*i,'user',title+'，问题 '+(i+1)),
      message(101+2*i,'assistant','已有回复 '+(i+1)+' · '+title),
    ]).flat(),
  }))
  const submissions:Submission[] = []
  const imagePath = base+'/chats/'+uuid(5)+'/images/'+uuid(9)
  await page.route('**'+imagePath, route => route.fulfill({body:png.buffer,contentType:png.mimeType}))
  await page.route('**'+base+'/chats', route => route.fulfill({json:{chats:account.username === 'reader'
    ? records.map(({id,title,createdAt,updatedAt}) => ({id,title,createdAt,updatedAt})) : []}}))
  await page.route('**'+base+'/chats/*', route => {
    const req = route.request()
    const key = new URL(req.url()).pathname.split('/').at(-1)
    if (req.method()==='GET') {
      const record = records.find(item => item.id===key)
      return record ? route.fulfill({json:record}) : route.fulfill({status:404,json:{error:'会话不存在'}})
    }
    expect(key).toBe('messages')
    expect(req.method()).toBe('POST')
    expect(req.headers()['x-csrf-token']).toBe('chat-csrf')
    const body:Submission = req.postDataJSON()
    expect(body.requestId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
    submissions.push(body)
    let record = records.find(item => item.id===body.chatId)
    if (!record) {
      expect(body.chatId).toBeFalsy()
      record = {id:uuid(records.length+1),title:body.text || '新会话',createdAt:stamp,updatedAt:stamp,sourceCurrent:true,messages:[]}
      records.unshift(record)
    }
    const user = message(1000+submissions.length*2,'user',body.text)
    user.skill = body.skill ?? null
    user.sectionIds = body.sectionIds ?? []
    user.images = (body.images ?? []).map(({name,mimeType}) => ({id:uuid(9),name,mimeType,url:imagePath}))
    const reply = message(1001+submissions.length*2,'assistant','已回答第 '+submissions.length+' 个问题')
    record.messages.push(user,reply)
    // The queue accepts the turn first. The next detail poll supplies the completed answer.
    return route.fulfill({status:202,json:{...record,messages:[...record.messages.slice(0,-1),{...reply,text:'',status:'queued'}]}})
  })
  return {submissions,account}
}

async function addImage(page:Page, panel:Locator) {
  const selection = page.waitForEvent('filechooser')
  await panel.getByRole('button',{name:'添加图片',exact:true}).click()
  await (await selection).setFiles(png)
}

test('回看当前综述的历史会话，新对话发送和追问后可重新打开', async ({page}) => {
  const {submissions,account} = await chatApi(page)
  const panel = await openChat(page)
  const history = panel.getByRole('region',{name:'聊天记录'})
  const log = panel.getByRole('log',{name:'对话消息'})
  const composer = panel.getByRole('textbox',{name:'消息',exact:true})
  await expect(history.getByText(titles[0],{exact:true})).toBeVisible()
  await expect(panel.getByRole('button',{name:'专题报告记录',exact:true})).toHaveCount(0)
  await expect(history.getByText(titles[3],{exact:true})).toHaveCount(0)
  await history.getByRole('button',{name:/查看全部/}).click()
  await history.getByText(titles[3],{exact:true}).click()
  await expect(log.getByText('已有回复 1 · '+titles[3],{exact:true})).toBeVisible()
  await panel.getByRole('button',{name:'新建对话',exact:true}).click()

  const first = '请比较检索粒度'
  await composer.fill(first)
  await panel.getByRole('button',{name:'发送',exact:true}).click()
  await expect(log.getByText('已回答第 1 个问题',{exact:true})).toBeVisible()
  await composer.fill('延续上一问，如何选取窗口？')
  await panel.getByRole('button',{name:'发送',exact:true}).click()
  await expect(log.getByText('已回答第 2 个问题',{exact:true})).toBeVisible()
  expect(submissions.map(turn => turn.chatId ?? null)).toEqual([null,uuid(5)])
  expect(submissions[0].requestId).not.toBe(submissions[1].requestId)
  await expect(log.getByText(first,{exact:true})).toBeVisible()
  await expect(log.getByText('已有回复 1 · '+titles[3],{exact:true})).toHaveCount(0)
  await panel.getByRole('button',{name:'聊天记录',exact:true}).click()
  await history.getByText(titles[0],{exact:true}).click()
  await expect(log.getByText('已有回复 1 · '+titles[0],{exact:true})).toBeVisible()
  await expect(log.getByText(first,{exact:true})).toHaveCount(0)

  const otherJob = 'ddddddddddddddddddddddddddddcc45'
  await mockParsedSurvey(page,otherJob,'另一篇综述')
  await page.route('**/api/jobs/'+otherJob+'/chats', route => route.fulfill({json:{chats:[]}}))
  await openChat(page,false,otherJob)
  await expect(history).toBeVisible()
  await expect(panel.getByText(first,{exact:true})).toHaveCount(0)
  await openChat(page)
  await history.getByText(first,{exact:true}).click()
  await expect(log.getByText('已回答第 2 个问题',{exact:true})).toBeVisible()
  account.username = 'another-reader'
  await page.evaluate(() => window.dispatchEvent(new Event('kesearch.account-change')))
  await page.getByRole('tab',{name:'AI 对话'}).click()
  await expect(history).toBeVisible()
  await expect(panel.getByText(first,{exact:true})).toHaveCount(0)
  await expect(panel.getByText(titles[0],{exact:true})).toHaveCount(0)
})

test('用 @ 或添加菜单选择章节，移除或发送图片与章节', async ({page}) => {
  const {submissions} = await chatApi(page)
  const panel = await openChat(page)
  const composer = panel.getByRole('textbox',{name:'消息',exact:true})
  const add = panel.getByRole('button',{name:'添加内容',exact:true})
  await composer.fill('@')
  await panel.getByRole('button',{name:/1\.1 稠密检索/}).click()
  await panel.getByRole('button',{name:/^移除 .*稠密检索/}).click()
  await expect(panel.getByRole('button',{name:/^移除 .*稠密检索/})).toHaveCount(0)

  const picture = panel.getByRole('form',{name:'撰写消息'}).getByRole('button',{name:'添加图片',exact:true})
  await expect(picture).toBeVisible()
  const [pictureBox,plusBox] = await Promise.all([picture.boundingBox(),add.boundingBox()])
  expect(Math.abs((pictureBox!.y+pictureBox!.height/2) - (plusBox!.y+plusBox!.height/2))).toBeLessThan(2)
  await add.click()
  await expect(panel.getByRole('button',{name:'添加图片',exact:true})).toHaveCount(1)
  await panel.getByText('引用章节',{exact:true}).click()
  await panel.getByRole('button',{name:/1\.2 稀疏检索/}).click()
  await addImage(page, panel)
  await panel.getByRole('button',{name:'移除 '+png.name}).click()
  await addImage(page, panel)
  await expect(panel.getByRole('combobox',{name:/模型/})).toHaveCount(0)
  await composer.fill('请结合图示说明')
  await panel.getByRole('button',{name:'发送',exact:true}).click()
  await expect(panel.getByRole('log').getByText('已回答第 1 个问题',{exact:true})).toBeVisible()
  expect(submissions).toHaveLength(1)
  expect(submissions[0]).toMatchObject({
    text:'请结合图示说明',skill:null,sectionIds:['section-3'],
    images:[{name:png.name,mimeType:'image/png',data:png.buffer.toString('base64')}],
  })
  await expect(panel.getByRole('button',{name:/^移除 /})).toHaveCount(0)
  const log = panel.getByRole('log')
  await expect(log.getByRole('img',{name:png.name})).toHaveAttribute('src',/^\/api\/jobs\//)
  await expect(log.getByText('1.2 稀疏检索',{exact:true})).toBeVisible()
})

test('生成报告使用独立任务，结果可以下载、定位原文并从历史报告重开', async ({page}) => {
  const {submissions} = await chatApi(page)
  const drafts:{topic:string; intent:string; requestId:string}[] = []
  const title = '稠密检索/语义匹配'
  const topic = '稠密检索如何匹配语义？'
  const intent = '解释编码与向量比较之间的关系。'
  const markdown = `# ${title}\n\n将查询和文档编码到相同的向量空间。[E1]\n`
  const report = {
    title, markdown,
    questions:[{id:'Q1',question:topic}],
    sections:[{title:'查询与文档的编码',questionIds:['Q1'],paragraphs:[{text:'将查询和文档编码到相同的向量空间。',evidenceIds:['E1']}]}],
    evidence:[{id:'E1',documentId:job,sectionId:'section-2',sectionTitle:chapters[1].title,page:2,blockIndex:0,
      quote:'The encoder embeds both queries and passages.',claim:'统一表示空间',questionIds:['Q1'],papers:[]}],
    gaps:[],
  }
  let saved:{id:string; topic:string; intent:string; status:string; createdAt:string; error:string|null}|undefined
  await page.route('**'+base+'/reports', route => {
    if (route.request().method() === 'GET') return route.fulfill({json:{reports:saved ? [saved] : []}})
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['x-csrf-token']).toBe('chat-csrf')
    const draft = route.request().postDataJSON()
    expect(draft.requestId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
    drafts.push(draft)
    if (drafts.length === 1) return route.fulfill({status:503,json:{error:'暂时无法提交'}})
    saved = {id:draft.requestId,topic:draft.topic,intent:draft.intent,status:'ready',createdAt:stamp,error:null}
    return route.fulfill({status:202,json:{...saved,status:'queued',report:null,sourceCurrent:true}})
  })
  await page.route('**'+base+'/reports/*', route => saved ?
    route.fulfill({json:{...saved,report,sourceCurrent:true}}) : route.fulfill({status:404,json:{error:'报告不存在'}}))

  const errors:string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const panel = await openChat(page)
  await expect(page).toHaveTitle('检索增强生成综述 · Chat2Flow')
  const composer = panel.getByRole('textbox',{name:'消息',exact:true})
  await composer.fill(topic)
  await panel.getByRole('button',{name:'添加内容',exact:true}).click()
  const menuItem = panel.getByRole('button',{name:'生成报告',exact:true})
  await expect(menuItem.locator('svg')).toHaveClass(/lucide-file-chart-column-increasing/)
  await menuItem.click()
  const form = panel.getByRole('form',{name:'报告需求'})
  await expect(form.getByRole('textbox',{name:'研究主题'})).toHaveValue(topic)
  await form.getByRole('textbox',{name:'研究意图（可选）'}).fill(intent)
  const submit = form.getByRole('button',{name:'生成报告',exact:true})
  await submit.click()
  await expect(form.getByRole('alert')).toContainText('暂时无法提交')
  await submit.click()
  await expect(panel.getByRole('status')).toContainText('等待生成')
  const body = panel.getByRole('article',{name:'专题报告正文'})
  await expect(body.getByRole('heading',{name:title,exact:true})).toBeVisible()
  expect(submissions).toHaveLength(0)
  expect(drafts).toHaveLength(2)
  expect(drafts[1]).toEqual(drafts[0])
  expect(drafts[1]).toMatchObject({topic,intent})

  await body.getByRole('button',{name:'查看原文依据 E1'}).click()
  await expect(body.getByText(report.evidence[0].quote,{exact:true})).toBeVisible()
  await body.getByRole('button',{name:'定位第 2 页原文'}).click()
  await expect(page).toHaveURL(/(?:[?&])page=2(?:&|$)/)
  const [download] = await Promise.all([
    page.waitForEvent('download'),panel.getByRole('button',{name:'下载 Markdown'}).click(),
  ])
  expect(download.suggestedFilename()).toBe('专题报告-稠密检索-语义匹配.md')
  expect(await readFile((await download.path())!,'utf8')).toBe(markdown)

  await panel.getByRole('button',{name:'返回 AI 对话'}).click()
  await expect(composer).toHaveValue(topic)
  await panel.getByRole('button',{name:'添加内容',exact:true}).click()
  await menuItem.click()
  await panel.getByRole('button',{name:'历史报告',exact:true}).click()
  await panel.getByRole('list',{name:'历史报告'}).getByRole('button',{name:new RegExp(topic.slice(0,-1))}).click()
  await expect(body.getByRole('heading',{name:title,exact:true})).toBeVisible()
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('手机长对话可滚动，底部输入框保持可见', async ({page}) => {
  await page.setViewportSize({width:390,height:844})
  await chatApi(page,30)
  const panel = await openChat(page,true)
  await panel.getByRole('region',{name:'聊天记录'}).getByText(titles[0],{exact:true}).click()
  const log = panel.getByRole('log',{name:'对话消息'})
  const composer = panel.getByRole('textbox',{name:'消息',exact:true})
  await expect(log.getByText('已有回复 30 · '+titles[0],{exact:true})).toBeInViewport()
  const before = await composer.boundingBox()
  expect(before).toBeTruthy()
  expect(before!.y+before!.height).toBeLessThanOrEqual(844)
  const first = log.getByText('已有回复 1 · '+titles[0],{exact:true})
  await expect(first).not.toBeInViewport()
  await first.scrollIntoViewIfNeeded()
  await expect(first).toBeInViewport()
  const after = await composer.boundingBox()
  expect(Math.abs(after!.y-before!.y)).toBeLessThan(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})
