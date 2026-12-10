import {expect, test, type Locator, type Page} from '@playwright/test'
import {fileURLToPath} from 'node:url'
import {mockParsedSurvey,pdfAt,selectSurveyText} from './pdf'
import {composeDraft,skills} from '../src/chat/readingPrompts'

const job = 'cccccccccccccccccccccccccccccc45'
const base = '/api/jobs/'+job
const selectionSurvey=fileURLToPath(new URL('../../data/SurveyLibrary/papers/2604.15951v2.pdf',import.meta.url))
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
  requestId:string; chatId?:string; initialTitle?:string; text:string; skill?:'brief'|null; sectionIds?:string[]
  images?:{name:string; mimeType:string; data:string}[]
}
type SavedImage = {id:string; name:string; mimeType:string; url:string}
type Message = {
  cursor:number; id:string; role:'user'|'assistant'; text:string; skill:'brief'|null; sectionIds:string[]
  images:SavedImage[]; sources:unknown[]; status:'queued'|'ready'; error:null; createdAt:string
}
const titles = ['稠密检索的机制','切分粒度的选择','混合检索的评估','稀疏检索的优点']
const stamp = '2026-11-30T10:00:00Z'
function uuid(index:number) {return '02000000-0000-4000-a000-'+String(index).padStart(12,'0')}
function message(index:number, role:Message['role'], text:string):Message {
  return {id:uuid(index),cursor:Math.floor(index/2),role,text,status:'ready',error:null,skill:null,images:[],sectionIds:[],sources:[],createdAt:stamp}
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
  const calls:{endpoint:string;query:string}[]=[]
  await page.route('**'+base+'/chats/**', route => {
    const req = route.request()
    const url=new URL(req.url())
    const parts=url.pathname.split('/')
    const key=parts.at(-1)
    if (req.method()==='GET') {
      if (parts.includes('images')) return route.fallback()
      calls.push({endpoint:key!,query:url.search})
      const record=records.find(item=>item.id===parts.at(-2))
      if (!record) return route.fulfill({status:404,json:{error:'会话不存在'}})
      if (key==='status') {
        return route.fulfill({json:{turnId:record.messages.at(-2)?.id,status:'ready',sourceCurrent:true}})
      }
      expect(key).toBe('messages')
      const limit=Number(url.searchParams.get('limit'))*2
      const before=url.searchParams.get('before'),after=url.searchParams.get('after')
      const candidates=record.messages.filter(m=>before ? m.cursor<Number(before) : m.cursor>Number(after))
      const messages=before ? candidates.slice(-limit) : candidates.slice(0,limit)
      return route.fulfill({json:{...record,messages,hasMore:candidates.length>limit,nextCursor:(before ? messages[0] : messages.at(-1))?.cursor ?? 0}})
    }
    if (req.method()==='PATCH') {
      expect(req.headers()['x-csrf-token']).toBe('chat-csrf')
      const record=records.find(item=>item.id===key)
      if (!record) return route.fulfill({status:404,json:{error:'未找到对话'}})
      record.title=req.postDataJSON().title
      return route.fulfill({json:{title:record.title}})
    }
    expect(key).toBe('messages')
    expect(url.searchParams.get('incremental')).toBe('true')
    expect(req.method()).toBe('POST')
    expect(req.headers()['x-csrf-token']).toBe('chat-csrf')
    const body:Submission = req.postDataJSON()
    expect(body.requestId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
    submissions.push(body)
    let record = records.find(item => item.id===body.chatId)
    if (!record) {
      expect(body.chatId).toBeFalsy()
      record = {id:uuid(records.length+1),title:body.initialTitle || body.text || '新会话',createdAt:stamp,updatedAt:stamp,sourceCurrent:true,messages:[]}
      records.unshift(record)
    }
    const user = message(1000+submissions.length*2,'user',body.text)
    user.skill = body.skill ?? null
    user.sectionIds = body.sectionIds ?? []
    user.images = (body.images ?? []).map(({name,mimeType}) => ({id:uuid(9),name,mimeType,url:imagePath}))
    const reply = message(1001+submissions.length*2,'assistant','已回答第 '+submissions.length+' 个问题')
    record.messages.push(user,reply)
    // Only this turn is returned by the incremental submission.
    return route.fulfill({status:202,json:{...record,messages:[user,{...reply,text:'',status:'queued'}],hasMore:false,nextCursor:reply.cursor}})
  })
  return {submissions,account,calls,records}
}

async function addImage(page:Page, panel:Locator) {
  const selection = page.waitForEvent('filechooser')
  await panel.getByRole('button',{name:'添加图片',exact:true}).click()
  await (await selection).setFiles(png)
}

test('默认标题区分问题、技能、选文、章节和图片',()=>{
  const empty={text:'',skill:null,sectionIds:[],images:[]}
  const quote={first:2,last:3,text:'这里是一段很长的论文原文'}
  expect(composeDraft(empty,null,quote).initialTitle).toBe('第 2–3 页 · 选文解读')
  expect(composeDraft(empty,skills[1],quote).initialTitle).toBe('第 2–3 页 · 概念解释')
  expect(composeDraft(empty,skills[2],null).initialTitle).toBe('方法对比')
  expect(composeDraft({...empty,sectionIds:['s1']},null,null,'检索方法').initialTitle).toBe('检索方法 · 章节讨论')
  expect(composeDraft({...empty,images:[{name:'截图.png',data:'',mimeType:'image/png'}]},null,null).initialTitle).toBe('图片解读')
  expect(composeDraft({...empty,text:'📖'.repeat(33)},null,null).initialTitle).toBe('📖'.repeat(31)+'…')
})

for (const mobile of [false,true]) test((mobile?'手机':'桌面')+'列表与会话内改名，返回、收起和刷新均保留',async({page},testInfo)=>{
  if (mobile) await page.setViewportSize({width:390,height:844})
  await chatApi(page)
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('console',m=>{if (m.type()==='error') errors.push(m.text())})
  const panel=await openChat(page,mobile)
  const history=panel.getByRole('region',{name:'对话记录'})
  const prompt=panel.getByRole('textbox',{name:'消息',exact:true})
  const name=panel.getByRole('textbox',{name:'对话名称'})
  await expect(page).toHaveURL(url=>url.pathname==='/reader.html' && url.searchParams.get('job')===job)
  await expect(page).toHaveTitle(/检索增强生成综述/)
  await expect(panel.getByRole('heading',{name:'最近对话'})).toBeVisible()
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)
  await prompt.fill('还未发送的问题')
  await history.getByRole('button',{name:/查看全部/}).click()
  await history.getByRole('button',{name:'重命名「'+titles[3]+'」'}).click()
  await expect(name).toBeFocused()
  await name.fill('未提交')
  await name.press('Escape')
  await expect(history.getByRole('button',{name:'重命名「'+titles[3]+'」'})).toBeFocused()
  await history.getByRole('button',{name:'重命名「'+titles[3]+'」'}).click()
  await name.fill('稀疏检索的适用场景')
  await name.press('Enter')
  await expect(history.getByText('稀疏检索的适用场景',{exact:true})).toBeVisible()
  await expect(prompt).toHaveValue('还未发送的问题')
  await history.getByRole('button',{name:'收起记录'}).click()
  await history.getByRole('button',{name:/查看全部/}).click()
  await history.getByText('稀疏检索的适用场景',{exact:true}).click()
  await expect(panel.getByRole('heading',{name:'稀疏检索的适用场景'})).toBeVisible()
  await panel.getByRole('button',{name:'重命名对话'}).click()
  await name.fill('稠密与稀疏检索的取舍')
  await expect(panel.getByRole('button',{name:'保存名称'})).toBeInViewport()
  if (mobile) await testInfo.attach('mobile-name-editor',{body:await panel.screenshot(),contentType:'image/png'})
  await panel.getByRole('button',{name:'保存名称'}).click()
  await expect(panel.getByRole('heading',{name:'稠密与稀疏检索的取舍'})).toBeVisible()
  await panel.getByRole('button',{name:'返回对话记录'}).click()
  await page.reload()
  if (mobile) await page.getByRole('button',{name:'阅读辅助',exact:true}).click()
  await page.getByRole('tab',{name:'AI 对话'}).click()
  await history.getByRole('button',{name:/查看全部/}).click()
  await expect(history.getByText('稠密与稀疏检索的取舍',{exact:true})).toBeVisible()
  if (!mobile) await testInfo.attach('desktop-chat-history',{body:await panel.screenshot(),contentType:'image/png'})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(mobile?390:1360)
  expect(errors).toEqual([])
})

test('空白、超长和保存失败均保留编辑状态，可用原输入重试',async({page})=>{
  const {records}=await chatApi(page)
  const panel=await openChat(page)
  await panel.getByRole('button',{name:'重命名「'+titles[0]+'」'}).click()
  const name=panel.getByRole('textbox',{name:'对话名称'})
  const save=panel.getByRole('button',{name:'保存名称'})
  await name.fill('输入法选词中')
  await name.dispatchEvent('compositionstart')
  await name.press('Enter')
  await expect(name).toBeVisible()
  expect(records[0].title).toBe(titles[0])
  await name.dispatchEvent('compositionend')
  await name.fill('　')
  await expect(save).toBeDisabled()
  await name.fill('📖'.repeat(61))
  await expect(panel.getByRole('alert')).toContainText('60')
  await expect(save).toBeDisabled()
  await name.fill('   检索   方法  ')
  await page.route('**'+base+'/chats/'+records[0].id,route=>route.fulfill({status:503,json:{error:'暂时无法保存'}}),{times:1})
  await save.click()
  await expect(panel.getByRole('alert')).toContainText('暂时无法保存')
  await expect(name).toHaveValue('   检索   方法  ')
  expect(records[0].title).toBe(titles[0])
  await save.click()
  await expect(panel.getByText('检索 方法',{exact:true})).toBeVisible()
})

test('回看当前综述的历史会话，新对话发送和追问后可重新打开', async ({page}) => {
  const {submissions,account,calls} = await chatApi(page)
  const panel = await openChat(page)
  const history = panel.getByRole('region',{name:'对话记录'})
  const log = panel.getByRole('log',{name:'对话消息'})
  const composer = panel.getByRole('textbox',{name:'消息',exact:true})
  await expect(history.getByText(titles[0],{exact:true})).toBeVisible()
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
  expect(submissions.map(turn => turn.initialTitle)).toEqual([first,undefined])
  expect(calls.filter(call=>call.endpoint==='status')).toHaveLength(2)
  expect(calls.filter(call=>call.query.includes('after='))).toHaveLength(2)
  expect(submissions[0].requestId).not.toBe(submissions[1].requestId)
  await expect(log.getByText(first,{exact:true})).toBeVisible()
  await expect(log.getByText('已有回复 1 · '+titles[3],{exact:true})).toHaveCount(0)
  await panel.getByRole('button',{name:'返回对话记录',exact:true}).click()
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

test('简述保留草稿与章节，提交后显示排队、处理和带页码的原文', async ({page}) => {
  const {submissions} = await chatApi(page)
  const panel = await openChat(page)
  const composer = panel.getByRole('textbox',{name:'消息',exact:true})
  const brief = panel.getByRole('button',{name:'生成简述',exact:true})
  const send = panel.getByRole('button',{name:'发送',exact:true})
  await expect(send).toBeDisabled()
  await brief.click()
  await expect(send).toBeEnabled()
  await expect(brief).toHaveAttribute('aria-pressed','true')
  await composer.fill('对比两种方法@')
  await panel.getByRole('button',{name:/1 检索方法/}).click()
  await brief.click()
  await expect(composer).toHaveValue('对比两种方法')
  await brief.click()
  expect(submissions).toHaveLength(0)
  let polls=0
  await page.route('**'+base+'/chats/*/status',route=>{
    if (polls++ > 0) return route.fallback()
    return route.fulfill({json:{turnId:uuid(1002),status:'running',sourceCurrent:true}})
  })
  await page.route('**'+base+'/chats/*/messages?after=*',async route=>{
    const data = message(1003,'assistant','本地原文检索 · 未配置对话模型 [1]')
    data.sources = [{sectionId:'section-1',sectionTitle:'1 检索方法',page:1,blockIndex:0,quote:'原文中的检索依据'}]
    await route.fulfill({json:{id:uuid(5),title:'简述',sourceCurrent:true,messages:[data],hasMore:false,nextCursor:data.cursor}})
  })
  await send.click()
  await expect(panel.getByText('已提交，正在排队…')).toBeVisible()
  await expect(brief).toBeDisabled()
  await expect(panel.getByText('正在处理本轮问题…')).toBeVisible()
  await panel.getByRole('button',{name:'查看原文依据 1'}).click()
  await expect(panel.getByText('原文中的检索依据')).toBeVisible()
  await expect(panel.getByRole('button',{name:'定位第 1 页原文'})).toBeVisible()
  await expect(brief).toHaveAttribute('aria-pressed','false')
  expect(submissions[0]).toMatchObject({text:'对比两种方法',skill:'brief',sectionIds:['section-1']})
})

test('手机端可直接提交全文简述且下一轮恢复普通提问', async ({page}) => {
  await page.setViewportSize({width:390,height:844})
  const {submissions}=await chatApi(page)
  const panel=await openChat(page,true)
  const brief=panel.getByRole('button',{name:'生成简述',exact:true})
  await brief.click()
  await panel.getByRole('button',{name:'发送',exact:true}).click()
  await expect(panel.getByText('已回答第 1 个问题')).toBeVisible()
  expect(submissions[0]).toMatchObject({initialTitle:'全文概览',text:'',skill:'brief',sectionIds:[]})
  await expect(panel.getByRole('heading',{name:'全文概览'})).toBeVisible()
  await expect(brief).toHaveAttribute('aria-pressed','false')
  await expect(brief).toBeInViewport()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390)
})

test('手机长对话可滚动，底部输入框保持可见', async ({page}) => {
  await page.setViewportSize({width:390,height:844})
  await chatApi(page,30)
  const panel = await openChat(page,true)
  await panel.getByRole('region',{name:'对话记录'}).getByText(titles[0],{exact:true}).click()
  const log = panel.getByRole('log',{name:'对话消息'})
  const composer = panel.getByRole('textbox',{name:'消息',exact:true})
  await expect(log.getByText('已有回复 30 · '+titles[0],{exact:true})).toBeInViewport()
  const before = await composer.boundingBox()
  expect(before).toBeTruthy()
  expect(before!.y+before!.height).toBeLessThanOrEqual(844)
  const first = log.getByText('已有回复 1 · '+titles[0],{exact:true})
  await expect(first).not.toBeInViewport()
  await expect(first).toHaveCount(0)
  await panel.getByRole('button',{name:'读取更早的消息'}).click()
  await first.scrollIntoViewIfNeeded()
  await expect(first).toBeInViewport()
  const after = await composer.boundingBox()
  expect(Math.abs(after!.y-before!.y)).toBeLessThan(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('快捷技能保留输入和章节，发送一次后恢复普通对话',async({page})=>{
  await page.setViewportSize({width:390,height:844})
  const {submissions}=await chatApi(page)
  const panel=await openChat(page,true)
  const input=panel.getByRole('textbox',{name:'消息',exact:true})
  await input.fill('哪个适合短文本？@')
  await panel.getByRole('button',{name:/1 检索方法/}).click()
  for(const label of ['解释概念','提炼贡献','分析局限','对比方法']){
    await panel.getByRole('button',{name:'快捷技能'}).click()
    const skills=panel.getByRole('group',{name:'选择快捷技能'})
    await expect(skills.getByRole('button')).toHaveCount(5)
    await skills.getByRole('button',{name:new RegExp(label)}).click()
    await expect(input).toHaveValue('哪个适合短文本？')
  }
  expect(submissions).toHaveLength(0)
  await panel.getByRole('button',{name:'发送',exact:true}).click()
  await expect(panel.getByText('已回答第 1 个问题')).toBeVisible()
  expect(submissions[0]).toMatchObject({initialTitle:'哪个适合短文本？',text:expect.stringContaining('Markdown 表格'),skill:null,sectionIds:['section-1']})
  expect(submissions[0].text).not.toContain('局限及其影响')
  await expect(panel.getByRole('log')).not.toContainText('Markdown 表格')
  await expect(panel.getByRole('log')).toContainText('哪个适合短文本？')
  await expect(panel.getByRole('button',{name:'生成简述'})).toHaveAttribute('aria-pressed','false')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390)
})

for(const mobile of [false,true])test((mobile?'手机':'桌面')+'直接从 PDF 划词打开对话，保留草稿并携带真实页码',async({page})=>{
  if(mobile)await page.setViewportSize({width:390,height:844})
  const {submissions}=await chatApi(page)
  await page.route('**'+base+'/pdf',route=>route.fulfill({path:selectionSurvey,contentType:'application/pdf'}))
  await page.goto('/reader.html?job='+job+'&page=2')
  await pdfAt(page,2)
  const ask=page.getByRole('button',{name:'问 AI',exact:true})
  await selectSurveyText(page,[52,408],[185,443])
  const actions=page.getByRole('toolbar',{name:'选区操作'})
  const bounds=await actions.boundingBox()
  expect(bounds!.height).toBeLessThan(mobile?92:55)
  await expect(ask).toBeInViewport()
  await ask.click()
  const panel=page.getByRole('tabpanel',{name:'AI 对话'})
  await expect(panel).toBeVisible()
  await expect(panel.locator('.chat-selection')).toContainText('software engineering')
  await expect(panel.locator('.chat-selection')).toContainText('第 2 页')
  const input=panel.getByRole('textbox',{name:'消息',exact:true})
  await input.fill('为什么这样分类？')
  await panel.getByRole('button',{name:'移除选文'}).click()
  await page.getByRole('tab',{name:'引用',exact:true}).click()
  if(mobile){
    await expect(page.locator('.note-lens')).toHaveCount(0)
    await page.getByRole('button',{name:'阅读区',exact:true}).click()
  }
  await selectSurveyText(page,[52,408],[185,443])
  await ask.click()
  await expect(input).toHaveValue('为什么这样分类？')
  expect(submissions).toHaveLength(0)
  await input.fill('问'.repeat(4000))
  await expect(panel.getByRole('alert')).toContainText('超出')
  await expect(panel.getByRole('button',{name:'发送',exact:true})).toBeDisabled()
  await input.fill(mobile?'':'为什么这样分类？')
  await panel.getByRole('button',{name:'发送',exact:true}).click()
  const expectedTitle=mobile?'第 2 页 · 选文解读':'为什么这样分类？'
  await expect(panel.getByRole('heading',{name:expectedTitle})).toBeVisible()
  expect(submissions[0].initialTitle).toBe(expectedTitle)
  expect(submissions[0].text).toMatch(/(?:为什么这样分类？|请结合上下文解释这段选文。)\n\n【PDF 选文 · 第 2 页】\n.*software engineering/)
  await expect(panel.getByRole('button',{name:'移除选文'})).toHaveCount(0)
})

test('Markdown 安全渲染，保存失败后重试不重复追加，笔记能回到原文',async({page})=>{
  const {records}=await chatApi(page)
  await page.route('**'+base+'/pdf',route=>route.fulfill({path:selectionSurvey,contentType:'application/pdf'}))
  const reply=records[0].messages[1]
  reply.text=['## 检索方法','**稠密检索**的特点 [1]','- 语义匹配\n- 近邻搜索',
    '| 方法 | 特点 |\n| --- | --- |\n| 稀疏 | 词项 | [1]','~~~js\nconst p = [1]\n~~~ [1]',
    '[链接](javascript:alert(1)) ![外部图片](https://invalid.example/img) <img src=x onerror=alert(1)>'].join('\n\n')
  reply.sources=[{sectionId:'section-2',sectionTitle:'检索方法',page:2,blockIndex:0,quote:'原文证据片段'}]
  const writes:{revision:number;body:{doc:{content:unknown[]}}}[]=[]
  const doc={type:'doc',content:[{type:'heading',attrs:{level:1},content:[{type:'text',text:'之前的手写笔记'}]}]}
  await page.route('**/api/reading-records/'+job+'/notebook',route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{documentVersion:'test-v1',revision:writes.length>=2?4:3,
      body:writes.at(-1)?.body??{doc,mode:'end',highlights:[]}}})
    writes.push(route.request().postDataJSON())
    return writes.length===1 ? route.fulfill({status:503,json:{error:'暂时不可用'}}):route.fulfill({json:{revision:4}})
  })
  const panel=await openChat(page)
  await panel.getByText(titles[0],{exact:true}).click()
  const answer=panel.locator('.chat-markdown')
  await expect(answer.locator('strong')).toHaveText('稠密检索')
  await expect(answer.getByRole('listitem')).toHaveCount(2)
  await expect(answer.getByRole('table')).toContainText('词项')
  await expect(answer.locator('pre code')).toHaveText('const p = [1]')
  await expect(answer.locator('a,img,script')).toHaveCount(0)
  await expect(answer.getByRole('button',{name:'查看原文依据 1'})).toHaveCount(3)
  await panel.getByRole('button',{name:'保存至笔记'}).click()
  await expect(panel.getByRole('alert')).toHaveText('未能保存')
  await panel.getByRole('button',{name:'重试保存'}).click()
  await expect(panel.getByText('已存入笔记')).toBeVisible()
  expect(writes.map(w=>w.revision)).toEqual([3,3])
  expect(writes[1].body.doc).toEqual(writes[0].body.doc)
  await panel.getByRole('button',{name:'查看笔记'}).click()
  const note=page.getByRole('textbox',{name:'编辑阅读笔记'})
  await expect(note).toContainText('之前的手写笔记')
  await expect(note).toContainText('问题 1')
  await expect(note).toContainText('原文证据片段')
  await expect(note.locator('h2')).toHaveCount(1)
  await expect(note.locator('h2')).toHaveText('AI · '+titles[0]+'，问题 1')
  await expect(note.locator('strong').first()).toHaveText('稠密检索')
  await pdfAt(page,1)
  await note.getByRole('link',{name:/第 2 页/}).click()
  await pdfAt(page,2)
  await page.reload()
  await page.getByRole('tab',{name:'AI 对话'}).click()
  await panel.getByText(titles[0],{exact:true}).click()
  await expect(panel.getByText('已存入笔记')).toBeVisible()
  await expect(panel.getByRole('button',{name:'保存至笔记'})).toHaveCount(0)
  expect(writes).toHaveLength(2)
})
