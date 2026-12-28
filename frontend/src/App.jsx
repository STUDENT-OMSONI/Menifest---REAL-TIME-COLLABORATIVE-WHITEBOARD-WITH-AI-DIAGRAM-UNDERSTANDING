import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import Lobby from './components/Lobby.jsx'
import Login from './components/Login.jsx'
import Logo from './components/Logo.jsx'
import { authMe, googleExchange, logout as apiLogout } from './lib/api.js'
import { authToken, authUser, clearAuth, saveAuth } from './lib/session.js'

const Board = lazy(() => import('./components/Board.jsx'))

const parse = () => {
  if (location.hash === '#/login') return { view: 'login', room: null, mode: '' }
  const m = location.hash.match(/^#\/b\/([a-z0-9-]{4,40})/)
  if (!m) return { view: 'lobby', room: null, mode: '' }
  const q = location.hash.indexOf('?')
  const params = new URLSearchParams(q >= 0 ? location.hash.slice(q + 1) : '')
  return { view: 'board', room: m[1], mode: params.get('mode') || '' }
}

const hashParams = () => {
  const q = location.hash.indexOf('?')
  return new URLSearchParams(q >= 0 ? location.hash.slice(q + 1) : '')
}

export default function App() {
  const [route, setRoute] = useState(parse)
  const [account, setAccount] = useState(authUser)
  const [checking, setChecking] = useState(() => Boolean((!authUser() && authToken()) || hashParams().get('google_code')))
  const [authError, setAuthError] = useState(() => hashParams().get('auth_error') || '')
  const pendingHash = useRef(location.hash && !location.hash.startsWith('#/login') && !location.hash.includes('google_code=') && !location.hash.includes('auth_error=') ? location.hash : '#/')
  const exchangedCode = useRef('')

  const completeGoogleCallback = () => {
    const params = hashParams()
    const gCode = params.get('google_code')
    const gErr = params.get('auth_error')
    if (gErr) {
      setAuthError(gErr)
      history.replaceState(null, '', '#/')
      setChecking(false)
      return true
    }
    if (gCode) {
      if (exchangedCode.current === gCode) return true
      exchangedCode.current = gCode
      setChecking(true)
      let savedDest = params.get('next') || '#/'
      if (!params.get('next')) {
        try {
          savedDest = sessionStorage.getItem('manifest.pending_hash') || '#/'
        } catch { /* ignore */ }
      }
      try { sessionStorage.removeItem('manifest.pending_hash') } catch { /* ignore */ }
      const dest = savedDest && savedDest.startsWith('#/') && savedDest !== '#/login' ? savedDest : '#/'
      googleExchange(gCode)
        .then((res) => {
          saveAuth(res.token, res.user)
          setAuthError('')
          setAccount(res.user)
          history.replaceState(null, '', dest)
          setRoute(parse())
        })
        .catch((err) => {
          setAuthError(err.message || 'Could not complete Google sign-in.')
          history.replaceState(null, '', '#/')
          setRoute(parse())
        })
        .finally(() => setChecking(false))
      return true
    }
    return false
  }

  useEffect(() => {
    const h = () => {
      if (completeGoogleCallback()) return
      const next = parse()
      if (!authToken() && location.hash && location.hash !== '#/login' && !location.hash.includes('google_code=') && !location.hash.includes('auth_error=')) {
        pendingHash.current = location.hash
      }
      setRoute(next)
    }
    window.addEventListener('hashchange', h)
    return () => window.removeEventListener('hashchange', h)
  }, [])

  useEffect(() => {
    if (completeGoogleCallback()) return

    const t = authToken()
    if (!t) {
      clearAuth()
      setAccount(null)
      setChecking(false)
      return
    }
    authMe(t)
      .then(({ user }) => { saveAuth(t, user); setAccount(user) })
      .catch((err) => {
        if (err.status === 401) {
          clearAuth()
          setAccount(null)
        }
      })
      .finally(() => setChecking(false))
  }, [])

  const go = (r) => { location.hash = `#/b/${r}` }

  useEffect(() => {
    if (!account || route.view === 'board') return undefined
    const prefetch = () => { import('./components/Board.jsx').catch(() => {}) }
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      const id = window.requestIdleCallback(prefetch, { timeout: 1500 })
      return () => window.cancelIdleCallback(id)
    }
    const t = setTimeout(prefetch, 800)
    return () => clearTimeout(t)
  }, [account, route.view])

  const handleSuccess = (user) => {
    setAuthError('')
    setAccount(user)
    const dest = pendingHash.current && pendingHash.current !== '#/login' ? pendingHash.current : '#/'
    pendingHash.current = '#/'
    if (location.hash !== dest) location.hash = dest
  }

  const handleLogout = () => {
    const t = authToken()
    if (t) apiLogout(t)
    clearAuth()
    setAccount(null)
    setAuthError('')
    pendingHash.current = '#/'
    location.hash = '#/login'
  }

  const deskFallback = (
    <div className="lobby">
      <div className="lobby-shell">
        <header className="lobby-nav">
          <div className="lobby-brand"><Logo /></div>
        </header>
        <main className="auth-stage">
          <p className="auth-sub">Opening your drafting desk…</p>
        </main>
      </div>
    </div>
  )

  if (checking) return deskFallback

  if (!account) return <Login onSuccess={handleSuccess} initialError={authError} pendingHash={pendingHash.current} />
  if (route.view === 'login') {
    location.hash = '#/'
    return <Lobby go={go} account={account} onLogout={handleLogout} />
  }
  if (route.view === 'board') {
    return (
      <Suspense fallback={deskFallback}>
        <Board key={route.room} room={route.room} mode={route.mode} go={go} account={account} />
      </Suspense>
    )
  }
  return <Lobby go={go} account={account} onLogout={handleLogout} />
}
