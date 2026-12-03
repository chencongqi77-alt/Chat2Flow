import {randomUUID} from 'node:crypto'
import {expect, test, type Page} from '@playwright/test'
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
  for (const url of ['/', '/?account=1','/?q=RAG','/?view=tree&topic=rag', bookmark,
                     '/?job='+job+'&page=2','/integration.html']) {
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
  for (const url of ['/api/taxonomy','/api/catalog/legacy/index','/api/jobs','/api/sample.pdf','/api/reading-examples']) {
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
