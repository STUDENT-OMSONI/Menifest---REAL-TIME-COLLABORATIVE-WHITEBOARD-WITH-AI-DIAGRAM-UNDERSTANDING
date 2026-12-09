import test from 'node:test'
import assert from 'node:assert/strict'
import { tidy } from './layout.js'

const box = (id, type, x, y, w = 150, h = 70, text = '') => ({ id, type, x, y, w, h, text })
const arrow = (id, from, to) => ({ id, type: 'arrow', from, to, x1: 0, y1: 0, x2: 0, y2: 0 })
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

function apply(shapes) {
  const p = tidy(shapes)
  return shapes.map((s) => (p[s.id] ? { ...s, ...p[s.id] } : s))
}

test('a messy flowchart becomes a clean top-to-bottom column with no overlaps', () => {
  const s = [box('e', 'terminator', 10, 10, 160, 56, 'End'), box('a', 'rect', 12, 14, 180, 64, 'Read'), box('s', 'terminator', 11, 12, 160, 56, 'Start'),
    arrow('1', 's', 'a'), arrow('2', 'a', 'e')]
  const out = apply(s)
  const y = Object.fromEntries(out.map((n) => [n.id, n.y]))
  assert.ok(y.s < y.a && y.a < y.e, 'Start, then Read, then End')
  const nodes = out.filter((n) => n.type !== 'arrow')
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) assert.ok(!overlap(nodes[i], nodes[j]))
})

test('an ER diagram runs left to right and keeps every shape', () => {
  const s = [box('c', 'rect', 0, 0, 190, 110, 'Course'), box('r', 'diamond', 0, 0, 150, 96, 'enrolls'), box('st', 'rect', 0, 0, 190, 110, 'Student'),
    box('g', 'ellipse', 0, 0, 130, 64, 'grade'), arrow('1', 'st', 'r'), arrow('2', 'r', 'c'), arrow('3', 'r', 'g')]
  const out = apply(s)
  assert.equal(Object.keys(tidy(s)).length, 4)
  const x = Object.fromEntries(out.map((n) => [n.id, n.x]))
  assert.ok(x.r > Math.min(x.st, x.c) && x.r < Math.max(x.st, x.c) + 1, 'the relationship sits next to its entities')
  const nodes = out.filter((n) => n.type !== 'arrow')
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) assert.ok(!overlap(nodes[i], nodes[j]), `${nodes[i].id} overlaps ${nodes[j].id}`)
})

test('unconnected groups are separated, and an empty board is a no-op', () => {
  const s = [box('a', 'rect', 0, 0), box('b', 'rect', 0, 0)]
  const out = apply(s)
  assert.ok(!overlap(out[0], out[1]))
  assert.deepEqual(tidy([]), {})
})
