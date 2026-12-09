// Scores the geometric classifier used before the CNN. Reads a JSON list of strokes ([[x,y],...]) and
// prints one label per stroke. Used by backend/eval/recognition.py as the baseline.
import { readFileSync } from 'node:fs'
import { classifyStroke, AUTO_ACCEPT } from '../src/lib/recognize.js'

const strokes = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const labels = strokes.map((s) => {
  const r = classifyStroke(s.map(([x, y]) => ({ x, y })))
  return r.kind === 'ink' || r.confidence < AUTO_ACCEPT ? 'ink' : r.kind
})
console.log(JSON.stringify(labels))
