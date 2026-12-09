import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { generate, generateQuery } from '../lib/api.js'
import { tokenize } from '../lib/highlight.js'

const TARGETS = [
  { id: 'sql', label: 'SQL', ext: 'sql', needs: ['er'] },
  { id: 'mermaid', label: 'Mermaid', ext: 'mmd', needs: ['er', 'flowchart'] },
  { id: 'pseudocode', label: 'Pseudocode', ext: 'txt', needs: ['flowchart'] },
]
const KIND_NAME = { er: 'an ER diagram', flowchart: 'a flowchart' }

const Code = memo(function Code({ code, kind }) {
  const lines = useMemo(() => tokenize(code, kind), [code, kind])
  return (
    <pre className="code" tabIndex={0} aria-label="Generated code">
      {lines.map((toks, i) => (
        <div className="code-line" key={i}>
          <span className="ln" aria-hidden="true">{i + 1}</span>
          <span>{toks.map((t, j) => <span key={j} className={`tk-${t.k}`}>{t.s}</span>)}{toks.length === 0 ? ' ' : ''}</span>
        </div>
      ))}
    </pre>
  )
})

const Schema = memo(function Schema({ schema }) {
  const fks = useMemo(
    () => (schema || []).flatMap((t) => t.columns.filter((c) => c.fk).map((c) => `${t.name}.${c.name} references ${c.fk.table}.${c.fk.column}`)),
    [schema]
  )
  if (!schema?.length) return <p className="panel-empty">No tables to show.</p>
  return (
    <div className="schema">
      <div className="schema-grid">
        {schema.map((t) => (
          <section className="tbl" key={t.name}>
            <h3>{t.name}</h3>
            <ul>
              {t.columns.map((c) => (
                <li key={c.name}>
                  <span className="col-name">{c.name}</span>
                  <span className="col-type">{(c.type || '').toLowerCase()}</span>
                  {c.pk && <span className="badge badge-pk">PK</span>}
                  {c.fk && <span className="badge badge-fk" title={`${c.fk.table}.${c.fk.column}`}>FK</span>}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {fks.length > 0 && (
        <ul className="fk-list">{fks.map((f) => <li key={f}>{f}</li>)}</ul>
      )}
    </div>
  )
})

const MermaidView = memo(function MermaidView({ code }) {
  const host = useRef(null)
  const [err, setErr] = useState(null)
  useEffect(() => {
    let live = true
    setErr(null)
    import('mermaid').then(async ({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false, securityLevel: 'strict', theme: 'base', fontFamily: '"Archivo Variable", sans-serif',
        themeVariables: { primaryColor: '#FBF7EC', primaryBorderColor: '#2A2522', primaryTextColor: '#2A2522', lineColor: '#2A2522', background: '#F2EBDC' },
      })
      try {
        const { svg } = await mermaid.render(`m${Date.now()}`, code)
        if (live && host.current) host.current.innerHTML = svg
      } catch (e) {
        if (live) setErr('Mermaid could not draw this diagram. The code is still valid text; check the labels for stray symbols.')
      }
    })
    return () => { live = false }
  }, [code])
  return err ? <p className="panel-error">{err}</p> : <div className="mermaid-host" ref={host} aria-label="Rendered diagram" />
})

export default function OutputPanel({ shapes, runKey, runTarget = 'auto', health, onClose, onUnderstood, onResult, onSave, saving }) {
  const [target, setTarget] = useState('auto')
  const [dialect, setDialect] = useState('postgresql')
  const [mode, setMode] = useState('auto')
  const [notes, setNotes] = useState('')
  const [view, setView] = useState('code')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(null)
  const [error, setError] = useState(null)
  const [copied, setCopied] = useState(false)
  const [question, setQuestion] = useState('')
  const [qBusy, setQBusy] = useState(false)
  const [qRes, setQRes] = useState(null)
  const [qErr, setQErr] = useState('')
  const [qCopied, setQCopied] = useState(false)
  const shapesRef = useRef(shapes)
  shapesRef.current = shapes

  const run = useCallback(async (override = {}) => {
    const list = shapesRef.current
    setBusy(true); setError(null)
    if (!list.some((s) => s.type !== 'stroke')) {
      setBusy(false)
      setError(list.length
        ? 'The board only has pen strokes that were kept as ink. Pick a shape from the suggestion chip after drawing, or use the shape tools, so Manifest has something to read.'
        : 'The board is empty. Draw an ER diagram or a flowchart, or load an example from the menu.')
      return
    }
    try {
      const out = await generate(list, { target: override.target ?? target, dialect, mode, instructions: notes, ...override })
      setRes(out)
      setTarget(out.target)
      setView((v) => (out.target === 'sql' ? (v === 'diagram' ? 'code' : v) : out.target === 'mermaid' ? 'diagram' : 'code'))
      onUnderstood(new Set(out.graph.nodes.map((n) => n.id)))
      onResult?.(out)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }, [target, dialect, mode, notes, onUnderstood, onResult])

  useEffect(() => { if (runKey) run({ target: runTarget || 'auto' }) }, [runKey]) // eslint-disable-line

  const kind = res?.graph.kind
  const counts = res && (() => {
    const n = res.graph.nodes
    const c = (s) => n.filter((x) => x.shape === s).length
    return kind === 'er'
      ? `${c('rect')} entit${c('rect') === 1 ? 'y' : 'ies'}, ${c('diamond')} relationship${c('diamond') === 1 ? '' : 's'}, ${c('ellipse')} loose attribute${c('ellipse') === 1 ? '' : 's'}`
      : `${n.length} step${n.length === 1 ? '' : 's'}, ${c('diamond')} decision${c('diamond') === 1 ? '' : 's'}`
  })()

  const t = TARGETS.find((x) => x.id === res?.target)
  const copy = async () => {
    try { await navigator.clipboard.writeText(res.output); setCopied(true); setTimeout(() => setCopied(false), 1600) } catch { /* clipboard blocked */ }
  }
  const copyQuery = async () => {
    if (!qRes?.query) return
    try { await navigator.clipboard.writeText(qRes.query); setQCopied(true); setTimeout(() => setQCopied(false), 1600) } catch { /* clipboard blocked */ }
  }
  const runCustomQuery = async (e) => {
    e?.preventDefault()
    if (!res?.output || !question.trim() || qBusy) return
    setQBusy(true); setQErr('')
    try {
      const data = await generateQuery({ schema_sql: res.output, question: question.trim(), dialect })
      setQRes(data)
    } catch (err) {
      setQErr(err.message || 'Could not generate SQL query.')
    } finally {
      setQBusy(false)
    }
  }
  const download = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([res.output], { type: 'text/plain' }))
    a.download = `manifest.${t.ext}`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const tables = res?.schema?.length || 0
  const cols = res?.schema?.reduce((n, x) => n + x.columns.length, 0) || 0
  const fkCount = res?.schema?.reduce((n, x) => n + x.columns.filter((c) => c.fk).length, 0) || 0
  const tabs = res ? [
    ['code', 'Code'],
    ...(res.target === 'sql' ? [['schema', 'Schema']] : []),
    ...(res.target === 'mermaid' ? [['diagram', 'Diagram']] : []),
    ['graph', 'Graph'],
  ] : []

  return (
    <aside className="panel" aria-label="Generated output">
      <header className="panel-head">
        <h2>Your code</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close output panel">
          <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </header>

      <div className="panel-body">
        <div className="seg" role="tablist" aria-label="Output type">
          {TARGETS.map((x) => {
            const off = kind && !x.needs.includes(kind)
            return (
              <button key={x.id} role="tab" aria-selected={res?.target === x.id} disabled={off || busy}
                className={res?.target === x.id ? 'on' : ''} title={off ? `Needs ${x.needs.map((k) => KIND_NAME[k]).join(' or ')}` : ''}
                onClick={() => run({ target: x.id })}>{x.label}</button>
            )
          })}
        </div>

        <div className="opts">
          {(res?.target || 'sql') === 'sql' && (
            <label>Dialect
              <select value={dialect} onChange={(e) => { setDialect(e.target.value); run({ dialect: e.target.value, target: 'sql' }) }}>
                <option value="postgresql">PostgreSQL</option>
                <option value="mysql">MySQL</option>
                <option value="sqlite">SQLite</option>
              </select>
            </label>
          )}
          <label>Written by
            <select value={mode} onChange={(e) => { setMode(e.target.value); run({ mode: e.target.value }) }}>
              <option value="auto">{health?.llm ? `Language model (${health.llm_provider === 'gemini' ? 'Gemini' : 'Claude'})` : 'Built-in rules'} (recommended)</option>
              <option value="rules">Built-in rules</option>
              <option value="llm" disabled={!health?.llm}>Language model{health?.llm ? ` (${health.model || 'AI'})` : ' (no API key)'}</option>
            </select>
          </label>
        </div>

        <details className="more">
          <summary>Add instructions</summary>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3}
            placeholder="For example: use UUID primary keys, or prefix every table with app_. Applies to the language model." />
        </details>
        <button className="btn btn-primary wide" onClick={() => run()} disabled={busy}>
          {busy ? 'Reading your board…' : res ? 'Make it again' : 'Make the code'}
        </button>

        {error && <p className="panel-error" role="alert">{error}</p>}

        {res && !error && (
          <>
            <p className="read-line">Read as {KIND_NAME[kind] || kind}: {counts}.
              {res.graph.stats.dangling > 0 && ` ${res.graph.stats.dangling} unattached connector${res.graph.stats.dangling > 1 ? 's' : ''} skipped.`}</p>

            <div className="seg seg-sub" role="tablist">
              {tabs.map(([id, label]) => (
                <button key={id} role="tab" aria-selected={view === id} className={view === id ? 'on' : ''} onClick={() => setView(id)}>{label}</button>
              ))}
            </div>

            <div className="view">
              {view === 'code' && <Code code={res.output} kind={res.target} />}
              {view === 'schema' && <Schema schema={res.schema} />}
              {view === 'diagram' && <MermaidView code={res.output} />}
              {view === 'graph' && <Code code={JSON.stringify({ nodes: res.graph.nodes, edges: res.graph.edges }, null, 1)} kind="json" />}
            </div>

            <div className="actions">
              <button className="btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
              <button className="btn" onClick={download}>Download .{t?.ext}</button>
              {onSave && (
                <button className="btn btn-primary" onClick={() => onSave(res)} disabled={saving}>
                  {saving ? 'Saving…' : 'Save query'}
                </button>
              )}
            </div>

            <p className={`status ${res.diagnostic?.level || (res.valid ? (res.notes?.length ? 'warn' : 'ok') : 'bad')}`} role="status">
              {res.diagnostic?.message || (
                res.valid
                  ? (res.target === 'sql'
                    ? `Tested on a real database and it ran cleanly: ${tables} table${tables === 1 ? '' : 's'}, ${cols} columns, ${fkCount} foreign key${fkCount === 1 ? '' : 's'}. Written by ${res.engine === 'llm' ? 'the language model' : 'the built-in rules'}.`
                    : `Checked: the output is well formed. Written by ${res.engine === 'llm' ? 'the language model' : 'the built-in rules'}.`)
                  : `This output did not validate: ${res.error}.`
              )}
            </p>

            {res.notes.length > 0 && (
              <div className="assume">
                <h3>{(res.diagnostic?.level === 'warn' || !res.valid) ? 'Issues & assumptions' : 'Assumptions made'}</h3>
                <ul>{res.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
              </div>
            )}

            {res.target === 'sql' && (
              <div className="q-ask">
                <h3>Ask AI to write a SQL query</h3>
                <form className="q-ask-row" onSubmit={runCustomQuery}>
                  <input
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    placeholder="e.g. List students enrolled in each course"
                    aria-label="Describe SQL query"
                    disabled={!health?.llm || qBusy}
                  />
                  <button type="submit" className="btn btn-primary btn-sm" disabled={!health?.llm || qBusy || !question.trim()}>
                    {qBusy ? 'Writing…' : 'Write SQL'}
                  </button>
                </form>
                {!health?.llm && (
                  <p className="q-ask-note">Set GEMINI_API_KEY (or ANTHROPIC_API_KEY) in .env to enable AI query generation.</p>
                )}
                {qErr && <p className="panel-error" role="alert">{qErr}</p>}
                {qRes && !qErr && (
                  <div className="q-ask-res">
                    <Code code={qRes.query} kind="sql" />
                    <div className="actions">
                      <button type="button" className="btn btn-sm" onClick={copyQuery}>{qCopied ? 'Copied' : 'Copy query'}</button>
                    </div>
                    <p className={`status ${qRes.valid ? 'ok' : 'warn'}`} role="status">
                      {qRes.valid
                        ? `Query verified cleanly against schema${qRes.model ? ` (${qRes.model})` : ''}.`
                        : `Query needs review: ${qRes.error}`}
                    </p>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
