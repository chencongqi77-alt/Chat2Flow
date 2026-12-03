import {expect, test} from './authenticated'
import type {SurveyMap} from '../src/reading/surveyMap'

test('导图在桌面和手机上限制长标题的显示行数，文献与概念全名可用键盘查看', async ({page})=>{
  const id='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
  const prefix='/api/jobs/'+id
  const title='A comparative survey of efficient architectures and training methods for multilingual retrieval systems'
  const label='Efficient training and evaluation of multilingual retrieval systems across languages and application domains'
  const paper='Cross-lingual transfer learning for the evaluation of retrieval systems in low-resource domains'
  const printedMethod='LLM-Augmenter'
  const methodPaper='Augmenting language models with external knowledge and automated feedback'
  const parentLabel='Retrieval methods'
  const parentPaper='A study of retrieval methods'
  const evidence={kind:'text' as const,sectionId:'methods',page:1,blockIndex:0,text:label}
  const map:SurveyMap={title,figures:[],mode:'agent',status:'ready',canRefine:false,
    nodes:[{id:'retrieval',parentId:null,label:parentLabel,relation:'研究主题',origin:'inferred',evidence:[evidence],
      papers:[{referenceId:'overview',title:parentPaper,evidence}]},
      {id:'methods',parentId:'retrieval',label,relation:'研究主题',origin:'inferred',evidence:[evidence],
      papers:[{referenceId:'study',title:paper,evidence},
        {referenceId:'method',title:methodPaper,origin:'figure',methodLabel:printedMethod,evidence:{...evidence,kind:'figure'}}]}]}
  await page.route('**'+prefix,route=>route.fulfill({json:{id,title,status:'ready',has_pdf:true,has_reader:true}}))
  await page.route('**'+prefix+'/outline',route=>route.fulfill({json:{pages:1,sections:[]}}))
  await page.route('**'+prefix+'/reading-citations',route=>route.fulfill({json:{blocks:[],sections:{},references:{}}}))
  await page.route('**'+prefix+'/research-evolution?*',route=>route.fulfill({json:{works:[],undatedCount:0,resourceCount:0}}))
  await page.route('**'+prefix+'/architecture-reading**',route=>route.fulfill({json:{status:'unavailable'}}))
  await page.route('**'+prefix+'/survey-map',route=>{
    expect(route.request().method()).toBe('GET')
    return route.fulfill({json:map})
  })
  for (const width of [1540,390]) {
    await page.setViewportSize({width,height:900})
    await page.goto('/reader.html?job='+id+'&tab=references&concept=methods')
    const graph=page.getByRole('region',{name:'综述导图',exact:true})
    const titles=graph.locator('button strong')
    await expect(titles).toHaveCount(6)
    for (const heading of await titles.all()) {
      const lines=await heading.evaluate(el=>el.clientHeight/parseFloat(getComputedStyle(el).lineHeight))
      expect(lines).toBeGreaterThan(0)
      expect(lines).toBeLessThanOrEqual(2.05)
    }
    const concept=graph.getByRole('button',{name:label,exact:true})
    const papers=graph.getByRole('group',{name:label+' 的关联文献',exact:true})
    const parentPapers=graph.getByRole('group',{name:parentLabel+' 的关联文献',exact:true})
    const directPaper=parentPapers.getByRole('button',{name:'查看文献依据：'+parentPaper,exact:true})
    await expect(directPaper).toHaveAttribute('data-parent','retrieval')
    await expect(concept).toHaveAttribute('title',label)
    await expect(concept).toHaveAttribute('aria-expanded','true')
    await concept.click()
    await expect(papers).toHaveCount(0)
    await expect(concept).toHaveAttribute('aria-expanded','false')
    await expect(page.getByRole('navigation',{name:'阅读视图'}).getByRole('status')).toContainText('Agent 已核对')
    await expect(concept).toHaveAttribute('aria-expanded','false')
    await expect(papers).toHaveCount(0)
    await expect(directPaper).toBeVisible()
    await concept.focus()
    await concept.press('Enter')
    await expect(concept).toHaveAttribute('aria-expanded','true')
    await expect(concept).toHaveAccessibleName(label)
    const reference=graph.getByRole('button',{name:'查看文献依据：'+printedMethod,exact:true})
    await expect(reference.locator('strong')).toHaveText(printedMethod)
    await expect(reference).toHaveAccessibleDescription(methodPaper)
    await reference.focus()
    await reference.press('Enter')
    await expect(reference).toHaveAttribute('aria-current','true')
    await expect(reference).toHaveAttribute('title',printedMethod+'\n'+methodPaper)
    await expect(reference).toContainText('原图示例')
    if (width>860) {
      await directPaper.focus()
      await directPaper.press('Enter')
      await expect(directPaper).toHaveAccessibleName('查看文献依据：'+parentPaper)
      await expect(directPaper).toHaveAttribute('aria-current','true')
      await expect(papers).toHaveCount(0)
    }
  }
})
