import {expect, test} from './authenticated'
import {ragSurveyJob, requireRagSurvey} from './pdf'

test('登录读者可通过按页问答接口取得真实摘录和物理页码', async ({request}) => {
  await requireRagSurvey({request})
  const session = await request.get('/api/session')
  expect(session.ok()).toBeTruthy()
  const {csrf, username} = await session.json()
  expect(username).toBeTruthy()
  const answer = await request.post('/api/jobs/' + ragSurveyJob + '/questions', {
    headers:{'X-CSRF-TOKEN':csrf},
    data:{question:'RAGAs'},
  })
  if (answer.status() === 503 && process.env.REQUIRE_PAGEINDEX !== '1') {
    const status = await (await request.get('/api/status')).json()
    expect(status.pageindex.status).not.toBe('up')
    expect((await answer.json()).error).toContain('PageIndex')
    return
  }
  expect(answer.status()).toBe(200)
  const {evidence} = await answer.json()
  expect(evidence).toEqual(expect.arrayContaining([
    expect.objectContaining({page:14, text:expect.stringMatching(/RAGAs/i)}),
  ]))
})
