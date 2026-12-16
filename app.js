const $ = id => document.getElementById(id)
const levels = ['未评估', '学习中', '已掌握']
const storageKey = 'mymind'
const sample = [
  ['Transformer', 0, [1, 2, 3]],
  ['多头注意力', 1, [4]], ['前馈网络', 0, [5]], ['层归一化', 0, [6]],
  ['自注意力', 1, [7, 8]], ['多层感知机', 1, [9]], ['均值与方差', 2, [10]],
  ['矩阵乘法', 2, []], ['Softmax', 2, []], ['激活函数', 2, []], ['概率基础', 2, []]
]

let data = JSON.parse(localStorage.getItem(storageKey)) ?? {
  goal: 0,
  nodes: sample.map(([name, level, parents], id) => ({ id, name, level, parents, note: '', demo: level > 0 }))
}
let selected = data.goal
let zoom = 1
const find = id => data.nodes.find(n => n.id === id)
const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const statusIcon = level => `<i class="status l${level}" aria-label="${levels[level]}"></i>`

function save() {
  localStorage.setItem(storageKey, JSON.stringify(data))
}

// 先修节点排在后续节点之前。深度决定图中的行，同一节点只访问一次。
function traverse(nodes, roots) {
  const byId = new Map(nodes.map(n => [n.id, n]))
  const depth = new Map()
  const visiting = new Set()
  function visit(id) {
    if (visiting.has(id)) throw Error('先修关系不能构成循环')
    if (depth.has(id)) return depth.get(id)
    visiting.add(id)
    const row = 1 + Math.max(-1, ...byId.get(id).parents.map(visit))
    visiting.delete(id)
    depth.set(id, row)
    return row
  }
  roots.forEach(visit)
  return depth
}

function select(id) {
  selected = id
  render()
  document.querySelector('aside').scrollTop = 0
  $('graph').querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function drawGraph() {
  const graph = $('graph')
  const nodes = data.nodes
  if (!nodes.length) {
    graph.innerHTML = '<button class="primary" id="first">新建第一个知识点</button>'
    graph.style.cssText = ''
    $('fit').textContent = '100%'
    $('first').onclick = () => openEditor()
    return
  }

  const depth = traverse(nodes, nodes.map(n => n.id))
  const rows = []
  for (const node of nodes) (rows[depth.get(node.id)] ??= []).push(node)
  rows.reverse()

  const view = $('viewport')
  const columns = Math.max(...rows.map(row => row.length))
  const minWidth = view.clientWidth < 500 ? 118 : 164
  const dx = Math.min(226, Math.max(minWidth, (view.clientWidth - 24) / columns))
  const dy = Math.min(156, Math.max(108, (view.clientHeight - 100) / Math.max(1, rows.length - 1)))
  const width = columns * dx
  const height = (rows.length - 1) * dy + 100
  const fit = Math.max(0.7, Math.min(1, view.clientWidth / width, view.clientHeight / height))
  const scale = fit * zoom
  $('fit').textContent = Math.round(scale * 100) + '%'
  graph.style.width = width * scale + 'px'
  graph.style.height = height * scale + 'px'
  graph.style.setProperty('--node-width', Math.min(148, dx - 10) + 'px')

  const positions = new Map()
  rows.forEach((row, r) => row.forEach((n, c) => positions.set(n.id, {
    x: width / 2 + (c - (row.length - 1) / 2) * dx, y: 50 + r * dy
  })))

  const path = traverse(nodes, [data.goal])
  let lines = ''
  let buttons = ''
  for (const n of nodes) {
    const { x, y } = positions.get(n.id)
    for (const id of n.parents) {
      const p = positions.get(id)
      const mid = (p.y + y) / 2
      lines += `<path class="${path.has(n.id) ? 'route' : ''}"
        d="M${p.x} ${p.y - 24} C${p.x} ${mid} ${x} ${mid} ${x} ${y + 25}"/>`
    }
    const active = n.id === selected ? 'selected' : ''
    const goal = n.id === data.goal ? 'goal' : ''
    buttons += `<button data-id="${n.id}" class="node l${n.level} ${active} ${goal}"
      style="left:${x}px;top:${y}px">${statusIcon(n.level)}<span>${escapeText(n.name)}</span></button>`
  }
  graph.innerHTML = `<div class="canvas" style="width:${width}px;height:${height}px;transform:scale(${scale})">
    <svg width="${width}" height="${height}">${lines}</svg>${buttons}</div>`
  for (const button of graph.querySelectorAll('button')) button.title = find(+button.dataset.id).name
}

function showDetail(node) {
  $('detail').hidden = !node
  if (!node) return
  $('title').textContent = node.name
  $('set-goal').disabled = node.id === data.goal
  $('set-goal').textContent = node.id === data.goal ? '⚑ 当前学习目标' : '⚐ 设为学习目标'
  $('levels').innerHTML = levels.map((name, i) =>
    `<button class="l${i}" aria-pressed="${node.level === i}">${statusIcon(i)}${name}</button>`
  ).join('')
  Array.from($('levels').children).forEach((button, i) => {
    button.onclick = () => {
      node.level = i
      delete node.demo
      save()
      render()
    }
  })
  $('parents').innerHTML = node.parents.map(id =>
    `<button data-id="${id}">${statusIcon(find(id).level)}${escapeText(find(id).name)}</button>`
  ).join('') || '<small>无先修要求</small>'
  $('note').value = node.note
  $('saved').textContent = node.note ? '浏览器本地记录' : ''
}

function showPlan() {
  const goal = find(data.goal)
  if (!goal) {
    $('plan').textContent = '创建知识点后，选择学习目标即可查看路径。'
    return
  }
  const path = [...traverse(data.nodes, [goal.id]).keys()].map(find)
  const pending = path.filter(n => n.level !== 2)
  const done = path.length - pending.length
  $('plan').innerHTML = `<div class="row"><h2>学习路径</h2><small>已掌握 ${done} / ${path.length}</small></div>
    <button class="destination" data-id="${goal.id}">⚑ ${escapeText(goal.name)}</button>
    <progress value="${done}" max="${path.length}"></progress>
    ${pending.map((n, i) => `<button class="step" data-id="${n.id}">
      ${statusIcon(n.level)}<span>${escapeText(n.name)}</span>${i ? '' : '<b>下一步</b>'}</button>`).join('')
      || '<p>已掌握这条路径上的全部知识点。</p>'}`
}

function render() {
  $('count').textContent = data.nodes.length + ' 个知识点'
  $('demo').hidden = !data.nodes.some(n => n.demo)
  $('names').innerHTML = data.nodes.map(n => `<option>${escapeText(n.name)}</option>`).join('')
  $('legend').innerHTML = levels.map((label, i) => `<span>${statusIcon(i)}${label}</span>`).join('')
  showDetail(find(selected))
  showPlan()
  drawGraph()
}

$('note').oninput = () => {
  find(selected).note = $('note').value
  $('saved').textContent = ''
  save()
  $('saved').textContent = '已保存到本机'
}
$('set-goal').onclick = () => {
  data.goal = selected
  save()
  render()
}
$('demo').onclick = () => {
  for (const n of data.nodes) {
    if (n.demo) n.level = 0
    delete n.demo
  }
  save()
  render()
}
document.querySelector('main').onclick = e => {
  const button = e.target.closest('[data-id]')
  if (button) select(+button.dataset.id)
}
$('search').onchange = () => {
  const query = $('search').value.trim().toLowerCase()
  if (!query) return
  const match = data.nodes.find(n => n.name.toLowerCase() === query)
    ?? data.nodes.find(n => n.name.toLowerCase().includes(query))
  if (match) {
    select(match.id)
    $('search').value = ''
  } else {
    $('search').setCustomValidity('没有找到该知识点')
    $('search').reportValidity()
  }
}
$('search').oninput = () => $('search').setCustomValidity('')
$('minus').onclick = () => { zoom = Math.max(0.4, zoom / 1.2); drawGraph() }
$('plus').onclick = () => { zoom = Math.min(2, zoom * 1.2); drawGraph() }
$('fit').onclick = () => { zoom = 1; drawGraph() }
new ResizeObserver(drawGraph).observe($('viewport'))

function openEditor(node) {
  $('editor-title').textContent = node ? '编辑知识点' : '新建知识点'
  $('name').value = node?.name ?? ''
  $('error').textContent = ''
  $('remove').hidden = !node
  $('choices').innerHTML = data.nodes.filter(n => n !== node).map(n =>
    `<label><input type="checkbox" value="${n.id}" ${node?.parents.includes(n.id) ? 'checked' : ''}>
      ${escapeText(n.name)}</label>`
  ).join('') || '<small>暂无其他知识点</small>'
  $('editor').showModal()
  $('name').focus()
  $('form').onsubmit = e => {
    e.preventDefault()
    const name = $('name').value.trim()
    if (!name || data.nodes.some(n => n !== node && n.name === name)) {
      $('error').textContent = '请输入不重复的知识点名称'
      return
    }
    const parents = Array.from($('choices').querySelectorAll(':checked'), el => +el.value)
    if (node && traverse(data.nodes, parents).has(node.id)) {
      $('error').textContent = '这些先修知识依赖当前节点，会形成循环'
      return
    }
    const item = node ?? { id: Date.now(), level: 0, note: '' }
    Object.assign(item, { name, parents })
    if (!node) data.nodes.push(item)
    data.goal ??= item.id
    $('editor').close()
    save()
    select(item.id)
  }
}
$('add').onclick = () => openEditor()
$('edit').onclick = () => openEditor(find(selected))
$('cancel').onclick = () => $('editor').close()
$('remove').onclick = () => {
  if (!confirm('删除这个知识点、学习记录及相关连线？')) return
  data.nodes = data.nodes.filter(n => n.id !== selected)
  for (const n of data.nodes) n.parents = n.parents.filter(id => id !== selected)
  if (data.goal === selected) data.goal = data.nodes[0]?.id ?? null
  $('editor').close()
  save()
  select(data.goal)
}

$('export').onclick = () => {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  link.download = 'MyMind.json'
  link.click()
  URL.revokeObjectURL(link.href)
}
$('import').onclick = () => $('file').click()
$('file').onchange = async () => {
  const file = $('file').files[0]
  if (!file) return
  $('file').value = ''
  let next
  try {
    next = JSON.parse(await file.text())
    const { nodes, goal } = next
    const valid = nodes.every(n => Number.isSafeInteger(n.id) && typeof n.name === 'string'
      && typeof n.note === 'string' && [0, 1, 2].includes(n.level) && Array.isArray(n.parents))
    const depth = traverse(nodes, nodes.map(n => n.id))
    if (!valid || depth.size !== nodes.length || (nodes.length ? !depth.has(goal) : goal !== null)) throw Error()
    if (!confirm('用导入的图谱替换本机数据？')) return
    localStorage.setItem(storageKey, JSON.stringify(next))
  } catch {
    alert('无法导入，请检查 MyMind 备份和浏览器存储空间。原数据未更改。')
    return
  }
  data = next
  select(data.goal)
}
render()
