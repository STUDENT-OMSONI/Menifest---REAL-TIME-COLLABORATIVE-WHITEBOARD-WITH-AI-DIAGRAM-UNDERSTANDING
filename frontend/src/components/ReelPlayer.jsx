import { useEffect, useRef, useState } from 'react'

export const REEL_DURATION = 18.0

export const REEL_CHAPTERS = [
  { id: 'workflow', label: '01 Workflow', time: 0.2 },
  { id: 'brand', label: '02 Manifest', time: 4.0 },
  { id: 'sketch', label: '03 Sketch to SQL', time: 6.8 },
  { id: 'tools', label: '04 AI & OCR', time: 9.5 },
  { id: 'demo', label: '05 Live Demo', time: 13.7 },
]

const SLOT_ITEMS = [
  'Flowcharts',
  'Lab Teams',
  'DB Courses',
  'ER Diagrams',
  'SQL Schemas',
  'Paper Photos',
  'Code Reviews',
]

const TOOL_CARDS = [
  { title: 'Shape CNN', badge: '99.7% acc', color: '#C4492E', desc: 'Snaps freehand boxes, diamonds & ovals cleanly' },
  { title: 'Handwriting OCR', badge: 'In-Browser', color: '#2F2A27', desc: 'Reads field names & (PK) tags directly from ink' },
  { title: 'Camera & Upload', badge: 'Photo Scan', color: '#D97706', desc: 'Capture paper ER diagrams into live nodes' },
  { title: 'Verified SQL', badge: 'Postgres / SQL', color: '#16804C', desc: 'Runs DDL on a real DB before you copy' },
  { title: 'Flowchart Engine', badge: 'Mermaid', color: '#713F58', desc: 'Branches & loops compile to pseudocode' },
  { title: 'Share Link', badge: 'Edit / View', color: '#2F2A27', desc: 'Canva-style access control for every link' },
]

const SQL_LINES = [
  { text: 'CREATE TABLE customer (', color: '#F2ECE0' },
  { text: '  customer_id INTEGER PRIMARY KEY,', color: '#FBBF24' },
  { text: '  name TEXT,', color: '#B7AB9C' },
  { text: '  email TEXT UNIQUE', color: '#B7AB9C' },
  { text: ');', color: '#F2ECE0' },
  { text: '', color: '#F2ECE0' },
  { text: 'CREATE TABLE orders (', color: '#F2ECE0' },
  { text: '  order_id INTEGER PRIMARY KEY,', color: '#FBBF24' },
  { text: '  customer_id INTEGER NOT NULL', color: '#B7AB9C' },
  { text: '    REFERENCES customer(customer_id),', color: '#86EFAC' },
  { text: '  total NUMERIC', color: '#B7AB9C' },
  { text: ');', color: '#F2ECE0' },
]

const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x))
const easeOutCubic = (t) => {
  const c = clamp(t)
  return 1 - (1 - c) ** 3
}
const easeInOutCubic = (t) => {
  const c = clamp(t)
  return c < 0.5 ? 4 * c * c * c : 1 - ((-2 * c + 2) ** 3) / 2
}
const easeOutBack = (t) => {
  const c = clamp(t)
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * ((c - 1) ** 3) + c1 * ((c - 1) ** 2)
}

function windowAlpha(t, start, end, fade = 0.36) {
  if (t < start - fade * 0.4 || t > end + fade * 0.4) return 0
  const fin = clamp((t - start) / fade)
  const fout = clamp((end - t) / fade)
  return Math.min(fin, fout)
}

function WingMark({ className = '', style }) {
  return (
    <svg viewBox="0 0 80 45" fill="currentColor" className={className} style={style} aria-hidden="true">
      <path d="M 8 37.5 L 25 7.5 Q 27 3.8 29.5 7.1 L 39 18.8 Q 40 20 41 18.8 L 50.5 7.1 Q 53 3.8 55 7.5 L 72 37.5 Q 74.5 41.8 70.3 39.5 L 41.4 27.6 Q 40 27 38.6 27.6 L 9.7 39.5 Q 5.5 41.8 8 37.5 Z" />
    </svg>
  )
}

function CursorBadge({ x, y, name, color }) {
  return (
    <div
      className="rp-cursor"
      style={{ left: `${x}%`, top: `${y}%` }}
    >
      <svg viewBox="0 0 18 24" width="16" height="22" aria-hidden="true">
        <path
          d="M1 1 L1 18 L5.5 13.8 L8.8 21 L11.8 19.6 L8.5 12.6 L15 12.2 Z"
          fill={color}
          stroke="#fff"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
      <span style={{ background: color }}>{name}</span>
    </div>
  )
}

export default function ReelPlayer({ playing, onTogglePlay, activeChapter, onChapterChange, seekRequest }) {
  const stageRef = useRef(null)
  const [time, setTime] = useState(0)
  const [visible, setVisible] = useState(true)
  const timeRef = useRef(0)
  const lastChapterRef = useRef(activeChapter)

  useEffect(() => {
    const el = stageRef.current
    if (!el || !('IntersectionObserver' in window)) return undefined
    const io = new IntersectionObserver(
      (entries) => setVisible(entries.some((e) => e.isIntersecting)),
      { threshold: 0.1 }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (!seekRequest) return
    const next = ((seekRequest.time % REEL_DURATION) + REEL_DURATION) % REEL_DURATION
    timeRef.current = next
    setTime(next)
  }, [seekRequest])

  useEffect(() => {
    if (!playing || !visible) return undefined
    let raf = 0
    let last = performance.now()
    const tick = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const next = (timeRef.current + dt) % REEL_DURATION
      timeRef.current = next
      setTime(next)

      let ch = REEL_CHAPTERS[0].id
      for (const item of REEL_CHAPTERS) {
        if (next >= item.time - 0.15) ch = item.id
      }
      if (ch !== lastChapterRef.current) {
        lastChapterRef.current = ch
        onChapterChange?.(ch)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, visible, onChapterChange])

  const seekFraction = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const frac = clamp((e.clientX - rect.left) / rect.width)
    const sec = frac * REEL_DURATION
    timeRef.current = sec
    setTime(sec)
    let ch = REEL_CHAPTERS[0].id
    for (const item of REEL_CHAPTERS) {
      if (sec >= item.time - 0.15) ch = item.id
    }
    lastChapterRef.current = ch
    onChapterChange?.(ch)
  }

  // Scene opacities (smooth crossfades, zero flicker)
  const a1 = windowAlpha(time, 0.0, 3.8, 0.35)
  const a2 = windowAlpha(time, 3.8, 6.6, 0.38)
  const a3 = windowAlpha(time, 6.6, 9.2, 0.35)
  const a4 = windowAlpha(time, 9.2, 13.4, 0.38)
  const a5 = windowAlpha(time, 13.4, 16.5, 0.38)
  const a6 = windowAlpha(time, 16.5, 18.0, 0.35)

  // Scene 1 math
  const s1LeftP = easeOutCubic(clamp(time / 0.7))
  const s1Scroll = easeInOutCubic(clamp((time - 0.2) / 2.3))
  const s1Index = 0.25 + s1Scroll * 2.75 // lands cleanly on 3 ("ER Diagrams")
  const s1Glow = clamp((time - 2.35) / 0.45)
  const s1RightP = easeOutCubic(clamp((time - 0.55) / 0.6))

  // Scene 2 math
  const t2 = Math.max(0, time - 3.8)
  const s2Zoom = easeOutCubic(clamp(t2 / 1.15))
  const s2Scale = 2.05 - 1.05 * s2Zoom + (t2 > 1.15 ? 0.03 * clamp((t2 - 1.15) / 1.6) : 0)
  const s2Sub = easeOutCubic(clamp((t2 - 1.05) / 0.5))

  // Scene 3 math
  const t3 = Math.max(0, time - 6.6)
  const s3Swipe = easeOutCubic(clamp(t3 / 0.75))
  const s3Pop = easeOutBack(clamp((t3 - 0.18) / 0.6))
  const s3Sub = easeOutCubic(clamp((t3 - 0.85) / 0.45))

  // Scene 4 math
  const t4 = Math.max(0, time - 9.2)
  const s4Win = easeOutCubic(clamp((t4 - 0.18) / 0.8))
  const s4Under = easeOutCubic(clamp((t4 - 0.35) / 0.55))
  const s4Active = t4 > 0.9 ? Math.floor(clamp((t4 - 0.9) / 3.0) * 6) % 6 : -1

  // Scene 5 math
  const t5 = Math.max(0, time - 13.4)
  const s5Draw = easeOutCubic(clamp(t5 / 0.65))
  const s5ClickP = easeInOutCubic(clamp(t5 / 1.15))
  const s5Pulse = 1 - 0.07 * Math.exp(-Math.pow((t5 - 1.25) * 7, 2))
  const s5Verified = easeOutCubic(clamp((t5 - 1.25) / 0.45))
  const s5Assump = easeOutCubic(clamp((t5 - 1.65) / 0.45))

  // Scene 6 math
  const t6 = Math.max(0, time - 16.5)
  const s6Scale = 0.92 + 0.08 * easeOutCubic(clamp(t6 / 0.5))

  const progressPct = (time / REEL_DURATION) * 100

  return (
    <div
      ref={stageRef}
      id="manifest-reel-stage"
      className="rp-stage"
      onClick={onTogglePlay}
      role="region"
      aria-label="Manifest interactive product reel"
    >
      {/* SCENE 1: Kinetic slot reel */}
      {a1 > 0.005 && (
        <div className="rp-scene rp-dark" style={{ opacity: a1 }}>
          <div className="rp-s1-row">
            <span
              className="rp-s1-left"
              style={{
                opacity: s1LeftP,
                transform: `translate3d(${(1 - s1LeftP) * -28}px, 0, 0)`,
              }}
            >
              Built for your
            </span>

            <div className="rp-slot-col" aria-hidden="true">
              {SLOT_ITEMS.map((item, i) => {
                const dy = (i - s1Index) * 74
                const dist = Math.abs(i - s1Index)
                const itemOpacity = clamp(1 - dist * 0.42)
                const itemScale = 1 - Math.min(0.22, dist * 0.08)
                const isLanded = i === 3
                return (
                  <div
                    key={item}
                    className={`rp-slot-item ${isLanded && s1Glow > 0.2 ? 'is-focus' : ''}`}
                    style={{
                      opacity: itemOpacity,
                      transform: `translate3d(-50%, calc(-50% + ${dy}px), 0) scale(${itemScale})`,
                      backgroundColor: isLanded ? `rgba(251, 191, 36, ${0.22 * s1Glow})` : 'transparent',
                    }}
                  >
                    {item}
                  </div>
                )
              })}
            </div>

            <span
              className="rp-s1-right"
              style={{
                opacity: s1RightP,
                transform: `translate3d(0, ${(1 - s1RightP) * 14}px, 0)`,
              }}
            >
              workflow
            </span>
          </div>
        </div>
      )}

      {/* SCENE 2: Brand zoom reveal with subtle motion echoes */}
      {a2 > 0.005 && (
        <div className="rp-scene rp-dark" style={{ opacity: a2 }}>
          <div className="rp-s2-wrap">
            <span className="rp-s2-wel" style={{ opacity: clamp(t2 / 0.45) }}>
              Welcome to
            </span>
            <div className="rp-s2-brand-box">
              {[2, 1].map((k) => {
                const ep = easeOutCubic(clamp((t2 - k * 0.05) / 1.15))
                const es = 2.05 - 1.05 * ep
                return (
                  <div
                    key={k}
                    className="rp-s2-echo"
                    style={{
                      opacity: (1 - s2Zoom) * 0.2,
                      transform: `scale(${es})`,
                    }}
                  >
                    <WingMark className="rp-s2-wing" />
                    <span>MANIFEST</span>
                  </div>
                )
              })}
              <div
                className="rp-s2-main"
                style={{ transform: `scale(${s2Scale})` }}
              >
                <WingMark className="rp-s2-wing" />
                <span>MANIFEST</span>
              </div>
            </div>
            <p
              className="rp-s2-sub"
              style={{
                opacity: s2Sub,
                transform: `translate3d(0, ${(1 - s2Sub) * 14}px, 0)`,
              }}
            >
              Whiteboard &rarr; Shape CNN + OCR &rarr; Verified SQL
            </p>
          </div>
        </div>
      )}

      {/* SCENE 3: Paper grid + Yellow marker brush reveal */}
      {a3 > 0.005 && (
        <div className="rp-scene rp-paper" style={{ opacity: a3 }}>
          <div className="rp-s3-wrap">
            <div className="rp-s3-badge-wrap">
              <div
                className="rp-s3-stroke is-back"
                style={{ clipPath: `inset(0 ${Math.max(0, (1 - s3Swipe) * 100)}% 0 0)` }}
              />
              <div
                className="rp-s3-stroke is-front"
                style={{ clipPath: `inset(0 ${Math.max(0, (1 - clamp(t3 / 0.85)) * 100)}% 0 0)` }}
              />
              <h3
                className="rp-s3-title"
                style={{
                  opacity: clamp((t3 - 0.12) / 0.35),
                  transform: `scale(${0.86 + 0.14 * s3Pop})`,
                }}
              >
                Sketch to SQL
              </h3>
            </div>
            <p
              className="rp-s3-sub"
              style={{
                opacity: s3Sub,
                transform: `translate3d(0, ${(1 - s3Sub) * 12}px, 0)`,
              }}
            >
              With live ER photo capture, handwriting OCR &amp; dialect checks
            </p>
          </div>
        </div>
      )}

      {/* SCENE 4: "sketch together, run verified SQL" + rising 6-card window */}
      {a4 > 0.005 && (
        <div className="rp-scene rp-dark" style={{ opacity: a4 }}>
          <div className="rp-s4-wrap">
            <div
              className="rp-s4-head"
              style={{ transform: `translate3d(0, ${(1 - easeOutCubic(clamp(t4 / 0.5))) * 16}px, 0)` }}
            >
              <span className="rp-s4-sans">sketch together, run </span>
              <span className="rp-s4-hand">
                verified SQL
                <i style={{ transform: `scaleX(${s4Under})` }} />
              </span>
            </div>

            <div
              className="rp-s4-win"
              style={{
                opacity: clamp((t4 - 0.1) / 0.45),
                transform: `translate3d(0, ${(1 - s4Win) * 68}px, 0)`,
              }}
            >
              <div className="rp-s4-bar">
                <span className="rp-s4-brand">
                  <WingMark className="rp-s4-wing" />
                  <strong>Manifest Tools</strong>
                </span>
                <span className="rp-s4-search">Search capabilities...</span>
                <span className="rp-s4-pill">6 active</span>
              </div>
              <div className="rp-s4-grid">
                {TOOL_CARDS.map((card, i) => (
                  <div
                    key={card.title}
                    className={`rp-s4-card ${s4Active === i ? 'is-active' : ''}`}
                    style={{
                      opacity: easeOutCubic(clamp((t4 - 0.25 - i * 0.06) / 0.4)),
                    }}
                  >
                    <div className="rp-s4-card-top">
                      <span className="rp-s4-icon">
                        <i style={{ background: card.color }} />
                      </span>
                      <div>
                        <h4>{card.title}</h4>
                        <span className="rp-s4-badge" style={{ background: card.color }}>{card.badge}</span>
                      </div>
                    </div>
                    <p>{card.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SCENE 5: Live ER Board + Verified PostgreSQL Output */}
      {a5 > 0.005 && (
        <div className="rp-scene rp-paper" style={{ opacity: a5 }}>
          <div className="rp-s5-wrap">
            <div className="rp-s5-head">
              <span className="rp-s5-hand">Sketch. Click. Verified.</span>
              <span className="rp-s5-meta">ER Diagram &rarr; Validated PostgreSQL DDL</span>
            </div>

            <div className="rp-s5-cols">
              <div className="rp-s5-board">
                <div className="rp-s5-bhead">
                  <span>orders_schema &middot; Live</span>
                  <span
                    className="rp-s5-btn"
                    style={{ transform: `scale(${s5Pulse})` }}
                  >
                    Make the code
                  </span>
                </div>
                <div className="rp-s5-canvas">
                  <svg className="rp-s5-svg" viewBox="0 0 560 320" aria-hidden="true" style={{ opacity: s5Draw }}>
                    <line x1="194" y1="154" x2="366" y2="154" stroke="#2A2522" strokeWidth="2.6" />
                    <rect x="26" y="88" width="168" height="136" rx="8" fill="#fff" stroke="#2A2522" strokeWidth="2.4" />
                    <line x1="26" y1="124" x2="194" y2="124" stroke="#2A2522" strokeWidth="2" />
                    <text x="110" y="112" textAnchor="middle" fontWeight="700" fontSize="16" fill="#2A2522">Customer</text>
                    <text x="38" y="148" fontFamily="var(--mono)" fontSize="12" fill="#C4492E">customer_id (PK)</text>
                    <text x="38" y="172" fontFamily="var(--mono)" fontSize="12" fill="#2A2522">name: text</text>
                    <text x="38" y="196" fontFamily="var(--mono)" fontSize="12" fill="#2A2522">email (unique)</text>

                    <polygon points="280,120 330,154 280,188 230,154" fill="#fff" stroke="#2A2522" strokeWidth="2.4" />
                    <text x="280" y="159" textAnchor="middle" fontWeight="700" fontSize="13.5" fill="#2A2522">places</text>
                    <text x="206" y="144" fontWeight="700" fontSize="15" fill="#C4492E">1</text>
                    <text x="342" y="144" fontWeight="700" fontSize="15" fill="#C4492E">N</text>

                    <rect x="366" y="88" width="168" height="136" rx="8" fill="#fff" stroke="#2A2522" strokeWidth="2.4" />
                    <line x1="366" y1="124" x2="534" y2="124" stroke="#2A2522" strokeWidth="2" />
                    <text x="450" y="112" textAnchor="middle" fontWeight="700" fontSize="16" fill="#2A2522">Orders</text>
                    <text x="378" y="148" fontFamily="var(--mono)" fontSize="12" fill="#C4492E">order_id (PK)</text>
                    <text x="378" y="172" fontFamily="var(--mono)" fontSize="12" fill="#2A2522">total: numeric</text>
                    <text x="378" y="196" fontFamily="var(--mono)" fontSize="12" fill="#2A2522">placed_at</text>
                  </svg>

                  <div className="rp-s5-dock">Camera &nbsp;|&nbsp; Upload ER</div>

                  <CursorBadge
                    x={26 + Math.sin(t5 * 2.2) * 8}
                    y={72 + Math.cos(t5 * 2.0) * 5}
                    name="Om"
                    color="#6A5F55"
                  />
                  <CursorBadge
                    x={54 + 25 * s5ClickP}
                    y={70 - 78 * s5ClickP}
                    name="Vani"
                    color="#713F58"
                  />
                </div>
              </div>

              <div className="rp-s5-out">
                <div className="rp-s5-ohead">PostgreSQL Output</div>
                <div
                  className="rp-s5-verified"
                  style={{
                    opacity: s5Verified,
                    transform: `translate3d(0, ${(1 - s5Verified) * 6}px, 0)`,
                  }}
                >
                  <strong>Tested on a real database:</strong>
                  <span>2 tables, 6 columns, 1 foreign key</span>
                </div>
                <pre className="rp-s5-sql">
                  {SQL_LINES.map((ln, idx) => (
                    <span
                      key={idx}
                      style={{
                        color: ln.color,
                        opacity: clamp((t5 - 0.35 - idx * 0.06) / 0.25),
                      }}
                    >
                      {ln.text || ' '}
                      {'\n'}
                    </span>
                  ))}
                </pre>
                <div
                  className="rp-s5-assump"
                  style={{
                    opacity: s5Assump,
                    transform: `translate3d(0, ${(1 - s5Assump) * 8}px, 0)`,
                  }}
                >
                  <strong>Assumptions made</strong>
                  <span>&middot; 1:N on places &rarr; FK on orders</span>
                  <span>&middot; Validated with live query check</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SCENE 6: Outro */}
      {a6 > 0.005 && (
        <div className="rp-scene rp-dark" style={{ opacity: a6 }}>
          <div className="rp-s6-wrap" style={{ transform: `scale(${s6Scale})` }}>
            <WingMark className="rp-s6-wing" />
            <h3 className="rp-s6-title">Sketch. Sync. Ship.</h3>
            <div className="rp-s6-pills">
              <span>ER Diagrams</span>
              <span>Flowcharts</span>
              <span>Camera Scan</span>
              <span>Verified SQL</span>
              <span>Canva-Style Share</span>
            </div>
          </div>
        </div>
      )}

      {/* Subtle paused pill if paused */}
      {!playing && (
        <div className="rp-paused-badge" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
            <path d="M8 5.5v13l10-6.5-10-6.5z" />
          </svg>
        </div>
      )}

      {/* Thin smooth scrub track at bottom of frame */}
      <div
        className="rp-scrub"
        onClick={(e) => {
          e.stopPropagation()
          seekFraction(e)
        }}
        role="slider"
        aria-label="Video playback timeline"
        aria-valuemin={0}
        aria-valuemax={REEL_DURATION}
        aria-valuenow={Number(time.toFixed(1))}
      >
        <div className="rp-scrub-fill" style={{ transform: `scaleX(${progressPct / 100})` }} />
      </div>
    </div>
  )
}
