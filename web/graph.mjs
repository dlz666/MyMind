export const uid = () => crypto.randomUUID()
export const levels = ['未标记', '在学', '已掌握']
export const emptyGraph = () => ({ version: 3, nodes: [], edges: [], goals: [] })
export const isUrl = text => /^https?:\/\/[^\s]+$/i.test(text)

export function makeNode(name, parentId = null) {
  const links = isUrl(name) ? [{ id: uid(), title: name, url: name }] : []
  return { id: uid(), name, parentId, kind: 'point', note: '', level: 0, links, sessions: [] }
}

// 返回起点和所有可达节点。归属、先修、主线复用同一遍历。
export function walk(ids, next) {
  const seen = new Set(ids)
  for (const id of seen) for (const other of next(id)) seen.add(other)
  return seen
}

export function indexGraph(graph) {
  const nodes = new Map(graph.nodes.map(n => [n.id, n]))
  const children = new Map()
  const parents = new Map()
  function add(map, key, value) {
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(value)
  }
  for (const n of graph.nodes) add(children, n.parentId, n.id)
  for (const e of graph.edges) if (e.type === 'prereq') add(parents, e.to, e.from)

  const below = id => children.get(id) ?? []
  const before = id => parents.get(id) ?? []
  const node = id => nodes.get(id)
  const ancestors = id => {
    const chain = []
    for (let n = node(id); n; n = node(n.parentId)) chain.unshift(n)
    return chain
  }
  return { node, below, before, ancestors }
}

function check(ok, message = '图谱格式有误') {
  if (!ok) throw Error(message)
}

function checkIds(items) {
  const ids = new Set()
  for (const item of items) {
    check(typeof item.id === 'string' && /^[\w-]+$/.test(item.id) && !ids.has(item.id), 'ID 缺失或重复')
    ids.add(item.id)
  }
  return ids
}

export function validate(g) {
  check(g.version === 3 && [g.nodes, g.edges, g.goals].every(Array.isArray))
  const ids = checkIds(g.nodes)
  checkIds(g.goals)
  const named = item => typeof item.name === 'string' && item.name.trim()
  for (const n of g.nodes) {
    check(named(n) && ['point', 'topic'].includes(n.kind) && [0, 1, 2].includes(n.level))
    if (n.pos) check(Number.isFinite(n.pos.x) && Number.isFinite(n.pos.y), '节点坐标无效')
    check(n.parentId === null || ids.has(n.parentId), '找不到上级分类')
    check(typeof n.note === 'string' && Array.isArray(n.links) && Array.isArray(n.sessions))
    checkIds([...n.links, ...n.sessions])
    for (const s of [...n.links, ...n.sessions]) {
      check([s.title, s.summary, s.sessionId, s.url].every(x => x == null || typeof x === 'string'))
      check(!s.url || isUrl(s.url), '仅支持 http 或 https 资料地址')
    }
  }
  for (const e of g.edges) {
    check(ids.has(e.from) && ids.has(e.to) && e.from !== e.to, '连线端点无效')
    check(['related', 'prereq'].includes(e.type))
  }
  for (const goal of g.goals) {
    check(named(goal) && Array.isArray(goal.targetNodeIds) && goal.targetNodeIds.every(id => ids.has(id)), '主线目标无效')
  }
  for (const owner of [g, ...g.goals]) {
    const b = owner.bookmark
    if (b) {
      check(ids.has(b.id) && typeof b.hint === 'string', '续读书签无效')
      if (b.camera) check([b.camera.x,b.camera.y,b.camera.z].every(Number.isFinite) && b.camera.z > 0)
    }
  }
  const { before, below } = indexGraph(g)
  for (const next of [below, before]) {
    const active = new Set(), done = new Set()
    function visit(id) {
      if (done.has(id)) return
      check(!active.has(id), next === below ? '分类不能循环包含' : '先修关系不能形成循环')
      active.add(id)
      next(id).forEach(visit)
      active.delete(id)
      done.add(id)
    }
    ids.forEach(visit)
  }
}

export function migrate(raw) {
  if (raw.version === 3) {
    validate(raw)
    return raw
  }
  const g = emptyGraph()
  if (raw.version === 2) {
    const containers = new Set(raw.nodes.map(n => n.parentId))
    g.nodes = raw.nodes.map(n => ({
      ...makeNode(n.name), ...n, kind: containers.has(n.id) ? 'topic' : 'point',
      links: (n.links ?? []).map(l => ({ id: uid(), ...l }))
    }))
    g.edges = raw.edges
    g.goals = raw.goals ?? []
    validate(g)
    const { below, node } = indexGraph(g)
    for (const goal of g.goals) {
      goal.targetNodeIds = [...walk(goal.targetNodeIds, below)].filter(id => node(id).kind === 'point')
    }
  } else {
    check(raw.version == null && Array.isArray(raw.nodes) && 'goal' in raw, '不支持此图谱版本')
    for (const n of raw.nodes) {
      check(Number.isSafeInteger(n.id) && Array.isArray(n.parents))
      g.nodes.push({ ...makeNode(n.name), id: String(n.id), level: n.demo ? 0 : n.level, note: n.note })
      for (const id of n.parents) g.edges.push({ from: String(id), to: String(n.id), type: 'prereq' })
    }
    if (raw.goal != null) g.goals.push({ id: uid(), name: '原学习目标', targetNodeIds: [String(raw.goal)] })
  }
  validate(g)
  return g
}

// 先按距离查看直接基础。已掌握项默认不再向上展开。
export function suggestions(index, targets) {
  const { before, node } = index
  const candidates = new Map()
  for (const target of targets) {
    const queue = new Map([[target, 0]])
    for (const [id, distance] of queue) {
      const n = node(id)
      const question = /^\? /m.test(n.note)
      if (n.kind === 'point' && (n.level !== 2 || question)) {
        const priority = question ? 2 : n.level
        if (distance || priority) {
          const c = candidates.get(id) ?? { n, priority, distance, targets: [] }
          c.distance = Math.min(c.distance, distance)
          c.targets.push(node(target).name)
          candidates.set(id, c)
        }
      }
      if (distance && n.level === 2) continue
      for (const p of before(id)) if (!queue.has(p)) queue.set(p, distance + 1)
    }
  }
  return [...candidates.values()].sort((a, b) =>
    b.priority - a.priority || a.distance - b.distance || b.targets.length - a.targets.length)
}

export function example() {
  const g = emptyGraph()
  const names = ['矩阵乘法', 'Softmax', 'GPU 并行基础', '自注意力', 'Online Softmax', '多头注意力', 'KV Cache', 'FlashAttention']
  g.nodes = names.map((name, i) => ({ ...makeNode(name), id: String(i), level: [2, 2, 0, 1, 1, 0, 0, 0][i] }))
  g.nodes[7].note = '? 分块以后，Softmax 的分母怎么更新？'
  g.nodes[4].sessions.push({ id: uid(), title: '旧分块的和为什么要重新缩放', summary: '新分块改变全局最大值时，需要把旧的指数和换算到新的基准下，再加上这一块的贡献。' })
  for (const [a, b] of [[0,3], [1,3], [1,4], [3,5], [5,6], [5,7], [2,7], [4,7]]) {
    g.edges.push({ from: String(a), to: String(b), type: 'prereq' })
  }
  g.goals.push({ id: uid(), name: '理解推理优化', targetNodeIds: ['6','7'] })
  return g
}
