import { useEffect, useState } from 'react'
import { health as apiHealth, login as apiLogin, register as apiRegister } from '../lib/api.js'
import { INKS, saveAuth } from '../lib/session.js'
import Logo from './Logo.jsx'

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5c-.3 1.5-1.1 2.8-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-3l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.8-5H1.2v3.1C3.2 21.3 7.3 24 12 24z" />
      <path fill="#FBBC05" d="M5.2 14.2c-.2-.7-.4-1.4-.4-2.2s.2-1.5.4-2.2V6.7H1.2C.4 8.3 0 10.1 0 12s.4 3.7 1.2 5.3l4-3.1z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4C18 1.2 15.2 0 12 0 7.3 0 3.2 2.7 1.2 6.7l4 3.1c1-2.9 3.7-5 6.8-5z" />
    </svg>
  )
}

export default function Login({ onSuccess, initialError = '', pendingHash = '#/' }) {
  const [mode, setMode] = useState('login') // 'login' | 'register'
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [color, setColor] = useState(INKS[0])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(initialError)
  const [googlePasswordPrompt, setGooglePasswordPrompt] = useState(false)
  const [infoNote, setInfoNote] = useState('')
  const [googleReady, setGoogleReady] = useState(false)

  useEffect(() => {
    setError(initialError)
    setGooglePasswordPrompt(false)
  }, [initialError])

  useEffect(() => {
    apiHealth().then((h) => setGoogleReady(Boolean(h?.google))).catch(() => {})
  }, [])

  const switchMode = (next) => {
    setMode(next)
    setError('')
    setGooglePasswordPrompt(false)
    setInfoNote('')
  }

  const startGoogle = () => {
    const dest = pendingHash && pendingHash !== '#/login' && !pendingHash.includes('google_code=')
      ? pendingHash
      : (location.hash && location.hash !== '#/login' && !location.hash.includes('google_code=') ? location.hash : '#/')
    try {
      sessionStorage.setItem('manifest.pending_hash', dest)
    } catch { /* ignore */ }
    location.href = `/api/auth/google/start?next=${encodeURIComponent(dest)}`
  }

  const openSetPassword = () => {
    const guessed = (email.split('@')[0] || '').replace(/[._-]+/g, ' ').trim()
    if (!name.trim() && guessed.length >= 2) {
      setName(guessed.slice(0, 40))
    }
    setMode('register')
    setError('')
    setGooglePasswordPrompt(false)
    setInfoNote('Confirm your display name and click Create account to add this password to your Google account.')
  }

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    setGooglePasswordPrompt(false)
    setInfoNote('')
    setBusy(true)
    try {
      const res = mode === 'login'
        ? await apiLogin({ email, password })
        : await apiRegister({ name, email, password, color })
      saveAuth(res.token, res.user)
      onSuccess(res.user)
    } catch (err) {
      const msg = err.message || 'Could not sign in.'
      setError(msg)
      if (mode === 'login' && msg.toLowerCase().includes('created with google')) {
        setGooglePasswordPrompt(true)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="lobby">
      <div className="lobby-shell">
        <header className="lobby-nav">
          <div className="lobby-brand" aria-label="Manifest">
            <Logo />
          </div>
          <div className="lobby-nav-right">
            <span className="auth-badge">Sign in required</span>
          </div>
        </header>

        <main className="auth-stage">
          <section className="auth-card" aria-label={mode === 'login' ? 'Sign in' : 'Create account'}>
            <div className="auth-tabs" role="tablist" aria-label="Account action">
              <button type="button" role="tab" aria-selected={mode === 'login'}
                className={mode === 'login' ? 'on' : ''} onClick={() => switchMode('login')}>
                Sign in
              </button>
              <button type="button" role="tab" aria-selected={mode === 'register'}
                className={mode === 'register' ? 'on' : ''} onClick={() => switchMode('register')}>
                Create account
              </button>
            </div>

            <h1>{mode === 'login' ? 'Welcome back.' : 'Claim your drafting desk.'}</h1>
            <p className="auth-sub">
              {mode === 'login'
                ? 'pick up right where your sketches left off'
                : 'your name and ink colour follow you onto every board'}
            </p>

            {error && (
              <div className="auth-error" role="alert">
                <span>{error}</span>
                {googlePasswordPrompt && (
                  <button type="button" className="auth-error-cta" onClick={openSetPassword}>
                    Use this password to finish setup &rarr;
                  </button>
                )}
              </div>
            )}
            {infoNote && <div className="auth-note">{infoNote}</div>}

            {googleReady && (
              <>
                <button type="button" className="btn wide auth-google" onClick={startGoogle} disabled={busy}>
                  <GoogleIcon />
                  Continue with Google
                </button>
                <div className="auth-or"><span>or with email</span></div>
              </>
            )}

            <form onSubmit={submit} className="auth-form">
              {mode === 'register' && (
                <label className="field">
                  Display name
                  <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Om Soni"
                    required minLength={2} maxLength={40} autoFocus />
                </label>
              )}

              <label className="field">
                Email address
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com" required autoComplete="email" autoFocus={mode === 'login'} />
              </label>

              <label className="field">
                Password
                <div className="pw-wrap">
                  <input type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'register' ? 'At least 6 characters' : 'Your password'}
                    required minLength={mode === 'register' ? 6 : undefined}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
                  <button type="button" className="pw-toggle" onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}>
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              </label>

              {mode === 'register' && (
                <div className="field">
                  <span>Cursor ink</span>
                  <div className="inks">
                    {INKS.map((c) => (
                      <button type="button" key={c} className={color === c ? 'on' : ''} style={{ background: c }}
                        aria-label={`Ink ${c}`} onClick={() => setColor(c)} />
                    ))}
                  </div>
                </div>
              )}

              <button type="submit" className="btn btn-primary btn-lg wide auth-submit" disabled={busy}>
                {busy
                  ? (mode === 'login' ? 'Signing in…' : 'Creating account…')
                  : (mode === 'login' ? 'Sign in' : 'Create account')}
              </button>
            </form>

            <div className="auth-foot">
              {mode === 'login' ? (
                <button type="button" className="auth-switch" onClick={() => switchMode('register')}>
                  New to Manifest? Create an account &rarr;
                </button>
              ) : (
                <button type="button" className="auth-switch" onClick={() => switchMode('login')}>
                  Already have an account? Sign in &rarr;
                </button>
              )}
            </div>
          </section>
        </main>
      </div>
    </div>
  )
}
