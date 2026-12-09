process.setMaxListeners(0)
// Collaboration latency under load, using the same client library as the browser (y-websocket).
//   node scripts/latency.mjs [serverUrl] [edits]
// For each room size N: one writer makes `edits` changes; the other N-1 clients record how long each
// takes to arrive. All clients share one process and one clock, so the times are directly comparable.
// They also share one CPU core, which makes the figures a little pessimistic.
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'

const URL = process.argv[2] || 'ws://localhost:8000/ws'
const EDITS = Number(process.argv[3] || 60)
const SIZES = [2, 5, 10, 20, 40]
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const pct = (a, p) => a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))]

const out = []
for (const n of SIZES) {
  const room = `latency-${n}-${Date.now().toString(36)}`
  const clients = []
  for (let i = 0; i < n; i++) {
    const doc = new Y.Doc()
    const provider = new WebsocketProvider(URL, room, doc, { WebSocketPolyfill: WebSocket })
    clients.push({ doc, provider, shapes: doc.getMap('shapes'), seen: new Map() })
  }
  await Promise.all(clients.map((c) => new Promise((res) => (c.provider.synced ? res() : c.provider.once('sync', res)))))
  const [writer, ...readers] = clients
  for (const r of readers) {
    r.shapes.observe((ev) => {
      const now = performance.now()
      for (const k of ev.keysChanged) if (k.startsWith('e')) r.seen.set(k, now)
    })
  }
  const sent = new Map()
  for (let i = 0; i < EDITS; i++) {
    const k = `e${i}`
    sent.set(k, performance.now())
    writer.shapes.set(k, { id: k, type: 'rect', x: i, y: i, w: 100, h: 60, text: `edit ${i}` })
    await wait(25)                       // about 40 edits a second, faster than anyone draws
  }
  await wait(1500)
  const lat = []
  let lost = 0
  for (const r of readers) for (const [k, t0] of sent) {
    const t1 = r.seen.get(k)
    t1 === undefined ? lost++ : lat.push(t1 - t0)
  }
  lat.sort((a, b) => a - b)
  const row = { clients: n, edits: EDITS, delivered: lat.length, lost, p50_ms: +pct(lat, 50).toFixed(1), p95_ms: +pct(lat, 95).toFixed(1), max_ms: +lat[lat.length - 1].toFixed(1) }
  out.push(row)
  console.log(`${String(n).padStart(3)} clients  p50 ${row.p50_ms} ms   p95 ${row.p95_ms} ms   max ${row.max_ms} ms   lost ${lost}`)
  clients.forEach((c) => c.provider.destroy())
  await wait(300)
}
console.log('\n' + JSON.stringify(out))
process.exit(0)
