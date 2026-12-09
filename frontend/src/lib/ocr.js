// Handwriting to text, in the browser.
//
// Small pen strokes are not shapes, they are letters. They are gathered into clusters, drawn onto an
// off-screen canvas, and read by Tesseract running as WebAssembly. The engine and its English model are
// served from /ocr by this app, so reading a label never leaves the machine.

let workerPromise = null
let psmEnum = null

function worker() {
  if (!workerPromise) {
    workerPromise = import('tesseract.js').then(async ({ createWorker, PSM }) => {
      psmEnum = PSM
      const base = `${location.origin}/ocr`
      const w = await createWorker('eng', 1, { workerPath: `${base}/worker.min.js`, corePath: base, langPath: `${base}/lang`, gzip: true })
      await w.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
        tessedit_char_whitelist: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_():.,-? ',
      })
      return w
    }).catch((e) => { workerPromise = null; throw e })
  }
  return workerPromise
}

/** Start loading the engine early so the first label does not wait for it. */
export const warmUp = () => { worker().catch(() => {}) }

/** Draw strokes (flat [x0,y0,x1,y1,...] arrays) as dark ink on white, sized for the recogniser. */
export function renderStrokes(strokes, targetHeight = 56) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const s of strokes) for (let i = 0; i < s.length; i += 2) {
    x0 = Math.min(x0, s[i]); x1 = Math.max(x1, s[i]); y0 = Math.min(y0, s[i + 1]); y1 = Math.max(y1, s[i + 1])
  }
  const h = Math.max(8, y1 - y0), w = Math.max(8, x1 - x0)
  const k = Math.min(3, targetHeight / h)
  const pad = 18
  const c = document.createElement('canvas')
  c.width = Math.ceil(w * k) + pad * 2
  c.height = Math.ceil(h * k) + pad * 2
  const g = c.getContext('2d')
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height)
  g.strokeStyle = '#111'; g.lineWidth = Math.max(2.2, 3.2 * k); g.lineCap = 'round'; g.lineJoin = 'round'
  for (const s of strokes) {
    g.beginPath()
    for (let i = 0; i < s.length; i += 2) {
      const x = (s[i] - x0) * k + pad, y = (s[i + 1] - y0) * k + pad
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y)
    }
    if (s.length === 2) g.lineTo(pad + (s[0] - x0) * k + 0.1, pad + (s[1] - y0) * k)
    g.stroke()
  }
  return c
}

/** @returns {Promise<{text:string, confidence:number}>} confidence is 0-100 */
export async function readCanvas(canvas) {
  const w = await worker()
  const { data } = await w.recognize(canvas)
  const text = (data.text || '').replace(/\s+/g, ' ').trim()
  return { text, confidence: data.confidence || 0 }
}

/** Multi-line block OCR (e.g. entity boxes cropped from an uploaded/captured ER diagram). */
export async function readBlockCanvas(canvas) {
  const w = await worker()
  if (psmEnum?.SINGLE_BLOCK) await w.setParameters({ tessedit_pageseg_mode: psmEnum.SINGLE_BLOCK })
  try {
    const { data } = await w.recognize(canvas)
    const lines = (data.text || '')
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter((l) => l && !/^[-_=|]{2,}$/.test(l))
    return { text: lines.join('\n'), confidence: data.confidence || 0 }
  } finally {
    if (psmEnum?.SINGLE_LINE) await w.setParameters({ tessedit_pageseg_mode: psmEnum.SINGLE_LINE })
  }
}

export const readStrokes = (strokes) => readCanvas(renderStrokes(strokes))
