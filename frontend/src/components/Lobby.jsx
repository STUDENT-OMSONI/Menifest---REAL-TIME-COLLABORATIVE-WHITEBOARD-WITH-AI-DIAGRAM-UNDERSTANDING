import { useEffect, useMemo, useRef, useState } from 'react'
import { deleteSavedBoard, listSavedBoards } from '../lib/api.js'
import { ago, boards as loadBoards, cleanRoom, forget, initials, newRoom, saveBoards, trackBoard } from '../lib/session.js'
import Logo from './Logo.jsx'
import ReelPlayer from './ReelPlayer.jsx'

const EMPTY_MSG = {
  all: 'No boards yet. Start one or join with a code, and it will show up here.',
  owner: 'You haven’t started a board yet. Hit Start a board and it lands here.',
  shared: 'Nothing shared with you yet. Paste a teammate’s code below to join their board.',
}

export default function Lobby({ go, account, onLogout }) {
  const [heroCode, setHeroCode] = useState('')
  const [footCode, setFootCode] = useState('')
  const [showHeroJoin, setShowHeroJoin] = useState(false)
  const [withoutManifest, setWithoutManifest] = useState(false)
  const [filter, setFilter] = useState('all')
  const [localBoards, setLocalBoards] = useState(() => loadBoards())
  const [savedBoards, setSavedBoards] = useState([])
  const [copiedRoom, setCopiedRoom] = useState('')
  const [copiedQueryRoom, setCopiedQueryRoom] = useState('')
  const [toast, setToast] = useState('')
  const [sampleCode] = useState(() => newRoom())
  const [reelPlaying, setReelPlaying] = useState(true)

  const pageRef = useRef(null)
  const frameRef = useRef(null)
  const heroInputRef = useRef(null)
  const footInputRef = useRef(null)
  const toastTimer = useRef(null)

  const say = (msg) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 2600)
  }

  useEffect(() => () => clearTimeout(toastTimer.current), [])

  useEffect(() => {
    listSavedBoards().then((d) => setSavedBoards(d?.boards || [])).catch(() => { })
  }, [])

  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return undefined
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(
        (entries) => {
          if (entries.some((en) => en.isIntersecting)) {
            frame.classList.add('play')
            io.disconnect()
          }
        },
        { root: pageRef.current, threshold: 0.35 }
      )
      io.observe(frame)
      return () => io.disconnect()
    }
    frame.classList.add('play')
    return undefined
  }, [])

  const startNewBoard = () => {
    const r = newRoom()
    trackBoard(r, 'owner')
    setLocalBoards(loadBoards())
    say(`Opening your new board: ${r}`)
    go(r)
  }

  const submitJoin = (raw, e) => {
    e.preventDefault()
    const c = cleanRoom(raw)
    if (c.length < 4) return
    trackBoard(c, 'shared')
    setLocalBoards(loadBoards())
    go(c)
  }

  const jump = (id) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const openJoinFromBoards = () => {
    jump('boards')
    setTimeout(() => footInputRef.current?.focus({ preventScroll: true }), 450)
  }

  const toggleReelPlay = () => {
    setReelPlaying((prev) => !prev)
  }

  const mergedBoards = useMemo(() => {
    const map = new Map()
    for (const b of localBoards) {
      map.set(b.room, { ...b })
    }
    for (const sb of savedBoards) {
      const cur = map.get(sb.room)
      const at = (sb.updated_at || 0) * 1000
      if (cur) {
        map.set(sb.room, {
          ...cur,
          title: sb.title || cur.title,
          role: 'owner',
          at: Math.max(cur.at || 0, at),
          last_query: sb.last_query || '',
          last_target: sb.last_target || '',
          saved: true,
        })
      } else {
        map.set(sb.room, {
          room: sb.room,
          title: sb.title || '',
          role: 'owner',
          at,
          last_query: sb.last_query || '',
          last_target: sb.last_target || '',
          saved: true,
        })
      }
    }
    return [...map.values()].sort((a, b) => (b.at || 0) - (a.at || 0))
  }, [localBoards, savedBoards])

  const counts = useMemo(() => {
    const owner = mergedBoards.filter((b) => b.role === 'owner').length
    return { all: mergedBoards.length, owner, shared: mergedBoards.length - owner }
  }, [mergedBoards])

  const filteredBoards = useMemo(() => {
    if (filter === 'all') return mergedBoards
    return mergedBoards.filter((b) => b.role === filter)
  }, [mergedBoards, filter])

  const copyBoardLink = async (room) => {
    try { await navigator.clipboard.writeText(`${location.origin}/#/b/${room}`) } catch { /* clipboard blocked */ }
    setCopiedRoom(room)
    setTimeout(() => setCopiedRoom((cur) => (cur === room ? '' : cur)), 1800)
  }

  const copySavedQuery = async (b) => {
    if (!b.last_query) return
    try { await navigator.clipboard.writeText(b.last_query) } catch { /* ignore */ }
    setCopiedQueryRoom(b.room)
    setTimeout(() => setCopiedQueryRoom((cur) => (cur === b.room ? '' : cur)), 1800)
  }

  const removeBoard = async (b) => {
    const nextLocal = localBoards.filter((x) => x.room !== b.room)
    saveBoards(nextLocal)
    forget(b.room)
    setLocalBoards(loadBoards())
    if (b.saved) {
      await deleteSavedBoard(b.room).catch(() => { })
      setSavedBoards((prev) => prev.filter((x) => x.room !== b.room))
    }
  }

  const userInitials = initials(account.name)

  return (
    <>
      <div className="o-page" id="page" ref={pageRef}>
        {/* ================================================== Top navbar */}
        <header id="top" className="o-nav">
          <a href="#/" className="o-brand" aria-label="Manifest home">
            <Logo />
          </a>
          <nav className="o-links" aria-label="Primary sections">
            <button type="button" onClick={() => jump('apps')}>Tools</button>
            <button type="button" onClick={() => jump('reel')}>Watch</button>
            <button type="button" onClick={() => jump('showcase')}>Workflow</button>
            <button type="button" onClick={() => jump('productivity')}>Engine</button>
            <button type="button" onClick={() => jump('about')}>About</button>
          </nav>
          <div className="o-nav-right">
            <div className="user-chip">
              <span className="avatar" style={{ background: account.color }}>{userInitials}</span>
              <span className="user-name">{account.name}</span>
              <button type="button" className="o-link-btn" onClick={onLogout}>Sign out</button>
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={startNewBoard}>Start a board</button>
          </div>
        </header>

        {/* ================================================== Hero */}
        <section className="o-hero">
          <div className="o-hero-inner">
            <h1 className="o-display">
              All your team&rsquo;s diagrams on{' '}
              <span className="hl-amber">one board.</span>
            </h1>
            <p className="o-subdisplay">
              Simple, collaborative, yet <span className="hl-cyan-under">runnable!</span>
            </p>

            <div className="o-hero-actions">
              <button type="button" className="btn btn-primary btn-lg" onClick={startNewBoard}>Start now</button>
              <button
                type="button"
                className="btn btn-soft btn-lg"
                aria-expanded={showHeroJoin}
                aria-controls="heroJoin"
                onClick={() => {
                  const next = !showHeroJoin
                  setShowHeroJoin(next)
                  if (next) setTimeout(() => heroInputRef.current?.focus(), 0)
                }}
              >
                {showHeroJoin ? 'Hide board code' : 'Join with a code'}
              </button>
              <div className="o-price-note" aria-hidden="true">
                <svg viewBox="0 0 64 46" fill="none">
                  <path d="M56 38 C32 34 18 22 10 8 M10 8 L8 19 M10 8 L20 13" />
                </svg>
                <span>Instant sync &amp; SQL<br />for your whole team</span>
              </div>
            </div>

            {showHeroJoin && (
              <form id="heroJoin" className="o-join-bar" onSubmit={(e) => submitJoin(heroCode, e)}>
                <label htmlFor="code" className="sr">Board code</label>
                <input
                  id="code"
                  ref={heroInputRef}
                  value={heroCode}
                  onChange={(e) => setHeroCode(e.target.value)}
                  placeholder="Board code, e.g. slate-bench-482"
                  autoComplete="off"
                  spellCheck="false"
                />
                <button className="btn btn-primary" type="submit" disabled={cleanRoom(heroCode).length < 4}>Join board</button>
              </form>
            )}
          </div>
        </section>

        {/* ================================================== Tools band */}
        <section id="apps" className="o-band-gray">
          <div className="o-arch-top" aria-hidden="true" />
          <div className="o-container">
            <p className="o-kicker">Everything on one board</p>
            <ul className="o-tiles" aria-label="Tools">
              <li>
                <button type="button" className="o-tile" onClick={() => jump('showcase')}>
                  <span className="o-tile-box">
                    <svg viewBox="0 0 40 40" fill="none">
                      <rect x="4" y="8" width="14" height="12" rx="2.5" fill="#FBBF24" />
                      <rect x="22" y="20" width="14" height="12" rx="2.5" fill="#C4492E" />
                      <path d="M18 14h6v6" stroke="#2A2522" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                  <span className="o-tile-label">ER diagrams</span>
                  <span className="o-tile-desc">Entities, keys, 1:N and N:M</span>
                </button>
              </li>
              <li>
                <button type="button" className="o-tile" onClick={() => jump('showcase')}>
                  <span className="o-tile-box">
                    <svg viewBox="0 0 40 40" fill="none">
                      <rect x="11" y="5" width="18" height="8" rx="4" fill="#C4492E" />
                      <path d="M20 13v5m0 0l7 7-7 7-7-7 7-7z" fill="#FBBF24" stroke="#2A2522" strokeWidth="2" strokeLinejoin="round" />
                    </svg>
                  </span>
                  <span className="o-tile-label">Flowcharts</span>
                  <span className="o-tile-desc">Decisions and loops become pseudocode</span>
                </button>
              </li>
              <li>
                <button type="button" className="o-tile" onClick={() => jump('productivity')}>
                  <span className="o-tile-box">
                    <svg viewBox="0 0 40 40" fill="none">
                      <path d="M8 29c4-11 9-17 13-17s5 8 11-3" stroke="#C4492E" strokeWidth="3.5" strokeLinecap="round" />
                      <circle cx="30" cy="11" r="4" fill="#FBBF24" />
                    </svg>
                  </span>
                  <span className="o-tile-label">Sketch to shape</span>
                  <span className="o-tile-desc">Freehand ink snaps into clean shapes</span>
                </button>
              </li>
              <li>
                <button type="button" className="o-tile" onClick={() => jump('productivity')}>
                  <span className="o-tile-box">
                    <svg viewBox="0 0 40 40" fill="none">
                      <rect x="7" y="8" width="26" height="24" rx="4" fill="#EADFC6" stroke="#2A2522" strokeWidth="2.2" />
                      <path d="M13 24l4-10 4 10m-6.5-3h5M24 18h5m-5 5h4" stroke="#C4492E" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                  <span className="o-tile-label">Handwriting</span>
                  <span className="o-tile-desc">Labels read right in your browser</span>
                </button>
              </li>
              <li>
                <button type="button" className="o-tile" onClick={() => jump('productivity')}>
                  <span className="o-tile-box">
                    <svg viewBox="0 0 40 40" fill="none">
                      <ellipse cx="20" cy="11" rx="11" ry="4.5" fill="#C4492E" />
                      <path d="M9 11v18c0 2.5 4.9 4.5 11 4.5s11-2 11-4.5V11" stroke="#C4492E" strokeWidth="2.4" fill="#EADFC6" />
                      <ellipse cx="20" cy="11" rx="11" ry="4.5" fill="#C4492E" />
                      <path d="M9 20c0 2.5 4.9 4.5 11 4.5s11-2 11-4.5" stroke="#C4492E" strokeWidth="2.2" />
                    </svg>
                  </span>
                  <span className="o-tile-label">Verified SQL</span>
                  <span className="o-tile-desc">Run against a database before you copy it</span>
                </button>
              </li>
              <li>
                <button type="button" className="o-tile" onClick={() => jump('about')}>
                  <span className="o-tile-box">
                    <svg viewBox="0 0 40 40" fill="none">
                      <circle cx="15" cy="17" r="6" fill="#2F2A27" />
                      <circle cx="26" cy="21" r="6" fill="#C4492E" fillOpacity="0.9" />
                      <path d="M10 31c1.5-4 8.5-4 10 0m3 0c1-3 6-3 7 0" stroke="#2A2522" strokeWidth="2.2" strokeLinecap="round" />
                    </svg>
                  </span>
                  <span className="o-tile-label">Live together</span>
                  <span className="o-tile-desc">Everyone&rsquo;s cursor and name, in real time</span>
                </button>
              </li>
              <li>
                <button type="button" className="o-tile" onClick={() => jump('boards')}>
                  <span className="o-tile-box">
                    <svg viewBox="0 0 40 40" fill="none">
                      <path d="M5 19L34 7l-9 27-6-10-14-5z" fill="#FBBF24" stroke="#2A2522" strokeWidth="2.2" strokeLinejoin="round" />
                      <path d="M19 24L34 7" stroke="#2A2522" strokeWidth="2.2" strokeLinecap="round" />
                    </svg>
                  </span>
                  <span className="o-tile-label">Share link<span className="o-tile-new">New</span></span>
                  <span className="o-tile-desc">One click copies an invite to the board</span>
                </button>
              </li>
              <li>
                <button type="button" className="o-tile" onClick={() => jump('boards')}>
                  <span className="o-tile-box">
                    <svg viewBox="0 0 40 40" fill="none">
                      <rect x="11" y="5" width="22" height="26" rx="3" fill="#FBBF24" />
                      <rect x="6" y="9" width="22" height="26" rx="3" fill="#fff" stroke="#2A2522" strokeWidth="2.2" />
                      <path d="M11.5 22l4 4 7-8" stroke="#C4492E" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                  <span className="o-tile-label">Saved boards<span className="o-tile-new">New</span></span>
                  <span className="o-tile-desc">Auto-saved, with versions to roll back to</span>
                </button>
              </li>
            </ul>

            <div className="o-story">
              <div className="o-story-text">
                <button
                  type="button"
                  className={`o-toggle ${withoutManifest ? '' : 'on'}`}
                  aria-pressed={withoutManifest}
                  onClick={() => setWithoutManifest((v) => !v)}
                >
                  <span className="o-switch"><i /></span>
                  <span>{withoutManifest ? 'See it with Manifest' : 'See it without Manifest'}</span>
                </button>

                <div className="o-swap o-story-copy">
                  <div className={withoutManifest ? 'is-off' : ''}>
                    <h2>One shared board, from rough sketch to runnable SQL.</h2>
                    <p>
                      Your whole team draws on the same canvas at once, and Manifest reads what you sketch. Press{' '}
                      <b>Make the code</b> and the SQL has already been run before you see it.
                    </p>
                    <ul className="o-points">
                      <li>Wobbly boxes and diamonds snap into clean shapes</li>
                      <li>Handwritten labels become attributes and keys</li>
                      <li>An <b>N</b> and an <b>M</b> on a relationship become a junction table</li>
                      <li>Live cursors for everyone, and every edit saved</li>
                    </ul>
                  </div>
                  <div className={withoutManifest ? '' : 'is-off'}>
                    <h2>Sketch, photograph, retype, debug. Repeat.</h2>
                    <p>
                      The diagram lives on a classroom whiteboard. Someone photographs it, someone else retypes every{' '}
                      <code>CREATE TABLE</code> by hand, and the bugs turn up the night before the deadline.
                    </p>
                    <ul className="o-points bad">
                      <li>A blurry photo is the only copy of the design</li>
                      <li>Every table and key retyped by hand</li>
                      <li>One person types while everyone else waits</li>
                      <li>The missing foreign key surfaces at submission time</li>
                    </ul>
                  </div>
                </div>

                <button type="button" className="o-arrow-link" onClick={() => jump('productivity')}>
                  Explore every feature <span>&rarr;</span>
                </button>
              </div>

              <div className="o-story-visual">
                <div className="o-swap o-story-art">
                  <figure
                    className={`o-board ${withoutManifest ? 'is-off' : ''}`}
                    role="img"
                    aria-label="A Manifest board where three teammates sketch a Member and Book schema together"
                  >
                    <div className="o-board-bar">
                      <span className="o-board-name">Library schema</span>
                      <span className="o-board-code">slate-bench-482</span>
                      <span className="o-board-live"><i />Live</span>
                      <span className="o-board-people">
                        <span className="avatar" style={{ background: account.color }}>{userInitials}</span>
                        <span className="avatar" style={{ background: '#6A5F55' }}>OS</span>
                        <span className="avatar" style={{ background: '#713F58' }}>VP</span>
                      </span>
                      <span className="o-board-share">Share</span>
                    </div>
                    <svg className="o-board-canvas" viewBox="0 0 560 270">
                      <defs>
                        <pattern id="boardDots" width="20" height="20" patternUnits="userSpaceOnUse">
                          <circle cx="2" cy="2" r="1.1" fill="#DCD3C2" />
                        </pattern>
                      </defs>
                      <rect width="560" height="270" fill="url(#boardDots)" />
                      <path
                        d="M281 78 C298 96 318 110 334 121 C318 134 300 148 279 165 C262 148 244 136 227 124 C246 108 264 96 281 78"
                        fill="none" stroke="#9AA3AE" strokeWidth="2" strokeDasharray="4 5" strokeLinecap="round"
                      />
                      <g fill="#fff" stroke="#2A2522" strokeWidth="2.2" strokeLinejoin="round">
                        <rect x="36" y="62" width="156" height="122" rx="6" />
                        <rect x="368" y="62" width="156" height="122" rx="6" />
                        <path d="M280 86 L330 122 L280 158 L230 122 Z" />
                      </g>
                      <path d="M36 96 H192 M368 96 H524 M192 122 H230 M330 122 H368" stroke="#2A2522" strokeWidth="2.2" strokeLinecap="round" />
                      <text x="114" y="85" textAnchor="middle" fontSize="16" fontWeight="700">Member</text>
                      <text x="446" y="85" textAnchor="middle" fontSize="16" fontWeight="700">Book</text>
                      <text x="280" y="126" textAnchor="middle" fontSize="12.5" fontWeight="700">borrows</text>
                      <g fontSize="12.5">
                        <text x="50" y="121">member_id (PK)</text>
                        <text x="50" y="143">name</text>
                        <text x="50" y="165">email (unique)</text>
                        <text x="382" y="121">isbn (PK)</text>
                        <text x="382" y="143">title</text>
                        <text x="382" y="165">author</text>
                      </g>
                      <text x="204" y="113" fontSize="13" fontWeight="700" style={{ fill: '#C4492E' }}>N</text>
                      <text x="343" y="113" fontSize="13" fontWeight="700" style={{ fill: '#C4492E' }}>M</text>
                      <g transform="translate(212 188)">
                        <rect width="136" height="24" rx="12" fill="#FBBF24" />
                        <text x="68" y="16" textAnchor="middle" fontSize="11" fontWeight="700" style={{ fill: '#2A2522' }}>&#10003; Snapped to diamond</text>
                      </g>
                      <g transform="translate(300 140)">
                        <path d="M0 0 L0 17 L4.6 12.6 L7.8 19.6 L10.6 18.4 L7.5 11.6 L13.5 11.4 Z" fill="#6A5F55" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
                        <rect x="14" y="16" width="36" height="19" rx="9.5" fill="#6A5F55" />
                        <text x="32" y="29.5" textAnchor="middle" fontSize="11" fontWeight="700" style={{ fill: '#fff' }}>Om</text>
                      </g>
                      <g transform="translate(452 198)">
                        <path d="M0 0 L0 17 L4.6 12.6 L7.8 19.6 L10.6 18.4 L7.5 11.6 L13.5 11.4 Z" fill="#713F58" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
                        <rect x="14" y="16" width="44" height="19" rx="9.5" fill="#713F58" />
                        <text x="36" y="29.5" textAnchor="middle" fontSize="11" fontWeight="700" style={{ fill: '#fff' }}>Vani</text>
                      </g>
                    </svg>
                    <div className="o-board-foot">
                      <span className="o-board-make">Make the code</span>
                      <span className="o-board-ok"><b>&#10003;</b>Runs &middot; 3 tables &middot; 2 foreign keys</span>
                    </div>
                  </figure>

                  <figure
                    className={`o-mess ${withoutManifest ? '' : 'is-off'}`}
                    role="img"
                    aria-label="A blurry photo of a whiteboard, a hand-typed SQL script that fails, and a sticky note saying the work is due tonight"
                  >
                    <div className="o-photo">
                      <svg viewBox="0 0 420 270">
                        <defs>
                          <linearGradient id="wbFace" x1="0" y1="0" x2="1" y2="1">
                            <stop offset="0" stopColor="#EDEBE6" />
                            <stop offset="1" stopColor="#CFCBC3" />
                          </linearGradient>
                          <radialGradient id="wbGlare" cx="0.76" cy="0.2" r="0.45">
                            <stop offset="0" stopColor="#fff" stopOpacity="0.9" />
                            <stop offset="1" stopColor="#fff" stopOpacity="0" />
                          </radialGradient>
                        </defs>
                        <rect width="420" height="270" fill="#9C9890" />
                        <rect x="8" y="8" width="404" height="254" fill="url(#wbFace)" />
                        <ellipse cx="300" cy="200" rx="74" ry="26" fill="#BDB8AF" opacity="0.55" />
                        <g fill="none" stroke="#2F2A27" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" opacity="0.8">
                          <path d="M40 60 C80 55 120 62 150 58 C152 100 149 130 147 160 C110 163 72 158 42 162 C38 126 43 92 40 60" />
                          <path d="M42 88 C80 86 120 90 148 87" />
                          <path d="M268 64 C300 60 340 66 378 62 C380 100 376 128 375 158 C340 161 300 156 270 160 C266 126 270 94 268 64" />
                          <path d="M210 82 C222 98 232 106 240 110 C230 118 220 130 211 142 C200 128 190 118 180 112 C192 104 202 94 210 82" />
                          <path d="M150 110 C160 112 170 110 180 112 M240 110 C250 109 258 111 268 110" />
                          <path d="M52 131 L112 129" strokeWidth="2.4" />
                        </g>
                        <g fontFamily="Caveat, cursive" fill="#2F2A27" opacity="0.85">
                          <text x="62" y="80" fontSize="21">Member</text>
                          <text x="298" y="84" fontSize="21">Book</text>
                          <text x="54" y="114" fontSize="16">id, name</text>
                          <text x="54" y="136" fontSize="16">emial ??</text>
                          <text x="282" y="118" fontSize="16">isbn, title</text>
                          <text x="191" y="116" fontSize="14">borrow</text>
                          <text x="156" y="104" fontSize="16">N</text>
                          <text x="248" y="104" fontSize="16">M?</text>
                          <text x="150" y="214" fontSize="20" fill="#C4492E">FK ??</text>
                        </g>
                        <rect x="8" y="8" width="404" height="254" fill="url(#wbGlare)" />
                      </svg>
                      <span>IMG_2041.jpg</span>
                    </div>
                    <div className="o-sticky">Due tonight<br />11:59 PM!!</div>
                    <div className="o-err">
                      <div className="o-err-head"><i /><i /><i /><span>schema_final_v3.sql</span></div>
                      <pre><b>CREATE TABLE</b> borrows ({'\n'}  member_id INT,{'\n'}  isbn TEXT <b>REFERENCES</b> boook (isbn){'\n'});</pre>
                      <p className="o-err-msg">ERROR: relation &ldquo;boook&rdquo; does not exist</p>
                    </div>
                  </figure>
                </div>

                <div className="o-quote">
                  <div className="o-quote-badge" aria-hidden="true">
                    <svg className="o-bubble" viewBox="0 0 36 30" fill="none">
                      <path d="M18 3C9.7 3 3 8.4 3 15c0 3 1.4 5.7 3.7 7.8L5 27l5.7-2c2.2.8 4.7 1.2 7.3 1.2 8.3 0 15-5.4 15-12S26.3 3 18 3z" stroke="#2A2522" strokeWidth="2.2" fill="#fff" />
                      <path d="M13 15c1.5 2 8.5 2 10 0" stroke="#2A2522" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                    <span className="o-quote-avatar">
                      <svg viewBox="0 0 80 45" fill="currentColor">
                        <path d="M 8 37.5 L 25 7.5 Q 27 3.8 29.5 7.1 L 39 18.8 Q 40 20 41 18.8 L 50.5 7.1 Q 53 3.8 55 7.5 L 72 37.5 Q 74.5 41.8 70.3 39.5 L 41.4 27.6 Q 40 27 38.6 27.6 L 9.7 39.5 Q 5.5 41.8 8 37.5 Z" />
                      </svg>
                    </span>
                  </div>
                  <div>
                    <p className="o-quote-text">&ldquo;Draw it once at the whiteboard. Run the SQL anywhere.&rdquo;</p>
                    <p className="o-quote-meta">&mdash; The Manifest team &middot; SATI Vidisha</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ================================================== Video reel spotlight */}
        <section id="reel" className="o-white o-curved o-reel-band">
          <div className="o-container">
            <h2 className="o-section-title o-reel-title">
              <span className="hl-coral-under">Built-in AI</span> across your whole whiteboard
            </h2>
            <p className="o-section-lead">
              See how freehand sketches, uploaded ER photos, handwriting OCR, and verified SQL come together on one live canvas.
            </p>

            <div className="o-video-stage">
              <svg className="o-reel-sparkles is-top" viewBox="0 0 120 90" fill="none" aria-hidden="true">
                <path d="M48 64 L32 34 M70 54 L66 18 M90 66 L108 42" stroke="#FBBF24" strokeWidth="4.5" strokeLinecap="round" />
              </svg>
              <svg className="o-reel-sparkles is-bot" viewBox="0 0 120 90" fill="none" aria-hidden="true">
                <path d="M22 30 L8 58 M48 36 L44 74 M72 28 L98 48" stroke="#FBBF24" strokeWidth="4.5" strokeLinecap="round" />
              </svg>

              <div className={`o-video-frame ${reelPlaying ? 'is-playing' : ''}`}>
                <ReelPlayer
                  playing={reelPlaying}
                  onTogglePlay={toggleReelPlay}
                />
              </div>
            </div>
          </div>
        </section>

        {/* ================================================== Your boards: new board / share / saved */}
        <section id="boards" className="o-gray o-boards-band">
          <div className="o-container">
            <h2 className="o-section-title">Pick up <span className="hl-teal-under">where you left off</span></h2>
            <p className="o-section-lead">
              Start a board, bring your team in with one link, and come back to it any time. Nothing to set up and nothing to remember to save.
            </p>

            <div className="o-boards-grid">
              <article className="o-feature">
                <span className="o-tag tag-amber">New board</span>
                <h3>A fresh board in one click</h3>
                <div className="o-peek" aria-hidden="true">
                  <span className="o-code-chip">{sampleCode}</span>
                  <span className="o-peek-sub">Your board&rsquo;s code &middot; easy to read out across the lab</span>
                </div>
                <p>Every board gets a short, memorable code. Say it out loud or type it on a phone, and your team is on the same canvas.</p>
                <button type="button" className="btn btn-primary" onClick={startNewBoard}>New board</button>
              </article>

              <article className="o-feature">
                <span className="o-tag tag-paper">Share</span>
                <h3>Invite with a single link</h3>
                <div className="o-peek" aria-hidden="true">
                  <div className="o-url"><span>manifest.app/#/b/{sampleCode}</span><em>Link copied</em></div>
                  <div className="o-peek-people">
                    <span className="stack">
                      <span className="avatar" style={{ background: account.color }}>{userInitials}</span>
                      <span className="avatar" style={{ background: '#6A5F55' }}>OS</span>
                      <span className="avatar" style={{ background: '#713F58' }}>VP</span>
                    </span>
                    3 people on this board
                  </div>
                </div>
                <p>Press <b>Share</b> on any board and the link is copied. Teammates sign in and land straight on your canvas, each with their own name and cursor colour.</p>
                <button type="button" className="btn btn-soft" onClick={openJoinFromBoards}>Join with a code</button>
              </article>

              <article className="o-feature">
                <span className="o-tag tag-rust">Saved</span>
                <h3>Saved as you draw</h3>
                <div className="o-peek" aria-hidden="true">
                  <ul className="o-vers">
                    <li><b>before adding payments</b><span>Roshni &middot; 2 h ago</span></li>
                    <li><b>first draft</b><span>Om &middot; 1 d ago</span></li>
                  </ul>
                </div>
                <p>Every change is stored on the server the moment you make it, so a board survives closed tabs and restarts. Save a named version before a big change and anyone on the board can go back to it.</p>
              </article>
            </div>

            <section className="o-recent" aria-labelledby="recentTitle">
              <div className="o-recent-head">
                <div>
                  <h3 id="recentTitle">Your boards</h3>
                  <p>Every board you started or joined on this profile</p>
                </div>
                <div className="o-recent-tabs" role="tablist" aria-label="Filter boards">
                  <button type="button" role="tab" aria-selected={filter === 'all'} onClick={() => setFilter('all')}>
                    All <b>{counts.all}</b>
                  </button>
                  <button type="button" role="tab" aria-selected={filter === 'owner'} onClick={() => setFilter('owner')}>
                    Made by you <b>{counts.owner}</b>
                  </button>
                  <button type="button" role="tab" aria-selected={filter === 'shared'} onClick={() => setFilter('shared')}>
                    Shared with you <b>{counts.shared}</b>
                  </button>
                </div>
              </div>

              {filteredBoards.length > 0 ? (
                <ul>
                  {filteredBoards.map((r) => (
                    <li key={r.room}>
                      <a href={`#/b/${r.room}`}>
                        <span className="r-title">{r.title || 'Untitled board'}</span>
                        <span className={`r-role ${r.role === 'owner' ? 'r-own' : 'r-shared'}`}>
                          {r.role === 'owner' ? 'Made by you' : r.by ? `Shared by ${r.by}` : 'Shared with you'}
                        </span>
                        <span className="r-code">
                          {r.room}{r.last_target ? ` · ${r.last_target.toUpperCase()}` : ''}
                        </span>
                        <span className="r-when">{ago(r.at)}</span>
                      </a>
                      <span className="o-recent-actions">
                        {r.last_query && (
                          <button type="button" className="o-copy" onClick={() => copySavedQuery(r)}>
                            {copiedQueryRoom === r.room ? 'SQL copied' : 'Copy SQL'}
                          </button>
                        )}
                        <button type="button" className="o-copy" onClick={() => copyBoardLink(r.room)}>
                          {copiedRoom === r.room ? 'Copied' : 'Copy link'}
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Remove ${r.title || r.room} from this list`}
                          onClick={() => removeBoard(r)}
                        >
                          <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none">
                            <path d="M6 6l12 12M18 6L6 18" />
                          </svg>
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="o-recent-empty">{EMPTY_MSG[filter]}</p>
              )}

              <div className="o-recent-foot">
                <p>Got a code from a teammate?</p>
                <form className="o-join-bar" id="boardsJoin" onSubmit={(e) => submitJoin(footCode, e)}>
                  <label htmlFor="code2" className="sr">Board code</label>
                  <input
                    id="code2"
                    ref={footInputRef}
                    value={footCode}
                    onChange={(e) => setFootCode(e.target.value)}
                    placeholder="e.g. slate-bench-482"
                    autoComplete="off"
                    spellCheck="false"
                  />
                  <button className="btn btn-primary" type="submit" disabled={cleanRoom(footCode).length < 4}>Join board</button>
                </form>
              </div>
            </section>
          </div>
        </section>

        {/* ================================================== How it works */}
        <section id="showcase" className="o-white">
          <div className="o-container">
            <h2 className="o-section-title"><span className="hl-coral">Draw it.</span> Manifest writes the SQL.</h2>
            <p className="o-section-lead">
              Two entities, a diamond, an N and an M. Manifest recognises a many-to-many relationship and gives it a
              junction table of its own, with the composite key and both foreign keys.
            </p>

            <div className="o-frame" id="frame" ref={frameRef}>
              <figure className="hero-fig" aria-label="A hand-drawn Student and Course diagram becoming a SQL junction table">
                <svg className="sketch" viewBox="0 0 570 200" role="img" aria-hidden="true">
                  <path d="M24 52 C80 48 150 55 206 50 C209 92 207 118 204 150 C150 154 84 148 26 152 C22 118 26 86 24 52" pathLength="560" style={{ '--len': 560, '--delay': '0.2s' }} />
                  <path d="M25 88 C90 86 150 90 205 87" pathLength="190" style={{ '--len': 190, '--delay': '0.9s' }} />
                  <path d="M364 52 C420 49 488 54 544 50 C546 90 543 120 541 150 C486 153 420 149 364 153 C361 118 365 84 364 52" pathLength="560" style={{ '--len': 560, '--delay': '0.6s' }} />
                  <path d="M365 88 C430 85 490 90 543 87" pathLength="190" style={{ '--len': 190, '--delay': '1.2s' }} />
                  <path d="M285 66 C300 90 312 102 322 104 C308 114 296 128 286 144 C270 124 258 112 248 104 C262 98 274 86 285 66" pathLength="300" style={{ '--len': 300, '--delay': '1.4s' }} />
                  <path d="M206 104 C220 106 234 103 248 104" pathLength="44" style={{ '--len': 44, '--delay': '1.9s' }} />
                  <path d="M322 104 C336 103 350 105 364 104" pathLength="44" style={{ '--len': 44, '--delay': '2.0s' }} />
                  <text x="115" y="75" textAnchor="middle" className="s-t">Student</text>
                  <text x="454" y="75" textAnchor="middle" className="s-t">Course</text>
                  <text x="285" y="112" textAnchor="middle" className="s-r">enrolls</text>
                  <text x="40" y="115" className="s-a">student_id (PK)</text>
                  <text x="40" y="137" className="s-a">name</text>
                  <text x="380" y="115" className="s-a">course_id (PK)</text>
                  <text x="380" y="137" className="s-a">title</text>
                  <text x="226" y="96" className="s-c">N</text>
                  <text x="336" y="96" className="s-c">M</text>
                </svg>
                <pre className="sql-out" aria-hidden="true">
                  <span className="l" style={{ '--i': 0 }}><b>CREATE TABLE</b> enrolls (</span>{'\n'}
                  <span className="l" style={{ '--i': 1 }}>  student_id <i>INTEGER</i> <b>NOT NULL</b>,</span>{'\n'}
                  <span className="l" style={{ '--i': 2 }}>  course_id  <i>INTEGER</i> <b>NOT NULL</b>,</span>{'\n'}
                  <span className="l" style={{ '--i': 3 }}>  <b>PRIMARY KEY</b> (student_id, course_id),</span>{'\n'}
                  <span className="l" style={{ '--i': 4 }}>  <b>FOREIGN KEY</b> (student_id) <b>REFERENCES</b> student,</span>{'\n'}
                  <span className="l" style={{ '--i': 5 }}>  <b>FOREIGN KEY</b> (course_id) <b>REFERENCES</b> course</span>{'\n'}
                  <span className="l" style={{ '--i': 6 }}>);</span>
                </pre>
                <figcaption>Many students, many courses: the diamond became its own table.</figcaption>
              </figure>
            </div>

            <ol className="o-steps">
              <li>
                <span className="o-step-n">1</span>
                <h3>Sketch</h3>
                <p>Place shapes with <kbd>R</kbd> <kbd>D</kbd> <kbd>O</kbd> <kbd>P</kbd>, or press <kbd>W</kbd> and draw freehand. Rough boxes, diamonds and ovals snap into clean shapes.</p>
              </li>
              <li>
                <span className="o-step-n">2</span>
                <h3>Label</h3>
                <p>Double-click to type, or write by hand inside a shape. Add <code>(PK)</code>, <code>(required)</code> or <code>name: type</code> to an attribute, and <code>1</code>, <code>N</code> or <code>M</code> to a connector.</p>
              </li>
              <li>
                <span className="o-step-n">3</span>
                <h3>Make the code</h3>
                <p>Choose PostgreSQL, MySQL, SQLite, Mermaid or pseudocode. SQL is executed before you see it, and anything Manifest had to guess is listed under &ldquo;Assumptions made&rdquo;.</p>
              </li>
            </ol>
          </div>
        </section>

        {/* ================================================== Engine */}
        <section id="productivity" className="o-gray o-engine-band">
          <div className="o-container">
            <h2 className="o-section-title">Fast to draw, <span className="hl-gold-under">safe to ship</span></h2>
            <p className="o-section-lead">Six stages, from the canvas to the code. Here is what each one does for you.</p>

            <div className="o-prod-grid">
              <article className="o-mini-card">
                <div className="o-mini-head">
                  <span className="o-tag tag-amber">Stages 1 &amp; 2</span>
                  <h3>A shared canvas you can drive from the keyboard</h3>
                </div>
                <ul className="o-mini-list">
                  <li><span>Entity &middot; relationship &middot; attribute &middot; start/end</span><b>R D O P</b></li>
                  <li><span>Connector &middot; flow arrow</span><b>L A</b></li>
                  <li><span>Sketch freehand</span><b>W</b></li>
                  <li><span>Edit a label</span><b>Enter</b></li>
                  <li><span>Undo your own changes</span><b>Ctrl+Z</b></li>
                  <li><span>Zoom to fit</span><b>0</b></li>
                </ul>
              </article>

              <article className="o-mini-card">
                <div className="o-mini-head">
                  <span className="o-tag tag-paper">Stages 3 &amp; 4</span>
                  <h3>Recognition that asks when it&rsquo;s unsure</h3>
                </div>
                <p className="o-mini-copy">
                  A compact CNN (89,510 parameters) snaps freehand shapes into clean ones, scoring 99.7% on 6,000 held-out
                  test drawings. When it isn&rsquo;t confident, your ink stays put and a chip offers its best guesses.
                  Handwritten labels are read by Tesseract, running in your browser.
                </p>
                <div className="o-mini-badges">
                  <span>Rectangle</span><span>Diamond</span><span>Ellipse</span><span>Pill</span><span>Line</span>
                </div>
              </article>

              <article className="o-mini-card">
                <div className="o-mini-head">
                  <span className="o-tag tag-rust">Stages 5 &amp; 6</span>
                  <h3>Code that has already been run</h3>
                </div>
                <div className="o-chat-bubble">
                  <p className="o-chat-q">Will this DDL actually execute?</p>
                  <p className="o-chat-a">
                    It already has. Every SQL result runs in a fresh in-memory database, and the tables, primary keys and
                    foreign keys it created are read back and shown to you.
                  </p>
                </div>
                <div className="o-mini-badges">
                  <span>PostgreSQL</span><span>MySQL</span><span>SQLite</span><span>Mermaid</span><span>Pseudocode</span><span>PNG</span>
                </div>
              </article>
            </div>

            <div className="o-stats" id="results">
              <div className="o-stat"><b>36 / 36</b><span>generated SQL scripts execute: 12 reference diagrams in 3 dialects</span></div>
              <div className="o-stat"><b>12 / 12</b><span>schemas match the intended tables, primary keys and foreign keys</span></div>
              <div className="o-stat"><b>99.7%</b><span>shape accuracy on 6,000 held-out synthetic test drawings</span></div>
              <div className="o-stat"><b>1.5 ms</b><span>p95 sync time with 40 people on one board, and zero edits lost</span></div>
            </div>
            <p className="o-stats-note">Sync measured on loopback; over the internet, add your network&rsquo;s round-trip time. Full method in the project&rsquo;s evaluation report.</p>
          </div>
        </section>

        {/* ================================================== About */}
        <section id="about" className="o-about">
          <div className="o-container">
            <h2 className="o-section-title o-title-left">
              Diagramming <span className="hl-circle">software</span><br />
              done <span className="hl-blue-under">right.</span>
            </h2>

            <div className="o-about-grid">
              <article className="o-card">
                <h3>Open &amp; Collaborative</h3>
                <p>
                  Built for classrooms, engineering teams, and hackathons. Open a board, share the link, and collaborate
                  simultaneously with live cursors, shared undo/redo, and automatic room persistence.
                </p>
                <button type="button" className="btn btn-primary" onClick={startNewBoard}>Start a board</button>
              </article>

              <article className="o-card">
                <h3>No vendor lock-in</h3>
                <p>
                  Your diagrams export cleanly to standard PostgreSQL, MySQL, or SQLite DDL, Mermaid diagrams, structured
                  pseudocode, and high-resolution PNG snapshots &mdash; ready to copy straight into your repo.
                </p>
                <button type="button" className="btn btn-paper" onClick={() => jump('showcase')}>See live example</button>
              </article>

              <article className="o-card">
                <h3>Private, hybrid recognition</h3>
                <p>
                  Works out of the box with deterministic interpretation rules, or optionally pairs with an LLM
                  (with automatic rule-based fallback if validation fails). Handwriting OCR runs locally via WebAssembly.
                </p>
              </article>

              <article className="o-card">
                <h3>About the Manifest Team</h3>
                <p>
                  Final-year B.Tech (AI &amp; Data Science) project (<strong>AI2026TID08</strong>) built by{' '}
                  <strong>Om Soni</strong>, <strong>Vani Pawar</strong>, and <strong>Roshni Rajani</strong>, guided by{' '}
                  <strong>Prof. Ruchi Srivastava</strong> at Samrat Ashok Technological Institute, Vidisha.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* ================================================== Final CTA */}
        <section className="o-cta">
          <div className="o-cta-inner">
            <div className="o-burst-wrap">
              <svg className="o-burst" viewBox="0 0 360 110" fill="none" aria-hidden="true">
                <path d="M180 12v22M145 20l12 18M215 20l-12 18M85 45l24 8M275 45l-24 8M65 72l26-2M295 72l-26-2" stroke="#FBBF24" strokeWidth="3.5" strokeLinecap="round" />
              </svg>
              <h2 className="o-display o-cta-title">Sketch<br /><span className="hl-teal">your next schema</span></h2>
            </div>
            <button type="button" className="btn btn-primary btn-lg" onClick={startNewBoard}>Start now</button>
            <div className="o-cta-note">
              <span className="o-up-arrow" aria-hidden="true">&uarr;</span>
              <span>Nothing to install<br />Share it in one click</span>
            </div>
          </div>
        </section>

        {/* ================================================== Footer */}
        <footer className="o-footer">
          <div className="o-container">
            <div className="o-footer-logo">
              <Logo />
            </div>
            <div className="o-footer-grid">
              <div>
                <h4>Workspace</h4>
                <ul>
                  <li><button type="button" onClick={startNewBoard}>New board</button></li>
                  <li><button type="button" onClick={openJoinFromBoards}>Join with a code</button></li>
                  <li><button type="button" onClick={() => jump('boards')}>Your boards</button></li>
                  <li><button type="button" onClick={() => jump('showcase')}>How it works</button></li>
                </ul>
              </div>
              <div>
                <h4>Features</h4>
                <ul>
                  <li><button type="button" onClick={() => jump('productivity')}>Sketch to shape</button></li>
                  <li><button type="button" onClick={() => jump('productivity')}>Handwriting recognition</button></li>
                  <li><button type="button" onClick={() => jump('productivity')}>Verified SQL</button></li>
                  <li><button type="button" onClick={() => jump('boards')}>Share links &amp; saved versions</button></li>
                </ul>
              </div>
              <div>
                <h4>Project</h4>
                <ul>
                  <li><button type="button" onClick={() => jump('about')}>About the team</button></li>
                  <li><button type="button" onClick={() => jump('results')}>Evaluation results</button></li>
                  <li>B.Tech AI &amp; DS</li>
                  <li>Guided by Prof. Ruchi Srivastava</li>
                </ul>
              </div>
              <div className="o-footer-bio">
                <p>
                  Manifest is a real-time collaborative whiteboard that understands what you draw: sketched ER diagrams
                  become validated SQL, and flowcharts become Mermaid or pseudocode. Built at Samrat Ashok Technological
                  Institute, Vidisha.
                </p>
                <div className="o-stack" aria-label="Built with">
                  <span>React</span><span>Konva</span><span>Yjs CRDT</span><span>FastAPI</span><span>PyTorch</span><span>Tesseract.js</span><span>SQLite</span>
                </div>
              </div>
            </div>
          </div>
          <div className="o-footer-bar">
            <div className="o-container">
              <span>&copy; 2026 Manifest &middot; Collaborative whiteboard with diagram understanding</span>
              <button type="button" onClick={() => jump('top')}>Back to top &uarr;</button>
            </div>
          </div>
        </footer>
      </div>

      {toast && <div className="o-toast" role="status">{toast}</div>}
    </>
  )
}
