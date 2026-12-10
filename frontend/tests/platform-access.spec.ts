import {randomUUID} from 'node:crypto'
import {expect, test, type Page} from '@playwright/test'
import {registerReader} from './authenticated'
import {mockParsedSurvey, pdfAt} from './pdf'

const job = 'aaaabbbbccccdddd1111222233334444'
const bookmark = '/reader.html?job='+job+'&page=2#bookmark'

async function expectLogin(page:Page) {
  await expect(page.getByRole('heading',{name:'登录 Chat2Flow',exact:true})).toBeVisible()
  await expect(page).toHaveTitle('登录 · Chat2Flow')
  await expect(page.getByRole('textbox',{name:'用户名',exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'登录账户',exact:true})).toBeVisible()
  await expect(page.getByRole('searchbox',{name:'全局搜索'})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'上传 PDF'})).toHaveCount(0)
  await expect(page.getByRole('tab',{name:'AI 对话'})).toHaveCount(0)
}

test('访客从各入口只看到全屏登录，登录前不请求业务数据',async ({page,request,baseURL}) => {
  const calls:string[] = []
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (path.startsWith('/api/')) calls.push(path)
  })
  for (const url of ['/', '/account', '/explore', '/workbenches/test-workbench', '/reader/'+job, '/?account=1','/?q=RAG','/?view=tree&topic=rag', bookmark,
                     '/?job='+job+'&page=2','/fixtures/integration.html']) {
    if (url === bookmark) await page.setViewportSize({width:390,height:844})
    const start = calls.length
    await page.goto(url)
    await expectLogin(page)
    expect(page.url()).toBe(new URL(url,baseURL).href)
    expect(new Set(calls.slice(start))).toEqual(new Set(['/api/session']))
    const box = await page.getByRole('main').boundingBox()
    const viewport = page.viewportSize()!
    expect(box).toEqual({x:0,y:0,width:viewport.width,height:viewport.height})
  }
  for (const url of ['/api/taxonomy','/api/catalog/legacy/index','/api/jobs','/api/sample.pdf']) {
    expect((await request.get(url)).status(),url).toBe(401)
  }
})

test('在综述深链接注册，跨标签退出后仍可在原页登录继续阅读',async ({page,context,baseURL}) => {
  const username='platform_'+randomUUID()
  const password=randomUUID()
  await mockParsedSurvey(page,job,'平台登录深链接验收')
  await page.goto(bookmark)
  await expectLogin(page)
  await page.getByRole('button',{name:'注册',exact:true}).click()
  await page.getByLabel('用户名',{exact:true}).fill(username)
  await page.getByLabel('密码',{exact:true}).fill(password)
  await page.getByRole('button',{name:'注册并登录',exact:true}).click()
  await pdfAt(page,2)
  const target = new URL(bookmark,baseURL).href
  expect(page.url()).toBe(target)
  expect((await (await page.request.get('/api/session')).json()).username).toBe(username)

  const account = await context.newPage()
  await account.goto('/?account=1')
  await expect(account.getByText(username,{exact:true})).toBeVisible()
  await account.getByRole('button',{name:'退出登录',exact:true}).click()
  await expectLogin(account)
  await expectLogin(page)
  expect(page.url()).toBe(target)
  expect(account.url()).toBe(new URL('/?account=1',baseURL).href)

  await page.getByLabel('用户名',{exact:true}).fill(username)
  await page.getByLabel('密码',{exact:true}).fill(password)
  await page.getByRole('button',{name:'登录账户',exact:true}).click()
  await pdfAt(page,2)
  expect(page.url()).toBe(target)
  await page.reload()
  await pdfAt(page,2)
  await expect(page.getByRole('heading',{name:'登录 Chat2Flow'})).toHaveCount(0)
})

test('单入口阅读器复用当前 PDF，离开后释放并保留浏览器返回位置',async ({page})=>{
  const title='路由与阅读器生命周期'
  await mockParsedSurvey(page,job,title)
  const downloads:string[]=[]
  const errors:string[]=[]
  page.on('request',r=>{if (r.url().endsWith('/pdf')) downloads.push(r.url())})
  page.on('pageerror',error=>errors.push(error.message))
  await registerReader(page.request)
  await page.route('**/api/jobs/'+job+'/survey-map',route=>route.fulfill({json:{
    title,nodes:[],figures:[],mode:'extractive',canRefine:false,status:'ready',mapVersion:'test-v1',
  }}))
  await page.goto('/reader/'+job+'?page=2')
  await pdfAt(page,2)
  const initial=await page.locator('.knowledge-pdf embedpdf-viewer').elementHandle()
  const switches=page.getByRole('navigation',{name:'阅读视图'})
  await switches.getByRole('button',{name:'综述导图'}).click()
  await expect(page.getByRole('region',{name:'综述导图',exact:true})).toBeVisible()
  await expect(page.locator('.knowledge-pdf')).toBeHidden()
  await switches.getByRole('button',{name:'原文阅读'}).click()
  await pdfAt(page,2)
  expect(await initial!.evaluate(el=>el===document.querySelector('.knowledge-pdf embedpdf-viewer'))).toBe(true)
  expect(downloads).toHaveLength(1)
  // Record the navigation time origin to distinguish the SPA transition from a full reload.
  const timeOrigin=await page.evaluate(()=>performance.timeOrigin)
  const preview = page.waitForResponse(response => new URL(response.url()).pathname === '/api/surveys')
  await page.getByRole('link',{name:'知识地图',exact:true}).click()
  expect((await preview).status()).toBe(200)
  await expect(page.getByRole('heading',{name:'全局知识地图'})).toBeVisible()
  expect(await page.evaluate(()=>performance.timeOrigin)).toBe(timeOrigin)
  expect(await initial!.evaluate(el=>el.isConnected)).toBe(false)
  await page.goBack()
  await pdfAt(page,2)
  expect(downloads).toHaveLength(2)
  await expect(page).toHaveTitle(title+' · Chat2Flow')
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)
  expect(errors).toEqual([])
})
