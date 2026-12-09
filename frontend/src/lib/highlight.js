// Tiny tokenizers so generated code reads like code without shipping a highlighter.

const SQL_KW = new Set(['CREATE', 'TABLE', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'CONSTRAINT', 'NOT', 'NULL',
  'UNIQUE', 'ALTER', 'ADD', 'DEFAULT', 'CHECK', 'ON', 'DELETE', 'CASCADE', 'INDEX', 'AUTO_INCREMENT', 'IF', 'EXISTS'])
const SQL_TY = new Set(['INTEGER', 'INT', 'SERIAL', 'BIGINT', 'SMALLINT', 'VARCHAR', 'CHAR', 'TEXT', 'DATE', 'TIME',
  'TIMESTAMP', 'DATETIME', 'DECIMAL', 'NUMERIC', 'FLOAT', 'DOUBLE', 'PRECISION', 'REAL', 'BOOLEAN', 'TINYINT', 'UUID', 'JSON'])
const PSEUDO_KW = new Set(['START', 'END', 'IF', 'THEN', 'ELSE', 'WHILE', 'DO', 'NOT', 'GOTO'])

function words(line, kw, ty) {
  const out = []
  const re = /(--.*$|\/\/.*$)|([A-Za-z_][A-Za-z0-9_]*)|(\s+)|(.)/g
  let m
  while ((m = re.exec(line))) {
    if (m[1]) out.push({ k: 'cm', s: m[1] })
    else if (m[2]) {
      const up = m[2].toUpperCase()
      out.push({ k: kw.has(up) ? 'kw' : ty && ty.has(up) ? 'ty' : 'id', s: m[2] })
    } else out.push({ k: 'pl', s: m[0] })
  }
  return out
}

export function tokenize(code, kind) {
  const lines = code.replace(/\n$/, '').split('\n')
  if (kind === 'sql') return lines.map((l) => words(l, SQL_KW, SQL_TY))
  if (kind === 'pseudocode') return lines.map((l) => words(l, PSEUDO_KW, null))
  if (kind === 'mermaid') {
    return lines.map((l) => {
      const out = []
      const re = /(\|[^|]*\|)|(flowchart|graph|TD|LR|RL|BT)\b|(-->|---)|(\s+)|(.)/g
      let m
      while ((m = re.exec(l))) {
        if (m[1]) out.push({ k: 'ty', s: m[1] })
        else if (m[2]) out.push({ k: 'kw', s: m[2] })
        else if (m[3]) out.push({ k: 'kw', s: m[3] })
        else out.push({ k: 'id', s: m[0] })
      }
      return out
    })
  }
  return lines.map((l) => [{ k: 'id', s: l }])
}
