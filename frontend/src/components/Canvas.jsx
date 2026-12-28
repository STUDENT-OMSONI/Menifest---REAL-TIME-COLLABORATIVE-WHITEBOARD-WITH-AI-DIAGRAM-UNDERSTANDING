import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Konva from 'konva'
import { Arrow, Ellipse, Group, Layer, Line, Path, Rect, Stage, Text, Transformer } from 'react-konva'
import { tidy } from '../lib/layout.js'
import { DEFAULT_SIZE, fitView, inside, isNode, nodeAt, normRect, resolveArrow, shapeBounds } from '../lib/geom.js'
import { feedback, recognize } from '../lib/api.js'
import { readStrokes, warmUp } from '../lib/ocr.js'
import { bounds, classifyStroke, kindLabel, pathLength } from '../lib/recognize.js'

const FONT = '"Archivo Variable", "Archivo", system-ui, sans-serif'
const INK = '#2A2522'
const CARD = '#FBF7EC'
const BAND = '#EADFC6'
const COBALT = '#C4492E'
const HILITE = '#F4D548'
const NODE_TOOLS = ['rect', 'diamond', 'ellipse', 'terminator']
const KEYS = { v: 'select', h: 'hand', r: 'rect', d: 'diamond', o: 'ellipse', p: 'terminator', l: 'line', a: 'arrow', w: 'pen', t: 'text', x: 'eraser' }
const PLACEHOLDER = {
  rect: 'Entity name\nid (PK)\nattribute\nattribute',
  diamond: 'relationship',
  ellipse: 'attribute',
  terminator: 'Start',
}
const HEADER = 36
const ROW = 24

const SESSION = Math.random().toString(36).slice(2, 8)   // marks ink this browser drew, so only its author reads it
const AUTO = 0.85          // CNN confidence needed to snap a drawing to a clean shape without asking
const SMALL = 44           // screen px: pen marks smaller than this are letters, not shapes
const OCR_SURE = 65        // OCR confidence (0-100) needed to apply a reading without asking
const GAP_X = 26, GAP_Y = 4  // how close two strokes must be to belong to the same piece of writing (board px)
const CARDINALITY = /^(1|n|m|\*|yes|no|y|0\.\.1|1\.\.n|1\.\.\*)$/i

const flat = (pts) => pts.flatMap((p) => [p.x, p.y])
const pairs = (pts) => pts.map((p) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10])
const near = (a, b) => a.x - GAP_X < b.x + b.w && b.x - GAP_X < a.x + a.w && a.y - GAP_Y < b.y + b.h && b.y - GAP_Y < a.y + a.h
const union = (a, b) => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}
function cluster(items) {
  const groups = []
  for (const it of items) {
    let g = { items: [it], box: it.b }
    for (let i = groups.length - 1; i >= 0; i--) {
      if (near(groups[i].box, g.box)) { g = { items: [...groups[i].items, ...g.items], box: union(groups[i].box, g.box) }; groups.splice(i, 1) }
    }
    groups.push(g)
  }
  return groups.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)
}
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy))) : 0
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}
const cleanText = (t) => t.replace(/[^A-Za-z0-9_():.,\-? ]/g, '').replace(/\s+/g, ' ').trim()
let _measureNode = null
const measure = (text) => {
  if (!_measureNode) _measureNode = new Konva.Text({ fontSize: 16, fontFamily: FONT })
  const lines = text.split('\n')
  let w = 0
  for (const l of lines) {
    _measureNode.text(l || ' ')
    w = Math.max(w, _measureNode.width())
  }
  return { w: Math.ceil(w) + 10, h: lines.length * 20 + 8 }
}

const parseAttr = (line) => {
  const pk = /\(\s*pk\s*\)|^\s*\*|\bpk\b/i.test(line)
  return { pk, label: line.replace(/\(\s*pk\s*\)/gi, '').replace(/^\s*\*/, '').trim() || line }
}

// -------------------------------------------------------------------- shape bodies
const NodeBody = memo(function NodeBody({ s, selected, hot, understood }) {
  const stroke = selected || hot ? COBALT : INK
  const sw = selected || hot ? 2.5 : 2
  const fill = understood ? '#F8E693' : CARD
  const common = { stroke, strokeWidth: sw, fill, shadowColor: '#2a2219', shadowBlur: 0, shadowOffset: { x: 3, y: 3 }, shadowOpacity: 0.12 }
  const lines = (s.text || '').split('\n')
  const table = s.type === 'rect' && lines.length > 1
  const centered = (extra = {}) => (
    <Text text={s.text || ''} width={s.w} height={s.h} align="center" verticalAlign="middle" fontFamily={FONT}
      fontSize={16} fontStyle="600" fill={INK} padding={s.type === 'diamond' ? s.w * 0.18 : 8} listening={false} {...extra} />
  )
  switch (s.type) {
    case 'diamond':
      return (<>
        <Line points={[s.w / 2, 0, s.w, s.h / 2, s.w / 2, s.h, 0, s.h / 2]} closed {...common} lineJoin="miter" />
        {centered()}
      </>)
    case 'ellipse':
      return (<>
        <Ellipse x={s.w / 2} y={s.h / 2} radiusX={s.w / 2} radiusY={s.h / 2} {...common} />
        {centered({ padding: s.w * 0.12 })}
      </>)
    case 'terminator':
      return (<>
        <Rect width={s.w} height={s.h} cornerRadius={s.h / 2} {...common} />
        {centered()}
      </>)
    default:
      if (!table) {
        return (<>
          <Rect width={s.w} height={s.h} cornerRadius={3} {...common} />
          {centered()}
        </>)
      }
      return (<>
        <Rect width={s.w} height={s.h} cornerRadius={3} {...common} />
        <Rect width={s.w} height={HEADER} fill={understood ? '#F1D96A' : BAND} cornerRadius={[3, 3, 0, 0]} listening={false} />
        <Line points={[0, HEADER, s.w, HEADER]} stroke={stroke} strokeWidth={1.5} listening={false} />
        <Text text={lines[0]} width={s.w} height={HEADER} align="center" verticalAlign="middle" fontFamily={FONT}
          fontSize={16} fontStyle="700" fill={INK} listening={false} />
        {lines.slice(1).map((l, i) => {
          const a = parseAttr(l)
          const y = HEADER + 10 + i * ROW
          return (
            <Group key={i} listening={false}>
              <Text x={14} y={y} text={a.label} width={s.w - 56} fontFamily={FONT} fontSize={14.5}
                fontStyle={a.pk ? '700' : '400'} fill={INK} wrap="none" ellipsis />
              {a.pk && (<>
                <Rect x={s.w - 38} y={y - 1} width={26} height={17} fill={COBALT} cornerRadius={2} />
                <Text x={s.w - 38} y={y - 1} width={26} height={17} text="PK" align="center" verticalAlign="middle"
                  fontFamily={FONT} fontSize={10} fontStyle="700" fill="#fff" />
              </>)}
            </Group>
          )
        })}
      </>)
  }
})

const ArrowBody = memo(function ArrowBody({ s, fromShape, toShape, selected, hot }) {
  const endpointMap = useMemo(() => {
    const m = {}
    if (fromShape) m[fromShape.id] = fromShape
    if (toShape) m[toShape.id] = toShape
    return m
  }, [fromShape, toShape])
  const r = resolveArrow(s, endpointMap)
  const stroke = selected || hot ? COBALT : INK
  const mx = (r.x1 + r.x2) / 2, my = (r.y1 + r.y2) / 2
  const label = s.text || ''
  const lw = label ? Math.max(24, label.length * 9 + 14) : 0
  return (<>
    {s.head ? (
      <Arrow points={[r.x1, r.y1, r.x2, r.y2]} stroke={stroke} fill={stroke} strokeWidth={2} pointerLength={12}
        pointerWidth={10} hitStrokeWidth={18} lineCap="round" />
    ) : (
      <Line points={[r.x1, r.y1, r.x2, r.y2]} stroke={stroke} strokeWidth={2} hitStrokeWidth={18} lineCap="round" />
    )}
    {label && (<>
      <Rect x={mx - lw / 2} y={my - 13} width={lw} height={26} fill="#EFE6D2" cornerRadius={3} stroke={stroke} strokeWidth={1.2} />
      <Text x={mx - lw / 2} y={my - 13} width={lw} height={26} text={label} align="center" verticalAlign="middle"
        fontFamily={FONT} fontSize={15} fontStyle="700" fill={INK} listening={false} />
    </>)}
  </>)
})

const Cursor = memo(function Cursor({ peer, scale }) {
  const c = peer.cursor
  if (!c) return null
  const w = peer.name.length * 7.4 + 14
  return (
    <Group x={c.x} y={c.y} scaleX={1 / scale} scaleY={1 / scale} listening={false}>
      <Path data="M0 0 L0 17 L4.6 12.8 L7.6 19.6 L10.4 18.4 L7.4 11.8 L13.6 11.8 Z" fill={peer.color} stroke="#fff" strokeWidth={1.4} lineJoin="round" />
      <Rect x={12} y={18} width={w} height={22} fill={peer.color} cornerRadius={3} />
      <Text x={12} y={18} width={w} height={22} text={peer.name} align="center" verticalAlign="middle" fontFamily={FONT} fontSize={12} fontStyle="600" fill="#fff" />
    </Group>
  )
})

const BoardShapes = memo(function BoardShapes({
  strokeShapes,
  nodeList,
  arrowShapes,
  textShapes,
  byId,
  selected,
  hover,
  understood,
  fontTick,
  interactive,
  draggable,
  onPick,
  onDragMove,
  onDragEnd,
  onTransformEnd,
  onStartEdit,
  registerNode,
  trRef,
}) {
  return (
    <Layer>
      {strokeShapes.map((s) => (
        <Line key={s.id} points={s.points} stroke={selected === s.id ? COBALT : INK} strokeWidth={2.4} lineCap="round"
          lineJoin="round" tension={0.35} hitStrokeWidth={14} listening={interactive}
          onPointerDown={(e) => onPick(s.id, e)} />
      ))}
      {nodeList.map((s) => (
        <Group key={`${s.id}-${fontTick}`} ref={(n) => registerNode(s.id, n)} x={s.x} y={s.y} listening={interactive}
          draggable={draggable} onDragMove={(e) => onDragMove(s.id, e)} onDragEnd={(e) => onDragEnd(s.id, e)}
          onPointerDown={(e) => onPick(s.id, e)} onDblClick={() => onStartEdit(s.id)} onDblTap={() => onStartEdit(s.id)}
          onTransformEnd={(e) => onTransformEnd(s, e)}>
          <NodeBody s={s} selected={selected === s.id} hot={hover === s.id} understood={understood?.has(s.id)} />
        </Group>
      ))}
      {arrowShapes.map((s) => (
        <Group key={s.id} listening={interactive} onPointerDown={(e) => onPick(s.id, e)}
          onDblClick={() => onStartEdit(s.id)} onDblTap={() => onStartEdit(s.id)}>
          <ArrowBody s={s} fromShape={s.from ? byId[s.from] : null} toShape={s.to ? byId[s.to] : null} selected={selected === s.id} />
        </Group>
      ))}
      {textShapes.map((s) => (
        <Text key={`${s.id}-${fontTick}`} x={s.x} y={s.y} text={s.text} fontFamily={FONT} fontSize={16} fontStyle="500"
          fill={selected === s.id ? COBALT : INK} lineHeight={1.25} padding={4} listening={interactive}
          draggable={draggable} onDragMove={(e) => onDragMove(s.id, e)} onDragEnd={(e) => onDragEnd(s.id, e)}
          onPointerDown={(e) => onPick(s.id, e)} onDblClick={() => onStartEdit(s.id)} onDblTap={() => onStartEdit(s.id)}
          ref={(n) => registerNode(s.id, n)} />
      ))}
      <Transformer ref={trRef} rotateEnabled={false} keepRatio={false} anchorSize={9} anchorStroke={COBALT} anchorFill="#fff"
        borderStroke={COBALT} borderDash={[4, 3]} anchorCornerRadius={2}
        boundBoxFunc={(o, n) => (n.width < 56 || n.height < 40 ? o : n)} />
    </Layer>
  )
})

// -------------------------------------------------------------------- canvas
const Canvas = forwardRef(function Canvas({ board, tool, setTool, understood, clearUnderstood, hint, readOnly = false }, ref) {
  const { shapes, peers, api, ready } = board
  const wrap = useRef(null)
  const stageRef = useRef(null)
  const trRef = useRef(null)
  const nodes = useRef({})
  const [size, setSize] = useState({ w: 800, h: 600 })
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 })
  const [selected, setSelected] = useState(null)
  const [editing, setEditing] = useState(null)
  const [hover, setHover] = useState(null)
  const [draft, setDraftState] = useState(null)
  const [suggestion, setSuggestion] = useState(null)
  const [space, setSpace] = useState(false)
  const [fontTick, setFontTick] = useState(0)
  const draftRef = useRef(null)
  const pointersRef = useRef(new Map())
  const pinchRef = useRef(null)
  const rafRef = useRef({ id: 0, viewFn: null, draft: undefined })
  const lastCursor = useRef(0)
  const lastDrag = useRef(0)
  const fitted = useRef(false)

  const byId = useMemo(() => Object.fromEntries(shapes.map((s) => [s.id, s])), [shapes])
  const { strokeShapes, nodeList, arrowShapes, textShapes } = useMemo(() => {
    const strokeShapes = [], nodeList = [], arrowShapes = [], textShapes = []
    for (const s of shapes) {
      if (s.type === 'stroke') strokeShapes.push(s)
      else if (s.type === 'arrow') arrowShapes.push(s)
      else if (s.type === 'text') textShapes.push(s)
      else nodeList.push(s)
    }
    return { strokeShapes, nodeList, arrowShapes, textShapes }
  }, [shapes])
  const st = useRef({})
  st.current = { tool, view, shapes, nodeList, byId, selected, editing, hover, space, api, readOnly }

  const setDraft = (d) => { draftRef.current = d; setDraftState(d) }

  useEffect(() => {
    document.fonts?.load('600 16px "Archivo Variable"').then(() => setFontTick((n) => n + 1)).catch(() => {})
  }, [])

  useLayoutEffect(() => {
    const el = wrap.current
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setSize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  // frame the board the first time it arrives
  useEffect(() => {
    if (ready && !fitted.current && size.w > 100) {
      fitted.current = true
      if (shapes.length) setView(fitView(shapes, size.w, size.h))
      else setView({ x: size.w / 2 - 400, y: size.h / 2 - 240, scale: 1 })
    }
  }, [ready, shapes, size])

  useImperativeHandle(ref, () => ({
    fit: (list) => setView(fitView(list || st.current.shapes, size.w, size.h)),
    select: (id) => setSelected(id),
    tidy: () => {
      const patch = tidy(st.current.shapes)
      if (!Object.keys(patch).length) return false
      st.current.api.patchMany(patch); st.current.api.flush()
      setTimeout(() => setView(fitView(st.current.shapes, size.w, size.h)), 60)
      return true
    },
    // Picture of the whole board on paper-coloured ground (no cursors, no selection handles).
    exportPng: (name) => {
      const { shapes: list, byId: map, view: v } = st.current
      if (!list.length) return false
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (const s of list) { const b = shapeBounds(s, map); x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h) }
      const pad = 40, W = Math.ceil(x1 - x0 + pad * 2), H = Math.ceil(y1 - y0 + pad * 2)
      const stage = stageRef.current
      const [main, cursors] = stage.getLayers()
      const keep = { sx: stage.scaleX(), x: stage.x(), y: stage.y() }
      trRef.current?.hide(); cursors.hide()
      stage.scale({ x: 1, y: 1 }); stage.position({ x: pad - x0, y: pad - y0 })
      const shot = stage.toCanvas({ x: 0, y: 0, width: W, height: H, pixelRatio: 2 })
      stage.scale({ x: keep.sx, y: keep.sx }); stage.position({ x: keep.x, y: keep.y })
      trRef.current?.show(); cursors.show(); stage.batchDraw()
      const out = document.createElement('canvas'); out.width = shot.width; out.height = shot.height
      const g = out.getContext('2d'); g.fillStyle = '#FBF7EC'; g.fillRect(0, 0, out.width, out.height); g.drawImage(shot, 0, 0)
      out.toBlob((blob) => {
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
        a.download = `${(name || 'manifest-board').replace(/[^\w-]+/g, '-')}.png`; a.click(); URL.revokeObjectURL(a.href)
      })
      return true
    },
  }), [size])

  const toWorld = useCallback((cx, cy) => {
    const r = wrap.current.getBoundingClientRect()
    const v = st.current.view
    return { x: (cx - r.left - v.x) / v.scale, y: (cy - r.top - v.y) / v.scale }
  }, [])

  const zoomAt = useCallback((factor, sx, sy) => {
    setView((v) => {
      const scale = Math.min(3, Math.max(0.2, v.scale * factor))
      const k = scale / v.scale
      return { scale, x: sx - (sx - v.x) * k, y: sy - (sy - v.y) * k }
    })
  }, [])

  // -------------------------------------------------- creation helpers
  const makeNode = useCallback((kind, rect, text = '') => {
    const min = DEFAULT_SIZE[kind]
    const w = Math.max(rect.w, 64), h = Math.max(rect.h, Math.min(min.h, 44))
    const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2
    return st.current.api.add({ type: kind, x: cx - w / 2, y: cy - h / 2, w, h, text })
  }, [])

  const makeLine = useCallback((a, b, head) => {
    const { shapes: list } = st.current
    const nodesOnly = list.filter(isNode)
    const from = nodeAt(nodesOnly, a.x, a.y, 10)
    const to = nodeAt(nodesOnly, b.x, b.y, 10)
    if (from && to && from.id === to.id) return null
    return st.current.api.add({ type: 'arrow', from: from?.id || null, to: to?.id || null, x1: a.x, y1: a.y, x2: b.x, y2: b.y, head, text: '' })
  }, [])

  // -------------------------------------------------- pen: strokes become shapes, connectors or handwriting
  const penBuf = useRef({ strokes: [], timer: null })
  const ocrTimer = useRef(null)
  const flushRef = useRef(null)
  const ocrRef = useRef(null)
  const [pending, setPending] = useState([])

  const keepAsInk = useCallback((strokes, handwriting) => {
    const made = st.current.api.addMany(strokes.map((pts) => ({ type: 'stroke', points: flat(pts), x: 0, y: 0, pending: handwriting, by: SESSION })))
    st.current.api.flush()
    return made
  }, [])

  const build = useCallback((kind, strokes) => {
    const bb = bounds(strokes.flat())
    if (NODE_TOOLS.includes(kind)) return [makeNode(kind, bb)]
    if (kind === 'line' || kind === 'arrow') {
      const l = strokes.reduce((x, y) => (pathLength(y) > pathLength(x) ? y : x))
      const made = makeLine(l[0], l[l.length - 1], kind === 'arrow')
      return made ? [made] : []
    }
    return keepAsInk(strokes, false)
  }, [makeNode, makeLine, keepAsInk])

  const chipAt = (strokes) => { const b = bounds(strokes.flat()); return { x: b.x + b.w / 2, y: b.y + b.h } }

  // Offer the other readings of a drawing, most likely first, so a wrong guess costs one click.
  const offer = useCallback((strokes, res, current, made) => {
    const alts = []
    const add = (k) => { if (k !== current && !alts.includes(k)) alts.push(k) }
    if (current === 'line') add('arrow')
    if (current === 'arrow') add('line')
    for (const r of res.ranked || []) if (r.label !== 'ink' && r.p >= 0.08) add(r.label)
    add('ink')
    setSuggestion({ type: 'shape', key: made[0]?.id || Math.random(), ids: made.map((m) => m.id), strokes, res, current, options: alts, at: chipAt(strokes) })
  }, [])

  const localGuess = (strokes) => {
    if (strokes.length !== 1) return { label: 'ink', confidence: 1, ranked: [] }
    const r = classifyStroke(strokes[0])
    return { label: r.kind, confidence: r.confidence, ranked: r.ranked.map((x) => ({ label: x.kind, p: x.score })) }
  }

  const scheduleOcr = useCallback(() => {
    clearTimeout(ocrTimer.current)
    ocrTimer.current = setTimeout(() => ocrRef.current?.(), 1100)
  }, [])

  const flushPen = async () => {
    const b = penBuf.current
    const strokes = b.strokes
    b.strokes = []; b.timer = null
    setPending([])
    if (!strokes.length) return
    const bb = bounds(strokes.flat())
    if (Math.hypot(bb.w, bb.h) * st.current.view.scale < SMALL) { keepAsInk(strokes, true); scheduleOcr(); return }
    let res
    try { res = await recognize(strokes.map(pairs)) } catch { res = localGuess(strokes) }   // the CNN lives on the server; offline we fall back to geometry
    let label = res.label
    if (label === 'ink') { keepAsInk(strokes, true); scheduleOcr(); return }
    if (res.confidence < AUTO) { offer(strokes, res, 'ink', keepAsInk(strokes, false)); return }
    if (label === 'line') label = strokes.length > 1 || st.current.shapes.some((x) => x.type === 'terminator') ? 'arrow' : 'line'
    const made = build(label, strokes)
    if (!made.length) return
    api.flush()
    offer(strokes, res, label, made)
    if (NODE_TOOLS.includes(label)) { setSelected(made[0].id); setEditing(made[0].id) }
  }
  flushRef.current = flushPen

  const queuePen = useCallback((pts) => {
    const b = penBuf.current
    b.strokes.push(pts.length > 1 ? pts : [pts[0], { x: pts[0].x + 0.1, y: pts[0].y }])
    setPending(b.strokes.slice())
    clearTimeout(b.timer)
    b.timer = setTimeout(() => flushRef.current?.(), 650)   // wait: the next stroke may belong to the same box
  }, [])

  const convert = (kind) => {
    const sg = suggestion
    if (!sg || sg.type !== 'shape') return
    api.remove(sg.ids)
    const made = build(kind, sg.strokes)
    api.flush()
    feedback(sg.strokes.map(pairs), kind === 'arrow' ? 'line' : kind, sg.res.label)   // a correction is the most useful training example
    if (!made.length) { setSuggestion(null); return }
    offer(sg.strokes, sg.res, kind, made)
    if (NODE_TOOLS.includes(kind)) { setSelected(made[0].id); setEditing(made[0].id) }
  }

  // -------------------------------------------------- handwriting: ink clusters are read as text
  const applyText = (ids, box, text, target) => {
    let editId
    if (target.kind === 'arrow') { api.update(target.id, { text }); editId = target.id }
    else if (target.kind === 'node') {
      const n = st.current.byId[target.id]
      const lines = (n.text || '').split('\n').filter(Boolean)
      if (n.type === 'rect') {
        const next = [...lines, text]
        api.update(n.id, { text: next.join('\n'), h: Math.max(n.h, next.length > 1 ? HEADER + (next.length - 1) * ROW + 18 : 0) })
      } else api.update(n.id, { text: lines.length ? `${lines.join(' ')} ${text}` : text })
      editId = n.id
    } else {
      const m = measure(text)
      editId = api.add({ type: 'text', x: box.x, y: box.y + box.h / 2 - m.h / 2, w: m.w, h: m.h, text }).id
    }
    api.remove(ids)
    api.flush()
    return editId
  }

  const findTarget = (box, text) => {
    const { shapes: list, byId: map } = st.current
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2
    const node = nodeAt(list.filter(isNode), cx, cy, 0)
    if (node) return { kind: 'node', id: node.id }
    if (CARDINALITY.test(text)) {   // a loose 1 / N / Yes / No beside a connector is its label
      let best = null, bd = 44
      for (const a of list.filter((x) => x.type === 'arrow')) {
        const r = resolveArrow(a, map)
        const d = distToSegment(cx, cy, r.x1, r.y1, r.x2, r.y2)
        if (d < bd) { best = a; bd = d }
      }
      if (best) return { kind: 'arrow', id: best.id }
    }
    return { kind: 'note' }
  }

  const runOcr = async () => {
    const mine = st.current.shapes.filter((x) => x.type === 'stroke' && x.pending && x.by === SESSION)
    if (!mine.length) return
    const items = mine.map((x) => ({ s: x, b: shapeBounds(x, {}) }))
    for (const g of cluster(items)) {
      const ids = g.items.map((i) => i.s.id)
      const at = { x: g.box.x + g.box.w / 2, y: g.box.y + g.box.h }
      let out
      try { out = await readStrokes(g.items.map((i) => i.s.points)) } catch {
        api.updateMany(mine.map((x) => x.id), { pending: false })
        setSuggestion({ type: 'note', key: Math.random(), at, text: 'The handwriting reader could not start. Double-click a shape to type its label instead.' })
        return
      }
      const text = cleanText(out.text)
      api.updateMany(ids, { pending: false })
      if (!text) continue
      const target = findTarget(g.box, text)
      if (out.confidence >= OCR_SURE) {
        const editId = applyText(ids, g.box, text, target)
        setSuggestion({ type: 'ocr-done', key: Math.random(), text, editId, at })
      } else {
        setSuggestion({ type: 'ocr-confirm', key: Math.random(), text, ids, box: g.box, target, at })
      }
    }
  }
  ocrRef.current = runOcr

  const useReading = () => {
    const sg = suggestion
    const t = cleanText(sg.text)
    if (!t) { setSuggestion(null); return }
    const live = sg.ids.filter((id) => st.current.byId[id])
    const editId = applyText(live, sg.box, t, findTarget(sg.box, t))
    setSuggestion({ type: 'ocr-done', key: Math.random(), text: t, editId, at: sg.at })
  }

  useEffect(() => {
    if (!suggestion) return
    const t = setTimeout(() => setSuggestion(null), suggestion.type === 'ocr-confirm' ? 20000 : 9000)
    return () => clearTimeout(t)
  }, [suggestion?.key])

  useEffect(() => { if (tool === 'pen') warmUp() }, [tool])
  useEffect(() => { if (tool !== 'pen' && penBuf.current.strokes.length) flushRef.current?.() }, [tool])

  // -------------------------------------------------- pointer & pinch plumbing (window-level so drags & pinches survive leaving the canvas)
  useEffect(() => {
    const el = wrap.current
    const flushFrame = () => {
      rafRef.current.id = 0
      const vf = rafRef.current.viewFn
      const nextDraft = rafRef.current.draft
      rafRef.current.viewFn = null
      rafRef.current.draft = undefined
      if (vf) setView(vf)
      if (nextDraft !== undefined) setDraftState(nextDraft)
    }
    const scheduleFrame = () => {
      if (!rafRef.current.id) rafRef.current.id = requestAnimationFrame(flushFrame)
    }
    const onWrapDown = (e) => {
      if (e.pointerType === 'mouse' && e.button > 1) return
      if (e.target.closest?.('.zoom, .suggest, .inline-edit')) return
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pointersRef.current.size === 2) {
        rafRef.current.draft = undefined
        setDraft(null)
        Object.values(nodes.current).forEach((n) => {
          if (n?.isDragging?.()) n.stopDrag()
        })
        const [p1, p2] = [...pointersRef.current.values()]
        const r = el.getBoundingClientRect()
        pinchRef.current = {
          active: true,
          waitLiftAll: true,
          dist: Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
          cx: (p1.x + p2.x) / 2 - r.left,
          cy: (p1.y + p2.y) / 2 - r.top,
        }
      }
    }
    const onMove = (e) => {
      if (pointersRef.current.has(e.pointerId)) {
        pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      }
      if (pinchRef.current?.active && pointersRef.current.size >= 2) {
        const [p1, p2] = [...pointersRef.current.values()]
        const r = el.getBoundingClientRect()
        const newDist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y))
        const ncx = (p1.x + p2.x) / 2 - r.left
        const ncy = (p1.y + p2.y) / 2 - r.top
        const { dist: prevDist, cx: pcx, cy: pcy } = pinchRef.current
        const factor = newDist / prevDist
        pinchRef.current.dist = newDist
        pinchRef.current.cx = ncx
        pinchRef.current.cy = ncy
        const anchorPrev = { x: pcx, y: pcy }
        const anchorNext = { x: ncx, y: ncy }
        rafRef.current.viewFn = (v) => {
          const scale = Math.min(3, Math.max(0.2, v.scale * factor))
          const k = scale / v.scale
          return {
            scale,
            x: anchorNext.x - (anchorPrev.x - v.x) * k,
            y: anchorNext.y - (anchorPrev.y - v.y) * k,
          }
        }
        // Apply immediately for zero-lag gesture tracking if no frame queued, or replace queued viewFn on next vsync
        scheduleFrame()
        return
      }
      if (pinchRef.current?.waitLiftAll) return
      const { tool: t } = st.current
      const d = draftRef.current
      if (d && d.pointerId !== undefined && d.pointerId !== e.pointerId) return
      const over = el.contains(e.target)
      const p = toWorld(e.clientX, e.clientY)
      const now = performance.now()
      if (over && now - lastCursor.current > 32) { lastCursor.current = now; st.current.api.setCursor({ x: Math.round(p.x), y: Math.round(p.y) }) }
      if (d?.kind === 'pan') {
        const nx = d.vx + (e.clientX - d.sx)
        const ny = d.vy + (e.clientY - d.sy)
        rafRef.current.viewFn = (v) => ({ ...v, x: nx, y: ny })
        scheduleFrame()
        return
      }
      if (d) {
        if (d.kind === 'pen') {
          const last = d.pts[d.pts.length - 1]
          if (Math.hypot(p.x - last.x, p.y - last.y) > 2.5) {
            d.pts.push(p)
            rafRef.current.draft = { ...d, pts: d.pts.slice() }
            scheduleFrame()
          }
        } else {
          const next = { ...d, x1: p.x, y1: p.y }
          draftRef.current = next
          rafRef.current.draft = next
          scheduleFrame()
        }
      }
      if (over && (t === 'arrow' || t === 'line')) {
        const n = nodeAt(st.current.nodeList, p.x, p.y, 10)
        const nextHover = n ? n.id : null
        if (nextHover !== st.current.hover) setHover(nextHover)
      } else if (st.current.hover) setHover(null)
    }
    const onUp = (e) => {
      pointersRef.current.delete(e.pointerId)
      if (rafRef.current.id) {
        cancelAnimationFrame(rafRef.current.id)
        rafRef.current.id = 0
        if (rafRef.current.viewFn) {
          setView(rafRef.current.viewFn)
          rafRef.current.viewFn = null
        }
        rafRef.current.draft = undefined
      }
      if (pinchRef.current) {
        if (pointersRef.current.size < 2) pinchRef.current.active = false
        if (pointersRef.current.size === 0) pinchRef.current = null
        return
      }
      const d = draftRef.current
      if (!d) return
      if (d.pointerId !== undefined && d.pointerId !== e.pointerId) return
      const p = toWorld(e.clientX, e.clientY)
      setDraft(null)
      if (e.type === 'pointercancel') return
      if (d.kind === 'pan') return
      if (d.kind === 'pen') { if (d.pts.length >= 1) queuePen(d.pts); return }
      if (d.kind === 'shape') {
        const dragged = Math.hypot(p.x - d.x0, p.y - d.y0) > 8
        const def = DEFAULT_SIZE[d.tool]
        const rect = dragged ? normRect(d.x0, d.y0, p.x, p.y) : { x: d.x0 - def.w / 2, y: d.y0 - def.h / 2, w: def.w, h: def.h }
        const made = makeNode(d.tool, rect)
        api.flush()
        setSelected(made.id); setEditing(made.id); setTool('select')
      }
      if (d.kind === 'arrow') {
        if (Math.hypot(p.x - d.x0, p.y - d.y0) < 14) return
        const made = makeLine({ x: d.x0, y: d.y0 }, p, d.head)
        api.flush()
        if (made) { setSelected(made.id); setTool('select') }
      }
    }
    el.addEventListener('pointerdown', onWrapDown, { capture: true })
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      if (rafRef.current.id) cancelAnimationFrame(rafRef.current.id)
      el.removeEventListener('pointerdown', onWrapDown, { capture: true })
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [toWorld, queuePen, makeNode, makeLine, api, setTool])

  const onStageDown = (e) => {
    if (e.evt.button > 1) return
    if (pointersRef.current.size > 1 || pinchRef.current?.waitLiftAll) return
    const { tool: t, space: sp } = st.current
    const stage = stageRef.current
    setSuggestion(null)
    if (editing) return
    const pointerId = e.evt.pointerId
    const p = toWorld(e.evt.clientX, e.evt.clientY)
    if (e.evt.button === 1 || t === 'hand' || sp) {
      setDraft({ kind: 'pan', pointerId, sx: e.evt.clientX, sy: e.evt.clientY, vx: st.current.view.x, vy: st.current.view.y })
      return
    }
    if (e.target !== stage && t !== 'pen' && !NODE_TOOLS.includes(t) && t !== 'arrow' && t !== 'line' && t !== 'text') return
    if (st.current.readOnly || t === 'select') { setSelected(null); clearUnderstood(); return }
    if (NODE_TOOLS.includes(t)) setDraft({ kind: 'shape', pointerId, tool: t, x0: p.x, y0: p.y, x1: p.x, y1: p.y })
    else if (t === 'arrow' || t === 'line') setDraft({ kind: 'arrow', pointerId, head: t === 'arrow', x0: p.x, y0: p.y, x1: p.x, y1: p.y })
    else if (t === 'pen') { clearTimeout(penBuf.current.timer); setDraft({ kind: 'pen', pointerId, pts: [p] }) }
    else if (t === 'text') {
      const made = api.add({ type: 'text', x: p.x, y: p.y - 10, w: 40, h: 28, text: '' })
      setSelected(made.id); setEditing(made.id); setTool('select')
    }
  }

  const onWheel = (e) => {
    e.evt.preventDefault()
    const r = wrap.current.getBoundingClientRect()
    if (e.evt.ctrlKey || e.evt.metaKey) zoomAt(Math.exp(-e.evt.deltaY * 0.01), e.evt.clientX - r.left, e.evt.clientY - r.top)
    else setView((v) => ({ ...v, x: v.x - e.evt.deltaX, y: v.y - e.evt.deltaY }))
  }

  // -------------------------------------------------- keyboard
  useEffect(() => {
    const down = (e) => {
      const tag = e.target.tagName
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return
      const mod = e.metaKey || e.ctrlKey
      if (e.code === 'Space') { e.preventDefault(); setSpace(true); return }
      if (mod && e.key.toLowerCase() === 'z') { if (!st.current.readOnly) { e.preventDefault(); e.shiftKey ? api.redo() : api.undo() } return }
      if (mod && e.key.toLowerCase() === 'y') { if (!st.current.readOnly) { e.preventDefault(); api.redo() } return }
      if (mod) return
      if (e.key === 'Escape') { setSelected(null); setTool('select'); setSuggestion(null); setDraft(null); return }
      if ((e.key === 'Delete' || e.key === 'Backspace') && st.current.selected) {
        if (st.current.readOnly) return
        e.preventDefault(); api.remove([st.current.selected]); setSelected(null); api.flush(); return
      }
      if (e.key === 'Enter' && st.current.selected) { if (!st.current.readOnly) setEditing(st.current.selected); return }
      if (e.key === '+' || e.key === '=') zoomAt(1.2, size.w / 2, size.h / 2)
      else if (e.key === '-') zoomAt(1 / 1.2, size.w / 2, size.h / 2)
      else if (e.key === '0') setView(fitView(st.current.shapes, size.w, size.h))
      else if (KEYS[e.key.toLowerCase()]) {
        const nextTool = KEYS[e.key.toLowerCase()]
        if (!st.current.readOnly || nextTool === 'select' || nextTool === 'hand') setTool(nextTool)
      }
    }
    const up = (e) => { if (e.code === 'Space') setSpace(false) }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  }, [api, setTool, zoomAt, size])

  // -------------------------------------------------- transformer
  useEffect(() => {
    const tr = trRef.current
    if (!tr) return
    const s = byId[selected]
    const node = nodes.current[selected]
    tr.nodes(!readOnly && s && isNode(s) && tool === 'select' && node ? [node] : [])
    tr.getLayer()?.batchDraw()
  }, [selected, byId, tool, readOnly])

  // -------------------------------------------------- text editing
  const commit = (id, value) => {
    const s = st.current.byId[id]
    setEditing(null)
    if (!s) return
    if (s.type === 'text') {
      if (!value.trim()) api.remove([id])
      else { const m = measure(value); api.update(id, { text: value, w: m.w, h: m.h }) }
    } else if (s.type === 'rect') {
      const n = value.split('\n').length
      api.update(id, { text: value, h: Math.max(s.h, n > 1 ? HEADER + (n - 1) * ROW + 18 : 0) })
    } else api.update(id, { text: value })
    api.flush()
  }

  const editBox = useMemo(() => {
    const s = byId[editing]
    if (!s) return null
    let r = { x: s.x, y: s.y, w: s.w, h: s.h }
    if (s.type === 'arrow') {
      const a = resolveArrow(s, byId)
      r = { x: (a.x1 + a.x2) / 2 - 40, y: (a.y1 + a.y2) / 2 - 15, w: 80, h: 30 }
    }
    if (s.type === 'text') r = { x: s.x, y: s.y, w: Math.max(s.w, 120), h: Math.max(s.h, 30) }
    const coarse = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches)
    const width = coarse ? Math.max(150, r.w * view.scale) : r.w * view.scale
    const height = coarse ? Math.max(44, r.h * view.scale) : r.h * view.scale
    const rawLeft = view.x + r.x * view.scale
    const left = coarse ? Math.max(8, Math.min(rawLeft, size.w - width - 8)) : rawLeft
    return { s, left, top: view.y + r.y * view.scale, width, height, coarse }
  }, [editing, byId, view, size.w])

  // -------------------------------------------------- render
  const cell = 24 * view.scale
  const showMinor = cell > 9
  const gridStyle = {
    backgroundImage: [
      'linear-gradient(var(--grid-major) 1.2px, transparent 1.2px)',
      'linear-gradient(90deg, var(--grid-major) 1.2px, transparent 1.2px)',
      showMinor ? 'linear-gradient(var(--grid-minor) 1px, transparent 1px)' : 'none',
      showMinor ? 'linear-gradient(90deg, var(--grid-minor) 1px, transparent 1px)' : 'none',
    ].filter((x) => x !== 'none').join(','),
    backgroundSize: `${cell * 5}px ${cell * 5}px, ${cell * 5}px ${cell * 5}px${showMinor ? `, ${cell}px ${cell}px, ${cell}px ${cell}px` : ''}`,
    backgroundPosition: `${view.x}px ${view.y}px`,
  }

  const interactive = tool === 'select' || tool === 'eraser'
  const cursor = space || tool === 'hand' ? (draft?.kind === 'pan' ? 'grabbing' : 'grab')
    : tool === 'select' ? 'default' : tool === 'eraser' ? 'not-allowed' : tool === 'text' ? 'text' : 'crosshair'

  const draftPreview = () => {
    if (!draft) return null
    const dash = [7, 5]
    if (draft.kind === 'shape') {
      const r = normRect(draft.x0, draft.y0, draft.x1, draft.y1)
      const common = { stroke: COBALT, strokeWidth: 2, dash, listening: false }
      if (draft.tool === 'ellipse') return <Ellipse x={r.x + r.w / 2} y={r.y + r.h / 2} radiusX={r.w / 2} radiusY={r.h / 2} {...common} />
      if (draft.tool === 'diamond') return <Line points={[r.x + r.w / 2, r.y, r.x + r.w, r.y + r.h / 2, r.x + r.w / 2, r.y + r.h, r.x, r.y + r.h / 2]} closed {...common} />
      return <Rect {...r} cornerRadius={draft.tool === 'terminator' ? Math.min(r.h / 2, 28) : 3} {...common} />
    }
    if (draft.kind === 'arrow') return <Line points={[draft.x0, draft.y0, draft.x1, draft.y1]} stroke={COBALT} strokeWidth={2} dash={dash} listening={false} />
    if (draft.kind === 'pen') return <Line points={draft.pts.flatMap((p) => [p.x, p.y])} stroke={INK} strokeWidth={2.4} lineCap="round" lineJoin="round" tension={0.35} listening={false} />
    return null
  }

  const registerNode = useCallback((id, node) => {
    if (node) nodes.current[id] = node
    else delete nodes.current[id]
  }, [])

  const onDragMove = useCallback((id, e) => {
    if (pointersRef.current.size > 1 || pinchRef.current?.waitLiftAll) {
      e.target.stopDrag()
      return
    }
    const now = performance.now()
    if (now - lastDrag.current > 40) { lastDrag.current = now; st.current.api.update(id, { x: e.target.x(), y: e.target.y() }) }
  }, [])

  const onDragEnd = useCallback((id, e) => {
    st.current.api.update(id, { x: e.target.x(), y: e.target.y() })
    st.current.api.flush()
  }, [])

  const onTransformEnd = useCallback((s, e) => {
    const n = e.target
    const w = Math.max(56, s.w * n.scaleX()), h = Math.max(40, s.h * n.scaleY())
    n.scaleX(1); n.scaleY(1)
    st.current.api.update(s.id, { x: n.x(), y: n.y(), w, h }); st.current.api.flush()
  }, [])

  const onStartEdit = useCallback((id) => {
    if (!st.current.readOnly) setEditing(id)
  }, [])

  const onPick = useCallback((id, e) => {
    if (e.evt.button > 0) return
    if (pointersRef.current.size > 1 || pinchRef.current?.waitLiftAll) return
    const { tool: curTool, readOnly: isRO, api: curApi } = st.current
    if (curTool === 'eraser') {
      if (isRO) return
      curApi.remove([id]); curApi.flush(); e.cancelBubble = true; return
    }
    if (curTool !== 'select') return
    e.cancelBubble = true
    setSuggestion(null)
    setSelected(id)
  }, [])

  const chipPos = suggestion && { left: view.x + suggestion.at.x * view.scale, top: view.y + suggestion.at.y * view.scale + 14 }

  return (
    <div ref={wrap} className="canvas" style={{ ...gridStyle, cursor }} data-tool={tool}>
      <Stage ref={stageRef} width={size.w} height={size.h} x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}
        onPointerDown={onStageDown} onWheel={onWheel}
        onPointerLeave={() => api.setCursor(null)}>
        <BoardShapes
          strokeShapes={strokeShapes}
          nodeList={nodeList}
          arrowShapes={arrowShapes}
          textShapes={textShapes}
          byId={byId}
          selected={selected}
          hover={hover}
          understood={understood}
          fontTick={fontTick}
          interactive={interactive}
          draggable={!readOnly && tool === 'select'}
          onPick={onPick}
          onDragMove={onDragMove}
          onDragEnd={onDragEnd}
          onTransformEnd={onTransformEnd}
          onStartEdit={onStartEdit}
          registerNode={registerNode}
          trRef={trRef}
        />
        <Layer listening={false}>
          {pending.map((pts, i) => (
            <Line key={`pending-${i}`} points={flat(pts)} stroke={INK} strokeWidth={2.4} lineCap="round" lineJoin="round" tension={0.35} />
          ))}
          {draftPreview()}
          {peers.map((p) => <Cursor key={p.id} peer={p} scale={view.scale} />)}
        </Layer>
      </Stage>

      {editBox && (
        <textarea
          key={editing}
          className={`inline-edit inline-edit-${editBox.s.type}`}
          autoFocus
          defaultValue={editBox.s.text || ''}
          placeholder={PLACEHOLDER[editBox.s.type] || (editBox.s.type === 'arrow' ? '1, N, Yes' : 'Type here')}
          style={{
            left: editBox.left, top: editBox.top, width: editBox.width, height: editBox.height,
            fontSize: editBox.coarse
              ? Math.max(16, (editBox.s.type === 'rect' && (editBox.s.text || '').includes('\n') ? 14.5 : 16) * view.scale)
              : (editBox.s.type === 'rect' && (editBox.s.text || '').includes('\n') ? 14.5 : 16) * view.scale,
            lineHeight: editBox.s.type === 'rect' ? `${ROW * Math.max(editBox.coarse ? 1 : 0, view.scale)}px` : 1.25,
            paddingTop: editBox.s.type === 'rect' ? 10 * view.scale : undefined,
            textAlign: editBox.s.type === 'rect' ? 'left' : 'center',
          }}
          onFocus={(e) => e.target.select()}
          onBlur={(e) => commit(editing, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); e.target.blur() }
            else if (e.key === 'Enter' && editBox.s.type !== 'rect' && editBox.s.type !== 'text') { e.preventDefault(); e.target.blur() }
            e.stopPropagation()
          }}
        />
      )}

      {suggestion && !editing && (
        <div className="suggest" style={chipPos} role="group" aria-label="Recognition suggestion">
          {suggestion.type === 'shape' && (<>
            <span className="suggest-msg">
              {suggestion.current === 'ink'
                ? (suggestion.res.label === 'ink' ? 'Kept as ink.' : `Not sure (${Math.round(suggestion.res.confidence * 100)}% ${kindLabel(suggestion.res.label).toLowerCase()}). Make it`)
                : `Snapped to ${kindLabel(suggestion.current).toLowerCase()}. Change to`}
            </span>
            {suggestion.options.map((o) => (
              <button key={o} onClick={() => convert(o)}>{o === 'ink' ? 'Keep as ink' : kindLabel(o)}</button>
            ))}
          </>)}
          {suggestion.type === 'ocr-done' && (<>
            <span className="suggest-msg">Read “{suggestion.text}”.</span>
            <button onClick={() => { setSelected(suggestion.editId); setEditing(suggestion.editId); setSuggestion(null) }}>Edit</button>
          </>)}
          {suggestion.type === 'ocr-confirm' && (<>
            <span className="suggest-msg">Is this</span>
            <input className="suggest-input" value={suggestion.text} autoFocus aria-label="Handwriting reading"
              onChange={(e) => setSuggestion({ ...suggestion, text: e.target.value })}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') useReading(); if (e.key === 'Escape') setSuggestion(null) }} />
            <button onClick={useReading}>Use</button>
            <button onClick={() => setSuggestion(null)}>Keep as ink</button>
          </>)}
          {suggestion.type === 'note' && <span className="suggest-msg">{suggestion.text}</span>}
        </div>
      )}

      {!shapes.length && ready && (
        <div className="empty">
          <p className="empty-title">{readOnly ? 'This board is view-only.' : 'A blank page. Start anywhere.'}</p>
          <p>{readOnly ? 'You can pan around, inspect the diagram, or click Make the code to view the generated output.' : 'Pick a shape on the left and click here, or press W and sketch a box with the pen.'}</p>
          {!readOnly && <span className="note">&larr; or open a sample from Board tools</span>}
        </div>
      )}

      <div className="zoom" role="group" aria-label="Zoom">
        <button type="button" onClick={() => zoomAt(1 / 1.2, size.w / 2, size.h / 2)} aria-label="Zoom out">−</button>
        <button type="button" className="zoom-pct" onClick={() => zoomAt(1 / view.scale, size.w / 2, size.h / 2)} title="Reset to 100%">{Math.round(view.scale * 100)}%</button>
        <button type="button" onClick={() => zoomAt(1.2, size.w / 2, size.h / 2)} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => setView(fitView(shapes, size.w, size.h))} title="Fit board (0)">Fit</button>
      </div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  )
})

export default Canvas
