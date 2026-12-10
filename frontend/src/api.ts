import {platformUser, sessionExpired} from './account/session'

export class ApiError extends Error {
  constructor(message:string, readonly status:number, readonly detail=message) { super(message) }
}

export function checkSessionResponse(response:Response) {
  if (response.status !== 401 || !response.url) return
  const {origin,pathname} = new URL(response.url)
  if (origin === location.origin && pathname.startsWith('/api/') && !pathname.startsWith('/api/session')) {
    window.dispatchEvent(new Event(sessionExpired))
  }
}

export async function checkResponse(response:Response, fallback = '请求失败') {
  checkSessionResponse(response)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const message = typeof body?.error === 'string' ? body.error : typeof body?.detail === 'string' ? body.detail : fallback
    throw new ApiError(message + '（HTTP ' + response.status + '）', response.status, message)
  }
}

export async function responseJson<T>(response:Response, fallback = '请求失败'):Promise<T> {
  await checkResponse(response, fallback)
  try {
    return await response.json()
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('服务未返回有效数据，请重试。')
    throw error
  }
}

export async function getJson<T>(path:string, signal?:AbortSignal):Promise<T> {
  return responseJson(await fetch(path, {signal, cache:'no-store'}))
}

export type Session = {username:string; csrf:string}

export function newRequestId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Private LAN origins can use getRandomValues without a secure context.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('')
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-')
}

export async function fetchWithSession(path:string, options:RequestInit, expectedUser?:string) {
  const session = await getJson<Session>('/api/session', options.signal ?? undefined)
  if (expectedUser !== undefined && expectedUser !== session.username) {
    window.dispatchEvent(new Event(sessionExpired))
    throw new ApiError('当前登录账户已变更，请重新登录。', 401)
  }
  const headers = new Headers(options.headers)
  headers.set('X-CSRF-TOKEN', session.csrf)
  return fetch(path, {...options, headers})
}

export async function postWithSession(path:string, payload:unknown, signal?:AbortSignal, expectedUser?:string) {
  const isForm = payload instanceof URLSearchParams
  return fetchWithSession(path, {
    method:'POST', signal,
    headers:{'Content-Type':isForm ? 'application/x-www-form-urlencoded' : 'application/json'},
    body:isForm ? payload : JSON.stringify(payload),
  }, expectedUser)
}

export async function sessionPost<T>(path:string, payload:unknown, signal?:AbortSignal, expectedUser = platformUser()):Promise<T> {
  return responseJson<T>(await postWithSession(path, payload, signal, expectedUser))
}
