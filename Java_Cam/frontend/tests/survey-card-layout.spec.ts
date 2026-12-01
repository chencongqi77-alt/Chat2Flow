import {expect, test} from '@playwright/test'
import type {SurveyMap} from '../src/reading/surveyMap'

test('导图在桌面和手机上限制长标题的显示行数，文献与概念全名可用键盘查看', async ({page})=>{
  const id='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
  const prefix='/api/jobs/'+id
  const title='A comparative survey of efficient architectures and training methods for multilingual retrieval systems'
  const label='Efficient training and evaluation of multilingual retrieval systems across languages and application domains'
  const paper='Cross-lingual transfer learning for the evaluation of retrieval systems in low-resource domains'
  const evidence={kind:'text' as const,sectionId:'methods',page:1,blockIndex:0,text:label}
  const map:SurveyMap={title,figures:[],mode:'agent',status:'ready',canRefine:false,
    nodes:[{id:'methods',parentId:null,label,relation:'研究主题',origin:'inferred',evidence:[evidence],
      papers:[{referenceId:'study',title:paper,evidence}]}]}
  await page.route('**/api/session',route=>route.fulfill({json:{csrf:'fixture'}}))
  await page.route('**'+prefix,route=>route.fulfill({json:{id,title,status:'ready',has_pdf:true,has_reader:true}}))
  await page.route('**'+prefix+'/outline',route=>route.fulfill({json:{pages:1,sections:[]}}))
  await page.route('**'+prefix+'/reading-citations',route=>route.fulfill({json:{blocks:[],sections:{},references:{}}}))
  await page.route('**'+prefix+'/survey-map',route=>route.fulfill({json:map}))
  for (const width of [1540,390]) {
    await page.setViewportSize({width,height:900})
    await page.goto('/reader.html?job='+id+'&tab=references')
    const graph=page.getByRole('region',{name:'综述导图',exact:true})
    const titles=graph.locator('button strong')
    await expect(titles).toHaveCount(3)
    for (const heading of await titles.all()) {
      const lines=await heading.evaluate(el=>el.clientHeight/parseFloat(getComputedStyle(el).lineHeight))
      expect(lines).toBeGreaterThan(0)
      expect(lines).toBeLessThanOrEqual(2.05)
    }
    const concept=graph.getByRole('button',{name:label,exact:true})
    await expect(concept).toHaveAttribute('title',label)
    await concept.focus()
    await concept.press('Enter')
    const panel=page.getByRole('region',{name:'概念依据'})
    if(width>860) await expect(panel.getByRole('heading',{name:label,exact:true})).toBeVisible()
    const reference=graph.getByRole('button',{name:'查看文献依据：'+paper,exact:true})
    await reference.focus()
    await reference.press('Enter')
    await expect(panel.getByRole('heading',{name:paper,exact:true})).toBeVisible()
  }
})
