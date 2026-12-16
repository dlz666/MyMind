import { fetchChatGptSessions, readChatGptShare } from './api.js'

const $ = id => document.getElementById(id)
const projectId = url => url.match(/\/g\/(g-p-[a-z0-9]+)/i)?.[1] || ''
const conversationId = url => url.match(/\/c\/([\w-]+)/)?.[1] || ''

export function shareLink(value) {
  const match = value.trim().match(/^https:\/\/(?:chatgpt\.com|chat\.openai\.com)\/share\/(e\/)?([a-z0-9_-]{1,128})\/?(?:[?#].*)?$/i)
  if (!match) return null
  const [, workspace, id] = match
  return {
    id: 'share:' + (workspace ? 'e:' : '') + id,
    url: 'https://chatgpt.com/share/' + (workspace ? 'e/' : '') + id,
  }
}

// 左侧项目既可作为绑定目标，也可限定右侧的对话范围。
export function createChatGptPicker(store, esc) {
  const left = $('gpt-projects'), right = $('gpt-export-list')
  const projectSearch = $('gpt-project-search'), search = $('gpt-export-search')
  const url = $('gpt-url'), title = $('gpt-title'), summary = $('gpt-summary')
  let projects = [], sessions = [], filter = '', selected = null
  let request = 0, timer, readSeq = 0, suggestedTitle = ''
  const read = $('gpt-read'), status = $('gpt-share-status')

  const current = () => projects.find(p => p.id === filter)
  const projectLink = p => p?.url && !/^https?:\/\/chatgpt\.com\/?$/i.test(p.url) ? p.url : ''

  function renderProjects() {
    const q = projectSearch.value.trim().toLowerCase()
    const choices = [{ id: '', name: '全部项目' }, { id: '-', name: '未归类' }, ...projects]
    left.innerHTML = choices.filter(p => !p.id || p.id === '-' || (p.name + ' ' + p.id).toLowerCase().includes(q))
      .map(p => `<button type="button" class="picker-item ${filter === p.id ? 'selected' : ''}"
        data-project="${esc(p.id)}" title="${esc(p.name + ' ' + p.id)}">
        <span class="picker-title">${esc(p.name)}</span><span class="picker-meta">${p.count ?? ''}</span>
      </button>`).join('')
    if (q && left.childElementCount === 2) left.insertAdjacentHTML('beforeend','<small>没有匹配的项目</small>')
  }

  function renderSessions(total, hasExport) {
    if (!total && !hasExport && !search.value && !filter) {
      right.innerHTML = '<small>还没有本地对话。可直接粘贴链接，或点「配置项目与导出包」添加历史记录。</small>'
      return
    }
    right.innerHTML = sessions.map((s, i) => `
      <button type="button" class="picker-item ${s.id === selected?.id ? 'selected' : ''}" data-chat="${i}">
        <span class="picker-title">${esc(s.title)}</span>
        ${s.snippet ? `<span class="snippet">${esc(s.snippet)}</span>` : ''}
        <span class="picker-meta">${esc(s.projectName || '未归类')} · ${esc(s.modified || s.id)}</span>
      </button>`).join('') || '<small>没有匹配的对话。可切换项目或粘贴链接。</small>'
    if (sessions.length < total) {
      right.insertAdjacentHTML('beforeend', `<button type="button" class="text-btn" data-more>加载更多（${sessions.length} / ${total}）</button>`)
    }
  }

  async function refresh(more = false) {
    clearTimeout(timer)
    const seq = ++request
    const offset = more ? sessions.length : 0
    const scroll = more ? right.scrollTop : 0
    const hint = $('gpt-hint')
    hint.textContent = '正在检索本地记录…'
    if (!more) right.replaceChildren()
    try {
      const result = await fetchChatGptSessions({ space: store.activeSpaceId, project: filter, q: search.value, offset })
      if (seq !== request) return
      if (result.total == null) throw Error('服务版本较旧，请重新启动 MyMind 以启用项目和正文检索。')
      projects = result.projects
      sessions = more ? sessions.concat(result.sessions) : result.sessions
      renderProjects()
      renderSessions(result.total, result.hasExport)
      right.scrollTop = scroll
      const source = result.hasExport ? '本地导出包与本分区绑定' : '本分区的绑定与分享缓存'
      hint.textContent = result.exportWarning || `${result.total} 条对话 · ${source}`
    } catch (err) {
      if (seq === request) hint.textContent = '检索失败：' + err.message
    }
  }

  function showSelection() {
    readSeq++
    const share = shareLink(url.value)
    read.hidden = status.hidden = !share
    read.disabled = false
    status.textContent = '可直接绑定。读取时会访问分享页，并将可见的问答文字缓存到本机。'
    const id = share?.id || conversationId(url.value)
    const pid = (share ? '' : projectId(url.value)) || selected?.projectId || filter
    const project = projects.find(p => p.id === pid)
    const kind = share ? '分享对话' : id ? '对话' : url.value ? '项目' : '仅项目名称'
    $('gpt-selection').textContent = project ? `${kind} · ${project.name}`
      : share ? '分享对话 · 无需导出包' : id ? '对话 · ' + id : '在 ChatGPT 中点「分享 → 复制链接」'
    $('sf-error').textContent = ''
  }

  read.onclick = async () => {
    const seq = ++readSeq
    read.disabled = true
    status.textContent = '正在读取公开分享页…'
    try {
      const data = await readChatGptShare(shareLink(url.value).url)
      if (seq !== readSeq) return
      if (data.title && (!title.value.trim() || title.value === suggestedTitle)) {
        title.value = suggestedTitle = data.title
      }
      status.textContent = data.count ? `已缓存 ${data.count} 条消息，可离线速览并检索。`
        : (data.title ? '已读取标题。' : '') + '分享页未提供可读正文，可直接绑定或粘贴摘录。'
    } catch (err) {
      if (seq === readSeq) status.textContent = err.message
    } finally {
      if (seq === readSeq) read.disabled = false
    }
  }

  function pick(session = null) {
    selected = session
    suggestedTitle = ''
    const p = current()
    url.value = session?.url || projectLink(p)
    title.value = session?.title || p?.name || ''
    summary.value = ''
    for (const b of right.querySelectorAll('[data-chat]')) b.classList.toggle('selected', sessions[b.dataset.chat] === selected)
    showSelection()
  }

  function reset() {
    clearTimeout(timer)
    request++
    projects = []
    sessions = []
    filter = projectSearch.value = search.value = ''
    left.replaceChildren()
    right.replaceChildren()
    pick()
  }

  projectSearch.oninput = renderProjects
  search.oninput = () => {
    request++
    clearTimeout(timer)
    timer = setTimeout(() => refresh(), 170)
  }
  left.onclick = e => {
    const button = e.target.closest('[data-project]')
    if (!button) return
    filter = button.dataset.project
    if (shareLink(url.value)) {
      selected = null
      showSelection()
    } else pick()
    renderProjects()
    refresh()
  }
  right.onclick = e => {
    if (e.target.closest('[data-more]')) return void refresh(true)
    const button = e.target.closest('[data-chat]')
    if (button) pick(sessions[button.dataset.chat])
  }
  url.oninput = () => {
    if (selected || title.value === current()?.name || title.value === suggestedTitle) title.value = ''
    suggestedTitle = ''
    if (selected) summary.value = ''
    selected = null
    right.querySelector('.selected')?.classList.remove('selected')
    showSelection()
  }
  $('gpt-clear').onclick = () => { reset(); refresh() }

  function binding() {
    const share = shareLink(url.value)
    const href = share?.url || url.value.trim()
    if (!share && /^https:\/\/(chatgpt\.com|chat\.openai\.com)\/share(?:[/?#]|$)/i.test(href)) {
      throw Error('分享链接不完整，请重新复制')
    }
    if (href && (!/^https:\/\/(chatgpt\.com|chat\.openai\.com)\/[^/\s]/i.test(href) || !url.validity.valid)) {
      throw Error('请选择带链接的项目、对话，或粘贴 ChatGPT 链接')
    }
    const cid = share?.id || conversationId(href)
    const linkedId = share ? '' : projectId(href)
    const pid = linkedId || selected?.projectId || current()?.id || ''
    const p = projects.find(x => x.id === pid)
    if (!href && !p) throw Error('请选择项目、对话，或粘贴链接')
    const isProject = !cid && (!href || linkedId || href === projectLink(p))
    const fallback = share ? '分享对话 · ' + cid.slice(-8) : 'ChatGPT 讲解'
    const name = title.value.trim() || (isProject ? p?.name || 'ChatGPT 项目' : fallback)
    return {
      provider: 'chatgpt', url: href, sessionId: cid, projectId: pid,
      projectName: p?.name || (isProject ? name : ''),
      projectUrl: isProject ? href : projectLink(p), title: name,
      summary: summary.value.trim(), updatedAt: selected?.modified || new Date().toISOString().slice(0, 10),
    }
  }

  return { reset, refresh, binding }
}
