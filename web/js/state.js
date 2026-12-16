// 图谱状态管理、包含树/先修 DAG 防环校验、明暗点亮状态计算与旧版迁移。

export function sessionTag(session) {
  return session.provider === 'gemini' ? 'GEM' : session.provider === 'antigravity' ? 'AGY' : 'GPT'
}

export const LEVEL_LABELS = ['未学', '学习中', '已掌握']

// 克制的低饱和可选标注色（默认 null 无色）
export const TAG_COLORS = [
  { id: null, name: '无颜色', value: null },
  { id: 'slate', name: '静蓝', value: '#3b6ea5' },
  { id: 'pine', name: '松绿', value: '#2f856d' },
  { id: 'ochre', name: '暖赭', value: '#b57a2e' },
  { id: 'crimson', name: '绛红', value: '#a84a54' },
  { id: 'plum', name: '暮紫', value: '#71599c' },
  { id: 'stone', name: '岩灰', value: '#5c6670' },
]

export function uid(prefix = 'n') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

export function normalizeGraph(raw) {
  if (!raw || typeof raw !== 'object') {
    return { version: 2, viewport: { x: 0, y: 0, zoom: 0.72 }, goals: [], nodes: [], edges: [] }
  }
  // 兼容初版 GPT 草稿格式：{ goal: number|null, nodes: [{ id: number, name, level, parents, note }] }
  if (!raw.version && Array.isArray(raw.nodes) && !Array.isArray(raw.edges)) {
    return migrateLegacyGraph(raw)
  }
  const nodes = (raw.nodes || []).map(n => ({
    id: String(n.id),
    name: String(n.name || '未命名').trim(),
    parentId: n.parentId == null ? null : String(n.parentId),
    x: Number.isFinite(n.x) ? n.x : 0,
    y: Number.isFinite(n.y) ? n.y : 0,
    radius: Number.isFinite(n.radius) && n.radius > 8 ? n.radius : 42,
    color: typeof n.color === 'string' && n.color ? n.color : null,
    level: [0, 1, 2].includes(n.level) ? n.level : 0,
    note: typeof n.note === 'string' ? n.note : '',
    links: Array.isArray(n.links)
      ? n.links.filter(l => l && l.url).map(l => ({ title: String(l.title || l.url), url: String(l.url) }))
      : [],
    sessions: Array.isArray(n.sessions)
      ? n.sessions.filter(s => s && s.provider).map(s => ({
          id: String(s.id || uid('s')),
          provider: String(s.provider),
          sessionId: s.sessionId ? String(s.sessionId) : '',
          url: s.url ? String(s.url) : '',
          project: s.project ? String(s.project) : '',
          projectId: s.projectId || '',
          projectUrl: s.projectUrl || '',
          projectName: s.projectName ? String(s.projectName) : '',
          title: String(s.title || 'AI 讲解会话'),
          summary: typeof s.summary === 'string' ? s.summary : '',
          updatedAt: s.updatedAt ? String(s.updatedAt) : '',
        }))
      : [],
  }))

  const idSet = new Set(nodes.map(n => n.id))
  for (const n of nodes) {
    if (n.parentId !== null && !idSet.has(n.parentId)) n.parentId = null
  }

  const edges = (raw.edges || [])
    .filter(e => e && idSet.has(String(e.from)) && idSet.has(String(e.to)) && String(e.from) !== String(e.to))
    .map(e => ({
      id: String(e.id || uid('e')),
      from: String(e.from),
      to: String(e.to),
      type: e.type === 'related' ? 'related' : 'prereq',
      label: typeof e.label === 'string' ? e.label : '',
    }))

  const goals = (raw.goals || [])
    .filter(g => g && g.name)
    .map(g => ({
      id: String(g.id || uid('goal')),
      name: String(g.name),
      color: typeof g.color === 'string' && g.color ? g.color : null,
      targetNodeIds: Array.isArray(g.targetNodeIds)
        ? g.targetNodeIds.map(String).filter(id => idSet.has(id))
        : [],
      note: typeof g.note === 'string' ? g.note : '',
    }))

  const vp = raw.viewport || {}
  return {
    version: 2,
    viewport: {
      x: Number.isFinite(vp.x) ? vp.x : 0,
      y: Number.isFinite(vp.y) ? vp.y : 0,
      zoom: Number.isFinite(vp.zoom) ? vp.zoom : 0.72,
    },
    goals,
    nodes,
    edges,
  }
}

export function migrateLegacyGraph(legacy) {
  const rootId = 'n_imported_root'
  const idMap = new Map()
  for (const item of legacy.nodes || []) {
    idMap.set(item.id, `n_legacy_${item.id}`)
  }

  // 计算简单拓扑层用于初始排布
  const byLegacy = new Map((legacy.nodes || []).map(n => [n.id, n]))
  const depthMemo = new Map()
  const visiting = new Set()
  function calcRow(id) {
    if (visiting.has(id)) throw new Error('导入的旧版备份存在先修循环')
    if (depthMemo.has(id)) return depthMemo.get(id)
    visiting.add(id)
    const item = byLegacy.get(id)
    const parents = Array.isArray(item?.parents) ? item.parents : []
    const row = 1 + Math.max(-1, ...parents.filter(p => byLegacy.has(p)).map(calcRow))
    visiting.delete(id)
    depthMemo.set(id, row)
    return row
  }
  for (const item of legacy.nodes || []) calcRow(item.id)

  const rows = []
  for (const item of legacy.nodes || []) {
    const r = depthMemo.get(item.id) || 0
    ;(rows[r] ??= []).push(item)
  }

  const nodes = [
    {
      id: rootId,
      name: '导入的知识图谱',
      parentId: null,
      x: 0,
      y: 0,
      radius: 260,
      color: null,
      level: 0,
      note: '从初版 MyMind 备份自动迁移',
      links: [],
      sessions: [],
    },
  ]

  const totalRows = Math.max(1, rows.length)
  rows.forEach((row, r) => {
    const y = ((totalRows - 1) / 2 - r) * 86
    row.forEach((item, c) => {
      const x = (c - (row.length - 1) / 2) * 110
      nodes.push({
        id: idMap.get(item.id),
        name: String(item.name || '未命名'),
        parentId: rootId,
        x,
        y,
        radius: 34,
        color: null,
        level: [0, 1, 2].includes(item.level) ? item.level : 0,
        note: typeof item.note === 'string' ? item.note : '',
        links: [],
        sessions: [],
      })
    })
  })

  const edges = []
  for (const item of legacy.nodes || []) {
    for (const p of item.parents || []) {
      if (idMap.has(p)) {
        edges.push({ id: uid('e'), from: idMap.get(p), to: idMap.get(item.id), type: 'prereq', label: '' })
      }
    }
  }

  const goals = []
  if (legacy.goal != null && idMap.has(legacy.goal)) {
    const goalNode = byLegacy.get(legacy.goal)
    goals.push({
      id: uid('goal'),
      name: goalNode ? `学习 ${goalNode.name}` : '学习目标',
      color: null,
      targetNodeIds: [idMap.get(legacy.goal)],
      note: '',
    })
  }

  return {
    version: 2,
    viewport: { x: 0, y: 0, zoom: 0.9 },
    goals,
    nodes,
    edges,
  }
}

export function createStore(initialGraph, spaces = [], activeSpaceId = 'stem') {
  const activeSpace = spaces.find(s => s.id === activeSpaceId) || spaces[0] || { id: activeSpaceId, name: '默认', icon: '图', theme: 'stem' }
  const store = {
    spaces,
    activeSpaceId: activeSpace.id,
    themePreset: activeSpace.theme || 'stem',
    graph: normalizeGraph(initialGraph),
    selectedId: null,
    selectedSessionId: null,
    activeGoalId: null,
    theme: localStorage.getItem('mymind_theme') || 'light',
    // 派生索引
    byId: new Map(),
    childrenOf: new Map(),
    depthOf: new Map(),
    maxDepth: 0,
    prereqsOf: new Map(),
    dependentsOf: new Map(),
    relatedOf: new Map(),
    statsOf: new Map(),
    effectiveStateOf: new Map(),
    litOf: new Map(),
    worldPosOf: new Map(),
  }
  rebuildIndex(store)
  return store
}

export function applyGraphToStore(store, rawGraph) {
  store.graph = normalizeGraph(rawGraph)
  store.selectedId = null
  store.selectedSessionId = null
  store.activeGoalId = null
  rebuildIndex(store)
}

export function rebuildIndex(store) {
  const { nodes, edges } = store.graph
  store.byId = new Map(nodes.map(n => [n.id, n]))
  store.childrenOf = new Map(nodes.map(n => [n.id, []]))
  store.childrenOf.set(null, [])

  for (const n of nodes) {
    const pid = n.parentId && store.byId.has(n.parentId) ? n.parentId : null
    n.parentId = pid
    store.childrenOf.get(pid).push(n)
  }

  // 深度计算
  store.depthOf = new Map()
  let maxDepth = 0
  function visitDepth(id, depth) {
    store.depthOf.set(id, depth)
    if (depth > maxDepth) maxDepth = depth
    for (const child of store.childrenOf.get(id) || []) {
      visitDepth(child.id, depth + 1)
    }
  }
  for (const root of store.childrenOf.get(null) || []) {
    visitDepth(root.id, 0)
  }
  store.maxDepth = maxDepth

  // 边索引
  store.prereqsOf = new Map(nodes.map(n => [n.id, []]))
  store.dependentsOf = new Map(nodes.map(n => [n.id, []]))
  store.relatedOf = new Map(nodes.map(n => [n.id, []]))
  for (const e of edges) {
    if (!store.byId.has(e.from) || !store.byId.has(e.to)) continue
    if (e.type === 'prereq') {
      store.prereqsOf.get(e.to).push(e.from)
      store.dependentsOf.get(e.from).push(e.to)
    } else {
      store.relatedOf.get(e.from).push({ nodeId: e.to, edge: e })
      store.relatedOf.get(e.to).push({ nodeId: e.from, edge: e })
    }
  }

  // 节点是否可视为“已掌握”
  const isNodeMastered = id => {
    const children = store.childrenOf.get(id) || []
    if (!children.length) return store.byId.get(id)?.level === 2
    return children.every(c => isNodeMastered(c.id))
  }

  // 派生状态与明暗度（学过点亮，没学过暗一点、透明一点）
  store.statsOf = new Map()
  store.effectiveStateOf = new Map()
  store.litOf = new Map()

  function computeStats(id) {
    if (store.statsOf.has(id)) return store.statsOf.get(id)
    const node = store.byId.get(id)
    const children = store.childrenOf.get(id) || []
    if (!children.length) {
      let state = 'locked'
      let lit = 0.66
      if (node.level === 2) {
        state = 'mastered'
        lit = 1.0
      } else if (node.level === 1) {
        state = 'learning'
        lit = 0.88
      } else {
        const prereqs = store.prereqsOf.get(id) || []
        const allPrereqsDone = prereqs.every(pid => isNodeMastered(pid))
        if (allPrereqsDone) {
          state = 'unlocked'
          lit = 0.78
        } else {
          state = 'locked'
          lit = 0.66
        }
      }
      store.effectiveStateOf.set(id, state)
      store.litOf.set(id, lit)
      const stat = {
        isContainer: false,
        total: 1,
        mastered: state === 'mastered' ? 1 : 0,
        learning: state === 'learning' ? 1 : 0,
        unlocked: state === 'unlocked' ? 1 : 0,
        ratio: state === 'mastered' ? 1 : 0,
        totalSessions: node.sessions.length,
      }
      store.statsOf.set(id, stat)
      return stat
    }

    let total = 0
    let mastered = 0
    let learning = 0
    let unlocked = 0
    let totalSessions = node.sessions.length
    for (const c of children) {
      const cs = computeStats(c.id)
      total += cs.total
      mastered += cs.mastered
      learning += cs.learning
      unlocked += cs.unlocked
      totalSessions += cs.totalSessions
    }
    const ratio = total ? mastered / total : 0
    const weighted = total ? (mastered + 0.55 * learning + 0.18 * unlocked) / total : 0
    const lit = 0.66 + 0.34 * Math.min(1, weighted)
    const state =
      mastered === total && total > 0
        ? 'mastered'
        : learning > 0 || mastered > 0
          ? 'learning'
          : unlocked > 0
            ? 'unlocked'
            : 'locked'
    store.effectiveStateOf.set(id, state)
    store.litOf.set(id, lit)
    const stat = { isContainer: true, total, mastered, learning, unlocked, ratio, totalSessions }
    store.statsOf.set(id, stat)
    return stat
  }

  for (const n of nodes) computeStats(n.id)
}

export function getAncestors(store, nodeId) {
  const list = []
  let cur = store.byId.get(nodeId)
  while (cur) {
    list.push(cur)
    cur = cur.parentId ? store.byId.get(cur.parentId) : null
  }
  return list.reverse()
}

export function getDescendantIds(store, nodeId, includeSelf = true) {
  const out = new Set()
  function walk(id) {
    out.add(id)
    for (const c of store.childrenOf.get(id) || []) walk(c.id)
  }
  if (includeSelf) {
    walk(nodeId)
  } else {
    for (const c of store.childrenOf.get(nodeId) || []) walk(c.id)
  }
  return out
}

export function canSetParent(store, nodeId, newParentId) {
  if (newParentId === null) return true
  if (nodeId === newParentId) return false
  const desc = getDescendantIds(store, nodeId, true)
  return !desc.has(newParentId)
}

export function wouldCreatePrereqCycle(store, fromId, toId) {
  if (fromId === toId) return true
  // 检查 fromId 是否已直接或间接依赖 toId
  const visited = new Set()
  const stack = [fromId]
  while (stack.length) {
    const cur = stack.pop()
    if (cur === toId) return true
    if (visited.has(cur)) continue
    visited.add(cur)
    for (const p of store.prereqsOf.get(cur) || []) stack.push(p)
  }
  return false
}

export function validateGraphClient(graph) {
  const byId = new Map(graph.nodes.map(n => [n.id, n]))
  for (const n of graph.nodes) {
    const seen = new Set([n.id])
    let cur = n.parentId
    while (cur != null) {
      if (!byId.has(cur)) throw new Error(`节点「${n.name}」的父级不存在`)
      if (seen.has(cur)) throw new Error(`层级包含形成循环（涉及「${n.name}」）`)
      seen.add(cur)
      cur = byId.get(cur).parentId
    }
  }
  const prereqs = new Map(graph.nodes.map(n => [n.id, []]))
  for (const e of graph.edges) {
    if (e.type === 'prereq') prereqs.get(e.to)?.push(e.from)
  }
  const visiting = new Set()
  const visited = new Set()
  function dfs(id) {
    if (visiting.has(id)) throw new Error(`先修关系形成循环（涉及「${byId.get(id)?.name}」）`)
    if (visited.has(id)) return
    visiting.add(id)
    for (const p of prereqs.get(id) || []) dfs(p)
    visiting.delete(id)
    visited.add(id)
  }
  for (const n of graph.nodes) dfs(n.id)
}

export function getGoalAnalysis(store, goalId) {
  const goal = store.graph.goals.find(g => g.id === goalId)
  if (!goal) return null

  const coreNodes = new Set()
  // 展开目标节点及其子孙
  for (const tid of goal.targetNodeIds) {
    if (!store.byId.has(tid)) continue
    for (const id of getDescendantIds(store, tid, true)) coreNodes.add(id)
  }

  // 沿 prereq 边反向收集完整前置闭包
  const queue = [...coreNodes]
  while (queue.length) {
    const cur = queue.pop()
    for (const pid of store.prereqsOf.get(cur) || []) {
      if (!coreNodes.has(pid)) {
        coreNodes.add(pid)
        queue.push(pid)
      }
      // 如果先修是容器，展开其子孙
      for (const did of getDescendantIds(store, pid, false)) {
        if (!coreNodes.has(did)) {
          coreNodes.add(did)
          queue.push(did)
        }
      }
    }
  }

  // 同时纳入祖先容器以便画布聚焦高亮
  const focusIds = new Set(coreNodes)
  for (const id of coreNodes) {
    for (const anc of getAncestors(store, id)) focusIds.add(anc.id)
  }

  // 统计叶节点进度与推荐下一步
  const leafIds = [...coreNodes].filter(id => !(store.childrenOf.get(id)?.length))
  const mastered = leafIds.filter(id => store.effectiveStateOf.get(id) === 'mastered').length
  const nextSteps = leafIds
    .filter(id => {
      const s = store.effectiveStateOf.get(id)
      return s === 'learning' || s === 'unlocked'
    })
    .sort((a, b) => {
      const sa = store.effectiveStateOf.get(a) === 'learning' ? 0 : 1
      const sb = store.effectiveStateOf.get(b) === 'learning' ? 0 : 1
      return sa - sb
    })
    .map(id => store.byId.get(id))

  return {
    goal,
    focusIds,
    total: leafIds.length,
    mastered,
    nextSteps,
  }
}

export function removeNodeAndSubtree(store, nodeId) {
  const toDelete = getDescendantIds(store, nodeId, true)
  store.graph.nodes = store.graph.nodes.filter(n => !toDelete.has(n.id))
  store.graph.edges = store.graph.edges.filter(e => !toDelete.has(e.from) && !toDelete.has(e.to))
  for (const g of store.graph.goals) {
    g.targetNodeIds = g.targetNodeIds.filter(id => !toDelete.has(id))
  }
  if (store.selectedId && toDelete.has(store.selectedId)) {
    store.selectedId = null
    store.selectedSessionId = null
  }
  rebuildIndex(store)
}
