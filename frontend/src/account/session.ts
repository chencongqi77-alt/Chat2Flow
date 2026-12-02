export const accountChange = 'kesearch.account-change'
export const sessionExpired = 'kesearch.session-expired'
let activeUser: string | undefined

export function setPlatformUser(username: string) {
  activeUser = username
}

export function platformUser() {
  if (!activeUser) throw new Error('需要登录后进入平台。')
  return activeUser
}

export function notifyAccountChange() {
  window.dispatchEvent(new Event(accountChange))
  try { localStorage.setItem(accountChange, String(Date.now())) } catch { /* Storage is optional. */ }
}
