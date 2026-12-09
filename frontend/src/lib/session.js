// Small, local-only helpers: room codes, who-am-I, recently opened boards.

const A = ['slate', 'graphite', 'vellum', 'brass', 'chalk', 'linen', 'amber', 'cobalt', 'pine', 'salt', 'ochre', 'flint']
const B = ['bench', 'ledger', 'compass', 'drawer', 'anvil', 'lathe', 'gauge', 'folio', 'plumb', 'square', 'rivet', 'easel']
const pick = (xs) => xs[Math.floor(Math.random() * xs.length)]

export const newRoom = () => `${pick(A)}-${pick(B)}-${Math.floor(100 + Math.random() * 900)}`

export const cleanRoom = (s) => s.trim().toLowerCase().replace(/^.*#\/b\//, '').replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')

// Cursor inks. Chosen to stay readable on the green paper and apart from the UI cobalt.
export const INKS = ['#B4441E', '#0F766E', '#A3358B', '#2F6B1F', '#8A5A00', '#B0213F', '#3C4A99']
const NAMES = ['Dividers', 'Set square', 'Protractor', 'Scribe', 'Plumb line', 'Drafter', 'Pencil', 'Stencil', 'Rule']

export function me() {
  try {
    const raw = JSON.parse(localStorage.getItem('manifest.me') || 'null')
    if (raw?.name && raw?.color) return raw
  } catch { /* storage unavailable */ }
  const fresh = { name: pick(NAMES), color: pick(INKS) }
  saveMe(fresh)
  return fresh
}

export function saveMe(u) {
  try { localStorage.setItem('manifest.me', JSON.stringify(u)) } catch { /* ignore */ }
}

export function authToken() {
  try { return localStorage.getItem('manifest.token') || '' } catch { return '' }
}

export function authUser() {
  try {
    const raw = JSON.parse(localStorage.getItem('manifest.auth') || 'null')
    return raw?.email ? raw : null
  } catch { return null }
}

export function saveAuth(token, user) {
  try {
    localStorage.setItem('manifest.token', token)
    localStorage.setItem('manifest.auth', JSON.stringify(user))
    if (user?.name && user?.color) saveMe({ name: user.name, color: user.color })
  } catch { /* ignore */ }
}

export function clearAuth() {
  try {
    localStorage.removeItem('manifest.token')
    localStorage.removeItem('manifest.auth')
  } catch { /* ignore */ }
}

export function recent() {
  try { return JSON.parse(localStorage.getItem('manifest.recent') || '[]') } catch { return [] }
}

export function remember(room, title) {
  try {
    const list = recent().filter((r) => r.room !== room)
    list.unshift({ room, title: title || '', at: Date.now() })
    localStorage.setItem('manifest.recent', JSON.stringify(list.slice(0, 8)))
  } catch { /* ignore */ }
}

export function forget(room) {
  try { localStorage.setItem('manifest.recent', JSON.stringify(recent().filter((r) => r.room !== room))) } catch { /* ignore */ }
}

export function boards() {
  let list = null
  try { list = JSON.parse(localStorage.getItem('manifest.boards') || 'null') } catch { /* storage unavailable */ }
  if (!Array.isArray(list)) list = []
  for (const r of recent()) {
    const b = list.find((x) => x.room === r.room)
    if (!b) list.push({ room: r.room, title: r.title || '', role: 'shared', at: r.at })
    else if (r.at > b.at) { b.at = r.at; if (r.title) b.title = r.title }
  }
  return list.sort((a, b) => b.at - a.at)
}

export function saveBoards(list) {
  try { localStorage.setItem('manifest.boards', JSON.stringify(list)) } catch { /* ignore */ }
}

export function trackBoard(room, role = 'owner') {
  const list = boards()
  const b = list.find((x) => x.room === room)
  if (b) {
    b.at = Date.now()
    if (role === 'owner') b.role = 'owner'
  } else {
    list.unshift({ room, title: '', role, at: Date.now() })
  }
  saveBoards(list)
}

export const initials = (name) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()

export function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return `${Math.round(h / 24)} d ago`
}
