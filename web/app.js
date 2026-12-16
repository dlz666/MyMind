import { makeNode, migrate, validate, indexGraph, levels, uid, isUrl, walk, example, suggestions } from './graph.mjs'
import { createMap } from './map.js'
import { load, save, flush, download } from './storage.js'

const $ = id => document.getElementById(id)
const esc = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const btn = (act, text, id = '', cls = '') =>
  `<button type="button" data-act="${act}" data-id="${id}" class="${cls}">${text}</button>`
const link = (url, label) => `<a target="_blank" rel="noreferrer" href="${esc(url)}">${esc(label)} ↗</a>`
const mark = n => `<i class="state s${n.level}"></i>`
const option = (id, name, selected) => `<option value="${id}" ${selected ? 'selected' : ''}>${esc(name)}</option>`
const input = (name, label, value = '', attrs = '') =>
  `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`

let graph, index, personal, view = {}, filter = '', history = [], recent = []
const selected = () => index.node(view.id)
const goal = () => graph.goals.find(g => g.id === view.goal)
const owner = () => goal() ?? graph
const path = id => index.ancestors(id).map(n => n.name).join(' / ')
const resources = n => [...n.sessions, ...n.links]
const points = () => graph.nodes.filter(n => n.kind === 'point')
const demo = () => Boolean(personal)
const key = 'astra.view'

function remember() {
  if (!demo()) localStorage.setItem(key, JSON.stringify({ view, recent }))
}
function changed() {
  if (!demo()) save(graph)
}

let toastTimer
function toast(text) {
  $('toast').textContent = text
  $('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => $('toast').hidden = true, 2200)
}

function dialog(title, content, submit, label = '保存') {
  const form = $('form')
  form.innerHTML = `<div class="row"><h2>${title}</h2>${btn('cancel', '×', '', 'icon')}</div>
    ${content}<p id="error" role="alert"></p>${submit ? `<button class="primary wide">${label}</button>` : ''}`
  form.onsubmit = e => {
    e.preventDefault()
    try {
      const result = submit?.(Object.fromEntries(new FormData(form)))
      if (result !== false) $('modal').close()
    } catch (err) { $('error').textContent = err.message }
  }
  if (!$('modal').open) $('modal').showModal()
  form.querySelector('input:not([type=checkbox]),textarea')?.focus()
}

const map = createMap(
  (id, pos) => { index.node(id).pos = pos; changed() },
  camera => { view.camera = camera; remember() },
  () => { if (view.id) closeNode() }
)

function visit(id, item, line) {
  if (!index.node(id)) return
  if (view.id !== id && (view.id || view.scope || graph.nodes.length > 1)) {
    history.push({ ...view, cursor: $('note')?.selectionStart })
  }
  const scope = index.node(id).parentId
  view = { id, item, scope, goal: view.goal, camera: scope === view.scope ? view.camera : null }
  recent = [id, ...recent.filter(x => x !== id)].slice(0, 8)
  render()
  if (line != null) focusLine(line)
}

function enter(scope) {
  history.push({ ...view })
  view = { scope, goal: view.goal }
  render()
}

function closeNode() {
  view.id = view.item = null
  render()
}

function back() {
  view = history.pop()
  render()
  if (view.cursor != null && $('note')) {
    $('note').focus()
    $('note').setSelectionRange(view.cursor, view.cursor)
  }
}

function resume() {
  const b = owner().bookmark
  if (!b) return
  view = { goal: view.goal, id: b.id, item: b.item, scope: index.node(b.id).parentId, camera: b.camera }
}

function switchGoal(id) {
  history = []
  view = { goal: id || null, scope: null }
  filter = ''
  resume()
  if (!view.id && goal()?.targetNodeIds.length) {
    view.id = goal().targetNodeIds[0]
    view.scope = selected().parentId
  }
  render()
}

function render() {
  index = indexGraph(graph)
  const n = selected()
  view.scope = n ? n.parentId : view.scope ?? null
  const blank = graph.nodes.length === 0
  $('welcome').hidden = !blank
  $('tools').hidden = blank
  $('exit').hidden = !demo()
  $('track').textContent = (goal()?.name ?? '全部图谱') + ' ⌄'
  $('panel').hidden = !n
  document.body.classList.toggle('reading', !!n)
  const b = owner().bookmark
  const prev = history.at(-1)
  $('trail').innerHTML = [
    prev ? btn('back', '← 返回' + esc(index.node(prev.id)?.name ?? '上一步')) : '',
    view.scope ? btn('enter', '全景') + index.ancestors(view.scope).map(a => ' / ' + btn('enter', esc(a.name), a.id)).join('') : '',
    b && (b.id !== view.id || b.item && b.item !== view.item) ? btn('resume', '⚑ 继续 · ' + esc(index.node(b.id).name)) : ''
  ].join('')
  $('filters').innerHTML = levels.map((label, i) =>
    btn('filter', mark({ level: i }) + label, i, filter === String(i) ? 'chosen' : '')).join('') +
    btn('questions', '想弄懂') + btn('suggest', '看看基础')
  if (n) renderPanel(n)
  else $('panel').replaceChildren()
  draw()
  remember()
}

window.addEventListener('resize', () => { if (index) draw() })

function draw() {
  const nodes = index.below(view.scope).map(index.node)
  let focus = goal() && walk(goal().targetNodeIds, index.before)
  if (filter) {
    const matches = points().filter(n => String(n.level) === filter && (!focus || focus.has(n.id)))
    focus = new Set(matches.map(n => n.id))
  }
  if (focus) for (const id of [...focus]) index.ancestors(id).forEach(a => focus.add(a.id))
  map.draw(nodes, graph.edges, n => {
    const active = n.id === view.id
    const dim = !active && focus && !focus.has(n.id)
    const children = index.below(n.id).length
    const count = children ? btn('enter', children + ' ›', n.id, 'count') : ''
    const title = (n.kind === 'topic' ? '▤' : mark(n)) + `<span title="${esc(n.name)}">${esc(n.name)}</span>`
    const s = n.sessions.at(-1)
    const more = n.sessions.length > 1 ? ' +' + (n.sessions.length - 1) : ''
    const chip = active && s ? btn('resource', '讲解 · ' + esc(s.title) + more, s.id, 'capsule') : ''
    return `<div class="node ${active ? 'active' : ''} ${dim ? 'dim' : ''}">${btn('visit', title + (s && !active ? '<small title="有讲解">◫</small>' : ''), n.id)}${count}</div>${chip}`
  }, view.camera, view.id)
}

function renderPanel(n) {
  const b = owner().bookmark
  const here = b?.id === n.id
  const item = resources(n).find(s => s.id === view.item)
  const rows = resources(n).map(s => btn('resource', `<span>${n.links.includes(s) ? '↗' : '◫'} &nbsp;${esc(s.title || s.url)}</span> ›`, s.id, 'list')).join('')
  const edges = graph.edges.filter(e => e.from === n.id || e.to === n.id)
  const neighbors = edges.map(e => {
    const id = e.to === n.id ? e.from : e.to
    const type = e.type === 'related' ? '关联' : e.to === n.id ? '先修' : '后续'
    return btn('visit', `<small>${type}</small> ${esc(index.node(id).name)}`, id, 'tag')
  }).join('')
  const status = levels.map((l, i) => btn('level', mark({ level: i }) + l, i, n.level === i ? 'chosen' : '')).join('')
  $('panel').innerHTML = `
    <div class="row"><small>${esc(path(n.parentId) || '全景')}</small><div>
      ${btn('edit','编辑')}${btn('close','×','','icon')}</div></div>
    <h1>${esc(n.name)}</h1>
    ${n.kind === 'point' ? `<div class="levels">${status}</div>` : ''}
    <div class="row bookmarks">${btn('bookmark', here ? '⚑ 编辑书签' : '⚐ 停在这里')}
      ${n.links.length ? link(n.links[0].url,'打开资料') : btn('suggest','看看基础')}</div>
    ${here && b.hint ? `<blockquote>${esc(b.hint)}</blockquote>` : ''}
    ${item ? `<section class="excerpt"><div class="row">${btn('detail','← 全部记录')}${btn('editResource','编辑')}</div>
      <h3>${esc(item.title || item.url)}</h3><p>${esc(item.summary)}</p>
      ${item.url ? link(item.url,n.links.includes(item) ? '打开资料' : '打开原会话') : ''}
      ${item.sessionId ? btn('copy','复制会话 ID') : ''}</section>` : ''}
    <section><div class="row"><h3>笔记</h3>${btn('append','＋ 记一句')}</div>
      <textarea id="note" placeholder="随手记下思路，或留一句疑问…" aria-label="笔记"></textarea>
      <div class="row">${btn('question','? 想弄懂')}${btn('follow','接着查 →')}</div>
    </section>
    <section><div class="row"><h3>讲解与资料</h3>${btn('attach','＋ 挂讲解')}${btn('addLink','＋ 资料')}</div>${rows}</section>
    <section><div class="row"><h3>知识关系</h3>${btn('relations','编辑关系')}</div>${neighbors}
      <div class="row">${btn('child','＋ 子项')}${index.below(n.id).length ? btn('enter','进入下层 →', n.id) : ''}</div>
    </section>`
  $('note').value = n.note
  $('note').oninput = () => {
    n.note = $('note').value
    changed()
  }
  $('panel').scrollTop = 0
}

function noteLine() {
  const el = $('note')
  const start = el.value.slice(0, el.selectionStart).lastIndexOf('\n') + 1
  const end = el.value.indexOf('\n', el.selectionStart)
  return { start, text: el.value.slice(start, end < 0 ? undefined : end) }
}

function focusLine(offset) {
  const el = $('note')
  el.focus()
  el.setSelectionRange(offset, offset)
  const { start, text } = noteLine()
  el.setSelectionRange(start, start + text.length)
}

function toggleQuestion() {
  const { start, text } = noteLine()
  const el = $('note')
  if (!text.trim()) return dialog('想弄懂什么？', input('line','记下疑问','','required'), ({ line }) => {
    el.value += (el.value ? '\n' : '') + '? ' + line
    el.oninput()
    focusLine(el.value.length)
  })
  el.setRangeText(text.startsWith('? ') ? text.slice(2) : '? ' + text, start, start + text.length)
  el.oninput()
  focusLine(start)
}

function search({ questions = false, source = null, query = '' } = {}) {
  dialog(source ? '接着查 · ' + esc(source.name) : questions ? '想弄懂' : '搜索或新建',
    input('query', '', query, 'placeholder="概念、笔记、讲解或链接" autocomplete="off"') + '<div id="results"></div>',
    () => { $('results').querySelector('button')?.click(); return false }, '打开首项')
  const field = $('form').elements.query
  function update() {
    const value = field.value.trim(), q = value.toLowerCase()
    const matches = text => text?.toLowerCase().includes(q)
    const hits = []
    function hit(n, label, item, line) {
      hits.push({ n, label, item, line })
    }
    if (!q && !questions) {
      for (const id of recent) if (index.node(id) && index.node(id) !== source) hit(index.node(id), '最近浏览')
    }
    for (const n of graph.nodes) {
      if (n === source) continue
      if (!questions && matches(n.name) && (q || !recent.includes(n.id))) hit(n, n.name)
      if (q || questions) {
        let offset = 0
        for (const line of n.note.split('\n')) {
          if (matches(line) && (!questions || line.startsWith('? '))) hit(n, line, null, offset)
          offset += line.length + 1
        }
      }
      if (q && !questions) for (const s of resources(n)) {
        const match = [s.title, s.summary, s.url].find(matches)
        if (match) hit(n, match, s.id)
      }
    }
    const create = !questions && q && !graph.nodes.some(n => n.name.toLowerCase() === q)
    if (q) hits.sort((a,b) => Number(b.n.name.toLowerCase() === q) - Number(a.n.name.toLowerCase() === q))
    const results = $('results')
    results.innerHTML = hits.map(({ n, label }, i) =>
      btn('hit', `<strong>${esc(label)}</strong><small>${esc(path(n.id))}</small>`, i, 'result')).join('') +
      (create ? btn('newHit', '＋ 新建「' + esc(value) + '」', '', 'result chosen') : '')
    if (!results.childElementCount) results.textContent = questions ? '还没有匹配的疑问。在笔记中选中一行，点「想弄懂」。' : '输入名称或粘贴链接即可新建。'
    results.onclick = e => {
      const button = e.target.closest('button')
      if (!button) return
      e.stopPropagation()
      $('modal').close()
      const hit = hits[button.dataset.id]
      const n = hit?.n ?? makeNode(value, view.scope)
      if (!hit) graph.nodes.push(n)
      if (source && source !== n && !graph.edges.some(e => [e.from,e.to].includes(n.id) && [e.from,e.to].includes(source.id))) {
        graph.edges.push({ type: 'related', from: source.id, to: n.id })
      }
      if (!hit || source) changed()
      index = indexGraph(graph)
      visit(n.id, hit?.item, hit?.line)
    }
  }
  field.oninput = update
  field.select()
  update()
}

function editNode(n, parentId = view.scope, kind = 'point') {
  const excluded = n ? walk([n.id], index.below) : new Set()
  const options = graph.nodes.filter(x => !excluded.has(x.id))
    .map(x => option(x.id, path(x.id), x.id === (n ? n.parentId : parentId))).join('')
  dialog(n ? '编辑节点' : kind === 'topic' ? '新建分类' : '新建知识点',
    input('name','名称或链接',n?.name,'required') +
    `<label>归属<select name="parent"><option value="">全景</option>${options}</select></label>` +
    (n ? btn('delete','删除节点','','danger') : ''), ({ name, parent }) => {
      name = name.trim()
      if (!name) throw Error('请输入名称')
      if (graph.nodes.some(x => x !== n && x.name === name && x.parentId === (parent || null))) throw Error('此处已有同名节点')
      const item = n ?? makeNode(name)
      if (!n) {
        item.kind = kind
        graph.nodes.push(item)
      }
      if (item.parentId !== (parent || null)) delete item.pos
      item.name = name
      item.parentId = parent || null
      index = indexGraph(graph)
      changed()
      visit(item.id)
    })
}

function removeNode() {
  const n = selected()
  if (!confirm('删除此节点及其笔记和讲解？子项将移至上一级。')) return
  for (const child of graph.nodes.filter(x => x.parentId === n.id)) {
    child.parentId = n.parentId
    delete child.pos
  }
  graph.nodes = graph.nodes.filter(x => x !== n)
  graph.edges = graph.edges.filter(e => e.from !== n.id && e.to !== n.id)
  for (const g of graph.goals) g.targetNodeIds = g.targetNodeIds.filter(id => id !== n.id)
  for (const o of [graph, ...graph.goals]) if (o.bookmark?.id === n.id) delete o.bookmark
  history = []
  recent = recent.filter(id => id !== n.id)
  view = { goal: view.goal, scope: n.parentId }
  $('modal').close()
  changed()
  render()
}

function relations() {
  const n = selected()
  const others = graph.nodes.filter(x => x !== n)
  if (!others.length) return toast('再添加一个知识点即可建立关联')
  dialog('与「' + esc(n.name) + '」的关系', '<small>先修箭头从基础指向后续。普通关联不影响建议。</small>' +
    others.map(x => {
      const e = graph.edges.find(e => [e.from,e.to].includes(n.id) && [e.from,e.to].includes(x.id))
      const type = !e ? 0 : e.type === 'related' ? 1 : e.to === n.id ? 2 : 3
      const opts = ['无','关联','是先修','是后续'].map((l, i) => option(i,l,i === type)).join('')
      return `<label class="row">${esc(path(x.id))}<select name="${x.id}">${opts}</select></label>`
    }).join(''), values => {
      const edges = graph.edges.filter(e => e.from !== n.id && e.to !== n.id)
      for (const x of others) {
        const type = values[x.id]
        if (type === '0') continue
        const [from,to] = type === '2' ? [x.id,n.id] : [n.id,x.id]
        edges.push({ from, to, type: type === '1' ? 'related' : 'prereq' })
      }
      validate({ ...graph, edges })
      graph.edges = edges
      changed()
      render()
    })
}

function editResource(isLink, item) {
  const n = selected()
  const list = isLink ? n.links : n.sessions
  dialog(isLink ? '资料链接' : '挂讲解',
    input('title','标题（可选）',item?.title) +
    input('url',isLink ? '资料地址' : '原会话链接',item?.url,'type="url" placeholder="https://"') +
    (isLink ? '' : input('sessionId','Antigravity 会话 ID',item?.sessionId) + btn('local','从本机选择') + '<div id="localList"></div>') +
    `<label>${isLink ? '定位或说明' : '摘录 · 也可以只存文字'}<textarea name="summary">${esc(item?.summary)}</textarea></label>` +
    (item ? btn('removeResource','移除','','danger') : ''), values => {
      const s = Object.fromEntries(Object.entries(values).map(([k,v]) => [k,v.trim()]))
      if (s.url && !isUrl(s.url)) throw Error('请填写 http 或 https 链接')
      if (!s.url && (isLink || !(s.summary || s.sessionId))) throw Error('请填写链接、摘录或会话 ID')
      s.title ||= s.summary.slice(0, 42) || s.url || s.sessionId
      const entry = item ?? { id: uid() }
      Object.assign(entry, s)
      if (!item) list.push(entry)
      view.item = entry.id
      changed()
      render()
    })
}

async function localSessions() {
  const box = $('localList')
  box.textContent = '正在查找…'
  try {
    const items = await (await fetch('/api/sessions')).json()
    if (!items.length) { box.textContent = '未找到可读记录，可直接填写会话 ID 或摘录。'; return }
    box.innerHTML = items.map((s, i) => btn('pick', esc(s.title || s.sessionId), i, 'result')).join('')
    box.onclick = e => {
      const b = e.target.closest('button')
      if (!b) return
      const s = items[b.dataset.id]
      const fields = $('form').elements
      fields.sessionId.value = s.sessionId
      fields.title.value ||= s.title
      box.replaceChildren()
    }
  } catch { box.textContent = '读取失败，请检查本地服务。' }
}

function editGoal(g) {
  const checked = g?.targetNodeIds ?? [view.id]
  const choices = points().map(n => `<label class="check"><input name="target" type="checkbox" value="${n.id}" ${checked.includes(n.id) ? 'checked' : ''}>${esc(path(n.id))}</label>`).join('')
  const topics = graph.nodes.filter(n => n.kind === 'topic')
  const groups = topics.map(n => btn('group','＋ ' + esc(n.name),n.id,'tag')).join('')
  dialog(g ? '编辑主线' : '新建主线', input('name','主线名称',g?.name,'required') +
    '<h3>要聚焦的知识点</h3>' + groups + choices +
    (g ? btn('deleteGoal','删除主线，保留知识点',g.id,'danger') : ''), ({ name }) => {
      const ids = new FormData($('form')).getAll('target')
      if (!ids.length || !name.trim()) throw Error('请填写名称并选择知识点')
      const entry = g ?? { id: uid() }
      entry.name = name.trim()
      entry.targetNodeIds = ids
      if (!g) graph.goals.push(entry)
      changed()
      switchGoal(entry.id)
    })
}

function showGoals() {
  const stats = levels.map((l, i) => l + ' ' + points().filter(n => n.level === i).length).join(' · ')
  const targets = goal()?.targetNodeIds.map(id => btn('visit',esc(index.node(id).name),id,'tag')).join('')
  dialog('学习主线', (targets ? '<h3>当前目标</h3>' + targets : '') + btn('switch', '全部图谱','','list') + `<small>${stats}</small>` +
    graph.goals.map(g => `<div class="row">${btn('switch',esc(g.name),g.id)}${btn('editGoal','编辑',g.id)}</div>`).join('') +
    btn('editGoal','＋ 新建主线','','wide'))
}

function suggest() {
  const targets = goal()?.targetNodeIds ?? (selected() ? [view.id] : [])
  if (!targets.length) return toast('请先选择一个知识点或主线')
  const items = suggestions(index, targets)
  const empty = targets.some(id => index.before(id).length)
    ? '已有基础都已标记掌握。也可以打开「知识关系」查看。'
    : '还没记录相关基础。可以在「编辑关系」里添加先修。'
  dialog('接下来可以看什么', `<small>${goal() ? '主线 · ' + esc(goal().name) : esc(selected().name)} · 已掌握的基础默认收起</small>` +
    (items.map(({ n, targets, priority }) => btn('visit',
      `<strong>${esc(n.name)}</strong><small>${['相关基础','在学','想弄懂'][priority]} · ${esc(targets.join('、'))}</small>`,
      n.id, 'result')).join('') || '<p>' + empty + '</p>'))
}

function bookmark() {
  const b = owner().bookmark
  dialog('停在这里', input('hint','回来时从哪里继续？（可选）',b?.id === view.id ? b.hint : '') +
    `<small>${esc(goal()?.name || '全部图谱')} · ${esc(selected().name)}</small>` +
    (b ? btn('clearBookmark','清除原书签','','danger') : ''), ({ hint }) => {
      owner().bookmark = { id: view.id, item: view.item, camera: view.camera, hint }
      changed()
      render()
    })
}

function openExample() {
  if (demo()) {
    graph = personal
    personal = null
    restoreView()
  } else {
    personal = graph
    graph = example()
    recent = []
    view = { scope: null }
  }
  history = []
  filter = ''
  render()
}

function restoreView() {
  index = indexGraph(graph)
  const stored = JSON.parse(localStorage.getItem(key) || '{}')
  recent = stored.recent ?? []
  view = stored.view ?? {}
  if (!goal()) view.goal = null
  if (!selected()) view.id = null
  if (!index.node(view.scope)) view.scope = null
  resume()
}

$('file').onchange = async () => {
  const file = $('file').files[0]
  if (!file) return
  $('file').value = ''
  try {
    const next = migrate(JSON.parse(await file.text()))
    dialog('导入预览', `<p>${esc(file.name)}</p>
      <p>${next.nodes.length} 个节点 · ${next.edges.length} 条连线 · ${next.goals.length} 条主线</p>
      <p>将替换当前图谱。${esc(next.nodes.slice(0, 4).map(n => n.name).join('、'))}</p>`, () => {
        graph = next
        recent = []
        history = []
        view = {}
        filter = ''
        index = indexGraph(graph)
        resume()
        changed()
        render()
      }, '确认替换')
  } catch (err) { dialog('未导入，原图保留', '<p>' + esc(err.message) + '</p>') }
}

const actions = {
  cancel: () => $('modal').close(),
  menu: () => dialog('我的地图', btn('topic','新建分类','','list') + btn('example', demo() ? '退出示例' : '浏览示例地图','','list') +
    btn('export','导出 JSON','','list') + (demo() ? '' : btn('import','导入图谱','','list'))),
  export: () => download(demo() && !$('warning').hidden ? personal : graph),
  import: () => $('file').click(),
  retry: flush,
  example: openExample,
  in: () => map.zoom(1.2),
  out: () => map.zoom(1 / 1.2),
  fit: map.fit,
  back, home: () => switchGoal(null),
  enter: id => enter(id || null),
  visit: id => visit(id),
  close: closeNode,
  filter: id => { filter = filter === id ? '' : id; render() },
  goals: showGoals,
  editGoal: id => editGoal(graph.goals.find(x => x.id === id)),
  group: id => {
    const ids = walk([id], index.below)
    for (const box of $('form').querySelectorAll('[name=target]')) if (ids.has(box.value)) box.checked = true
  },
  switch: switchGoal,
  deleteGoal: id => {
    if (!confirm('删除这条主线及其书签？知识点和讲解会保留。')) return
    graph.goals = graph.goals.filter(x => x.id !== id)
    $('modal').close()
    changed()
    switchGoal(null)
  },
  suggest,
  bookmark,
  clearBookmark: () => { delete owner().bookmark; $('modal').close(); changed(); render() },
  resume: () => { history.push({ ...view }); resume(); render() },
  add: () => editNode(),
  child: () => editNode(null, view.id),
  topic: () => editNode(null, view.scope, 'topic'),
  edit: () => editNode(selected()),
  delete: removeNode,
  relations,
  level: id => { selected().level = Number(id); changed(); render() },
  search: () => search(),
  questions: () => search({ questions: true }),
  question: toggleQuestion,
  append: () => {
    const el = $('note')
    el.focus()
    if (el.value && !el.value.endsWith('\n')) el.value += '\n'
    el.setSelectionRange(el.value.length, el.value.length)
  },
  follow: () => {
    const el = $('note')
    const query = el.value.slice(el.selectionStart, el.selectionEnd).replace(/^\? /, '')
    search({ source: selected(), query })
  },
  attach: () => editResource(false),
  addLink: () => editResource(true),
  local: localSessions,
  resource: id => { view.item = id; render() },
  detail: () => { view.item = null; render() },
  editResource: () => {
    const n = selected(), s = resources(n).find(x => x.id === view.item)
    editResource(n.links.includes(s), s)
  },
  removeResource: () => {
    if (!confirm('从节点移除这条记录？')) return
    const n = selected()
    n.sessions = n.sessions.filter(s => s.id !== view.item)
    n.links = n.links.filter(s => s.id !== view.item)
    for (const o of [graph,...graph.goals]) if (o.bookmark?.item === view.item) delete o.bookmark.item
    $('modal').close()
    view.item = null
    changed()
    render()
  },
  copy: async () => {
    const id = selected().sessions.find(s => s.id === view.item).sessionId
    try { await navigator.clipboard.writeText(id); toast('已复制会话 ID') }
    catch { prompt('复制会话 ID', id) }
  }
}

function start() {
  $('start').onsubmit = e => {
    e.preventDefault()
    const value = $('seed').value.trim()
    if (!value) return
    const n = makeNode(value)
    graph.nodes.push(n)
    $('seed').value = ''
    changed()
    index = indexGraph(graph)
    visit(n.id)
    $('note').focus()
  }
  document.onclick = e => {
    const b = e.target.closest('[data-act]')
    if (!b) return
    if (b.closest('dialog') && ['visit','switch','example','import','topic'].includes(b.dataset.act)) $('modal').close()
    actions[b.dataset.act]?.(b.dataset.id)
  }
  document.onkeydown = e => {
    if ($('modal').open) return
    if (e.key === 'Escape' && selected()) return closeNode()
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search(); return }
    if (e.target.matches('input,textarea,select')) return
    if (e.key === '0') map.fit()
  }
  restoreView()
  render()
}

try {
  graph = await load()
  start()
} catch (err) {
  $('warning').hidden = false
  $('warning').textContent = '无法打开图谱，请检查本地服务或备份。' + err.message
}
