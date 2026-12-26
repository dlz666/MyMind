// 精美交互式 Tree 视图：支持任意深度折叠展开、细分支引导线、明暗点亮与地图一键定位。

import { isNodeVisible } from './state.js'

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function statusSvg(state, isContainer, ratio) {
  if (isContainer) {
    const r = 6
    const circ = 2 * Math.PI * r
    const dash = (circ * Math.max(0, Math.min(1, ratio || 0))).toFixed(2)
    return `<svg class="tree-glyph" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="${r}" fill="none" stroke="currentColor" stroke-opacity="0.22" stroke-width="1.6"/>
      ${ratio > 0 ? `<circle cx="8" cy="8" r="${r}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="${dash} ${circ.toFixed(2)}" transform="rotate(-90 8 8)"/>` : ''}
    </svg>`
  }
  if (state === 'mastered') {
    return `<svg class="tree-glyph mastered" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" fill="currentColor"/>
      <path d="M5.4 8.2 7.2 10l3.5-3.8" fill="none" stroke="var(--bg)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`
  }
  if (state === 'learning') {
    return `<svg class="tree-glyph" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.4"/>
      <path d="M8 2.2A5.8 5.8 0 0 0 8 13.8Z" fill="currentColor"/>
    </svg>`
  }
  if (state === 'unlocked') {
    return `<svg class="tree-glyph" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.35"/>
      <circle cx="8" cy="8" r="2" fill="currentColor"/>
    </svg>`
  }
  return `<svg class="tree-glyph" viewBox="0 0 16 16" aria-hidden="true">
    <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-opacity="0.65" stroke-width="1.25"/>
  </svg>`
}

export function createTreeView(container, callbacks) {
  const collapsedIds = new Set()

  function render(store) {
    const allRoots = store.childrenOf.get(null) || []
    const roots = allRoots.filter(r => isNodeVisible(store, r.id))
    const hasHidden = (store.hiddenSet?.size || 0) > 0
    const activeSpace = store.spaces.find(s => s.id === store.activeSpaceId)
    const activePreset = store.graph.activePresetId
      ? (store.graph.viewPresets || []).find(p => p.id === store.graph.activePresetId)
      : null
    const focusIds = null

    // 全局统计（当前可见的叶节点）
    let totalLeaves = 0
    let masteredLeaves = 0
    for (const n of store.graph.nodes) {
      if (!isNodeVisible(store, n.id)) continue
      if ((store.childrenOf.get(n.id) || []).length) continue
      totalLeaves++
      if (store.effectiveStateOf.get(n.id) === 'mastered') masteredLeaves++
    }
    const pct = totalLeaves ? Math.round((masteredLeaves / totalLeaves) * 100) : 0
    const anyExpanded = store.graph.nodes.some(
      n => isNodeVisible(store, n.id) && (store.childrenOf.get(n.id) || []).some(c => isNodeVisible(store, c.id)) && !collapsedIds.has(n.id)
    )

    if (!allRoots.length) {
      container.innerHTML = `<div class="tree-sheet">
        <div class="tree-header">
          <div>
            <div class="tree-kicker">${esc(activeSpace?.name || '知识图谱')} · 目录树</div>
            <h1 class="tree-title">暂无知识点</h1>
          </div>
          <button class="subtle-btn" data-tree-new-root>+ 新建顶层板块</button>
        </div>
        <div class="tree-empty">当前分区还没有节点，点击右上「+ 新建顶层板块」开始构建你的知识体系。</div>
      </div>`
      return
    }

    if (!roots.length) {
      container.innerHTML = `<div class="tree-sheet">
        <div class="tree-header">
          <div>
            <div class="tree-kicker">${esc(activeSpace?.name || '知识图谱')} · 目录树</div>
            <h1 class="tree-title">当前已隐藏全部板块</h1>
          </div>
          <button class="subtle-btn" data-tree-show-all>恢复全部显示</button>
        </div>
        <div class="tree-empty">可在左上筛选弹窗中勾选要显示的板块，或点击右上按钮恢复全部显示。</div>
      </div>`
      return
    }

    function renderNode(node, depth) {
      const children = (store.childrenOf.get(node.id) || []).filter(c => isNodeVisible(store, c.id))
      const isContainer = children.length > 0
      const collapsed = isContainer && collapsedIds.has(node.id)
      const state = store.effectiveStateOf.get(node.id) || 'locked'
      const stat = store.statsOf.get(node.id)
      const isSelected = store.selectedId === node.id
      const dimmedByGoal = Boolean(focusIds && !focusIds.has(node.id))

      // 按拓扑/空间自然排序：容器在前或按 y 从下到上（基础在前）
      const sortedChildren = isContainer
        ? [...children].sort((a, b) => {
            const ac = (store.childrenOf.get(a.id) || []).length > 0 ? 0 : 1
            const bc = (store.childrenOf.get(b.id) || []).length > 0 ? 0 : 1
            if (ac !== bc) return ac - bc
            return (b.y - a.y) || (a.x - b.x)
          })
        : []

      const colorDot = node.color
        ? `<span class="tree-color-dot" style="background:${esc(node.color)}" title="已标注颜色"></span>`
        : ''

      const metaRight = isContainer && stat
        ? `<span class="tree-progress-mini">
            <span class="tree-bar"><i style="width:${Math.round(stat.ratio * 100)}%"></i></span>
            <span class="tree-count">${stat.mastered}/${stat.total}</span>
          </span>`
        : ''

      const rowClasses = [
        'tree-row',
        isContainer ? 'is-container' : 'is-leaf',
        `depth-${Math.min(depth, 3)}`,
        `state-${state}`,
        isSelected ? 'selected' : '',
        dimmedByGoal ? 'goal-dim' : '',
      ]
        .filter(Boolean)
        .join(' ')

      return `<li class="tree-item ${isContainer ? 'has-children' : ''} ${collapsed ? 'collapsed' : ''}">
        <div class="${rowClasses}" data-tree-node="${esc(node.id)}"${node.color ? ` style="--tag-color:${esc(node.color)}"` : ''}>
          ${
            isContainer
              ? `<button type="button" class="tree-chevron" data-tree-toggle="${esc(node.id)}" aria-label="展开或折叠">
                  <svg viewBox="0 0 12 12"><path d="M3.5 2.5 8 6l-4.5 3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>`
              : '<span class="tree-chevron-spacer"></span>'
          }
          <button type="button" class="tree-glyph-btn" ${isContainer ? `data-tree-toggle="${esc(node.id)}"` : `data-tree-cycle="${esc(node.id)}" title="点击快速切换掌握状态"`}>
            ${statusSvg(state, isContainer, stat?.ratio || 0)}
          </button>
          <div class="tree-main">
            <div class="tree-title-line">
              <span class="tree-name">${esc(node.name)}</span>
              ${colorDot}
              ${metaRight}
            </div>
          </div>
          <div class="tree-hover-actions">
            <button type="button" class="tree-act" data-tree-locate="${esc(node.id)}" title="在地图中定位">⌖</button>
            <button type="button" class="tree-act" data-tree-add="${esc(node.id)}" title="拆出子节点">+</button>
          </div>
        </div>
        ${
          isContainer && !collapsed
            ? `<ul class="tree-branch">${sortedChildren.map(c => renderNode(c, depth + 1)).join('')}</ul>`
            : ''
        }
      </li>`
    }

    const sortedRoots = [...roots].sort((a, b) => a.x - b.x)

    container.innerHTML = `<div class="tree-sheet">
      <header class="tree-header">
        <div class="tree-header-left">
          <div class="tree-kicker">${esc(activeSpace?.name || '知识图谱')} · 知识目录树${activePreset ? ` · 预设「${esc(activePreset.name)}」` : ''}</div>
          <div class="tree-stats-row">
            <span class="tree-ratio-num">${masteredLeaves} / ${totalLeaves}</span>
          </div>
          <div class="tree-global-bar"><i style="width:${pct}%"></i></div>
        </div>
        <div class="tree-header-actions">
          ${hasHidden ? '<button type="button" class="subtle-btn" data-tree-show-all>恢复全部</button>' : ''}
          <button type="button" class="subtle-btn" data-tree-expand-all="${anyExpanded ? 'collapse' : 'expand'}">${anyExpanded ? '全部折叠' : '全部展开'}</button>
          <button type="button" class="subtle-btn" data-tree-new-root>+ 顶层板块</button>
        </div>
      </header>
      <ul class="tree-root">${sortedRoots.map(r => renderNode(r, 0)).join('')}</ul>
    </div>`
  }

  container.addEventListener('click', e => {
    const showAll = e.target.closest('[data-tree-show-all]')
    if (showAll) {
      callbacks.onShowAll?.()
      return
    }
    const newRoot = e.target.closest('[data-tree-new-root]')
    if (newRoot) {
      callbacks.onNewRoot()
      return
    }
    const expAll = e.target.closest('[data-tree-expand-all]')
    if (expAll) {
      if (expAll.dataset.treeExpandAll === 'collapse') {
        callbacks.getContainerIds().forEach(id => collapsedIds.add(id))
      } else {
        collapsedIds.clear()
      }
      callbacks.onLocalRedraw()
      return
    }
    const toggle = e.target.closest('[data-tree-toggle]')
    if (toggle) {
      e.stopPropagation()
      const id = toggle.dataset.treeToggle
      if (collapsedIds.has(id)) collapsedIds.delete(id)
      else collapsedIds.add(id)
      callbacks.onLocalRedraw()
      return
    }
    const cycle = e.target.closest('[data-tree-cycle]')
    if (cycle) {
      e.stopPropagation()
      callbacks.onCycleMastery(cycle.dataset.treeCycle)
      return
    }
    const locate = e.target.closest('[data-tree-locate]')
    if (locate) {
      e.stopPropagation()
      callbacks.onLocateInMap(locate.dataset.treeLocate)
      return
    }
    const addChild = e.target.closest('[data-tree-add]')
    if (addChild) {
      e.stopPropagation()
      callbacks.onAddChild(addChild.dataset.treeAdd)
      return
    }
    const row = e.target.closest('[data-tree-node]')
    if (row) {
      callbacks.onSelectNode(row.dataset.treeNode)
      return
    }
    // 点击空白背景区域收起右侧浮卡
    if (e.target === container || e.target.classList.contains('tree-sheet')) {
      callbacks.onSelectNode(null)
    }
  })

  function expandAncestors(store, nodeId) {
    let cur = store.byId.get(nodeId)
    while (cur && cur.parentId) {
      collapsedIds.delete(cur.parentId)
      cur = store.byId.get(cur.parentId)
    }
  }

  return { render, expandAncestors }
}
