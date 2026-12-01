import {dragGraphNode} from './graphDrag'
import { expect, test } from '@playwright/test'
import { performance } from 'node:perf_hooks'

const topic = 'comprehensive-surveys'
const sample = 'doi:10.1109/access.2024.3365742'
const url = '/?' + new URLSearchParams({topicId:topic,references:sample})
test('真实出版社书目按组与游标翻页、检索、查看标识', async ({page,request},info) => {
  const response = await request.get('/api/references/groups',{params:{surveyId:sample}})
  expect(response.ok()).toBeTruthy()
  const overview = await response.json()
  test.skip(overview.status === 'missing','此环境尚未缓存指定 DOI 的出版社书目')
  const group = overview.groups.find((g:{count:number})=>g.count>12)
  expect(group).toBeTruthy()
  const stale=await request.get('/api/references',{params:{surveyId:sample,version:'obsolete'}})
  expect(stale.status()).toBe(409)
  const requests: string[] = []
  page.on('request', r=>{if (r.url().includes('/api/references?')) requests.push(r.url())})
  await page.goto(url)
  const panel = page.getByRole('region',{name:'引用图谱'})
  await expect(panel.locator('.ref-group-list')).toBeVisible()
  expect(requests).toHaveLength(0)
  await panel.locator('.ref-group-list button').filter({hasText:group.label}).first().click()
  const first = panel.locator('.ref-results li button').first()
  await expect(first).toBeVisible()
  const card = panel.locator('.react-flow__node[data-id^="r:"]').first()
  const cardId = await card.getAttribute('data-id')
  await dragGraphNode(card,12,8,panel.locator('.react-flow__edge[data-id="selected|'+cardId+'"] .react-flow__edge-path'))
  await expect(panel.getByRole('complementary',{name:'引用详情'})).toHaveCount(0)
  const title = await first.textContent() || ''
  await panel.getByRole('button',{name:'下一页',exact:true}).click()
  await expect(first).not.toHaveText(title)
  await panel.getByRole('button',{name:'上一页',exact:true}).click()
  await expect(first).toHaveText(title)
  await first.click()
  await expect(panel.getByRole('complementary',{name:'引用详情'})).toBeVisible()
  await page.screenshot({path:info.outputPath('references-real.png')})
  await panel.getByRole('searchbox').fill('no-ref-matches-0101200')
  await panel.getByRole('button',{name:'检索书目',exact:true}).click()
  await expect(panel.getByText('没有符合条件的书目。')).toBeVisible()
  expect(requests.every(r => Number(new URL(r).searchParams.get('limit')) <= 20)).toBeTruthy()
})

test('隔离的八百条引用压力用例保持节点预算及页间响应',async({page},info)=>{
  const size=800
  await page.route('**/api/references/groups?*', route=>route.fulfill({json:{
    title:'性能测试专用样本',total:size,status:'ready',groups:[{id:'year:sample',label:'测试分组',count:size}],
  }}))
  let maxPayload=0
  await page.route('**/api/references?*',route=>{
    const params=new URL(route.request().url()).searchParams
    const after=Number(params.get('after')), limit=Number(params.get('limit'))
    const items=Array.from({length:Math.min(limit,size-after)},(_,j)=>({
      ordinal:after+j+1,targetId:'fixture-'+(after+j),title:'压力测试文献 '+(after+j+1),entry:'仅用于自动化测试',evidence:[],groupLabel:'测试分组',
    }))
    maxPayload=Math.max(maxPayload,items.length)
    return route.fulfill({json:{items,total:size,nextCursor:after+items.length<size?after+items.length:null}})
  })
  await page.goto(url)
  const panel=page.getByRole('region',{name:'引用图谱'})
  await expect(panel.locator('.ref-group-list')).toBeVisible()
  await panel.locator('.ref-group-list button').click()
  const nodes=panel.locator('.react-flow__node')
  await expect(nodes).toHaveCount(14)
  await page.evaluate(()=>{
    performance.clearMarks('reference-start');performance.mark('reference-start')
    const collector=new PerformanceObserver(list=>{
      for (const entry of list.getEntries()) performance.measure('reference-long-task',
        {start:entry.startTime,end:entry.startTime+entry.duration})
    })
    collector.observe({type:'longtask'})
    addEventListener('pagehide',()=>collector.disconnect(),{once:true})
  })
  const samples:number[]=[]
  for(let i=1;i<=5;i++){
    const at=performance.now()
    await panel.getByRole('button',{name:'下一页',exact:true}).click()
    await expect(panel.locator('.ref-results button').first()).toContainText('压力测试文献 '+(i*12+1))
    await expect(nodes).toHaveCount(14)
    await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
    samples.push(Math.round(performance.now()-at))
  }
  expect(maxPayload).toBe(12)
  const longTasks=await page.evaluate(()=>performance.getEntriesByName('reference-long-task')
    .filter(e=>e.startTime>=performance.getEntriesByName('reference-start')[0].startTime).map(e=>Math.round(e.duration)))
  const metrics={total:size,maxVisibleNodes:await nodes.count(),maxPayload,clickToTwoPaintsMs:samples,mainThreadTasksOver50ms:longTasks}
  console.log('References pressure',JSON.stringify(metrics))
  await info.attach('references-pressure.json',{body:JSON.stringify(metrics),contentType:'application/json'})
  await panel.locator('.ref-results button').first().click()
  await expect(panel.getByRole('link',{name:'按题名检索'})).toHaveAttribute('href',
    'https://scholar.google.com/scholar?' + new URLSearchParams({q:'压力测试文献 61'}))
})


test('只有已入库的真实反向引用才开启 Cited By',async({page,request})=>{
  const r=await (await request.get('/api/references/groups',{params:{surveyId:sample}})).json()
  test.skip(r.status==='missing','本机尚未缓存出版社书目')
  let cursor=0, target=''
  do {
    const p=await (await request.get('/api/references',{params:{surveyId:sample,limit:40,after:cursor}})).json()
    target=p.items.find((row:{catalogId?:string})=>row.catalogId)?.catalogId || ''
    cursor=p.nextCursor || 0
  } while (!target && cursor)
  expect(target).toBeTruthy()
  const data=await (await request.get('/api/references/cited-by',{params:{surveyId:target}})).json()
  expect(data.items.some((i:{id:string})=>i.id===sample)).toBeTruthy()
  await page.goto('/?'+new URLSearchParams({q:target,references:target}))
  await page.locator('.ref-incoming summary').click()
  await expect(page.locator('.ref-incoming li a').first()).toBeVisible()
  const next=await page.locator('.ref-incoming li a').first().getAttribute('href')
  expect(new URL(next!,page.url()).searchParams.get('references')).toBe(data.items[0].id)
})
