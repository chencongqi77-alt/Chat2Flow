import {createRoot} from 'react-dom/client'
import type {ReactNode} from 'react'
import {getJson, type Session} from '../api'
import {pageTitle, PRODUCT_NAME} from '../brand'
import {Credentials} from './AccountAccess'
import {accountChange, sessionExpired, setPlatformUser, notifyAccountChange} from './session'
import './platform-entry.css'

function EntryScreen({children,title = '登录 ' + PRODUCT_NAME}: {children:ReactNode; title?:string}) {
  return <main className="platform-entry">
    <section className="platform-entry-card" aria-labelledby="platform-login-title">
      <p className="platform-wordmark" lang="en">{PRODUCT_NAME}</p>
      <h1 id="platform-login-title">{title}</h1>
      {children}
    </section>
  </main>
}

const readSession = () => getJson<Session>('/api/session')

function reloadLocked() {
  document.documentElement.dataset.sessionChecking = ''
  window.location.reload()
}

function watchSession(username:string) {
  let checking:Promise<void> | undefined
  function verify() {
    if (checking) return checking
    checking = readSession().then(session => {
      if (session.username !== username) reloadLocked()
      else delete document.documentElement.dataset.sessionChecking
    }, () => {
      if ('sessionChecking' in document.documentElement.dataset) reloadLocked()
    }).finally(() => {checking = undefined})
    return checking
  }
  window.addEventListener(sessionExpired, reloadLocked)
  window.addEventListener('focus', verify)
  window.addEventListener('pagehide', event => {
    if (event.persisted) document.documentElement.dataset.sessionChecking = ''
  })
  window.addEventListener('pageshow', event => {
    if (event.persisted) void verify()
  })
}

export async function openPlatform(mount:()=>void|Promise<void>) {
  const host = document.getElementById('platform-gate')!
  const root = createRoot(host)
  window.addEventListener(accountChange, reloadLocked)
  window.addEventListener('storage', event => {
    if (event.key === accountChange) reloadLocked()
  })
  async function open() {
    root.render(<EntryScreen title={'正在打开 ' + PRODUCT_NAME}><p className="account-hint" role="status">正在确认登录状态…</p></EntryScreen>)
    try {
      const {username} = await readSession()
      if (!username) {
        document.title = pageTitle('登录')
        root.render(<EntryScreen><Credentials onAuthenticated={notifyAccountChange}/></EntryScreen>)
        return
      }
      setPlatformUser(username)
      watchSession(username)
    } catch (error) {
      root.render(<EntryScreen><div className="account-state">
        <p role="alert">{error instanceof Error ? error.message : '暂时无法确认登录状态。'}</p>
        <button type="button" onClick={open}>重新连接</button>
      </div></EntryScreen>)
      return
    }
    try {
      await mount()
      root.unmount()
      host.remove()
    } catch {
      root.render(<EntryScreen><div className="account-state">
        <p role="alert">平台暂时无法打开。</p>
        <button type="button" onClick={reloadLocked}>重新加载</button>
      </div></EntryScreen>)
    }
  }
  await open()
}
