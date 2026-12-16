// 混合排布引擎：局部相对坐标换算、容器自适应包裹、新建自动寻空位、单容器局部拓扑整理。

import { clamp, MIN_ZOOM, MAX_ZOOM } from './camera.js'

function computeTightRadius(container, children) {
  const minRadius = container.parentId === null ? 130 : 46
  let needed = minRadius
  for (const c of children) {
    const dist = Math.hypot(c.x, c.y) + c.radius + Math.max(12, c.radius * 0.30)
    if (dist > needed) needed = dist
  }
  return needed
}

function updateWorldPositions(store) {
  const worldPos = new Map()
  function walk(node, px, py) {
    const wx = px + node.x
    const wy = py + node.y
    worldPos.set(node.id, { x: wx, y: wy })
    for (const c of store.childrenOf.get(node.id) || []) {
      walk(c, wx, wy)
    }
  }
  for (const root of store.childrenOf.get(null) || []) {
    walk(root, 0, 0)
  }
  store.worldPosOf = worldPos
}

export function recenterAll(store) {
  const nodesByDepthDesc = [...store.graph.nodes].sort(
    (a, b) => (store.depthOf.get(b.id) || 0) - (store.depthOf.get(a.id) || 0)
  )
  for (const container of nodesByDepthDesc) {
    const children = store.childrenOf.get(container.id) || []
    if (!children.length) continue
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const c of children) {
      minX = Math.min(minX, c.x - c.radius)
      maxX = Math.max(maxX, c.x + c.radius)
      minY = Math.min(minY, c.y - c.radius)
      maxY = Math.max(maxY, c.y + c.radius)
    }
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    if (Math.abs(cx) > 1e-6 || Math.abs(cy) > 1e-6) {
      container.x += cx
      container.y += cy
      for (const c of children) {
        c.x -= cx
        c.y -= cy
      }
    }
    container.radius = computeTightRadius(container, children)
  }
  updateWorldPositions(store)
}

// 计算所有节点的世界坐标，并让每个父容器半径双向自适应包裹子节点（可扩大也可自动缩回）
export function syncLayout(store, round = false) {
  const nodesByDepthDesc = [...store.graph.nodes].sort(
    (a, b) => (store.depthOf.get(b.id) || 0) - (store.depthOf.get(a.id) || 0)
  )
  for (const node of nodesByDepthDesc) {
    const children = store.childrenOf.get(node.id) || []
    if (!children.length) continue
    const r = computeTightRadius(node, children)
    node.radius = round ? Math.round(r * 10) / 10 : r
  }
  updateWorldPositions(store)
}

// 逐层自底向上连续贴合圆心并同步收紧半径：保持所有子节点世界坐标绝对不动，拖拽全程丝滑无跳变
export function recenterAncestors(store, startParentId, round = false) {
  let curId = startParentId
  while (curId) {
    const container = store.byId.get(curId)
    if (!container) break
    const children = store.childrenOf.get(curId) || []
    if (!children.length) {
      container.radius = container.parentId === null ? 120 : 28
      curId = container.parentId
      continue
    }
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const c of children) {
      minX = Math.min(minX, c.x - c.radius)
      maxX = Math.max(maxX, c.x + c.radius)
      minY = Math.min(minY, c.y - c.radius)
      maxY = Math.max(maxY, c.y + c.radius)
    }
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    if (Math.abs(cx) > 1e-6 || Math.abs(cy) > 1e-6) {
      container.x += cx
      container.y += cy
      for (const c of children) {
        c.x -= cx
        c.y -= cy
      }
    }
    const r = computeTightRadius(container, children)
    container.radius = round ? Math.round(r * 10) / 10 : r
    if (round) {
      container.x = Math.round(container.x * 10) / 10
      container.y = Math.round(container.y * 10) / 10
      for (const c of children) {
        c.x = Math.round(c.x * 10) / 10
        c.y = Math.round(c.y * 10) / 10
      }
    }
    curId = container.parentId
  }
  updateWorldPositions(store)
}

export function getGraphBounds(store, nodeIds = null) {
  const list = nodeIds
    ? [...nodeIds].map(id => store.byId.get(id)).filter(Boolean)
    : store.childrenOf.get(null) || []
  if (!list.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of list) {
    const p = store.worldPosOf.get(n.id)
    if (!p) continue
    minX = Math.min(minX, p.x - n.radius)
    minY = Math.min(minY, p.y - n.radius)
    maxX = Math.max(maxX, p.x + n.radius)
    maxY = Math.max(maxY, p.y + n.radius)
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null
}

// 为新节点寻找不重叠的初始局部坐标与自然半径
export function findSlotForNewNode(store, parentId, prereqIds = []) {
  const parent = parentId ? store.byId.get(parentId) : null
  const siblings = store.childrenOf.get(parentId ?? null) || []
  const radius = parent
    ? Math.round(clamp(parent.radius * 0.29, 18, 86))
    : 210

  let anchorX = 0
  let anchorY = 0
  const siblingSet = new Set(siblings.map(s => s.id))
  const localPrereqs = prereqIds.filter(id => siblingSet.has(id)).map(id => store.byId.get(id))
  if (localPrereqs.length) {
    anchorX = localPrereqs.reduce((s, n) => s + n.x, 0) / localPrereqs.length
    // 进阶节点落在先修上方
    anchorY = Math.min(...localPrereqs.map(n => n.y)) - radius * 2.4
  }

  const gap = Math.max(12, radius * 0.35)
  const overlaps = (x, y) =>
    siblings.some(s => Math.hypot(s.x - x, s.y - y) < s.radius + radius + gap)

  if (!overlaps(anchorX, anchorY)) {
    return { x: Math.round(anchorX), y: Math.round(anchorY), radius }
  }

  // 黄金角螺旋探测最近空位
  const golden = 2.3999632297
  const step = Math.max(18, radius * 0.55)
  for (let i = 1; i < 160; i++) {
    const dist = step * Math.sqrt(i)
    const angle = i * golden
    const cx = anchorX + Math.cos(angle) * dist
    const cy = anchorY + Math.sin(angle) * dist
    if (!overlaps(cx, cy)) {
      return { x: Math.round(cx), y: Math.round(cy), radius }
    }
  }
  return { x: Math.round(anchorX + radius * 2.5), y: Math.round(anchorY), radius }
}

// 仅整理指定容器的直接子节点（基础在下，进阶在上），不破坏其他板块的手动布局
export function arrangeContainer(store, containerId) {
  const siblings = store.childrenOf.get(containerId ?? null) || []
  if (siblings.length <= 1) return

  const sibIds = new Set(siblings.map(s => s.id))
  const localPrereqs = new Map(siblings.map(s => [s.id, []]))
  for (const e of store.graph.edges) {
    if (e.type === 'prereq' && sibIds.has(e.from) && sibIds.has(e.to)) {
      localPrereqs.get(e.to).push(e.from)
    }
  }

  const rowMemo = new Map()
  const visiting = new Set()
  function calcRow(id) {
    if (visiting.has(id)) return 0
    if (rowMemo.has(id)) return rowMemo.get(id)
    visiting.add(id)
    const row = 1 + Math.max(-1, ...(localPrereqs.get(id) || []).map(calcRow))
    visiting.delete(id)
    rowMemo.set(id, row)
    return row
  }
  for (const s of siblings) calcRow(s.id)

  const rows = []
  for (const s of siblings) {
    const r = rowMemo.get(s.id) || 0
    ;(rows[r] ??= []).push(s)
  }

  const maxR = Math.max(...siblings.map(s => s.radius))
  const colGap = maxR * 2.45
  const rowGap = maxR * 2.15
  const totalRows = rows.length

  rows.forEach((row, r) => {
    // 保持原本从左到右的相对顺序，减少空间记忆冲击
    row.sort((a, b) => a.x - b.x)
    const y = ((totalRows - 1) / 2 - r) * rowGap
    row.forEach((node, c) => {
      node.x = Math.round((c - (row.length - 1) / 2) * colGap)
      node.y = Math.round(y)
    })
  })

  // 更新父容器及祖先尺寸（双向自适应收紧）
  syncLayout(store)
}

// 为右下角动态层级尺计算每一层（L0, L1, L2...）对应的平滑缩放倍率
export function getLevelZoomTargets(store, viewW, viewH) {
  const levels = []
  const byDepth = new Map()
  for (const n of store.graph.nodes) {
    const d = store.depthOf.get(n.id) || 0
    ;(byDepth.get(d) || byDepth.set(d, []).get(d)).push(n)
  }

  // L0：全图适配缩放（保持在顶层容器折叠/轻展开前最清爽的宏观全景）
  const bounds = getGraphBounds(store)
  let z0 = 0.48
  if (bounds) {
    const bw = Math.max(200, bounds.maxX - bounds.minX)
    const bh = Math.max(200, bounds.maxY - bounds.minY)
    z0 = clamp(Math.min((viewW - 220) / bw, (viewH - 220) / bh), MIN_ZOOM, 0.62)
  }

  const labels = ['全景', '领域', '主题', '细节', '深层']
  for (let d = 0; d <= store.maxDepth; d++) {
    let zoom = z0
    if (d > 0) {
      // 为了清晰展开第 d 层节点，让其父容器（d - 1 层）在屏幕上的半径超过 T_CHILD_IN_END (206px)
      const parents = (byDepth.get(d - 1) || []).filter(n => (store.childrenOf.get(n.id) || []).length > 0)
      if (parents.length) {
        const radii = parents.map(p => p.radius).sort((a, b) => a - b)
        const medianR = radii[Math.floor(radii.length / 2)]
        const desiredScreenR = d === store.maxDepth ? 255 : 230
        zoom = clamp(desiredScreenR / Math.max(20, medianR), MIN_ZOOM, MAX_ZOOM)
      } else {
        zoom = clamp(levels[d - 1].zoom * 2.1, MIN_ZOOM, MAX_ZOOM)
      }
      // 保持层级尺单调递增
      if (zoom <= levels[d - 1].zoom * 1.28) {
        zoom = clamp(levels[d - 1].zoom * 1.9, MIN_ZOOM, MAX_ZOOM)
      }
    }
    levels.push({
      depth: d,
      label: `L${d}`,
      name: labels[d] || `第${d + 1}层`,
      zoom,
    })
  }
  return levels
}

export function getActiveLevelIndex(levels, zoom) {
  if (!levels.length) return 0
  let best = 0
  let bestDist = Infinity
  const lz = Math.log(Math.max(0.01, zoom))
  for (let i = 0; i < levels.length; i++) {
    const d = Math.abs(Math.log(levels[i].zoom) - lz)
    if (d < bestDist) {
      bestDist = d
      best = i
    }
  }
  return best
}

// 计算当前视口中心落入的聚焦容器路径（用于左上极简面包屑）
export function getBreadcrumbPath(store, cam) {
  const path = []
  let candidates = store.childrenOf.get(null) || []
  while (candidates.length) {
    let best = null
    for (const n of candidates) {
      const children = store.childrenOf.get(n.id) || []
      if (!children.length) continue
      const sr = n.radius * cam.zoom
      if (sr < 162) continue
      const p = store.worldPosOf.get(n.id)
      if (!p) continue
      const dist = Math.hypot(cam.x - p.x, cam.y - p.y)
      if (dist <= n.radius * 1.15) {
        best = n
        break
      }
    }
    if (!best) break
    path.push(best)
    candidates = store.childrenOf.get(best.id) || []
  }
  return path
}
