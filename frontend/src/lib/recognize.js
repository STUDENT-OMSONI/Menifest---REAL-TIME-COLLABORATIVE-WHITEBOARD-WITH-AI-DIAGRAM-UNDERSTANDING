// Freehand stroke recognition.
//
// A stroke is resampled to a fixed number of points, then scored against the
// outline of each candidate shape: the score is the fraction of points that lie
// within a tolerance of that outline. This is deliberately a geometric
// classifier, not a trained network: it needs no model download, runs in
// microseconds, and is explainable. It exposes the same interface a CNN would
// (classify(points) -> ranked kinds with confidence) so a learned model can be
// swapped in behind it.

const N = 72

export function pathLength(pts) {
  let d = 0
  for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return d
}

export function resample(pts, n = N) {
  const total = pathLength(pts)
  if (total === 0) return pts.slice()
  const step = total / (n - 1)
  const out = [pts[0]]
  let acc = 0
  let prev = pts[0]
  for (let i = 1; i < pts.length; i++) {
    let cur = pts[i]
    let seg = Math.hypot(cur.x - prev.x, cur.y - prev.y)
    while (acc + seg >= step && seg > 0) {
      const t = (step - acc) / seg
      const q = { x: prev.x + t * (cur.x - prev.x), y: prev.y + t * (cur.y - prev.y) }
      out.push(q)
      prev = q
      seg = Math.hypot(cur.x - prev.x, cur.y - prev.y)
      acc = 0
    }
    acc += seg
    prev = cur
  }
  while (out.length < n) out.push(pts[pts.length - 1])
  return out.slice(0, n)
}

export function bounds(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of pts) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y)
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y)
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

// distance from a point to the outline of each candidate, in px
function dRect(p, b) {
  return Math.min(Math.abs(p.x - b.x), Math.abs(p.x - (b.x + b.w)), Math.abs(p.y - b.y), Math.abs(p.y - (b.y + b.h)))
}
function dEllipse(p, b) {
  const a = b.w / 2, c = b.h / 2
  const r = Math.hypot((p.x - (b.x + a)) / a, (p.y - (b.y + c)) / c)
  return Math.abs(r - 1) * Math.min(a, c)
}
function dDiamond(p, b) {
  const a = b.w / 2, c = b.h / 2
  const s = Math.abs(p.x - (b.x + a)) / a + Math.abs(p.y - (b.y + c)) / c
  return Math.abs(s - 1) * Math.min(a, c) * 0.75
}

const LABELS = { rect: 'Rectangle', diamond: 'Diamond', ellipse: 'Ellipse', terminator: 'Pill', line: 'Line', arrow: 'Arrow', ink: 'Ink' }
export const kindLabel = (k) => LABELS[k] || k

/**
 * @param {{x:number,y:number}[]} raw
 * @returns {{kind:string, confidence:number, ranked:{kind:string,score:number}[], bbox:object, start:object, end:object}}
 */
export function classifyStroke(raw) {
  const empty = { kind: 'ink', confidence: 0, ranked: [], bbox: bounds(raw.length ? raw : [{ x: 0, y: 0 }]), start: raw[0], end: raw[raw.length - 1] }
  if (raw.length < 4) return empty
  const len = pathLength(raw)
  const bb = bounds(raw)
  const diag = Math.hypot(bb.w, bb.h)
  if (len < 24 || diag < 18) return empty

  const pts = resample(raw)
  const start = pts[0], end = pts[pts.length - 1]
  const chord = Math.hypot(end.x - start.x, end.y - start.y)

  // open stroke: a line if it is nearly straight, otherwise leave as ink
  if (chord > 0.35 * len) {
    const straight = chord / len
    if (straight > 0.9) {
      return { kind: 'line', confidence: Math.min(1, (straight - 0.8) * 5), ranked: [{ kind: 'line', score: straight }, { kind: 'ink', score: 1 - straight }], bbox: bb, start: raw[0], end: raw[raw.length - 1] }
    }
    return { ...empty, bbox: bb, ranked: [{ kind: 'ink', score: 1 }] }
  }

  // closed stroke: a shape needs real width and height
  if (bb.w < 24 || bb.h < 24) return { ...empty, bbox: bb, ranked: [{ kind: 'ink', score: 1 }] }

  const tol = Math.max(5, 0.11 * Math.min(bb.w, bb.h))
  const frac = (fn) => pts.filter((p) => fn(p, bb) <= tol).length / pts.length
  const scores = [
    { kind: 'rect', score: frac(dRect) },
    { kind: 'ellipse', score: frac(dEllipse) },
    { kind: 'diamond', score: frac(dDiamond) },
  ].sort((a, b) => b.score - a.score)

  const [best, second] = scores
  const margin = best.score - second.score
  // confidence rewards both a good fit and a clear winner
  let confidence = best.score * 0.65 + Math.min(1, margin / 0.35) * 0.35
  if (best.score < 0.55) confidence *= 0.5
  return { kind: best.kind, confidence, ranked: [...scores, { kind: 'ink', score: 0.2 }], bbox: bb, start: raw[0], end: raw[raw.length - 1] }
}

export const AUTO_ACCEPT = 0.8
