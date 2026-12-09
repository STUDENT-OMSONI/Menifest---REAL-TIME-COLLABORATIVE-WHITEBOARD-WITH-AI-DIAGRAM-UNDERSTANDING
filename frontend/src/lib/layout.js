// "Tidy up": place shapes in tidy layers without changing what is connected to what.
//
// Flowcharts run top to bottom from Start. ER diagrams run left to right, so a relationship diamond sits
// between its entities and attribute ellipses hang off the right of their entity. Each separate group of
// connected shapes is laid out on its own and the groups are stacked.

const isNode = (s) => ['rect', 'diamond', 'ellipse', 'terminator'].includes(s.type)

export function tidy(shapes, { gap = 90 } = {}) {
  const nodes = shapes.filter(isNode)
  if (!nodes.length) return {}
  const ids = new Set(nodes.map((n) => n.id))
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]))
  const adj = Object.fromEntries(nodes.map((n) => [n.id, []]))
  const out = Object.fromEntries(nodes.map((n) => [n.id, []]))
  for (const a of shapes) {
    if (a.type !== 'arrow' || !ids.has(a.from) || !ids.has(a.to) || a.from === a.to) continue
    adj[a.from].push(a.to); adj[a.to].push(a.from); out[a.from].push(a.to)
  }
  const flow = nodes.some((n) => n.type === 'terminator')
  const key = (n) => (flow ? [n.y, n.x] : [n.x, n.y])
  const order = [...nodes].sort((a, b) => key(a)[0] - key(b)[0] || key(a)[1] - key(b)[1])

  const seen = new Set()
  const groups = []
  for (const root of order) {
    if (seen.has(root.id)) continue
    // start flowcharts at their Start shape, ER groups at their left-most entity
    const comp = []
    const q = [root.id]
    seen.add(root.id)
    while (q.length) { const x = q.shift(); comp.push(x); for (const y of adj[x]) if (!seen.has(y)) { seen.add(y); q.push(y) } }
    const start = flow
      ? comp.find((id) => /^(start|begin)/i.test((byId[id].text || '').trim())) || comp.find((id) => byId[id].type === 'terminator') || comp[0]
      : comp.find((id) => byId[id].type === 'rect') || comp[0]
    // layer = shortest distance from the start, so loops fold back instead of pushing shapes away
    const layer = { [start]: 0 }
    const bq = [start]
    while (bq.length) { const x = bq.shift(); for (const y of (flow ? out[x].concat(adj[x]) : adj[x])) if (layer[y] === undefined) { layer[y] = layer[x] + 1; bq.push(y) } }
    for (const id of comp) if (layer[id] === undefined) layer[id] = 0
    const layers = []
    for (const id of comp) (layers[layer[id]] ||= []).push(id)
    groups.push(layers.filter(Boolean).map((l) => l.sort((a, b) => key(byId[a])[1] - key(byId[b])[1])))
  }

  const patch = {}
  let offset = 0
  for (const layers of groups) {
    let pos = 0
    let extent = 0
    for (const layer of layers) {
      const thick = Math.max(...layer.map((id) => (flow ? byId[id].h : byId[id].w)))
      let cur = 0
      for (const id of layer) {
        const n = byId[id]
        const along = flow ? n.w : n.h
        const x = flow ? cur : pos + (thick - n.w) / 2
        const y = flow ? pos + (thick - n.h) / 2 : cur
        patch[id] = flow ? { x: Math.round(x), y: Math.round(y + offset) } : { x: Math.round(x + offset), y: Math.round(y) }
        cur += along + gap * 0.6
      }
      extent = Math.max(extent, cur - gap * 0.6)
      pos += thick + gap
    }
    // centre each layer on the group's widest one
    for (const layer of layers) {
      const width = layer.reduce((s, id) => s + (flow ? byId[id].w : byId[id].h), 0) + (layer.length - 1) * gap * 0.6
      const shift = (extent - width) / 2
      for (const id of layer) flow ? (patch[id].x += Math.round(shift)) : (patch[id].y += Math.round(shift))
    }
    offset += pos + gap * 0.5
  }
  // keep the diagram near where it was
  const minX = Math.min(...nodes.map((n) => n.x)), minY = Math.min(...nodes.map((n) => n.y))
  const pMinX = Math.min(...Object.values(patch).map((p) => p.x)), pMinY = Math.min(...Object.values(patch).map((p) => p.y))
  for (const p of Object.values(patch)) { p.x += Math.round(minX - pMinX); p.y += Math.round(minY - pMinY) }
  return patch
}
