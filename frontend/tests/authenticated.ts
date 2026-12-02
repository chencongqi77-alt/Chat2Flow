import {randomUUID} from 'node:crypto'
import {test as base, expect, type APIRequestContext} from '@playwright/test'

type ReaderState = Awaited<ReturnType<APIRequestContext['storageState']>>

export async function registerReader(api:APIRequestContext) {
  const credentials = {username:'pw_'+randomUUID(),password:randomUUID()}
  const session = await api.get('/api/session')
  expect(session.ok()).toBe(true)
  const headers = {'X-CSRF-TOKEN':(await session.json()).csrf}
  expect((await api.post('/api/session/register',{data:credentials,headers})).status()).toBe(201)
  expect((await api.post('/api/session/login',{form:credentials,headers})).status()).toBe(204)
  return credentials
}

// A worker's business tests use a real signed-in session. Its cookies remain in memory.
export const test = base.extend<{}, {readerState:ReaderState}>({
  readerState:[async ({playwright}, use, info) => {
    const api = await playwright.request.newContext({baseURL:info.project.use.baseURL})
    try {
      await registerReader(api)
      await use(await api.storageState())
    } finally { await api.dispose() }
  },{scope:'worker'}],
  storageState:async ({readerState},use) => use(readerState),
  request:async ({context},use) => use(context.request),
})
export {expect, type APIRequestContext, type Locator, type Page} from '@playwright/test'
