export async function responseJson<T>(response:Response, fallback = '请求失败'):Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const message = typeof body?.error === 'string' ? body.error : fallback
    throw new Error(message + '（HTTP ' + response.status + '）')
  }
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

export async function sessionPost<T>(path:string, payload:unknown, signal?:AbortSignal):Promise<T> {
  const session = await fetch('/api/session', {cache:'no-store',signal})
  if (!session.ok) throw new Error('无法连接阅读服务，请重试。')
  const {csrf} = await session.json()
  const response = await fetch(path, {
    method:'POST', signal,
    headers:{'X-CSRF-TOKEN':csrf, 'Content-Type':'application/json'},
    body:JSON.stringify(payload),
  })
  return responseJson<T>(response)
}
