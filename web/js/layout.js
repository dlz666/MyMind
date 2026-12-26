// 混合排布引擎：局部相对坐标换算、容器自适应包裹、新建自动寻空位、单容器局部整理与多预设全局自动排版。

import { clamp, MIN_ZOOM, MAX_ZOOM } from './camera.js'
import { DEFAULT_LAYOUT_SETTINGS, isNodeVisible, normalizeLayoutSettings } from './state.js'

export const LAYOUT_PRESET_META = [
  { id: 'hierarchy-up', name: '层级阶梯', desc: '先修在下、进阶在上，经典知识树分层' },
  { id: 'flow-lr', name: '流程推进', desc: '先修在左、进阶向右，适合路线图与脉络' },
  { id: 'radial', name: '星系环绕', desc: '核心居中、逐层同心环绕，契合圆形领地' },
  { id: 'compact-grid', name: '紧凑矩阵', desc: '均衡网格收拢排列，适合平行并列概念' },
]

export const ROOT_ARRANGEMENT_META = [
  { id: 'row', name: '水平横排' },
  { id: 'grid', name: '均衡网格' },
  { id: 'radial', name: '环形围绕' },
]

export function getLayoutPresetName(id) {
  return LAYOUT_PRESET_META.find(p => p.id === id)?.name || '层级阶梯'
}

function getLayoutSettings(store, override = null) {
  return normalizeLayoutSettings(override || store.layoutSettings || DEFAULT_LAYOUT_SETTINGS)
}

function getActiveChildren(store, containerId) {
  const all = store.childrenOf.get(containerId) || []
  const visible = all.filter(c => isNodeVisible(store, c.id))
  return visible.length ? visible : all
}

function computeTightRadius(container, children, padding = 1.0) {
  const minRadius = container.parentId === null ? 130 : 46
  const pad = clamp(Number(padding) || 1.0, 0.8, 1.5)
  let needed = minRadius
  for (const c of children) {
    const dist = Math.hypot(c.x, c.y) + c.radius + Math.max(12, c.radius * 0.30) * pad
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

export function recenterAll(store, round = false) {
  const pad = getLayoutSettings(store).padding
  const nodesByDepthDesc = [...store.graph.nodes].sort(
    (a, b) => (store.depthOf.get(b.id) || 0) - (store.depthOf.get(a.id) || 0)
  )
  for (const container of nodesByDepthDesc) {
    const allChildren = store.childrenOf.get(container.id) || []
    if (!allChildren.length) continue
    const active = getActiveChildren(store, container.id)
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const c of active) {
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
      // 同步平移所有子节点（含隐藏节点），防止隐藏节点在取消隐藏时发生坐标漂移
      for (const c of allChildren) {
        c.x -= cx
        c.y -= cy
      }
    }
    const r = computeTightRadius(container, active, pad)
    container.radius = round ? Math.round(r * 10) / 10 : r
    if (round) {
      container.x = Math.round(container.x * 10) / 10
      container.y = Math.round(container.y * 10) / 10
      for (const c of allChildren) {
        c.x = Math.round(c.x * 10) / 10
        c.y = Math.round(c.y * 10) / 10
      }
    }
  }
  updateWorldPositions(store)
}

// 计算所有节点的世界坐标，并让每个父容器半径双向自适应包裹可见子节点（可扩大也可自动缩回）
export function syncLayout(store, round = false) {
  const pad = getLayoutSettings(store).padding
  const nodesByDepthDesc = [...store.graph.nodes].sort(
    (a, b) => (store.depthOf.get(b.id) || 0) - (store.depthOf.get(a.id) || 0)
  )
  for (const node of nodesByDepthDesc) {
    const allChildren = store.childrenOf.get(node.id) || []
    if (!allChildren.length) continue
    const active = getActiveChildren(store, node.id)
    const r = computeTightRadius(node, active, pad)
    node.radius = round ? Math.round(r * 10) / 10 : r
  }
  updateWorldPositions(store)
}

// 逐层自底向上连续贴合圆心并同步收紧半径：保持所有子节点世界坐标绝对不动，拖拽全程丝滑无跳变
export function recenterAncestors(store, startParentId, round = false) {
  const pad = getLayoutSettings(store).padding
  let curId = startParentId
  while (curId) {
    const container = store.byId.get(curId)
    if (!container) break
    const allChildren = store.childrenOf.get(curId) || []
    if (!allChildren.length) {
      container.radius = container.parentId === null ? 120 : 28
      curId = container.parentId
      continue
    }
    const active = getActiveChildren(store, curId)
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const c of active) {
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
      for (const c of allChildren) {
        c.x -= cx
        c.y -= cy
      }
    }
    const r = computeTightRadius(container, active, pad)
    container.radius = round ? Math.round(r * 10) / 10 : r
    if (round) {
      container.x = Math.round(container.x * 10) / 10
      container.y = Math.round(container.y * 10) / 10
      for (const c of allChildren) {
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
    ? [...nodeIds].map(id => store.byId.get(id)).filter(n => n && isNodeVisible(store, n.id))
    : (store.childrenOf.get(null) || []).filter(n => isNodeVisible(store, n.id))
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
  const siblings = (store.childrenOf.get(parentId ?? null) || []).filter(s => isNodeVisible(store, s.id))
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

// ─────────────────────────── 多预设无重叠排版核心 ───────────────────────────

function pairGap(rA, rB, spacing, isRoot = false) {
  const base = Math.max(isRoot ? 56 : 18, Math.min(rA, rB) * (isRoot ? 0.34 : 0.48) + (isRoot ? 26 : 10))
  return base * spacing
}

function buildSiblingLayers(store, siblings, preserveOrder) {
  // 把每个兄弟容器的子孙归属映射到该兄弟本身，使跨子树的先修关系也能正确分层
  const ownerOf = new Map()
  function assignOwner(nodeId, rootSibId) {
    ownerOf.set(nodeId, rootSibId)
    for (const c of store.childrenOf.get(nodeId) || []) assignOwner(c.id, rootSibId)
  }
  for (const s of siblings) assignOwner(s.id, s.id)

  const localPrereqs = new Map(siblings.map(s => [s.id, new Set()]))
  for (const e of store.graph.edges) {
    if (e.type !== 'prereq') continue
    const u = ownerOf.get(e.from)
    const v = ownerOf.get(e.to)
    if (u && v && u !== v) {
      localPrereqs.get(v).add(u)
    }
  }

  // 破除跨容器聚合可能引入的双向互引（只保留无环有向分层）
  const dagPrereqs = new Map(siblings.map(s => [s.id, []]))
  function reaches(src, target) {
    const seen = new Set()
    const stack = [src]
    while (stack.length) {
      const cur = stack.pop()
      if (cur === target) return true
      if (seen.has(cur)) continue
      seen.add(cur)
      for (const p of dagPrereqs.get(cur) || []) stack.push(p)
    }
    return false
  }
  for (const s of siblings) {
    for (const p of localPrereqs.get(s.id)) {
      if (!reaches(p, s.id)) dagPrereqs.get(s.id).push(p)
    }
  }

  const layerMemo = new Map()
  function calcLayer(id) {
    if (layerMemo.has(id)) return layerMemo.get(id)
    const layer = 1 + Math.max(-1, ...(dagPrereqs.get(id) || []).map(calcLayer))
    layerMemo.set(id, layer)
    return layer
  }
  for (const s of siblings) calcLayer(s.id)

  const layers = []
  for (const s of siblings) {
    const idx = layerMemo.get(s.id) || 0
    ;(layers[idx] ??= []).push(s)
  }
  const sortFn = preserveOrder
    ? (a, b) => a.x - b.x || a.y - b.y || a.name.localeCompare(b.name, 'zh-CN')
    : (a, b) => a.name.localeCompare(b.name, 'zh-CN')
  for (const row of layers) row.sort(sortFn)
  return layers
}

function centerPositions(nodes) {
  if (!nodes.length) return
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const n of nodes) {
    minX = Math.min(minX, n.x - n.radius)
    maxX = Math.max(maxX, n.x + n.radius)
    minY = Math.min(minY, n.y - n.radius)
    maxY = Math.max(maxY, n.y + n.radius)
  }
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  for (const n of nodes) {
    n.x = Math.round((n.x - cx) * 10) / 10
    n.y = Math.round((n.y - cy) * 10) / 10
  }
}

function resolvePairwiseOverlaps(nodes, spacing, isRoot = false) {
  for (let iter = 0; iter < 14; iter++) {
    let moved = false
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i]
        const b = nodes[j]
        let dx = b.x - a.x
        let dy = b.y - a.y
        let dist = Math.hypot(dx, dy)
        const minDist = a.radius + b.radius + pairGap(a.radius, b.radius, spacing, isRoot) * 0.72
        if (dist < minDist) {
          if (dist < 1e-4) {
            dx = 1
            dy = 0
            dist = 1
          }
          const push = (minDist - dist) * 0.52
          const ux = dx / dist
          const uy = dy / dist
          a.x -= ux * push
          a.y -= uy * push
          b.x += ux * push
          b.y += uy * push
          moved = true
        }
      }
    }
    if (!moved) break
  }
  centerPositions(nodes)
}

function layoutRows(rows, spacing, isRoot = false, bottomToTop = true) {
  if (!rows.length) return
  const placed = []
  let curY = 0
  let prevRowMaxR = 0

  rows.forEach((row, idx) => {
    const rowMaxR = Math.max(...row.map(n => n.radius))
    if (idx > 0) {
      const gap = pairGap(prevRowMaxR, rowMaxR, spacing, isRoot) * 1.05
      const step = prevRowMaxR + rowMaxR + gap
      curY += bottomToTop ? -step : step
    }

    // 行内按真实半径依次展开，避免大小圆混排产生空洞或重叠
    let curX = 0
    const xs = row.map((node, c) => {
      if (c > 0) {
        const prev = row[c - 1]
        curX += prev.radius + node.radius + pairGap(prev.radius, node.radius, spacing, isRoot)
      }
      return curX
    })
    const leftEdge = xs[0] - row[0].radius
    const rightEdge = xs[xs.length - 1] + row[row.length - 1].radius
    const midX = (leftEdge + rightEdge) / 2

    row.forEach((node, c) => {
      node.x = xs[c] - midX
      node.y = curY
      placed.push(node)
    })
    prevRowMaxR = rowMaxR
  })

  resolvePairwiseOverlaps(placed, spacing, isRoot)
}

function layoutFlowLR(layers, spacing, isRoot = false) {
  if (!layers.length) return
  const placed = []
  let curX = 0
  let prevColMaxR = 0

  layers.forEach((col, idx) => {
    const colMaxR = Math.max(...col.map(n => n.radius))
    if (idx > 0) {
      const gap = pairGap(prevColMaxR, colMaxR, spacing, isRoot) * 1.08
      curX += prevColMaxR + colMaxR + gap
    }

    let curY = 0
    const ys = col.map((node, r) => {
      if (r > 0) {
        const prev = col[r - 1]
        curY += prev.radius + node.radius + pairGap(prev.radius, node.radius, spacing, isRoot)
      }
      return curY
    })
    const topEdge = ys[0] - col[0].radius
    const bottomEdge = ys[ys.length - 1] + col[col.length - 1].radius
    const midY = (topEdge + bottomEdge) / 2

    col.forEach((node, r) => {
      node.x = curX
      node.y = ys[r] - midY
      placed.push(node)
    })
    prevColMaxR = colMaxR
  })

  resolvePairwiseOverlaps(placed, spacing, isRoot)
}

function layoutCompactGrid(siblings, layers, spacing, isRoot = false) {
  const ordered = layers.flat()
  const cols = Math.max(1, Math.ceil(Math.sqrt(ordered.length * 1.25)))
  const rows = []
  for (let i = 0; i < ordered.length; i += cols) {
    rows.push(ordered.slice(i, i + cols))
  }
  layoutRows(rows, spacing * 0.92, isRoot, false)
}

function placeRing(nodes, minRadius, spacing, isRoot = false, startAngle = -Math.PI / 2) {
  const k = nodes.length
  if (k === 1) {
    nodes[0].x = minRadius * Math.cos(startAngle)
    nodes[0].y = minRadius * Math.sin(startAngle)
    return minRadius + nodes[0].radius
  }

  const arcs = nodes.map((n, i) => {
    const next = nodes[(i + 1) % k]
    return n.radius + next.radius + pairGap(n.radius, next.radius, spacing, isRoot)
  })
  const perimeter = arcs.reduce((s, a) => s + a, 0)
  let R = Math.max(minRadius, perimeter / (Math.PI * 2))

  // 迭代校准半径，确保每一对相邻圆的弦长都严格满足间距
  for (let step = 0; step < 6; step++) {
    const needAngle = arcs.reduce((sum, chord) => {
      const ratio = clamp(chord / (2 * R), 0, 0.999)
      return sum + 2 * Math.asin(ratio)
    }, 0)
    if (needAngle <= Math.PI * 2 + 1e-4) break
    R *= (needAngle / (Math.PI * 2)) * 1.03
  }

  const weights = nodes.map((n, i) => (arcs[i] + arcs[(i - 1 + k) % k]) / 2)
  const totalW = weights.reduce((s, w) => s + w, 0) || 1
  let angle = startAngle
  nodes.forEach((n, i) => {
    n.x = Math.cos(angle) * R
    n.y = Math.sin(angle) * R
    angle += (weights[i] / totalW) * Math.PI * 2
  })
  return R + Math.max(...nodes.map(n => n.radius))
}

function layoutRadial(siblings, layers, spacing, isRoot = false) {
  const ordered = layers.flat()
  if (ordered.length === 1) {
    ordered[0].x = 0
    ordered[0].y = 0
    return
  }
  if (ordered.length === 2) {
    const [a, b] = ordered
    const dist = a.radius + b.radius + pairGap(a.radius, b.radius, spacing, isRoot)
    a.x = -dist / 2
    a.y = 0
    b.x = dist / 2
    b.y = 0
    centerPositions(ordered)
    return
  }

  const rings = []
  let idx = 0
  if (ordered.length >= 5) {
    // 中心放置核心基础节点，其余逐环展开
    ordered[0].x = 0
    ordered[0].y = 0
    idx = 1
  }
  let outerR = idx === 1 ? ordered[0].radius : 0
  let ringCap = 6
  while (idx < ordered.length) {
    const chunk = ordered.slice(idx, idx + ringCap)
    rings.push(chunk)
    idx += chunk.length
    ringCap = Math.min(12, ringCap + 4)
  }

  rings.forEach((chunk, rIdx) => {
    const maxR = Math.max(...chunk.map(n => n.radius))
    const gap = outerR > 0 ? pairGap(outerR, maxR, spacing, isRoot) * 0.85 : 0
    const minR = outerR > 0 ? outerR + maxR + gap : 0
    outerR = placeRing(chunk, minR, spacing, isRoot, -Math.PI / 2 + (rIdx % 2) * 0.35)
  })

  resolvePairwiseOverlaps(ordered, spacing, isRoot)
}

function layoutSiblings(store, siblings, mode, spacing, preserveOrder, isRoot = false) {
  if (siblings.length <= 1) {
    if (siblings.length === 1) {
      siblings[0].x = 0
      siblings[0].y = 0
    }
    return
  }
  const layers = buildSiblingLayers(store, siblings, preserveOrder)
  if (mode === 'row') {
    const ordered = layers.flat()
    const maxPerRow = ordered.length <= 4 ? ordered.length : Math.ceil(ordered.length / 2)
    const rows = []
    for (let i = 0; i < ordered.length; i += maxPerRow) rows.push(ordered.slice(i, i + maxPerRow))
    layoutRows(rows, spacing * 1.08, isRoot, false)
  } else if (mode === 'flow-lr') {
    layoutFlowLR(layers, spacing, isRoot)
  } else if (mode === 'radial') {
    layoutRadial(siblings, layers, spacing, isRoot)
  } else if (mode === 'compact-grid' || mode === 'grid') {
    layoutCompactGrid(siblings, layers, spacing, isRoot)
  } else {
    layoutRows(layers, spacing, isRoot, true)
  }
}

// 仅整理指定容器的直接可见子节点，采用当前生效的排版预设
export function arrangeContainer(store, containerId, customSettings = null) {
  const settings = getLayoutSettings(store, customSettings)
  const isRoot = containerId == null
  const siblings = (store.childrenOf.get(containerId ?? null) || []).filter(s => isNodeVisible(store, s.id))
  if (siblings.length <= 1) return
  const mode = isRoot ? settings.rootArrangement : settings.preset
  layoutSiblings(store, siblings, mode, settings.spacing, settings.preserveOrder, isRoot)
  syncLayout(store, true)
}

// 一键全局递归自动排版：自底向上重排所有可见容器，最后按顶层排布方式对齐全局板块
export function autoLayoutGraph(store, customSettings = null) {
  const settings = getLayoutSettings(store, customSettings)
  const containersByDepthDesc = store.graph.nodes
    .filter(n => isNodeVisible(store, n.id) && (store.childrenOf.get(n.id) || []).length > 0)
    .sort((a, b) => (store.depthOf.get(b.id) || 0) - (store.depthOf.get(a.id) || 0))

  // 1. 规范叶节点尺寸（防止极端半径干扰排版）
  for (const n of store.graph.nodes) {
    if (!isNodeVisible(store, n.id)) continue
    if (!(store.childrenOf.get(n.id) || []).length) {
      n.radius = Math.round(clamp(n.radius || 30, 24, 38))
    }
  }

  // 2. 自底向上逐层排版每个可见容器，并立即收紧其半径供上层容器计算真实间距
  for (const container of containersByDepthDesc) {
    const kids = (store.childrenOf.get(container.id) || []).filter(c => isNodeVisible(store, c.id))
    if (kids.length) {
      layoutSiblings(store, kids, settings.preset, settings.spacing, settings.preserveOrder, false)
      container.radius = Math.round(computeTightRadius(container, kids, settings.padding) * 10) / 10
    }
  }

  // 3. 顶层可见板块排布
  const roots = (store.childrenOf.get(null) || []).filter(r => isNodeVisible(store, r.id))
  if (roots.length) {
    layoutSiblings(store, roots, settings.rootArrangement, settings.spacing, settings.preserveOrder, true)
  }

  recenterAll(store, true)
}

// 为右下角动态层级尺计算每一层（L0, L1, L2...）对应的平滑缩放倍率
export function getLevelZoomTargets(store, viewW, viewH) {
  const levels = []
  const byDepth = new Map()
  let visibleMaxDepth = 0
  for (const n of store.graph.nodes) {
    if (!isNodeVisible(store, n.id)) continue
    const d = store.depthOf.get(n.id) || 0
    if (d > visibleMaxDepth) visibleMaxDepth = d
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
  for (let d = 0; d <= visibleMaxDepth; d++) {
    let zoom = z0
    if (d > 0) {
      // 为了清晰展开第 d 层节点，让其父容器（d - 1 层）在屏幕上的半径超过展开阈值
      const parents = (byDepth.get(d - 1) || []).filter(n =>
        (store.childrenOf.get(n.id) || []).some(c => isNodeVisible(store, c.id))
      )
      if (parents.length) {
        const radii = parents.map(p => p.radius).sort((a, b) => a - b)
        const medianR = radii[Math.floor(radii.length / 2)]
        const desiredScreenR = d === visibleMaxDepth ? 255 : 230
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
  let candidates = (store.childrenOf.get(null) || []).filter(n => isNodeVisible(store, n.id))
  while (candidates.length) {
    let best = null
    for (const n of candidates) {
      const children = (store.childrenOf.get(n.id) || []).filter(c => isNodeVisible(store, c.id))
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
    candidates = (store.childrenOf.get(best.id) || []).filter(c => isNodeVisible(store, c.id))
  }
  return path
}
