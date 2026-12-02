import {randomUUID} from 'node:crypto'
import type {PersonalWorkbenchDetail, WorkbenchDirectoryPlan} from '../src/workbench/types'
import {expect, registerReader, test} from './authenticated'

const workbenches = '/api/personal-workbenches'

test('待确认工作台资料仅属于创建者，暂不显示目录且不进入 PDF 任务或平台馆藏', async ({page, request, playwright, baseURL}) => {
  const before = await (await request.get('/api/taxonomy')).json()
  const title = '视觉综述工作台 ' + randomUUID().slice(0,8)
  const requests: string[] = []
  page.on('request', outgoing => requests.push(new URL(outgoing.url()).pathname))

  await page.goto('/?account=1')
  await expect(page.getByRole('heading',{name:'最近的工作台'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'最近的综述精读'})).toBeVisible()
  await page.getByRole('button',{name:'创建我的工作台'}).click()
  const form = page.getByRole('dialog',{name:'创建我的工作台'})
  await expect(form.getByLabel('GitHub 链接')).toBeVisible()
  await expect(form.getByText('整理方式')).toHaveCount(0)
  await expect(form.getByRole('group',{name:'清单来源'})).toHaveCount(0)
  await form.getByLabel('标题',{exact:true}).fill(title)
  await form.getByLabel('简介',{exact:true}).fill('用于整理视觉跟踪方向的综述。')
  await form.getByLabel('要求',{exact:true}).fill('保留清单里的摘要和题录。')
  const pdf = await request.get('/api/sample.pdf')
  expect(pdf.ok()).toBe(true)
  const files = form.getByLabel('要求附件',{exact:true})
  await files.setInputFiles([
    {name:'vision.csv', mimeType:'text/csv',
      buffer:Buffer.from('title,url,year,category,abstract\nVision Tracking Survey,https://example.org/tracking,2025,运动分析,清单提供的跟踪综述摘要。\n')},
    {name:'参考.pdf', mimeType:'application/pdf', buffer:await pdf.body()},
    {name:'示意.png', mimeType:'image/png',
      buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jrKkAAAAASUVORK5CYII=','base64')},
  ])
  await files.setInputFiles({name:'可移除.txt',mimeType:'text/plain',buffer:Buffer.from('此文件不会提交。')})
  await form.getByRole('button',{name:'移除附件 可移除.txt'}).click()
  await expect(form.getByRole('list',{name:'已选附件'}).getByRole('listitem')).toHaveCount(3)
  await page.getByRole('button',{name:'创建工作台',exact:true}).click()
  await expect(page).toHaveURL(/\?workbench=/)
  await expect(page).toHaveTitle(title + ' · Chat2Flow')
  const id = new URL(page.url()).searchParams.get('workbench')!
  const detailResponse = await request.get(`${workbenches}/${id}`)
  expect(detailResponse.ok()).toBe(true)
  const detail = await detailResponse.json()
  expect(detail).toMatchObject({
    description:'用于整理视觉跟踪方向的综述。',instructions:'保留清单里的摘要和题录。',attachmentCount:3,
    paperCount:1,topicCount:0,directoryReady:false,topics:[],papers:[],
  })
  expect(detail.attachments.map((file:{name:string}) => file.name)).toEqual(['vision.csv','参考.pdf','示意.png'])
  await expect(page.getByRole('button',{name:'移除工作台'})).toHaveCount(0)
  await expect(page.getByRole('group',{name:'工作台综述气泡图'})).toHaveCount(0)
  await expect(page.getByText('Vision Tracking Survey',{exact:true})).toHaveCount(0)
  const previewPath = `${workbenches}/${id}/papers/p1/preview`
  expect((await request.get(previewPath)).status()).toBe(409)
  expect(requests.some(path => /^\/api\/(jobs(?:\/|$)|papers\/read$)|\.pdf$/i.test(path))).toBe(false)
  expect(await (await request.get('/api/taxonomy')).json()).toEqual(before)

  const other = await playwright.request.newContext({baseURL,storageState:{cookies:[],origins:[]}})
  try {
    expect((await other.get(`${workbenches}/${id}`)).status()).toBe(401)
    await registerReader(other)
    expect(await (await other.get(workbenches)).json()).toEqual([])
    expect((await other.get(`${workbenches}/${id}`)).status()).toBe(404)
    expect((await other.get(previewPath)).status()).toBe(404)
  } finally { await other.dispose() }

  await page.goto('/?account=1')
  await expect(page.getByRole('link',{name:new RegExp(title)})).toBeVisible()
  await page.getByRole('button',{name:`管理 ${title}`,exact:true}).click()
  await page.getByRole('button',{name:'更改',exact:true}).click()
  const edit = page.getByRole('dialog',{name:'更改工作台'})
  await expect(edit.getByLabel('简介')).toHaveValue('用于整理视觉跟踪方向的综述。')
  const newTitle = `${title} 更新`
  await edit.getByLabel('标题').fill(newTitle)
  await edit.getByLabel('简介').fill('改后的简介。')
  await edit.getByRole('button',{name:'保存'}).click()
  await expect(page.getByRole('heading',{name:newTitle,exact:true})).toBeVisible()
  expect(await (await request.get(`${workbenches}/${id}`)).json()).toMatchObject({title:newTitle,description:'改后的简介。'})
  await page.getByRole('button',{name:`管理 ${newTitle}`,exact:true}).click()
  await page.getByRole('button',{name:'删除',exact:true}).click()
  await page.getByRole('dialog',{name:'删除工作台'}).getByRole('button',{name:'删除工作台',exact:true}).click()
  await expect(page.getByRole('heading',{name:newTitle,exact:true})).toHaveCount(0)
  expect((await request.get(`${workbenches}/${id}`)).status()).toBe(404)
  await page.getByRole('link',{name:'精读综述',exact:true}).click()
  await expect(page).toHaveURL(/\/reader\.html\?upload=1/)
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('确认两级目录后生成带主题色的工作台地图、目录和综述预览', async ({page}) => {
  const id = randomUUID()
  const detailPath = `${workbenches}/${id}`
  const plans: WorkbenchDirectoryPlan[] = [
    {id:'topics',label:'按研究主题',description:'聚焦方法分支。',groups:[
      {label:'视觉方法',scope:'综述常用视觉模型。',children:[{label:'视觉识别',scope:'考察物体分类。'}]},
    ]},
    {id:'steps',label:'按研究流程',description:'覆盖设计与比较。',groups:[
      {label:'系统评测',scope:'归纳评测方法。',children:[{label:'测试基准',scope:'涵盖专用评测数据。'}]},
    ]},
  ]
  let snapshot: PersonalWorkbenchDetail = {
    id,title:'视觉研究目录',sourceUrl:null,createdAt:'2026-12-02T00:00:00Z',
    paperCount:1,topicCount:0,organization:'awaiting_selection',directoryReady:false,plans,topics:[],papers:[],
  }
  let confirmations = 0
  await page.route('**' + detailPath, route => route.fulfill({json:snapshot}))
  await page.route('**' + detailPath + '/plan', route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['x-csrf-token']).toBeTruthy()
    expect(route.request().postDataJSON()).toEqual({planId:'steps'})
    confirmations += 1
    snapshot = {...snapshot,organization:'queued',selectedPlanId:'steps',plans:[]}
    return route.fulfill({status:202,json:{organization:'queued'}})
  })

  await page.goto('/?workbench=' + id)
  await expect(page.getByRole('heading',{name:'选择目录方案'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'视觉识别'})).toBeVisible()
  await page.getByRole('radio',{name:/按研究流程/}).check()
  await expect(page.getByRole('heading',{name:'系统评测'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'测试基准'})).toBeVisible()
  expect(confirmations).toBe(0)
  await page.getByRole('button',{name:'确认方案并生成地图'}).click()
  await expect(page.getByText(/正在按已选方案归类综述/)).toBeVisible()
  await expect(page.getByRole('group',{name:'工作台综述气泡图'})).toHaveCount(0)
  await page.reload()
  await expect(page.getByText(/正在按已选方案归类综述/)).toBeVisible()

  snapshot = {...snapshot,organization:'semantic',directoryReady:true,topicCount:2,paperCount:2,
    topics:[
      {id:'evaluation',name:'系统评测',nameZh:'系统评测',number:'1',parentId:null,paperCount:1,directCount:0,children:[
        {id:'benchmarks',name:'测试基准',nameZh:'测试基准',number:'1.1',parentId:'evaluation',paperCount:1,directCount:1,children:[]},
      ]},
      {id:'methods',name:'视觉方法',nameZh:'视觉方法',number:'2',parentId:null,paperCount:1,directCount:1,children:[]},
    ],
    papers:[
      {id:'p1',title:'Vision Tracking Survey',year:2025,url:'',topics:['evaluation','benchmarks'],summary:'清单提供的跟踪综述摘要。'},
      {id:'p2',title:'Visual Methods Survey',year:2024,url:'',topics:['methods'],summary:'视觉方法清单摘要。'},
    ],
  }
  const chart = page.getByRole('group',{name:'工作台综述气泡图'})
  const evaluation = chart.getByRole('link',{name:/系统评测/})
  const evaluationBubble = evaluation.locator('circle')
  await expect(evaluationBubble).toHaveAttribute('fill','#8dd3c7')
  await expect(evaluationBubble).toHaveCSS('filter','none')
  await expect(chart.getByRole('link',{name:/视觉方法/}).locator('circle')).toHaveAttribute('fill','#ffffb3')
  const directoryDot = page.locator('.ex-directory-topic').filter({hasText:'系统评测'}).locator('i')
  await expect(directoryDot).toHaveCSS('background-color','rgb(141, 211, 199)')
  await expect(directoryDot).toHaveCSS('filter','none')
  await evaluation.press('Enter')
  const rootNode = page.locator('.local-topic-root[data-topic=evaluation]')
  await expect(rootNode).toHaveCSS('background-color','rgb(141, 211, 199)')
  await expect(rootNode).toHaveCSS('filter','none')
  const childNode = page.locator('.local-topic-child[data-topic=benchmarks]')
  await expect(childNode).toHaveCSS('border-left-color','rgb(141, 211, 199)')
  await expect(childNode).toHaveCSS('filter','none')
  await childNode.click()
  await page.getByRole('button',{name:'预览 Vision Tracking Survey',exact:true}).click()
  await expect(page.getByRole('complementary',{name:'综述预览'}).getByText('清单提供的跟踪综述摘要。')).toBeVisible()
  expect(confirmations).toBe(1)
})
