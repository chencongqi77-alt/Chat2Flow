import {useState, type FormEvent} from 'react'
import {checkResponse, postWithSession} from '../api'
import {notifyAccountChange} from './session'
import './account.css'

export function Credentials({onAuthenticated}:{onAuthenticated:()=>void}) {
  const [register, setRegister] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event:FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    const name = username.trim()
    let registered = false
    try {
      if (register) {
        const response = await postWithSession('/api/session/register', {username:name,password})
        await checkResponse(response, '注册失败，请重试')
        registered = true
      }
      const login = await postWithSession('/api/session/login', new URLSearchParams({username:name,password}))
      await checkResponse(login, login.status === 401 ? '用户名或密码有误' : '登录失败，请重试')
      setPassword('')
      onAuthenticated()
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '账户服务暂时不可用'
      if (registered) setRegister(false)
      setError((registered ? '账号已创建，请重新登录。' : '') + message)
    } finally {
      setBusy(false)
    }
  }

  return <form className="account-form" onSubmit={submit}>
    <div className="account-modes" role="group" aria-label="账户操作">
      {[false,true].map(mode => <button type="button" key={String(mode)} aria-pressed={register===mode} disabled={busy}
        onClick={() => { setRegister(mode); setPassword(''); setError('') }}>{mode ? '注册' : '登录'}</button>)}
    </div>
    <label>用户名
      <input name="username" autoComplete="username" value={username} required maxLength={48} minLength={register ? 2 : 1}
        onChange={event => setUsername(event.target.value)} disabled={busy}/>
    </label>
    <label>密码
      <input name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'} value={password}
        required minLength={register ? 8 : 1} onChange={event => setPassword(event.target.value)} disabled={busy}/>
    </label>
    {register && <p className="account-hint">用户名可用字母、数字、点、下划线或短横线。密码至少 8 个字符，最多 72 字节。</p>}
    {error && <p role="alert" className="account-error">{error}</p>}
    <button type="submit" className="account-primary" disabled={busy || !username.trim() || !password}>
      {busy ? '正在提交…' : register ? '注册并登录' : '登录账户'}
    </button>
  </form>
}

export function SignOut({username}:{username:string}) {
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  async function logout() {
    setBusy(true)
    setError('')
    try {
      await checkResponse(await postWithSession('/api/session/logout', {}, undefined, username), '退出失败')
      notifyAccountChange()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '退出失败，请重试。')
    } finally { setBusy(false) }
  }
  return <div className="account-signed">
    <p>{username}</p>
    <button type="button" disabled={busy} onClick={logout}>{busy ? '正在退出…' : '退出登录'}</button>
    {error && <p role="alert" className="account-error">{error}</p>}
  </div>
}
