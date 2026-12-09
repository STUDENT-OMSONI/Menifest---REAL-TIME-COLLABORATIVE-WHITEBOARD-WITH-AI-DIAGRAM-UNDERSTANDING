import { authToken } from './session.js'

async function call(path, body, token = authToken(), method) {
  const headers = {}
  if (body) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await res.json() } catch { /* non-JSON error */ }
  if (!res.ok) {
    const msg = typeof data?.detail === 'string' ? data.detail : 'The server could not process this board.'
    const err = new Error(msg)
    err.status = res.status
    throw err
  }
  return data
}

export const health = () => call('/api/health', null, '')
export const samples = () => call('/api/samples')
export const register = (payload) => call('/api/auth/register', payload, '')
export const login = (payload) => call('/api/auth/login', payload, '')
export const authMe = (token) => call('/api/auth/me', null, token)
export const logout = (token) => call('/api/auth/logout', {}, token).catch(() => {})
export const googleExchange = (code) => call('/api/auth/google/exchange', { code }, '')
export const saveBoard = (payload) => call('/api/boards/save', payload)
export const listSavedBoards = () => call('/api/boards/saved')
export const deleteSavedBoard = (room) => call(`/api/boards/saved/${encodeURIComponent(room)}`, null, authToken(), 'DELETE')
export const boardAccess = (room, mode = '') => call(`/api/boards/${encodeURIComponent(room)}/access${mode ? `?mode=${encodeURIComponent(mode)}` : ''}`)
export const updateBoardShare = (room, access_mode, link_role) => call(`/api/boards/${encodeURIComponent(room)}/share`, { access_mode, link_role }, authToken(), 'PUT')

// Only the fields the pipeline needs; ink strokes never leave the browser.
const strip = (shapes) => shapes.filter((s) => s.type !== 'stroke')

export const generate = (shapes, opts) => call('/api/generate', { shapes: strip(shapes), ...opts })
export const generateQuery = (payload) => call('/api/generate-query', payload)

// Freehand recognition: strokes are lists of [x, y] points in board coordinates.
export const recognize = (strokes) => call('/api/recognize', { strokes })
export const feedback = (strokes, label, predicted) => call('/api/feedback', { strokes, label, predicted }).catch(() => {})
export const extractDiagram = (image_data, use_ai = true) => call('/api/vision/extract-diagram', { image_data, use_ai })
