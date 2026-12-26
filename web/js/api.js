// 与本地 server.py 通信（支持完全独立多分区读写）；无本地服务时优雅降级到 localStorage。

const SPACES_KEY = 'mymind_spaces_v2'
const SPACE_GRAPH_PREFIX = 'mymind_space_graph_'
const DEFAULT_OFFLINE_SPACES = [
  { id: 'stem', name: '理工科', icon: '理', theme: 'stem', showLabel: false },
  { id: 'humanities', name: '文科', icon: '文', theme: 'humanities', showLabel: false },
  { id: 'arts', name: '艺术', icon: '艺', theme: 'arts', showLabel: false },
]

let localMode = false
const revisions = new Map()
let lastSave = Promise.resolve()
let saveTimer = null
let pendingSaveTask = null
let pendingListeners = []

export function isLocalMode() {
  return localMode
}

export function onSaveStatus(fn) {
  pendingListeners.push(fn)
}

function emitStatus(status, message = '') {
  for (const fn of pendingListeners) fn(status, message)
}

async function requestJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  })
  const text = await res.text()
  let payload = {}
  try {
    payload = text ? JSON.parse(text) : {}
  } catch {
    payload = { error: text }
  }
  if (!res.ok) {
    throw new Error(payload.error || `请求失败 (${res.status})`)
  }
  const etag = res.headers.get('ETag')
  if (etag) revisions.set(url, etag)
  return payload
}

export async function initSpaces() {
  try {
    const health = await requestJson('/api/health')
    if (health && health.ok) {
      localMode = true
      const res = await requestJson('/api/spaces')
      return res.spaces || DEFAULT_OFFLINE_SPACES
    }
  } catch {
    localMode = false
  }
  try {
    const cached = JSON.parse(localStorage.getItem(SPACES_KEY) || 'null')
    if (Array.isArray(cached) && cached.length) return cached
  } catch {
    // 回退默认分区
  }
  return structuredClone(DEFAULT_OFFLINE_SPACES)
}

export async function loadSpaceGraph(spaceId) {
  if (localMode) {
    return await requestJson(`/api/spaces/${encodeURIComponent(spaceId)}/graph`)
  }
  const cached = localStorage.getItem(SPACE_GRAPH_PREFIX + spaceId)
  if (cached) {
    try {
      return JSON.parse(cached)
    } catch {
      // 忽略损坏缓存
    }
  }
  return { version: 2, viewport: { x: 0, y: 0, zoom: 0.72 }, goals: [], nodes: [], edges: [] }
}

export function scheduleSaveGraph(spaceId, getSnapshot, delayMs = 260) {
  clearTimeout(saveTimer)
  pendingSaveTask = { spaceId, getSnapshot }
  emitStatus('saving')
  saveTimer = setTimeout(() => {
    const task = pendingSaveTask
    pendingSaveTask = null
    if (task) saveGraphNow(task.spaceId, task.getSnapshot()).catch(() => {})
  }, delayMs)
}

export async function flushPendingSave() {
  if (!pendingSaveTask) return lastSave
  clearTimeout(saveTimer)
  const task = pendingSaveTask
  pendingSaveTask = null
  await saveGraphNow(task.spaceId, task.getSnapshot())
}

export async function saveGraphNow(spaceId, graph) {
  clearTimeout(saveTimer)
  if (pendingSaveTask?.spaceId === spaceId) pendingSaveTask = null

  if (!localMode) {
    try {
      localStorage.setItem(SPACE_GRAPH_PREFIX + spaceId, JSON.stringify(graph))
      emitStatus('saved', '已保存到浏览器')
      return { ok: true }
    } catch (err) {
      emitStatus('error', '浏览器存储空间不足')
      throw err
    }
  }
  // 顺序写入，下一份快照使用上一次保存返回的版本。
  const url = `/api/spaces/${encodeURIComponent(spaceId)}/graph`
  const body = JSON.stringify(graph)
  const save = () => requestJson(url, {
    method: 'PUT',
    headers: revisions.has(url) ? { 'If-Match': revisions.get(url) } : {},
    body,
  })
  lastSave = lastSave.then(save, save)
  try {
    const res = await lastSave
    emitStatus('saved', `已保存 ${res.savedAt || ''}`.trim())
    return res
  } catch (err) {
    emitStatus('error', err.message)
    throw err
  }
}

export async function createSpace(payload) {
  if (localMode) {
    return await requestJson('/api/spaces', { method: 'POST', body: JSON.stringify(payload) })
  }
  const list = await initSpaces()
  const id = `space_${Date.now().toString(36)}`
  const space = {
    id,
    name: payload.name,
    icon: payload.icon || payload.name[0],
    theme: payload.theme || 'minimal',
    showLabel: Boolean(payload.showLabel),
  }
  list.push(space)
  localStorage.setItem(SPACES_KEY, JSON.stringify(list))
  return { ok: true, space, spaces: list }
}

export async function updateSpace(spaceId, payload) {
  if (localMode) {
    return await requestJson(`/api/spaces/${encodeURIComponent(spaceId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    })
  }
  const list = await initSpaces()
  const target = list.find(s => s.id === spaceId)
  if (!target) throw new Error('未找到该分区')
  Object.assign(target, payload)
  localStorage.setItem(SPACES_KEY, JSON.stringify(list))
  return { ok: true, space: target, spaces: list }
}

export async function deleteSpace(spaceId) {
  if (localMode) {
    return await requestJson(`/api/spaces/${encodeURIComponent(spaceId)}`, { method: 'DELETE' })
  }
  const list = (await initSpaces()).filter(s => s.id !== spaceId)
  if (!list.length) throw new Error('至少保留一个分区')
  localStorage.setItem(SPACES_KEY, JSON.stringify(list))
  return { ok: true, spaces: list }
}

export async function loadSettings() {
  if (!localMode) return null
  return await requestJson('/api/settings')
}

export async function saveSettings(settings) {
  if (!localMode) throw new Error('仅在使用本地服务时可保存设置')
  return await requestJson('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(settings),
  })
}
