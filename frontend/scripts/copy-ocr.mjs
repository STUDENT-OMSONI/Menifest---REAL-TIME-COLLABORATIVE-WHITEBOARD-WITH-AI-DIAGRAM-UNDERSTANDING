// Copies the OCR engine and English model out of node_modules into public/ocr so the app serves them
// itself. Nothing is fetched from a CDN at run time, which keeps handwriting reading working offline.
import { cpSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'public', 'ocr')
const nm = (...p) => join(root, 'node_modules', ...p)
const files = [
  [nm('tesseract.js', 'dist', 'worker.min.js'), join(out, 'worker.min.js')],
  [nm('tesseract.js-core', 'tesseract-core-simd-lstm.wasm.js'), join(out, 'tesseract-core-simd-lstm.wasm.js')],
  [nm('tesseract.js-core', 'tesseract-core-lstm.wasm.js'), join(out, 'tesseract-core-lstm.wasm.js')],
  [nm('@tesseract.js-data', 'eng', '4.0.0_best_int', 'eng.traineddata.gz'), join(out, 'lang', 'eng.traineddata.gz')],
]
mkdirSync(join(out, 'lang'), { recursive: true })
for (const [from, to] of files) {
  if (!existsSync(from)) { console.warn('OCR asset missing, skipped:', from); continue }
  cpSync(from, to)
}
console.log('OCR assets ready in public/ocr')
