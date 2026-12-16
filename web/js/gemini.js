import { readGeminiShare, searchGemini } from './api.js'

const $ = id => document.getElementById(id)

export function geminiLink(value) {
  const url = value?.trim() || ''
  const match = url.match(/^https:\/\/(share\.gemini\.google\/|g\.co\/gemini\/share\/|gemini\.google\.com\/(?:share|(?:u\/\d+\/)?app)\/)([a-zA-Z0-9_-]{1,128})\/?(?:[?#].*)?$/)
  if (!match) return null
  const type = match[1].endsWith('/app/') ? 'app' : match[1] === 'gemini.google.com/share/' ? 'share' : 'short'
  return { url, id: 'gemini:' + type + ':' + match[2], public: type !== 'app' }
}

export function createGeminiPicker(store, esc) {
  const url = $('gem-url'), title = $('gem-title'), summary = $('gem-summary')
  const read = $('gem-read'), status = $('gem-status')
  const query = $('gem-search'), list = $('gem-list')
  let sessionId, autoTitle, sequence = 0, searchSeq = 0, timer, reading = false

  function updateLink() {
    sequence++
    reading = false
    if (title.value === autoTitle) title.value = ''
    autoTitle = ''
    const link = geminiLink(url.value)
    sessionId = link?.id
    read.disabled = !link?.public
    status.textContent = link && !link.public
      ? '私人对话仅保存链接，请在已登录的浏览器中打开。'
      : '可直接绑定。点击读取会在本机缓存公开问答。'
    $('sf-error').textContent = ''
  }
  url.oninput = updateLink

  read.onclick = async () => {
    const seq = ++sequence
    reading = true
    read.disabled = true
    status.textContent = '正在读取公开分享页…'
    try {
      const data = await readGeminiShare(url.value.trim())
      if (seq !== sequence) return
      $('sf-error').textContent = ''
      sessionId = data.sessionId
      if (data.title && (!title.value.trim() || title.value === autoTitle)) title.value = autoTitle = data.title
      status.textContent = `已缓存 ${data.count} 条消息，可离线速览和搜索。`
    } catch (err) {
      if (seq === sequence) status.textContent = err.message
    } finally {
      if (seq === sequence) {
        reading = false
        read.disabled = false
      }
    }
  }

  async function refresh() {
    clearTimeout(timer)
    const seq = ++searchSeq
    try {
      const rows = await searchGemini(store.activeSpaceId, query.value)
      if (seq !== searchSeq) return
      list.innerHTML = rows.map((row, i) => `<button type="button" class="picker-item" data-gem="${i}">
        <span class="picker-title">${esc(row.title)}</span><span class="picker-meta">${esc(row.node)}</span>
      </button>`).join('') || '<small>暂无匹配的对话，可在上方粘贴链接。</small>'
      list.onclick = e => {
        const button = e.target.closest('[data-gem]')
        if (!button) return
        const row = rows[button.dataset.gem]
        url.value = row.url
        updateLink()
        sessionId = row.sessionId
        title.value = autoTitle = row.title
        summary.value = row.summary || ''
      }
    } catch {
      if (seq === searchSeq) list.textContent = '本地检索不可用，请重启新版服务。仍可绑定链接。'
    }
  }
  query.oninput = () => {
    clearTimeout(timer)
    searchSeq++
    timer = setTimeout(refresh, 160)
  }

  function reset() {
    clearTimeout(timer)
    searchSeq++
    url.value = title.value = summary.value = query.value = ''
    list.replaceChildren()
    updateLink()
  }

  function binding() {
    if (reading) throw Error('正在读取，请稍后再绑定。')
    const link = geminiLink(url.value)
    if (!link) throw Error('请粘贴 Gemini 分享链接或 gemini.google.com/app/… 对话地址')
    return {
      provider: 'gemini', url: link.url, sessionId: sessionId || link.id,
      title: title.value.trim() || 'Gemini · ' + link.id.slice(-8),
      summary: summary.value.trim(), updatedAt: new Date().toISOString().slice(0, 10),
    }
  }

  return { reset, refresh, binding }
}
