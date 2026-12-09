import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyStroke, AUTO_ACCEPT } from './recognize.js'

// deterministic pseudo-noise so the tests do not flake
let seed = 7
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5
const jitter = (p, amt) => ({ x: p.x + rnd() * amt, y: p.y + rnd() * amt })

function along(corners, perSide = 18, closeGap = 0) {
  const pts = []
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i], b = corners[(i + 1) % corners.length]
    for (let t = 0; t < perSide; t++) pts.push({ x: a.x + ((b.x - a.x) * t) / perSide, y: a.y + ((b.y - a.y) * t) / perSide })
  }
  const first = pts[0]
  pts.push({ x: first.x + closeGap, y: first.y + closeGap })
  return pts
}

const rect = (w, h, noise = 0) => along([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]).map((p) => jitter(p, noise))
const diamond = (w, h, noise = 0) => along([{ x: w / 2, y: 0 }, { x: w, y: h / 2 }, { x: w / 2, y: h }, { x: 0, y: h / 2 }]).map((p) => jitter(p, noise))
const ellipse = (w, h, noise = 0) => {
  const pts = []
  for (let i = 0; i <= 80; i++) {
    const a = (i / 80) * Math.PI * 2
    pts.push({ x: w / 2 + (w / 2) * Math.cos(a), y: h / 2 + (h / 2) * Math.sin(a) })
  }
  return pts.map((p) => jitter(p, noise))
}

test('clean shapes are recognised and auto-accepted', () => {
  for (const [kind, pts] of [['rect', rect(220, 120)], ['diamond', diamond(180, 120)], ['ellipse', ellipse(200, 110)]]) {
    const r = classifyStroke(pts)
    assert.equal(r.kind, kind)
    assert.ok(r.confidence >= AUTO_ACCEPT, `${kind} confidence ${r.confidence}`)
  }
})

test('wobbly hand-drawn shapes still classify correctly', () => {
  for (const [kind, pts] of [['rect', rect(240, 130, 12)], ['diamond', diamond(200, 140, 12)], ['ellipse', ellipse(220, 130, 12)]]) {
    seed = 11
    const r = classifyStroke(pts)
    assert.equal(r.kind, kind, `${kind} got ${r.kind} (${r.confidence.toFixed(2)})`)
  }
})

test('an open straight stroke is a line', () => {
  const pts = Array.from({ length: 30 }, (_, i) => ({ x: i * 8, y: i * 3 + rnd() * 2 }))
  const r = classifyStroke(pts)
  assert.equal(r.kind, 'line')
  assert.ok(r.confidence > 0.5)
})

test('a squiggle is left as ink', () => {
  const pts = Array.from({ length: 60 }, (_, i) => ({ x: i * 4, y: Math.sin(i / 3) * 40 }))
  assert.equal(classifyStroke(pts).kind, 'ink')
})

test('a tap or tiny mark is ink with zero confidence', () => {
  assert.equal(classifyStroke([{ x: 0, y: 0 }, { x: 1, y: 1 }]).confidence, 0)
})
