import {expect, test} from '@playwright/test'
import {pdfAt, ragSurveyJob as surveyJob, requireRagSurvey} from './pdf'

const reader = '/reader.html?job=' + surveyJob

test.beforeEach(requireRagSurvey)

test('访客直接提问，可以从真实摘录回到 PDF', async ({page, request}) => {
  await page.goto(reader)
  const questions = page.getByRole('tab', {name:'问答'})
  await questions.click()
  const panel = page.getByRole('tabpanel', {name:'问答'})
  await expect(panel.getByRole('button', {name:/登录/})).toHaveCount(0)
  await expect(panel.getByText('输入论文中的术语，查找相关原文和页码。')).toHaveCount(0)
  await panel.getByRole('textbox').fill('RAGAs')
  const response = page.waitForResponse(r =>
    new URL(r.url()).pathname === '/api/jobs/' + surveyJob + '/questions' && r.request().method() === 'POST')
  await panel.getByRole('button', {name:'查找原文证据'}).click()
  const answer = await response
  await expect(questions).toHaveAttribute('aria-selected', 'true')
  if (answer.status() === 503 && process.env.REQUIRE_PAGEINDEX !== '1') {
    const status = await (await request.get('/api/status')).json()
    expect(status.pageindex.status).not.toBe('up')
    await expect(panel.getByRole('alert')).toContainText('PageIndex')
    return
  }
  expect(answer.status()).toBe(200)
  const evidence = panel.getByRole('listitem').filter({has:page.getByRole('button', {name:'查看 PDF 第 14 页'})})
  await expect(evidence.getByRole('blockquote')).toContainText(/RAGAs/i)
  await evidence.getByRole('button').click()
  await pdfAt(page, 14)
})

test('访客翻译在同一标签展示错误和译文，重试保留输入', async ({page}) => {
  const source = 'Pretraining originated from transfer learning.'
  const result = '预训练起源于迁移学习。'
  const requests:string[] = []
  page.on('request', request => {
    if (request.method() === 'POST') requests.push(new URL(request.url()).pathname)
  })
  const path = '/api/jobs/' + surveyJob + '/translation'
  let attempts = 0
  await page.route('**' + path, route => {
    expect(route.request().postDataJSON()).toEqual({text:source})
    expect(route.request().headers()['x-csrf-token']).toBeTruthy()
    attempts++
    return attempts === 1 ? route.fulfill({status:401, json:{error:'翻译服务暂不可用'}})
      : route.fulfill({json:{text:result}})
  })

  await page.goto(reader)
  const translation = page.getByRole('tab', {name:'翻译'})
  await page.getByRole('tab', {name:'引用'}).press('ArrowRight')
  await expect(translation).toBeFocused()
  const panel = page.getByRole('tabpanel', {name:'翻译'})
  const input = panel.getByRole('textbox')
  const submit = panel.getByRole('button', {name:'翻译成中文'})
  await input.fill(source)
  await submit.click()
  await expect(panel.getByRole('alert')).toBeVisible()
  await expect(translation).toHaveAttribute('aria-selected','true')
  await expect(input).toHaveValue(source)
  await submit.click()
  await expect(panel.getByText(result, {exact:true})).toBeVisible()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expect(translation).toHaveAttribute('aria-selected','true')
  expect(requests).toEqual([path, path])

  await page.getByRole('tab', {name:'引用'}).click()
  await translation.click()
  await expect(input).toHaveValue(source)
  await expect(panel.getByText(result, {exact:true})).toBeVisible()
})
