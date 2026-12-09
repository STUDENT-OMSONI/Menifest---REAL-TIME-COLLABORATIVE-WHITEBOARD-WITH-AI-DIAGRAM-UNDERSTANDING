import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { resolveArrow } from './geom.js'
import { authToken } from './session.js'

let seq = 0
export const newId = () => Math.random().toString(36).slice(2, 7) + (seq++ % 36).toString(36)
const nextZ = () => Date.now() * 100 + (seq++ % 100)

/**
 * One hook owns the whole collaborative session for a board:
 *  - a Yjs document (CRDT) holding every shape in a shared map
 *  - a WebSocket provider that relays updates and restores the board on rejoin
 *  - the awareness channel for cursors and participants (ephemeral, never stored)
 */
export function useBoard(room, user, opts = {}) {
  const { connect = true, mode = '' } = opts
  const [ready, setReady] = useState(false)
  const [status, setStatus] = useState('connecting')
  const [shapes, setShapes] = useState([])
  const [peers, setPeers] = useState([])
  const [title, setTitleState] = useState('')
  const [versions, setVersions] = useState([])
  const [history, setHistory] = useState({ undo: false, redo: false })
  const ref = useRef({})

  useEffect(() => {
    if (!connect) {
      setStatus('connecting')
      setReady(false)
      return undefined
    }
    const doc = new Y.Doc()
    const yShapes = doc.getMap('shapes')
    const yMeta = doc.getMap('meta')
    const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`
    const token = authToken()
    const params = {}
    if (token) params.token = token
    if (mode) params.mode = mode
    const provider = new WebsocketProvider(wsUrl, room, doc, { connect: true, params })
    const undo = new Y.UndoManager(yShapes, { captureTimeout: 500, trackedOrigins: new Set(['local']) })

    const readShapes = () => setShapes([...yShapes.values()].sort((a, b) => (a.z || 0) - (b.z || 0)))
    let lastPeersKey = '[]'
    const readPeers = () => {
      const me = provider.awareness.clientID
      const list = []
      provider.awareness.getStates().forEach((st, id) => {
        if (id !== me && st.user) list.push({ id, ...st.user, cursor: st.cursor || null })
      })
      const nextKey = JSON.stringify(list)
      if (nextKey === lastPeersKey) return
      lastPeersKey = nextKey
      setPeers(list)
    }
    const readHistory = () => setHistory({ undo: undo.undoStack.length > 0, redo: undo.redoStack.length > 0 })

    yShapes.observe(readShapes)
    yMeta.observe(() => { setTitleState(yMeta.get('title') || ''); setVersions(yMeta.get('versions') || []) })
    provider.awareness.on('change', readPeers)
    provider.on('status', ({ status: s }) => setStatus(s))
    provider.on('sync', (synced) => {
      if (synced) {
        readShapes()
        setTitleState(yMeta.get('title') || '')
        setVersions(yMeta.get('versions') || [])
        setReady(true)
      }
    })
    undo.on('stack-item-added', readHistory)
    undo.on('stack-item-popped', readHistory)
    provider.awareness.setLocalStateField('user', user)
    // The relay forwards presence but does not replay it, so someone who joins late would never learn who
    // is already here. Whenever a new peer appears, everyone re-announces themselves.
    provider.awareness.on('update', ({ added }, origin) => {
      if (origin === 'local') return
      const me = provider.awareness.clientID
      if (added.some((id) => id !== me)) provider.awareness.setLocalState({ ...provider.awareness.getLocalState() })
    })

    ref.current = { doc, yShapes, yMeta, provider, undo }
    // if the relay is unreachable we still let the person draw; edits merge when it returns
    const t = setTimeout(() => setReady(true), 2500)
    return () => {
      clearTimeout(t)
      provider.destroy()
      doc.destroy()
      setReady(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, connect, mode])

  useEffect(() => {
    ref.current.provider?.awareness.setLocalStateField('user', user)
  }, [user.name, user.color])

  // Test hook: ?debug exposes the live board state so end-to-end tests can assert on it.
  if (typeof window !== 'undefined' && new URLSearchParams(location.search).has('debug')) {
    window.__manifest = { shapes, peers, status, ready }
  }

  const api = useMemo(() => {
    const tx = (fn) => ref.current.doc.transact(fn, 'local')
    return {
      add(shape) {
        const s = { ...shape, id: shape.id || newId(), z: nextZ() }
        tx(() => ref.current.yShapes.set(s.id, s))
        return s
      },
      addMany(list) {
        const made = list.map((shape) => ({ ...shape, id: shape.id || newId(), z: nextZ() }))
        tx(() => made.forEach((s) => ref.current.yShapes.set(s.id, s)))
        return made
      },
      patchMany(patches) {
        const { yShapes } = ref.current
        tx(() => Object.entries(patches).forEach(([id, p]) => { const cur = yShapes.get(id); if (cur) yShapes.set(id, { ...cur, ...p }) }))
      },
      // Named snapshots live in the shared document, so everyone on the board sees and can restore them.
      saveVersion(name, who) {
        const { yShapes, yMeta } = ref.current
        const snap = { id: newId(), name: name || 'Untitled version', by: who, at: Date.now(), shapes: [...yShapes.values()] }
        yMeta.set('versions', [snap, ...(yMeta.get('versions') || [])].slice(0, 20))
      },
      deleteVersion(id) {
        const { yMeta } = ref.current
        yMeta.set('versions', (yMeta.get('versions') || []).filter((v) => v.id !== id))
      },
      updateMany(ids, patch) {
        tx(() => ids.forEach((id) => {
          const cur = ref.current.yShapes.get(id)
          if (cur) ref.current.yShapes.set(id, { ...cur, ...patch })
        }))
      },
      update(id, patch) {
        const cur = ref.current.yShapes.get(id)
        if (cur) tx(() => ref.current.yShapes.set(id, { ...cur, ...patch }))
      },
      remove(ids) {
        const { yShapes } = ref.current
        tx(() => {
          const byId = Object.fromEntries([...yShapes.values()].map((s) => [s.id, s]))
          // arrows bound to a deleted shape keep their last position instead of vanishing
          for (const s of yShapes.values()) {
            if (s.type !== 'arrow' || ids.includes(s.id)) continue
            if (ids.includes(s.from) || ids.includes(s.to)) {
              const r = resolveArrow(s, byId)
              yShapes.set(s.id, { ...s, ...r, from: ids.includes(s.from) ? null : s.from, to: ids.includes(s.to) ? null : s.to })
            }
          }
          ids.forEach((id) => yShapes.delete(id))
        })
      },
      replaceAll(list) {
        const { yShapes } = ref.current
        tx(() => {
          for (const k of [...yShapes.keys()]) yShapes.delete(k)
          list.forEach((shape, i) => yShapes.set(shape.id, { ...shape, z: nextZ() + i }))
        })
      },
      setTitle: (t) => ref.current.yMeta?.set('title', t),
      undo: () => ref.current.undo?.undo(),
      redo: () => ref.current.undo?.redo(),
      setCursor(cursor) {
        ref.current.provider?.awareness.setLocalStateField('cursor', cursor)
      },
      flush: () => ref.current.undo?.stopCapturing(),
    }
  }, [])

  return { ready, status, shapes, peers, title, history, versions, api }
}
