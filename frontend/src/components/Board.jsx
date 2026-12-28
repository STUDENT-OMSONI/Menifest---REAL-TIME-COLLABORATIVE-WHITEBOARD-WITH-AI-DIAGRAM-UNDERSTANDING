import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBoard } from '../lib/board.js'
import { boardAccess, deleteSavedBoard, health as getHealth, listSavedBoards, samples as getSamples, saveBoard, updateBoardShare } from '../lib/api.js'
import { ago, forget, initials, me, newRoom, recent, remember, saveMe, trackBoard, INKS } from '../lib/session.js'
import Canvas from './Canvas.jsx'
import Dialog from './Dialog.jsx'
import Logo from './Logo.jsx'
import Toolbar from './Toolbar.jsx'

const CameraModal = lazy(() => import('./CameraModal.jsx'))
const OutputPanel = lazy(() => import('./OutputPanel.jsx'))

const HINTS = {
  rect: 'Click or drag to place. First line is the entity name; each further line is an attribute. Add (PK) to mark a key.',
  diamond: 'Click or drag to place a relationship (ER) or a decision (flowchart).',
  ellipse: 'Click or drag to place an attribute. Connect it to an entity with a line.',
  terminator: 'Click or drag to place a Start or End.',
  line: 'Drag from one shape to another. Double-click the line to add a cardinality such as 1 or N.',
  arrow: 'Drag from one shape to another. Double-click the arrow to label it Yes or No.',
  pen: 'Sketch a box, diamond, oval, pill or line and it snaps to a clean shape. Write small letters inside a shape to label it. Wrong guess? Pick another on the chip.',
  text: 'Click to add a loose note. Notes next to a connector become its label.',
  eraser: 'Click a shape or connector to remove it.',
  hand: 'Drag to move around the board. Holding Space does the same from any tool.',
}

export default function Board({ room, mode = '', go, account }) {
  const [user, setUser] = useState(me)
  const [access, setAccess] = useState(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [shareBusy, setShareBusy] = useState(false)
  const [scanMode, setScanMode] = useState(null) // null | 'camera' | 'upload'
  const board = useBoard(room, user, { connect: Boolean(access?.allowed), mode })
  const { api, shapes, peers, status, title, history, versions } = board
  const [tool, setTool] = useState('select')
  const [panel, setPanel] = useState(false)
  const [runKey, setRunKey] = useState(0)
  const [runTarget, setRunTarget] = useState('auto')
  const [understood, setUnderstood] = useState(null)
  const [sbOpen, setSbOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 760 : true))
  const [toolsOpen, setToolsOpen] = useState(false)
  const [confirm, setConfirm] = useState(null)
  const [copied, setCopied] = useState(false)
  const [info, setInfo] = useState(null)
  const [samples, setSamples] = useState(null)
  const [who, setWho] = useState(false)
  const [ver, setVer] = useState(null)   // null | 'save' | 'list' | 'saved'
  const [verName, setVerName] = useState('')
  const [lastResult, setLastResult] = useState(null)
  const [savedBoards, setSavedBoards] = useState([])
  const [recentBoards, setRecentBoards] = useState(recent)
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState('')
  const say = (t) => { setToast(t); setTimeout(() => setToast(''), 2800) }
  const canvas = useRef(null)
  const latestRef = useRef({ title, shapes, lastResult, account })
  latestRef.current = { title, shapes, lastResult, account }
  const closeMobileSb = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth <= 760) setSbOpen(false)
  }, [])

  useEffect(() => {
    let dead = false
    setAccess(null)
    boardAccess(room, mode)
      .then((a) => { if (!dead) setAccess(a) })
      .catch(() => {
        if (!dead) setAccess({ room, access_mode: 'anyone', link_role: mode === 'view' ? 'view' : 'edit', is_owner: false, owner_name: 'the owner', allowed: true, role: mode === 'view' ? 'view' : 'edit' })
      })
    return () => { dead = true }
  }, [room, mode])
  useEffect(() => { getHealth().then(setInfo).catch(() => setInfo({ llm: false })) }, [])
  useEffect(() => { getSamples().then(setSamples).catch(() => {}) }, [])
  useEffect(() => { listSavedBoards().then((d) => setSavedBoards(d?.boards || [])).catch(() => {}) }, [])
  useEffect(() => {
    if (board.ready && access?.allowed) {
      remember(room, title)
      setRecentBoards(recent())
    }
  }, [room, title, board.ready, access?.allowed])
  useEffect(() => { document.title = `${title || 'Untitled board'} - Manifest` }, [title])
  useEffect(() => {
    if (!board.ready) return undefined
    const prefetch = () => { import('./OutputPanel.jsx').catch(() => {}) }
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      const id = window.requestIdleCallback(prefetch, { timeout: 1800 })
      return () => window.cancelIdleCallback(id)
    }
    const t = setTimeout(prefetch, 1000)
    return () => clearTimeout(t)
  }, [board.ready])

  const generate = (nextTarget = 'auto') => { setRunTarget(nextTarget); setPanel(true); setRunKey((n) => n + 1) }
  const clearUnderstood = useCallback(() => setUnderstood(null), [])
  const onUnderstood = useCallback((ids) => setUnderstood(ids), [])
  const onResult = useCallback((out) => setLastResult(out), [])

  const saveToAccount = useCallback(async (resOverride) => {
    const cur = latestRef.current
    const out = resOverride || cur.lastResult
    setSaving(true)
    try {
      const payload = {
        room,
        title: cur.title || 'Untitled board',
        shapes: cur.shapes.filter((s) => s.type !== 'stroke'),
        last_query: out?.output || '',
        last_target: out?.target || '',
        last_dialect: out?.dialect || '',
      }
      const data = await saveBoard(payload)
      setSavedBoards((prev) => [data.board, ...prev.filter((b) => b.room !== room)])
      say(out?.output
        ? `Board & last query saved to ${cur.account?.email || 'your account'}.`
        : `Board saved to ${cur.account?.email || 'your account'}.`)
    } catch (e) {
      say(e.message || 'Could not save board.')
    } finally {
      setSaving(false)
    }
  }, [room])

  const removeSaved = async (r) => {
    await deleteSavedBoard(r).catch(() => {})
    setSavedBoards((prev) => prev.filter((b) => b.room !== r))
  }

  const load = (key) => {
    const s = samples?.[key]
    if (!s) return
    const apply = () => {
      api.replaceAll(s.shapes)
      if (!title || Object.values(samples).some((x) => x.title === title)) api.setTitle(s.title)
      api.flush()
      setUnderstood(null)
      setTimeout(() => canvas.current?.fit(s.shapes), 30)
      setConfirm(null)
    }
    if (shapes.length) setConfirm({ title: 'Replace what is on the board?', body: 'Everyone in this room will see the example instead of the current drawing. You can undo with Ctrl+Z.', confirm: 'Replace board', run: apply })
    else apply()
  }

  const clear = () => {
    if (!shapes.length) return
    setConfirm({
      title: 'Clear the whole board?', body: 'Every shape is removed for everyone in this room. You can undo with Ctrl+Z.', confirm: 'Clear board',
      run: () => { api.replaceAll([]); api.flush(); setUnderstood(null); setConfirm(null) },
    })
  }

  const readOnly = access?.role === 'view'
  const denied = Boolean(access && !access.allowed)
  const shareUrl = `${location.origin}/#/b/${room}`

  const changeShare = async (nextAccessMode, nextLinkRole) => {
    if (!access?.is_owner) return
    setShareBusy(true)
    try {
      const updated = await updateBoardShare(room, nextAccessMode, nextLinkRole)
      setAccess(updated)
      say(
        nextAccessMode === 'restricted'
          ? 'Link restricted: only you can access this board.'
          : nextLinkRole === 'view'
            ? 'Link updated: anyone with the link can view.'
            : 'Link updated: anyone with the link can edit.'
      )
    } catch (e) {
      say(e.message || 'Could not update link access.')
    } finally {
      setShareBusy(false)
    }
  }

  const copyShareUrl = async () => {
    try { await navigator.clipboard.writeText(shareUrl) } catch { /* clipboard blocked: the link is shown in the dialog */ }
    setCopied(true); setTimeout(() => setCopied(false), 1800)
  }

  const statusText = { connected: 'Live', connecting: 'Connecting', disconnected: 'Offline, edits kept' }[status] || status
  const everyone = useMemo(() => [{ ...user, id: 'me', self: true }, ...peers], [user, peers])
  const savedRooms = useMemo(() => new Set(savedBoards.map((b) => b.room)), [savedBoards])
  const unSavedRecent = useMemo(() => recentBoards.filter((r) => !savedRooms.has(r.room)), [recentBoards, savedRooms])

  if (denied) {
    return (
      <div className="lobby">
        <div className="lobby-shell">
          <header className="lobby-nav">
            <a href="#/" className="lobby-brand" aria-label="Manifest home"><Logo /></a>
          </header>
          <main className="auth-stage">
            <div className="dialog share-denied">
              <h2>This board is private</h2>
              <p className="dialog-p">
                Only <b>{access?.owner_name || 'the owner'}</b> currently has access to <code>{room}</code>.
                Ask the owner to set <b>Share link</b> to <b>Anyone with the link</b>.
              </p>
              <div className="dialog-actions">
                <a href="#/" className="btn">Back to home</a>
                <button type="button" className="btn btn-primary" onClick={() => go(newRoom())}>New board</button>
              </div>
            </div>
          </main>
        </div>
      </div>
    )
  }

  return (
    <div className={`board${panel ? ' with-panel' : ''}${sbOpen ? ' sb-open' : ' sb-closed'}${readOnly ? ' is-readonly' : ''}`}>
      {sbOpen && <div className="sb-backdrop" aria-hidden="true" onClick={() => setSbOpen(false)} />}
      {sbOpen && (
        <aside className="sidebar" aria-label="Workspace sidebar">
          <div className="sb-head">
            <a href="#/" className="sb-brand" aria-label="Manifest home"><Logo /></a>
            <button type="button" className="icon-btn sb-toggle" onClick={() => setSbOpen(false)} aria-label="Collapse sidebar" title="Collapse sidebar">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M9 4v16" />
              </svg>
            </button>
          </div>

          <div className="sb-board">
            <input className="sb-title" value={title} readOnly={readOnly} onChange={(e) => api.setTitle(e.target.value)} placeholder="Untitled board" aria-label="Board name" maxLength={60} />
            <div className="sb-meta">
              <span className={`conn conn-${status}`} role="status"><i />{statusText}</span>
              {readOnly ? <span className="sb-role-pill">View only</span> : <span className="sb-room" title="Room code">{room}</span>}
            </div>
          </div>

          <nav className="sb-nav" aria-label="Board actions">
            <button type="button" className="sb-action sb-action-primary" onClick={() => { const r = newRoom(); trackBoard(r, 'owner'); closeMobileSb(); go(r) }}>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span>New board</span>
            </button>

            {!readOnly && (
              <button type="button" className="sb-action" onClick={() => saveToAccount()} disabled={saving} title={`Save board & last query to ${account?.email || 'your account'}`}>
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z" />
                  <polyline points="17 21 17 13 7 13 7 21" />
                  <polyline points="7 3 7 8 15 8" />
                </svg>
                <span>{saving ? 'Saving…' : 'Save board'}</span>
              </button>
            )}

            <button type="button" className="sb-action" onClick={() => { closeMobileSb(); setShareOpen(true) }}>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 12v8a2 2 0 002 2h12a2 2 0 002-2v-8" />
                <polyline points="16 6 12 2 8 6" />
                <line x1="12" y1="2" x2="12" y2="15" />
              </svg>
              <span>Share link</span>
              <span className="sb-share-badge">
                {access?.access_mode === 'restricted' ? 'Private' : access?.link_role === 'view' ? 'View' : 'Edit'}
              </span>
            </button>

            <button type="button" className="sb-action" onClick={() => setToolsOpen((o) => !o)} aria-expanded={toolsOpen}>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /><circle cx="5" cy="12" r="1.2" />
              </svg>
              <span>Board tools</span>
              <span className="sb-caret">{toolsOpen ? '▾' : '▸'}</span>
            </button>

            {toolsOpen && (
              <div className="sb-tools">
                {!readOnly && <button type="button" onClick={() => { closeMobileSb(); load('er') }}>Sample ER diagram</button>}
                {!readOnly && <button type="button" onClick={() => { closeMobileSb(); load('flowchart') }}>Sample flowchart</button>}
                {!readOnly && <button type="button" onClick={() => { closeMobileSb(); say(canvas.current?.tidy() ? 'Tidied up. Undo with Ctrl+Z if you liked it messy.' : 'Nothing to tidy yet.') }}>Tidy up layout</button>}
                <button type="button" onClick={() => { closeMobileSb(); say(canvas.current?.exportPng(title) ? 'Picture saved to your downloads.' : 'Nothing to export yet.') }}>Download PNG</button>
                {!readOnly && <button type="button" onClick={() => { closeMobileSb(); setVerName(''); setVer('save') }}>Save a version…</button>}
                {!readOnly && <button type="button" onClick={() => { closeMobileSb(); setVer('list') }}>Earlier versions{versions.length ? ` (${versions.length})` : ''}</button>}
                <button type="button" onClick={() => { closeMobileSb(); canvas.current?.fit() }}>Zoom to fit</button>
              </div>
            )}
          </nav>

          <div className="sb-history">
            {savedBoards.length > 0 && (
              <div className="sb-sec">
                <div className="sb-sec-head">
                  <span>Saved work</span>
                  <button type="button" className="sb-sec-btn" onClick={() => { closeMobileSb(); setVer('saved') }}>View SQL</button>
                </div>
                <ul className="sb-list">
                  {savedBoards.map((b) => (
                    <li key={b.room} className={`sb-item${b.room === room ? ' active' : ''}`}>
                      <button type="button" className="sb-item-go" onClick={() => {
                        closeMobileSb()
                        if (b.room === room && b.shapes?.length) {
                          api.replaceAll(b.shapes); api.flush(); setTimeout(() => canvas.current?.fit(b.shapes), 30)
                        } else {
                          go(b.room)
                        }
                      }} title={`${b.title || 'Untitled board'} (${b.room})`}>
                        <span className="sb-item-title">{b.title || 'Untitled board'}</span>
                        <span className="sb-item-sub">
                          {ago(b.updated_at * 1000)}
                          {b.last_target ? ` · ${b.last_target.toUpperCase()}` : ''}
                        </span>
                      </button>
                      {b.last_query && (
                        <button type="button" className="sb-item-del" title="Copy saved query" aria-label={`Copy query for ${b.title || b.room}`}
                          onClick={async () => {
                            try { await navigator.clipboard.writeText(b.last_query); say('Saved query copied.') } catch { /* ignore */ }
                          }}>
                          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
                          </svg>
                        </button>
                      )}
                      <button type="button" className="sb-item-del" title="Remove saved board" aria-label={`Remove saved ${b.title || b.room}`} onClick={() => removeSaved(b.room)}>
                        <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none"><path d="M6 6l12 12M18 6L6 18" /></svg>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="sb-sec">
              <div className="sb-sec-head">
                <span>Recent history</span>
              </div>
              {unSavedRecent.length === 0 && savedBoards.length === 0 ? (
                <p className="sb-empty">Your previous boards and saved queries will appear here.</p>
              ) : unSavedRecent.length === 0 ? (
                <p className="sb-empty">All recent boards are in Saved work.</p>
              ) : (
                <ul className="sb-list">
                  {unSavedRecent.map((r) => (
                    <li key={r.room} className={`sb-item${r.room === room ? ' active' : ''}`}>
                      <button type="button" className="sb-item-go" onClick={() => { closeMobileSb(); go(r.room) }} title={`${r.title || 'Untitled board'} (${r.room})`}>
                        <span className="sb-item-title">{r.title || 'Untitled board'}</span>
                        <span className="sb-item-sub">{ago(r.at)} · {r.room}</span>
                      </button>
                      <button type="button" className="sb-item-del" title="Remove from history" aria-label={`Forget ${r.title || r.room}`}
                        onClick={() => { forget(r.room); setRecentBoards(recent()) }}>
                        <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none"><path d="M6 6l12 12M18 6L6 18" /></svg>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="sb-foot">
            <button type="button" className="sb-user" onClick={() => setWho(true)} title="Edit your display name & cursor ink">
              <span className="avatar" style={{ background: user.color }}>{initials(user.name)}</span>
              <span className="sb-user-info">
                <b>{account?.name || user.name}</b>
                <span>{account?.email || 'Local workspace'}</span>
              </span>
            </button>
            <a href="#/" className="icon-btn sb-home" title="Back to home" aria-label="Back to home">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 10.5L12 3l9 7.5V20a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z" />
              </svg>
            </a>
          </div>
        </aside>
      )}

      <div className="stage">
        <div className="canvas-wrap">
          {!sbOpen && (
            <button type="button" className="sb-reopen" onClick={() => setSbOpen(true)} aria-label="Open sidebar" title="Open sidebar & history">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M9 4v16" />
              </svg>
            </button>
          )}

          <div className="canvas-actions">
            {readOnly && <span className="readonly-chip">View only</span>}
            <div className="people" aria-label="People on this board">
              {everyone.slice(0, 5).map((p) => (
                <button key={p.id} className="avatar" style={{ background: p.color }} title={p.self ? `${p.name} (you). Click to rename` : p.name}
                  onClick={p.self ? () => setWho(true) : undefined}>{initials(p.name)}</button>
              ))}
              {everyone.length > 5 && <span className="avatar more">+{everyone.length - 5}</span>}
            </div>

            {!readOnly && (
              <>
                <div className="hist">
                  <button className="icon-btn" onClick={api.undo} disabled={!history.undo} aria-label="Undo (Ctrl+Z)" title="Undo">
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 7L4 12l5 5M4 12h10a6 6 0 010 8h-2" /></svg>
                  </button>
                  <button className="icon-btn" onClick={api.redo} disabled={!history.redo} aria-label="Redo (Ctrl+Shift+Z)" title="Redo">
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 7l5 5-5 5M20 12H10a6 6 0 000 8h2" /></svg>
                  </button>
                </div>
                <button
                  type="button"
                  className="clear-top-btn"
                  onClick={clear}
                  title="Clear board"
                  aria-label="Clear board"
                >
                  Clear board
                </button>
              </>
            )}

            <button className="btn btn-primary btn-sm" onClick={() => generate('auto')}>Make the code</button>
          </div>

          <Toolbar tool={tool} setTool={setTool} readOnly={readOnly} />
          <Canvas ref={canvas} board={board} tool={tool} setTool={setTool} understood={understood}
            clearUnderstood={clearUnderstood} hint={HINTS[tool]} readOnly={readOnly} />

          {!readOnly && (
            <div className="bottom-scan" role="group" aria-label="Capture or upload ER diagram">
              <button type="button" className="scan-btn" onClick={() => setScanMode('camera')} title="Open camera mode to scan an ER diagram">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z" />
                  <circle cx="12" cy="13" r="4" />
                </svg>
                <span>Camera</span>
              </button>
              <button type="button" className="scan-btn" onClick={() => setScanMode('upload')} title="Upload an ER diagram image to generate SQL">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                <span>Upload</span>
              </button>
            </div>
          )}
        </div>
        {panel && (
          <Suspense fallback={null}>
            <OutputPanel shapes={shapes} runKey={runKey} runTarget={runTarget} health={info} onClose={() => setPanel(false)}
              onUnderstood={onUnderstood} onResult={onResult} onSave={readOnly ? undefined : saveToAccount} saving={saving} />
          </Suspense>
        )}
      </div>

      {toast && <div className="toast" role="status">{toast}</div>}

      {scanMode && (
        <Suspense fallback={null}>
          <CameraModal
            initialMode={scanMode}
            hasShapes={shapes.length > 0}
            onClose={() => setScanMode(null)}
            onImported={({ shapes: imported, stats, replace, autoGenerate }) => {
              if (replace) api.replaceAll(imported)
              else api.addMany(imported)
              api.flush()
              setUnderstood(null)
              setScanMode(null)
              setTimeout(() => canvas.current?.fit(replace ? imported : undefined), 40)
              say(`Imported ${stats.nodes} shape${stats.nodes === 1 ? '' : 's'} & ${stats.arrows} connector${stats.arrows === 1 ? '' : 's'}.`)
              if (autoGenerate) setTimeout(() => generate('sql'), 120)
            }}
          />
        </Suspense>
      )}

      {shareOpen && (
        <div className="scrim" onMouseDown={() => setShareOpen(false)}>
          <div className="dialog dialog-wide share-dialog" onMouseDown={(e) => e.stopPropagation()}>
            <div className="share-head">
              <div>
                <h2>Share &ldquo;{title || 'Untitled board'}&rdquo;</h2>
                <p className="dialog-p">Choose who can open this board and whether they can view or edit.</p>
              </div>
              <button type="button" className="icon-btn" aria-label="Close share dialog" onClick={() => setShareOpen(false)}>
                <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>

            <div className="share-box">
              <div className="share-box-head">
                <span className="share-icon" aria-hidden="true">
                  {access?.access_mode === 'restricted' ? (
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 018 0v4" />
                    </svg>
                  ) : access?.link_role === 'view' ? (
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="9" /><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 010 18M12 3a14 14 0 000 18" />
                    </svg>
                  )}
                </span>
                <div>
                  <b>Collaboration link</b>
                  <span>
                    {access?.access_mode === 'restricted'
                      ? `Only you (${access?.owner_name || 'owner'}) can access this board.`
                      : access?.link_role === 'view'
                        ? 'Anyone with the link can view, pan, and inspect SQL, but cannot edit.'
                        : 'Anyone with the link can view and edit shapes, text, and SQL.'}
                  </span>
                </div>
              </div>

              <div className="share-controls">
                <label className="share-field">
                  <span>Who has access</span>
                  <select
                    value={access?.access_mode || 'anyone'}
                    disabled={!access?.is_owner || shareBusy}
                    onChange={(e) => changeShare(e.target.value, access?.link_role || 'edit')}
                  >
                    <option value="restricted">Only you have access</option>
                    <option value="anyone">Anyone with the link</option>
                  </select>
                </label>

                {access?.access_mode !== 'restricted' && (
                  <label className="share-field">
                    <span>Permission</span>
                    <select
                      value={access?.link_role || 'edit'}
                      disabled={!access?.is_owner || shareBusy}
                      onChange={(e) => changeShare('anyone', e.target.value)}
                    >
                      <option value="view">Can view</option>
                      <option value="edit">Can edit</option>
                    </select>
                  </label>
                )}
              </div>

              {!access?.is_owner && (
                <p className="share-owner-note">
                  Owned by <b>{access?.owner_name || 'another user'}</b>. Only the owner can change access permissions.
                </p>
              )}
            </div>

            <div className="share-link-row">
              <input type="text" readOnly value={shareUrl} aria-label="Shareable board link" onFocus={(e) => e.target.select()} />
              <button type="button" className="btn btn-primary" onClick={copyShareUrl}>
                {copied ? 'Link copied' : 'Copy link'}
              </button>
            </div>
          </div>
        </div>
      )}

      {ver === 'save' && (
        <div className="scrim" onMouseDown={() => setVer(null)}>
          <form className="dialog" onMouseDown={(e) => e.stopPropagation()}
            onSubmit={(e) => { e.preventDefault(); api.saveVersion(verName.trim(), user.name); setVer(null); say('Version saved. Everyone on the board can see it.') }}>
            <h2>Save a version</h2>
            <p className="dialog-p">Like a bookmark for the board as it is right now. You can go back to it later.</p>
            <label className="field">Name it
              <input autoFocus value={verName} maxLength={50} placeholder="e.g. before adding payments" onChange={(e) => setVerName(e.target.value)} />
            </label>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setVer(null)}>Cancel</button>
              <button className="btn btn-primary" type="submit">Save</button>
            </div>
          </form>
        </div>
      )}

      {ver === 'list' && (
        <div className="scrim" onMouseDown={() => setVer(null)}>
          <div className="dialog dialog-wide" onMouseDown={(e) => e.stopPropagation()}>
            <h2>Earlier versions</h2>
            {versions.length === 0 && <p className="dialog-p">Nothing saved yet. Use “Save a version” in the Board menu before a big change.</p>}
            <ul className="versions">
              {versions.map((v) => (
                <li key={v.id}>
                  <div><b>{v.name}</b><span>{v.by} · {ago(v.at)} · {v.shapes.filter((s) => s.type !== 'arrow' && s.type !== 'stroke').length} shapes</span></div>
                  <button className="btn" onClick={() => { api.replaceAll(v.shapes); api.flush(); setUnderstood(null); setVer(null); setTimeout(() => canvas.current?.fit(v.shapes), 30); say(`Went back to “${v.name}”. Ctrl+Z undoes it.`) }}>Go back to this</button>
                  <button className="icon-btn" aria-label={`Delete version ${v.name}`} onClick={() => api.deleteVersion(v.id)}>
                    <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none"><path d="M6 6l12 12M18 6L6 18" /></svg>
                  </button>
                </li>
              ))}
            </ul>
            <div className="dialog-actions"><button className="btn" onClick={() => setVer(null)}>Close</button></div>
          </div>
        </div>
      )}

      {ver === 'saved' && (
        <div className="scrim" onMouseDown={() => setVer(null)}>
          <div className="dialog dialog-wide" onMouseDown={(e) => e.stopPropagation()}>
            <h2>Saved to {account?.email || 'your account'}</h2>
            {savedBoards.length === 0 && (
              <p className="dialog-p">Nothing saved to your account yet. Click <b>Save board</b> in the sidebar after drawing or generating SQL.</p>
            )}
            <ul className="versions saved-list">
              {savedBoards.map((b) => (
                <li key={b.room}>
                  <div className="saved-meta">
                    <b>{b.title || 'Untitled board'}</b>
                    <span>{b.room} &middot; {ago(b.updated_at * 1000)}{b.last_target ? ` · ${b.last_target.toUpperCase()}` : ''}</span>
                    {b.last_query && <pre className="saved-sql">{b.last_query}</pre>}
                  </div>
                  <div className="saved-btns">
                    {b.last_query && (
                      <button className="btn btn-sm" onClick={async () => {
                        try { await navigator.clipboard.writeText(b.last_query); say('Saved query copied.') } catch { /* ignore */ }
                      }}>Copy query</button>
                    )}
                    <button className="btn btn-primary btn-sm" onClick={() => {
                      setVer(null)
                      if (b.room === room && b.shapes?.length) {
                        api.replaceAll(b.shapes); api.flush(); setTimeout(() => canvas.current?.fit(b.shapes), 30)
                      } else {
                        go(b.room)
                      }
                    }}>{b.room === room ? 'Restore' : 'Open'}</button>
                    <button className="icon-btn" aria-label={`Delete saved board ${b.title || b.room}`} onClick={() => removeSaved(b.room)}>
                      <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none"><path d="M6 6l12 12M18 6L6 18" /></svg>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="dialog-actions"><button className="btn" onClick={() => setVer(null)}>Close</button></div>
          </div>
        </div>
      )}

      {confirm && <Dialog {...confirm} onConfirm={confirm.run} onCancel={() => setConfirm(null)} />}

      {who && (
        <div className="scrim" onMouseDown={() => setWho(false)}>
          <form className="dialog" onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); setWho(false) }}>
            <h2>Your name on this board</h2>
            <label className="field">Name
              <input autoFocus value={user.name} maxLength={20} onChange={(e) => { const u = { ...user, name: e.target.value || 'Guest' }; setUser(u); saveMe(u) }} />
            </label>
            <div className="inks" role="radiogroup" aria-label="Cursor colour">
              {INKS.map((c) => (
                <button type="button" key={c} role="radio" aria-checked={user.color === c} className={user.color === c ? 'on' : ''} style={{ background: c }}
                  aria-label={c} onClick={() => { const u = { ...user, color: c }; setUser(u); saveMe(u) }} />
              ))}
            </div>
            <div className="dialog-actions"><button className="btn btn-primary" type="submit">Done</button></div>
          </form>
        </div>
      )}
    </div>
  )
}
