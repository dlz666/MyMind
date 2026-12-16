import { emptyGraph, migrate } from './graph.mjs'

const draftKey = 'astra.unsaved'
let revision, pending, sending, timer

async function request(options) {
  const res = await fetch('/api/graph', options)
  const body = await res.json()
  if (!res.ok) throw Error(body.error)
  return body
}

export async function load() {
  const data = await request()
  revision = data.revision
  const current = data.graph ? migrate(data.graph) : emptyGraph()
  const draft = localStorage.getItem(draftKey)
  if (!draft || JSON.stringify(current) === draft) {
    localStorage.removeItem(draftKey)
    return current
  }
  if (confirm('找到未保存的本机草稿。确定用草稿恢复并替换磁盘版本？取消则保留磁盘版本。')) {
    const restored = migrate(JSON.parse(draft))
    save(restored)
    return restored
  }
  localStorage.removeItem(draftKey)
  return current
}

export function save(graph) {
  pending = JSON.stringify(graph)
  try {
    localStorage.setItem(draftKey, pending)
  } catch {
    // 浏览器空间不足时立即尝试写入本地图谱。
    return flush()
  }
  clearTimeout(timer)
  timer = setTimeout(flush, 180)
}

function warn(message) {
  const warning = document.getElementById('warning')
  warning.hidden = false
  warning.textContent = message
  warning.insertAdjacentHTML('beforeend', '<button data-act="retry">重试保存</button><button data-act="export">导出草稿</button>')
}

export async function flush() {
  if (sending || !pending) return
  sending = true
  try {
    while (pending) {
      const body = pending
      const result = await request({
        method: 'PUT', headers: { 'If-Match': revision }, body,
        keepalive: new Blob([body]).size < 60000
      })
      revision = result.revision
      if (pending === body) pending = null
      if (localStorage.getItem(draftKey) === body) localStorage.removeItem(draftKey)
    }
    document.getElementById('warning').hidden = true
  } catch (err) {
    warn(err instanceof TypeError ? '未写入磁盘，请检查本地服务。' : err.message)
  } finally {
    sending = false
  }
}

window.addEventListener('pagehide', flush)

export function download(graph) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([JSON.stringify(graph, null, 2)], { type: 'application/json' }))
  a.download = 'MyMind.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
