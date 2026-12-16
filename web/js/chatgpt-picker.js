import { fetchChatGptSessions } from './api.js'

const $ = id => document.getElementById(id)
const projectId = url => url.match(/\/g\/(g-p-[a-z0-9]+)/i)?.[1] || ''
const conversationId = url => url.match(/\/c\/([\w-]+)/)?.[1] || ''

// 左侧项目既可作为绑定目标，也可限定右侧的对话范围。
export function createChatGptPicker(store, esc) {
  const left = $('gpt-projects'), right = $('gpt-export-list')
  const projectSearch = $('gpt-project-search'), search = $('gpt-export-search')
  const url = $('gpt-url'), title = $('gpt-title'), summary = $('gpt-summary')
  let projects = [], sessions = [], filter = '', selected = null
  let request = 0, timer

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
      const source = result.hasExport ? '本地导出包与本分区绑定' : '仅常用项目与本分区绑定，配置导出包可检索历史正文'
      hint.textContent = result.exportWarning || `${result.total} 条对话 · ${source}`
    } catch (err) {
      if (seq === request) hint.textContent = '检索失败：' + err.message
    }
  }

  function showSelection() {
    const id = conversationId(url.value)
    const pid = projectId(url.value) || selected?.projectId || filter
    const project = projects.find(p => p.id === pid)
    const kind = id ? '对话' : url.value ? '项目' : '仅项目名称'
    $('gpt-selection').textContent = project ? `${kind} · ${project.name}` : id ? '对话 · ' + id : '也可以直接粘贴链接'
    $('sf-error').textContent = ''
  }

  function pick(session = null) {
    selected = session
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
    pick()
    renderProjects()
    refresh()
  }
  right.onclick = e => {
    if (e.target.closest('[data-more]')) return void refresh(true)
    const button = e.target.closest('[data-chat]')
    if (button) pick(sessions[button.dataset.chat])
  }
  url.oninput = () => {
    if (selected || title.value === current()?.name) title.value = ''
    if (selected) summary.value = ''
    selected = null
    right.querySelector('.selected')?.classList.remove('selected')
    showSelection()
  }
  $('gpt-clear').onclick = () => { reset(); refresh() }

  function binding() {
    const href = url.value.trim()
    if (href && (!/^https:\/\/(chatgpt\.com|chat\.openai\.com)\/[^/\s]/i.test(href) || !url.validity.valid)) {
      throw Error('请选择带链接的项目、对话，或粘贴 ChatGPT 链接')
    }
    const cid = conversationId(href)
    const linkedId = projectId(href)
    const pid = linkedId || selected?.projectId || current()?.id || ''
    const p = projects.find(x => x.id === pid)
    if (!href && !p) throw Error('请选择项目、对话，或粘贴链接')
    const isProject = !cid && (!href || linkedId || href === projectLink(p))
    const name = title.value.trim() || (isProject ? p?.name || 'ChatGPT 项目' : 'ChatGPT 讲解')
    return {
      provider: 'chatgpt', url: href, sessionId: cid, projectId: pid,
      projectName: p?.name || (isProject ? name : ''),
      projectUrl: isProject ? href : projectLink(p), title: name,
      summary: summary.value.trim(), updatedAt: selected?.modified || new Date().toISOString().slice(0, 10),
    }
  }

  return { reset, refresh, binding }
}
