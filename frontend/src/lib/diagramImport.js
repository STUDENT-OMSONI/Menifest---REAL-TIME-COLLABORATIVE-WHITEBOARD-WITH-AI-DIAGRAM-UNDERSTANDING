import { extractDiagram } from './api.js'
import { newId } from './board.js'
import { readBlockCanvas, readCanvas } from './ocr.js'

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not read the selected image.'))
    img.src = dataUrl
  })
}

/** Crop normalized [x0, y0, x1, y1] region, upscale for OCR, and stretch grayscale contrast. */
function cropForOcr(img, box, minHeight = 140) {
  const sx = Math.max(0, Math.floor(box[0] * img.naturalWidth))
  const sy = Math.max(0, Math.floor(box[1] * img.naturalHeight))
  const sw = Math.max(8, Math.ceil((box[2] - box[0]) * img.naturalWidth))
  const sh = Math.max(8, Math.ceil((box[3] - box[1]) * img.naturalHeight))
  const scale = Math.min(4, Math.max(1.5, minHeight / sh))
  const pad = 16
  const cw = Math.ceil(sw * scale)
  const ch = Math.ceil(sh * scale)

  const c = document.createElement('canvas')
  c.width = cw + pad * 2
  c.height = ch + pad * 2
  const g = c.getContext('2d', { willReadFrequently: true })
  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, c.width, c.height)
  g.drawImage(img, sx, sy, sw, sh, pad, pad, cw, ch)

  const imgData = g.getImageData(0, 0, c.width, c.height)
  const d = imgData.data
  let lo = 255, hi = 0
  const rowAvg = new Float32Array(c.height)
  for (let y = 0; y < c.height; y += 1) {
    let sum = 0
    const rowOff = y * c.width * 4
    for (let x = 0; x < c.width; x += 1) {
      const i = rowOff + x * 4
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
      sum += lum
    }
    rowAvg[y] = sum / c.width
  }
  for (let y = 0; y < c.height; y += 1) {
    const darkBand = rowAvg[y] < 120
    const rowOff = y * c.width * 4
    for (let x = 0; x < c.width; x += 1) {
      const i = rowOff + x * 4
      let lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
      if (darkBand) lum = 255 - lum
      if (lum < lo) lo = lum
      if (lum > hi) hi = lum
    }
  }
  const range = Math.max(24, hi - lo)
  for (let y = 0; y < c.height; y += 1) {
    const darkBand = rowAvg[y] < 120
    const rowOff = y * c.width * 4
    for (let x = 0; x < c.width; x += 1) {
      const i = rowOff + x * 4
      let lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
      if (darkBand) lum = 255 - lum
      let v = ((lum - lo) / range) * 255
      v = v < 145 ? Math.max(0, v * 0.55) : Math.min(255, 210 + (v - 145) * 0.45)
      d[i] = d[i + 1] = d[i + 2] = v
    }
  }
  g.putImageData(imgData, 0, 0)
  return c
}

function cleanLabel(raw, multiline) {
  const normalized = (raw || '')
    .replace(/\[(PK|FK)\]/gi, (_, k) => `(${k.toUpperCase()})`)
    .replace(/\((pk|fk)\)/g, (_, k) => `(${k.toUpperCase()})`)
  if (!multiline) return normalized.replace(/\s+/g, ' ').trim()
  return normalized
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-_=|•·]+|[-_=|]+$/g, '').trim())
    .filter(Boolean)
    .join('\n')
}

const EDGE_LABEL_RE = /^(1|N|M|0\.\.1|1\.\.N|1\.\.M|Yes|No)$/i

export async function importDiagramImage(dataUrl, onProgress = () => {}) {
  onProgress('Analyzing ER diagram image…')
  const [img, extracted] = await Promise.all([loadImage(dataUrl), extractDiagram(dataUrl, true)])
  const rawShapes = extracted?.shapes || []
  const nodes = rawShapes.filter((s) => s.type !== 'arrow')
  const arrows = rawShapes.filter((s) => s.type === 'arrow')

  if (!nodes.length) {
    return { shapes: [], stats: extracted?.stats || { nodes: 0, arrows: 0 } }
  }

  const aiExtracted = extracted?.stats?.source === 'gemini'
  const needsOcr = nodes.some((s) => !s.text && s.crop)
  if (needsOcr) {
    onProgress(`Reading labels inside ${nodes.length} shape${nodes.length === 1 ? '' : 's'}…`)
  }
  const idMap = new Map()
  const outShapes = []

  for (let i = 0; i < nodes.length; i += 1) {
    const s = nodes[i]
    const id = newId()
    idMap.set(s.id, id)
    let text = (s.text || '').trim()
    if (!text && s.crop) {
      try {
        const crop = cropForOcr(img, s.crop, s.type === 'rect' ? 180 : 120)
        const res = s.type === 'rect' ? await readBlockCanvas(crop) : await readCanvas(crop)
        if ((res.confidence || 0) >= 20 && res.text) {
          text = cleanLabel(res.text, s.type === 'rect')
        }
      } catch { /* ignore OCR failure on individual shape */ }
    }
    outShapes.push({
      id,
      type: s.type,
      x: s.x,
      y: s.y,
      w: s.w,
      h: s.h,
      text: text || (s.type === 'diamond' ? 'relates' : s.type === 'ellipse' ? 'attribute' : `Entity${i + 1}`),
    })
  }

  if (arrows.length) {
    if (!aiExtracted && arrows.some((a) => !a.text && a.mid_crop)) {
      onProgress('Checking cardinality labels…')
    }
    for (const a of arrows) {
      const from = idMap.get(a.from) || null
      const to = idMap.get(a.to) || null
      if (!from || !to) continue
      let text = (a.text || '').trim()
      if (!text && a.mid_crop) {
        try {
          const crop = cropForOcr(img, a.mid_crop, 96)
          const res = await readCanvas(crop)
          const tok = (res.text || '').trim()
          if ((res.confidence || 0) >= 40 && EDGE_LABEL_RE.test(tok)) {
            text = tok.length === 1 ? tok.toUpperCase() : tok
          }
        } catch { /* ignore */ }
      }
      outShapes.push({
        id: newId(),
        type: 'arrow',
        from,
        to,
        x1: a.x1,
        y1: a.y1,
        x2: a.x2,
        y2: a.y2,
        head: Boolean(a.head),
        text,
      })
    }
  }

  return {
    shapes: outShapes,
    stats: { nodes: nodes.length, arrows: arrows.length },
  }
}
