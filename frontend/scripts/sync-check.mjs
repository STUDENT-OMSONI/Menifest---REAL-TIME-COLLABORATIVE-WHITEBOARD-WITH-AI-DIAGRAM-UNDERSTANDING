// Integration check for the collaboration layer. Needs the server running on :8000.
//   node scripts/sync-check.mjs [persist-write|persist-read]
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'

const URL = 'ws://localhost:8000/ws'
const mode = process.argv[2] || 'live'
const room = mode.startsWith('persist') ? 'persist-check-board' : `sync-${Date.now().toString(36)}`
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function client() {
  const doc = new Y.Doc()
  const provider = new WebsocketProvider(URL, room, doc, { WebSocketPolyfill: WebSocket })
  return { doc, provider, shapes: doc.getMap('shapes') }
}
const synced = (c) => new Promise((res) => (c.provider.synced ? res() : c.provider.once('sync', res)))
const fail = (m) => { console.error('FAIL:', m); process.exit(1) }

if (mode === 'persist-write') {
  const a = client(); await synced(a)
  a.shapes.set('p1', { id: 'p1', type: 'rect', x: 1, y: 2, w: 100, h: 60, text: 'Persisted' })
  await wait(600); a.provider.destroy(); console.log('wrote'); process.exit(0)
}
if (mode === 'persist-read') {
  const a = client(); await synced(a); await wait(300)
  const s = a.shapes.get('p1')
  if (!s || s.text !== 'Persisted') fail('board did not survive restart: ' + JSON.stringify(s))
  console.log('PASS persistence: board restored after server restart'); process.exit(0)
}

const a = client(), b = client()
await Promise.all([synced(a), synced(b)])

// 1. edit on A shows up on B, and measure the round trip
const t0 = performance.now()
const seen = new Promise((r) => b.shapes.observe(() => r(performance.now() - t0)))
a.shapes.set('s1', { id: 's1', type: 'rect', x: 0, y: 0, w: 100, h: 60, text: 'Student' })
const ms = await Promise.race([seen, wait(3000).then(() => -1)])
if (ms < 0) fail('edit from A never reached B')
console.log(`PASS A -> B in ${ms.toFixed(1)} ms`)

// 2. concurrent edits to different shapes both survive; same-key conflict converges
a.shapes.set('a-only', { id: 'a-only', text: 'from A' })
b.shapes.set('b-only', { id: 'b-only', text: 'from B' })
a.shapes.set('clash', { id: 'clash', text: 'A wins?' })
b.shapes.set('clash', { id: 'clash', text: 'B wins?' })
await wait(800)
const keys = (c) => [...c.shapes.keys()].sort().join(',')
if (keys(a) !== keys(b)) fail(`key sets differ: ${keys(a)} vs ${keys(b)}`)
if (a.shapes.get('clash').text !== b.shapes.get('clash').text) fail('conflicting edit did not converge')
if (!a.shapes.has('b-only') || !b.shapes.has('a-only')) fail('concurrent edits lost')
console.log(`PASS concurrent edits converged (${keys(a)}; clash -> "${a.shapes.get('clash').text}")`)

// 3. awareness (cursors) reaches peers
a.provider.awareness.setLocalStateField('user', { name: 'A', color: '#000' })
a.provider.awareness.setLocalStateField('cursor', { x: 42, y: 7 })
await wait(400)
const st = [...b.provider.awareness.getStates().values()].find((s) => s.user?.name === 'A')
if (!st || st.cursor.x !== 42) fail('cursor presence did not propagate')
console.log('PASS cursor presence propagates')

// 4. late joiner receives the full board
const c = client(); await synced(c); await wait(200)
if (keys(c) !== keys(a)) fail('late joiner missing state')
console.log('PASS late joiner receives full board')
process.exit(0)
