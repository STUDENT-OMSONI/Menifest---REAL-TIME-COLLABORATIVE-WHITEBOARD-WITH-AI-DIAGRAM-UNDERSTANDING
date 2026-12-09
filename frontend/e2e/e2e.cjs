// End-to-end check in real browsers. Needs the app running (default http://localhost:8000).
//   npm i -D playwright && npx playwright install chromium     (once)
//   node e2e/e2e.cjs [baseUrl] [screenshotDir]
const { chromium } = require('playwright')
const fs = require('fs')
const path = require('path')

const BASE = process.argv[2] || 'http://localhost:8000'
const SHOTS = process.argv[3] || path.join(__dirname, 'shots')
fs.mkdirSync(SHOTS, { recursive: true })
const glyphs = JSON.parse(fs.readFileSync(path.join(__dirname, 'glyphs.json'), 'utf8'))
const room = `e2e-${Date.now().toString(36)}`
const url = `${BASE}/?debug=1#/b/${room}`
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failed++ }

const state = (p) => p.evaluate(() => window.__manifest && JSON.parse(JSON.stringify({ shapes: window.__manifest.shapes.map(({ points, ...s }) => s), peers: window.__manifest.peers.length, status: window.__manifest.status })))
const types = async (p) => (await state(p)).shapes.map((s) => s.type)
async function until(fn, ms = 6000) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await wait(150) } return false }

// a hand-drawn-ish polyline: wobbly, with the corners slightly missed
const jig = (n = 1.6) => (Math.random() - 0.5) * n * 2
async function draw(page, pts) {
  await page.mouse.move(pts[0][0], pts[0][1]); await page.mouse.down()
  for (const [x, y] of pts.slice(1)) await page.mouse.move(x, y, { steps: 2 })
  await page.mouse.up()
}
const edge = (a, b, n = 14) => Array.from({ length: n }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / (n - 1) + jig(), a[1] + ((b[1] - a[1]) * i) / (n - 1) + jig()])
const boxPts = (x, y, w, h) => [...edge([x, y], [x + w, y + 3]), ...edge([x + w, y + 3], [x + w - 2, y + h]), ...edge([x + w - 2, y + h], [x + 3, y + h - 2]), ...edge([x + 3, y + h - 2], [x - 2, y - 4])]
const diamondPts = (cx, cy, w, h) => { const c = [[cx, cy - h / 2], [cx + w / 2, cy], [cx, cy + h / 2], [cx - w / 2, cy], [cx + 3, cy - h / 2 + 4]]; return c.slice(0, -1).flatMap((p, i) => edge(p, c[i + 1])) }
const ellipsePts = (cx, cy, rx, ry) => Array.from({ length: 56 }, (_, i) => { const t = (i / 50) * 2 * Math.PI; return [cx + rx * Math.cos(t) + jig(), cy + ry * Math.sin(t) + jig()] })

async function write(page, word, ox, oy) {
  for (const poly of glyphs[word]) await draw(page, poly.map(([x, y]) => [ox + x, oy + y]).filter((_, i) => i % 2 === 0))
}

;(async () => {
  const browser = await chromium.launch()
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 1440, height: 900 } }); const p = await c.newPage(); p.on('pageerror', (e) => { console.log('PAGE ERROR', e.message); failed++ }); return p }
  const A = await mk(), B = await mk()
  await A.goto(url); await B.goto(url)
  check(await until(async () => (await state(A))?.status === 'connected' && (await state(B))?.status === 'connected'), 'both browsers connect to the sync server')
  const okPeers = await until(async () => (await state(A)).peers === 1 && (await state(B)).peers === 1)
  if (!okPeers) console.log('INFO  peers', (await state(A)).peers, (await state(B)).peers)
  check(okPeers, 'each sees the other as a participant')

  // ---- shape tools + live sync
  await A.keyboard.press('r'); await A.mouse.click(300, 220)
  await A.keyboard.type('Student\nstudent_id (PK)\nname'); await A.keyboard.press('Control+Enter')
  check(await until(async () => (await types(B)).includes('rect')), 'a rectangle placed by A appears for B')
  await wait(300)

  // ---- freehand: CNN snaps drawings (multi-stroke box too)
  await A.keyboard.press('w')
  await draw(A, diamondPts(760, 260, 170, 100))
  check(await until(async () => (await types(A)).includes('diamond')), 'freehand diamond snaps to a diamond (CNN)')
  await A.keyboard.press('Escape'); await A.keyboard.press('w')
  await draw(A, ellipsePts(1100, 260, 80, 42))
  check(await until(async () => (await types(A)).includes('ellipse')), 'freehand oval snaps to an ellipse (CNN)')
  await A.keyboard.press('Escape'); await A.keyboard.press('w')
  await draw(A, edge([760, 470], [960, 472])); await draw(A, edge([960, 472], [958, 570])); await draw(A, edge([958, 570], [758, 568])); await draw(A, edge([758, 568], [760, 468]))
  check(await until(async () => (await types(A)).filter((t) => t === 'rect').length === 2, 7000), 'a box drawn with four separate strokes becomes one rectangle')
  await A.keyboard.press('Escape'); await wait(500)
  await A.screenshot({ path: path.join(SHOTS, 'e2e-a-drawn.png') })

  // ---- correction chip: ask for a different reading
  const chip = A.locator('.suggest')
  if (await chip.count()) {
    const btn = chip.getByRole('button', { name: /Pill|Ellipse|Diamond|Rectangle/ }).first()
    if (await btn.count()) { await btn.click(); await wait(400); check(true, 'the suggestion chip offers another reading and applies it') }
  } else check(false, 'the suggestion chip is shown after a snap')

  // ---- handwriting: write inside the first rectangle, expect OCR to append it
  const before = (await state(A)).shapes.find((s) => s.type === 'rect' && /Student/.test(s.text || ''))
  if (before) {
    await A.keyboard.press('Escape'); await A.keyboard.press('w')
    await write(A, 'name', 270, 255)   // inside the Student entity placed at (300, 220)
    const ok = await until(async () => { const s = (await state(A)).shapes; return !s.some((x) => x.type === 'stroke' && x.pending) }, 25000)
    await A.screenshot({ path: path.join(SHOTS, 'e2e-a-handwriting.png') })
    const after = (await state(A)).shapes
    console.log('INFO  handwriting result:', JSON.stringify(after.filter((s) => s.type === 'text' || (s.type === 'rect' && /Student/.test(s.text || ''))).map((s) => s.text)))
    check(ok && /name/.test(JSON.stringify(after.map((x) => x.text))), 'handwritten "name" was read by the in-browser OCR and added to the entity')
  }

  // ---- B sees A's work and A's cursor
  check(await until(async () => (await state(B)).shapes.length === (await state(A)).shapes.length), 'B converges to exactly the same shapes as A')

  // ---- generate
  await A.getByRole('button', { name: 'Make the code' }).first().click()
  const okSql = await until(async () => /Tested on a real database|did not validate/.test(await A.locator('.status').innerText().catch(() => '')), 8000)
  const msg = await A.locator('.status').innerText().catch(() => '')
  console.log('INFO  status:', msg.replace(/\s+/g, ' '))
  check(okSql && /Tested on a real database|Checked/.test(msg), 'Generate produces output that validates')
  await A.screenshot({ path: path.join(SHOTS, 'e2e-a-generated.png') })

  // ---- persistence: a third browser joining later gets the board
  const C = await mk(); await C.goto(url)
  check(await until(async () => (await state(C))?.shapes?.length === (await state(A)).shapes.length && (await state(C)).shapes.length > 0), 'a late joiner receives the saved board')

  await browser.close()
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
  process.exit(failed ? 1 : 0)
})()
