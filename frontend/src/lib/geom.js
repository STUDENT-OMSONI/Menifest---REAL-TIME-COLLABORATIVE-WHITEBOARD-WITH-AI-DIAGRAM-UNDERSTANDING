// Geometry for shapes and the connectors that follow them.

export const DEFAULT_SIZE = {
  rect: { w: 190, h: 110 },
  diamond: { w: 150, h: 96 },
  ellipse: { w: 130, h: 70 },
  terminator: { w: 160, h: 56 },
}

export const isNode = (s) => s.type in DEFAULT_SIZE
export const center = (s) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2 })

/** Is (px,py) inside the shape's real outline (not just its bounding box)? */
export function inside(s, px, py, pad = 0) {
  if (!isNode(s)) return false
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2
  const a = s.w / 2 + pad, b = s.h / 2 + pad
  const dx = Math.abs(px - cx), dy = Math.abs(py - cy)
  if (s.type === 'ellipse') return (dx / a) ** 2 + (dy / b) ** 2 <= 1
  if (s.type === 'diamond') return dx / a + dy / b <= 1
  return dx <= a && dy <= b
}

/** Topmost node under a point. Later shapes are drawn on top. */
export function nodeAt(shapes, px, py, pad = 0) {
  for (let i = shapes.length - 1; i >= 0; i--) if (inside(shapes[i], px, py, pad)) return shapes[i]
  return null
}

/** Point where the ray from a shape's centre towards (tx,ty) leaves its outline. */
export function boundaryPoint(s, tx, ty) {
  const c = center(s)
  let dx = tx - c.x, dy = ty - c.y
  if (dx === 0 && dy === 0) dx = 1
  const a = s.w / 2, b = s.h / 2
  let t
  if (s.type === 'ellipse') t = 1 / Math.sqrt((dx / a) ** 2 + (dy / b) ** 2)
  else if (s.type === 'diamond') t = 1 / (Math.abs(dx) / a + Math.abs(dy) / b)
  else t = Math.min(dx !== 0 ? a / Math.abs(dx) : Infinity, dy !== 0 ? b / Math.abs(dy) : Infinity)
  return { x: c.x + dx * t, y: c.y + dy * t }
}

/** Absolute endpoints of an arrow, following any shapes it is bound to. */
export function resolveArrow(a, byId) {
  const from = a.from && byId[a.from]
  const to = a.to && byId[a.to]
  let p1 = { x: a.x1, y: a.y1 }
  let p2 = { x: a.x2, y: a.y2 }
  if (from && to) {
    p1 = boundaryPoint(from, center(to).x, center(to).y)
    p2 = boundaryPoint(to, center(from).x, center(from).y)
  } else if (from) {
    p1 = boundaryPoint(from, p2.x, p2.y)
  } else if (to) {
    p2 = boundaryPoint(to, p1.x, p1.y)
  }
  return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y }
}

export function normRect(x0, y0, x1, y1) {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }
}

export function shapeBounds(s, byId) {
  if (s.type === 'arrow') {
    const r = resolveArrow(s, byId)
    return normRect(r.x1, r.y1, r.x2, r.y2)
  }
  if (s.type === 'stroke') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (let i = 0; i < s.points.length; i += 2) {
      x0 = Math.min(x0, s.points[i]); x1 = Math.max(x1, s.points[i])
      y0 = Math.min(y0, s.points[i + 1]); y1 = Math.max(y1, s.points[i + 1])
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
  }
  return { x: s.x, y: s.y, w: s.w, h: s.h }
}

/** Fit the viewport to everything on the board. */
export function fitView(shapes, width, height, pad = 90) {
  if (!shapes.length) return { x: 0, y: 0, scale: 1 }
  const byId = Object.fromEntries(shapes.map((s) => [s.id, s]))
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const s of shapes) {
    const b = shapeBounds(s, byId)
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y)
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h)
  }
  const narrow = width <= 640
  const px = narrow ? Math.min(pad, Math.max(24, Math.floor(width * 0.1))) : pad
  const py = narrow ? Math.min(pad, Math.max(24, Math.floor(height * 0.1))) : pad
  const leftPad = narrow ? px + 44 : px
  const topPad = narrow ? py + 40 : py
  const botPad = narrow ? py + 36 : py
  const availW = Math.max(60, width - leftPad - px)
  const availH = Math.max(60, height - topPad - botPad)
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0)
  const scale = Math.min(1.25, Math.max(0.2, Math.min(availW / w, availH / h)))
  return {
    scale,
    x: leftPad + (availW - w * scale) / 2 - x0 * scale,
    y: topPad + (availH - h * scale) / 2 - y0 * scale,
  }
}
