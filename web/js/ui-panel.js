// 极简悬浮 UI 管理：左上胶囊、层级尺、右侧按需节点详情卡、树状显隐预设与排版设置。

import {
  createSpace,
  deleteSpace,
  loadSettings,
  saveSettings,
  updateSpace,
} from './api.js'
import {
  arrangeContainer,
  autoLayoutGraph,
  findSlotForNewNode,
  getLayoutPresetName,
  LAYOUT_PRESET_META,
  recenterAll,
  recenterAncestors,
  ROOT_ARRANGEMENT_META,
} from './layout.js'
import { THEME_META } from './renderer.js'
import {
  applyPositions,
  canSetParent,
  capturePositions,
  DEFAULT_LAYOUT_SETTINGS,
  getAncestors,
  getNodeCheckState,
  isNodeVisible,
  LEVEL_LABELS,
  normalizeLayoutSettings,
  rebuildIndex,
  removeNodeAndSubtree,
  setHiddenNodeIds,
  setNodeVisibility,
  TAG_COLORS,
  uid,
  wouldCreatePrereqCycle,
} from './state.js'

const $ = id => document.getElementById(id)

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

let toastTimer = null
export function showToast(msg, ms = 2600) {
  const el = $('toast')
  el.textContent = msg
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    el.hidden = true
  }, ms)
}

export function createUI(ctx) {
  const { store, onGraphChanged, onViewChanged, flyToNode, flyToLevel, fitAll, toggleTheme, switchSpace, applyPreset } = ctx

  // 左上角单入口独立分区下拉切换器
  const spacePop = $('space-popover')
  const spaceTrigger = $('btn-space-menu')

  function closeSpaceMenu() {
    spacePop.hidden = true
    spaceTrigger.setAttribute('aria-expanded', 'false')
  }

  function renderSpaceRail() {
    const themeLabel = id => THEME_META.find(t => t.id === id)?.name || id
    const cur = store.spaces.find(s => s.id === store.activeSpaceId) || store.spaces[0]
    if (cur) {
      spaceTrigger.innerHTML = `<span class="sp-badge">${esc(cur.icon || cur.name[0])}</span>${
        cur.showLabel ? `<span class="sp-cur-name">${esc(cur.name)}</span>` : ''
      }<span class="sp-caret">▾</span>`
      spaceTrigger.title = `当前分区：${cur.name} · ${themeLabel(cur.theme)}（点击切换）`
    }
    $('space-list').innerHTML = store.spaces
      .map(sp => {
        const active = sp.id === store.activeSpaceId
        return `<button type="button" class="space-option ${active ? 'active' : ''}" role="option"
          aria-selected="${active}" data-space-id="${esc(sp.id)}">
          <span class="sp-opt-icon">${esc(sp.icon || sp.name[0])}</span>
          <span class="sp-opt-info">
            <span class="sp-opt-name">${esc(sp.name)}</span>
          </span>
          ${active ? '<span class="sp-opt-check">✓</span>' : ''}
        </button>`
      })
      .join('')
  }

  spaceTrigger.addEventListener('click', e => {
    e.stopPropagation()
    const nextOpen = spacePop.hidden
    spacePop.hidden = !nextOpen
    spaceTrigger.setAttribute('aria-expanded', String(nextOpen))
  })

  document.addEventListener('click', e => {
    if (!spacePop.hidden && !e.target.closest('.space-menu-wrap')) closeSpaceMenu()
  })

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !spacePop.hidden) closeSpaceMenu()
  })

  $('space-list').addEventListener('click', e => {
    const btn = e.target.closest('button[data-space-id]')
    if (!btn) return
    closeSpaceMenu()
    void switchSpace(btn.dataset.spaceId)
  })

  // 分区与主题管理弹窗
  function renderSpacesDialog() {
    const optsHtml = selected =>
      THEME_META.map(
        t => `<option value="${esc(t.id)}" ${t.id === selected ? 'selected' : ''}>${esc(t.name)}</option>`
      ).join('')

    $('spaces-manage-list').innerHTML = store.spaces
      .map(
        sp => `<div class="space-manage-row ${sp.id === store.activeSpaceId ? 'current' : ''}" data-sp-row="${esc(sp.id)}">
          <input type="text" class="sp-edit-icon" value="${esc(sp.icon || sp.name[0])}" maxlength="2" aria-label="简字">
          <input type="text" class="sp-edit-name" value="${esc(sp.name)}" maxlength="24" aria-label="分区名">
          <select class="sp-edit-theme" aria-label="分区主题">${optsHtml(sp.theme)}</select>
          <label class="sp-label-toggle" title="在顶栏按钮旁显示分区名称">
            <input type="checkbox" class="sp-edit-show-label" ${sp.showLabel ? 'checked' : ''}>
            <span>名称</span>
          </label>
          <button type="button" class="subtle-btn" data-sp-save="${esc(sp.id)}">应用</button>
          <button type="button" class="icon-btn" data-sp-del="${esc(sp.id)}" title="删除分区" ${store.spaces.length <= 1 ? 'disabled' : ''}>×</button>
        </div>`
      )
      .join('')

    $('spf-theme').innerHTML = optsHtml('minimal')
  }

  function openSpacesDialog() {
    closeSpaceMenu()
    $('spf-name').value = ''
    $('spf-icon').value = ''
    $('spf-show-label').checked = false
    $('spf-error').textContent = ''
    renderSpacesDialog()
    $('spaces-dialog').showModal()
  }

  $('btn-manage-spaces').addEventListener('click', openSpacesDialog)

  $('spaces-manage-list').addEventListener('click', async e => {
    const saveBtn = e.target.closest('[data-sp-save]')
    if (saveBtn) {
      const sid = saveBtn.dataset.spSave
      const row = saveBtn.closest('[data-sp-row]')
      const icon = row.querySelector('.sp-edit-icon').value.trim()
      const name = row.querySelector('.sp-edit-name').value.trim()
      const theme = row.querySelector('.sp-edit-theme').value
      const showLabel = row.querySelector('.sp-edit-show-label').checked
      try {
        const res = await updateSpace(sid, { name, icon, theme, showLabel })
        store.spaces = res.spaces
        renderSpaceRail()
        renderSpacesDialog()
        if (sid === store.activeSpaceId) applyPreset(theme)
        showToast(`已更新分区「${name}」`)
      } catch (err) {
        $('spf-error').textContent = err.message
      }
      return
    }
    const delBtn = e.target.closest('[data-sp-del]')
    if (delBtn) {
      const sid = delBtn.dataset.spDel
      const sp = store.spaces.find(s => s.id === sid)
      if (!sp || !confirm(`确认删除独立分区「${sp.name}」？（原文件会自动保留为 .bak 备份）`)) return
      try {
        const res = await deleteSpace(sid)
        store.spaces = res.spaces
        renderSpaceRail()
        renderSpacesDialog()
        if (sid === store.activeSpaceId) {
          await switchSpace(store.spaces[0].id)
        }
        showToast(`已删除分区「${sp.name}」`)
      } catch (err) {
        $('spf-error').textContent = err.message
      }
    }
  })

  $('space-create-form').addEventListener('submit', async e => {
    e.preventDefault()
    const name = $('spf-name').value.trim()
    const icon = $('spf-icon').value.trim() || name[0]
    const theme = $('spf-theme').value
    const showLabel = $('spf-show-label').checked
    if (!name) return
    $('spf-error').textContent = ''
    try {
      const res = await createSpace({ name, icon, theme, showLabel })
      store.spaces = res.spaces
      renderSpaceRail()
      $('spaces-dialog').close()
      await switchSpace(res.space.id)
      showToast(`已创建并切入新分区「${res.space.name}」`)
    } catch (err) {
      $('spf-error').textContent = err.message
    }
  })

  // 关闭任何带 data-close 的弹窗按钮
  document.querySelectorAll('dialog [data-close]').forEach(btn => {
    btn.addEventListener('click', () => btn.closest('dialog')?.close())
  })

  // 左上显示筛选与视角预设触发器 + 树状显隐弹窗
  const vfCollapsed = new Set()

  function countVisibleLeaves() {
    let total = 0
    let visible = 0
    for (const n of store.graph.nodes) {
      if ((store.childrenOf.get(n.id) || []).length) continue
      total++
      if (isNodeVisible(store, n.id)) visible++
    }
    return { visible, total }
  }

  function renderGoalControls() {
    const labelEl = $('view-filter-label')
    const triggerBtn = $('btn-view-filter')
    const { visible, total } = countVisibleLeaves()
    const hasHidden = store.hiddenSet.size > 0
    const activePreset = store.graph.activePresetId
      ? (store.graph.viewPresets || []).find(p => p.id === store.graph.activePresetId)
      : null

    if (activePreset) {
      labelEl.textContent = activePreset.name
    } else if (hasHidden) {
      labelEl.textContent = `已显 ${visible}/${total}`
    } else {
      labelEl.textContent = '全部图谱'
    }
    triggerBtn.classList.toggle('has-filter', Boolean(activePreset || hasHidden))
    $('btn-goal-clear').hidden = !(activePreset || hasHidden)
  }

  function ensureSelectionVisible() {
    if (store.selectedId && !isNodeVisible(store, store.selectedId)) {
      store.selectedId = null
      renderInspector()
    }
  }

  function refreshAfterVisibilityChange(allowAutoLayout = true) {
    if (allowAutoLayout && store.layoutSettings?.autoLayoutOnSwitch) {
      autoLayoutGraph(store)
    } else {
      recenterAll(store)
    }
  }

  function restoreAllVisible(animate = true) {
    if (store.graph.fullLayoutBackup) {
      applyPositions(store, store.graph.fullLayoutBackup)
      store.graph.fullLayoutBackup = null
    }
    setHiddenNodeIds(store, [], null)
    refreshAfterVisibilityChange(true)
    renderGoalControls()
    if ($('visibility-dialog').open) renderVisibilityDialog()
    onGraphChanged()
    fitAll(animate)
  }

  function applyViewPreset(presetId) {
    const preset = (store.graph.viewPresets || []).find(p => p.id === presetId)
    if (!preset) return
    const hasSavedPos = Boolean(preset.positions)
    if (hasSavedPos) {
      if (!store.graph.fullLayoutBackup) {
        store.graph.fullLayoutBackup = capturePositions(store)
      }
      applyPositions(store, preset.positions)
    } else if (store.graph.fullLayoutBackup) {
      applyPositions(store, store.graph.fullLayoutBackup)
      store.graph.fullLayoutBackup = null
    }
    setHiddenNodeIds(store, preset.hiddenIds, preset.id)
    ensureSelectionVisible()
    // 预设自带保存坐标时尊重预设位置，否则按设置决定是否自动排版
    refreshAfterVisibilityChange(!hasSavedPos)
    renderGoalControls()
    if ($('visibility-dialog').open) renderVisibilityDialog()
    onGraphChanged()
    fitAll(true)
    showToast(`已切换预设「${preset.name}」`)
  }

  function countPresetVisibleLeaves(hiddenIds) {
    const hSet = new Set(hiddenIds || [])
    let total = 0
    let vis = 0
    for (const n of store.graph.nodes) {
      if ((store.childrenOf.get(n.id) || []).length) continue
      total++
      let cur = n
      let hidden = false
      while (cur) {
        if (hSet.has(cur.id)) {
          hidden = true
          break
        }
        cur = cur.parentId ? store.byId.get(cur.parentId) : null
      }
      if (!hidden) vis++
    }
    return { vis, total }
  }

  function renderVisibilityDialog() {
    const presets = store.graph.viewPresets || []
    const isAllActive = !store.graph.activePresetId && store.hiddenSet.size === 0
    const { visible, total } = countVisibleLeaves()

    // 1. 预设芯片列表 + 「+ 存为新预设」触发按钮
    const presetChips = [
      `<div class="vf-preset-chip ${isAllActive ? 'active' : ''}">
        <button type="button" class="vf-preset-apply" data-vf-preset="__all__">
          <span>全部图谱</span>
          <span class="vf-preset-meta">${total}</span>
        </button>
      </div>`,
    ]
    for (const p of presets) {
      const active = store.graph.activePresetId === p.id
      const c = countPresetVisibleLeaves(p.hiddenIds)
      const posMark = p.positions ? ' · 含布局' : ''
      presetChips.push(`<div class="vf-preset-chip ${active ? 'active' : ''}">
        <button type="button" class="vf-preset-apply" data-vf-preset="${esc(p.id)}" title="${esc(p.name)}（显示 ${c.vis}/${c.total}${posMark}）">
          <span>${esc(p.name)}</span>
          <span class="vf-preset-meta">${c.vis}/${c.total}</span>
        </button>
        <button type="button" class="vf-preset-act" data-vf-preset-update="${esc(p.id)}" title="用当前勾选与布局更新此预设">↻</button>
        <button type="button" class="vf-preset-act" data-vf-preset-del="${esc(p.id)}" title="删除预设">×</button>
      </div>`)
    }
    if ($('vf-preset-form').hidden) {
      presetChips.push('<button type="button" class="vf-add-preset-btn" data-vf-new-preset>+ 存为新预设</button>')
    }
    $('vf-presets').innerHTML = presetChips.join('')

    // 2. 交互式三态树状图
    const query = ($('vf-search').value || '').trim().toLowerCase()
    const matchCache = new Map()
    function subtreeMatches(nodeId) {
      if (!query) return true
      if (matchCache.has(nodeId)) return matchCache.get(nodeId)
      const n = store.byId.get(nodeId)
      let ok = Boolean(n && n.name.toLowerCase().includes(query))
      if (!ok) {
        for (const c of store.childrenOf.get(nodeId) || []) {
          if (subtreeMatches(c.id)) {
            ok = true
            break
          }
        }
      }
      matchCache.set(nodeId, ok)
      return ok
    }

    const roots = [...(store.childrenOf.get(null) || [])].sort((a, b) => a.x - b.x)
    const containerIds = store.graph.nodes
      .filter(n => (store.childrenOf.get(n.id) || []).length > 0)
      .map(n => n.id)
    const anyExpanded = containerIds.some(id => !vfCollapsed.has(id))
    $('vf-toggle-expand').textContent = anyExpanded ? '全部折叠' : '全部展开'

    function countSubtreeVis(nodeId) {
      const kids = store.childrenOf.get(nodeId) || []
      if (!kids.length) return { v: isNodeVisible(store, nodeId) ? 1 : 0, t: 1 }
      let v = 0
      let t = 0
      for (const c of kids) {
        const sub = countSubtreeVis(c.id)
        v += sub.v
        t += sub.t
      }
      return { v, t }
    }

    function renderTreeBranch(nodes) {
      const filtered = nodes.filter(n => subtreeMatches(n.id))
      if (!filtered.length) return ''
      return filtered
        .map(node => {
          const kids = [...(store.childrenOf.get(node.id) || [])].sort((a, b) => {
            const ac = (store.childrenOf.get(a.id) || []).length > 0 ? 0 : 1
            const bc = (store.childrenOf.get(b.id) || []).length > 0 ? 0 : 1
            if (ac !== bc) return ac - bc
            return b.y - a.y || a.x - b.x
          })
          const isContainer = kids.length > 0
          const collapsed = isContainer && !query && vfCollapsed.has(node.id)
          const checkState = getNodeCheckState(store, node.id)
          const lit = store.effectiveStateOf.get(node.id) === 'mastered'
          const subCount = isContainer ? countSubtreeVis(node.id) : null

          return `<li class="vf-item ${collapsed ? 'collapsed' : ''}" role="treeitem">
            <div class="vf-row ${isContainer ? 'is-container' : 'is-leaf'} ${checkState === 'unchecked' ? 'is-hidden' : ''}">
              ${
                isContainer
                  ? `<button type="button" class="vf-chevron" data-vf-toggle="${esc(node.id)}" aria-label="展开或折叠">
                      <svg viewBox="0 0 12 12"><path d="M3.5 2.5 8 6l-4.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    </button>`
                  : '<span class="vf-chevron-spacer"></span>'
              }
              <label class="vf-check-label">
                <input type="checkbox" data-vf-check="${esc(node.id)}" ${checkState === 'checked' ? 'checked' : ''} data-indeterminate="${checkState === 'indeterminate' ? '1' : '0'}">
                <span class="vf-status-dot ${lit ? 'lit' : ''}"></span>
                <span class="vf-name">${esc(node.name)}</span>
              </label>
              ${subCount ? `<span class="vf-count">${subCount.v}/${subCount.t}</span>` : ''}
            </div>
            ${isContainer && !collapsed ? `<ul class="vf-branch">${renderTreeBranch(kids)}</ul>` : ''}
          </li>`
        })
        .join('')
    }

    const treeEl = $('vf-tree')
    if (!roots.length) {
      treeEl.innerHTML = '<div class="sub-hint" style="padding:12px">当前分区暂无节点</div>'
    } else {
      const html = renderTreeBranch(roots)
      treeEl.innerHTML = html ? `<ul>${html}</ul>` : '<div class="sub-hint" style="padding:12px">无匹配板块或知识点</div>'
      treeEl.querySelectorAll('input[data-indeterminate="1"]').forEach(cb => {
        cb.indeterminate = true
      })
    }

    $('vf-summary').textContent = `当前显示 ${visible} / ${total} 个知识点`
  }

  function openVisibilityDialog() {
    $('vf-search').value = ''
    $('vf-preset-name').value = ''
    $('vf-preset-form').hidden = true
    renderVisibilityDialog()
    $('visibility-dialog').showModal()
  }

  $('btn-view-filter').addEventListener('click', openVisibilityDialog)

  $('visibility-dialog').addEventListener('click', e => {
    if (e.target === $('visibility-dialog')) $('visibility-dialog').close()
  })

  $('btn-goal-clear').addEventListener('click', () => restoreAllVisible(true))

  $('vf-search').addEventListener('input', () => renderVisibilityDialog())

  $('vf-presets').addEventListener('click', e => {
    const newBtn = e.target.closest('[data-vf-new-preset]')
    if (newBtn) {
      $('vf-preset-form').hidden = false
      $('vf-preset-name').value = ''
      renderVisibilityDialog()
      $('vf-preset-name').focus()
      return
    }
    const applyBtn = e.target.closest('[data-vf-preset]')
    if (applyBtn) {
      const pid = applyBtn.dataset.vfPreset
      if (pid === '__all__') restoreAllVisible(true)
      else applyViewPreset(pid)
      return
    }
    const updBtn = e.target.closest('[data-vf-preset-update]')
    if (updBtn) {
      const preset = (store.graph.viewPresets || []).find(p => p.id === updBtn.dataset.vfPresetUpdate)
      if (!preset) return
      preset.hiddenIds = [...store.graph.hiddenNodeIds]
      if (preset.positions || $('vf-save-positions').checked) {
        preset.positions = capturePositions(store)
      }
      store.graph.activePresetId = preset.id
      renderGoalControls()
      renderVisibilityDialog()
      onGraphChanged()
      showToast(`已更新预设「${preset.name}」`)
      return
    }
    const delBtn = e.target.closest('[data-vf-preset-del]')
    if (delBtn) {
      const pid = delBtn.dataset.vfPresetDel
      const preset = (store.graph.viewPresets || []).find(p => p.id === pid)
      if (!preset) return
      store.graph.viewPresets = store.graph.viewPresets.filter(p => p.id !== pid)
      if (store.graph.activePresetId === pid) store.graph.activePresetId = null
      renderGoalControls()
      renderVisibilityDialog()
      onGraphChanged()
      showToast(`已删除预设「${preset.name}」`)
    }
  })

  $('vf-preset-cancel').addEventListener('click', () => {
    $('vf-preset-form').hidden = true
    $('vf-preset-name').value = ''
    renderVisibilityDialog()
  })

  $('vf-preset-form').addEventListener('submit', e => {
    e.preventDefault()
    const name = $('vf-preset-name').value.trim()
    if (!name) {
      showToast('请先输入预设名称')
      $('vf-preset-name').focus()
      return
    }
    const savePos = $('vf-save-positions').checked
    const hiddenIds = [...store.graph.hiddenNodeIds]
    const positions = savePos ? capturePositions(store) : null
    store.graph.viewPresets ||= []
    let preset = store.graph.viewPresets.find(p => p.name === name)
    if (preset) {
      preset.hiddenIds = hiddenIds
      preset.positions = positions
    } else {
      preset = { id: uid('vp'), name, hiddenIds, positions }
      store.graph.viewPresets.push(preset)
    }
    store.graph.activePresetId = preset.id
    $('vf-preset-name').value = ''
    $('vf-preset-form').hidden = true
    renderGoalControls()
    renderVisibilityDialog()
    onGraphChanged()
    showToast(`已保存预设「${name}」`)
  })

  $('vf-tree').addEventListener('click', e => {
    const toggle = e.target.closest('[data-vf-toggle]')
    if (!toggle) return
    const id = toggle.dataset.vfToggle
    if (vfCollapsed.has(id)) vfCollapsed.delete(id)
    else vfCollapsed.add(id)
    renderVisibilityDialog()
  })

  $('vf-tree').addEventListener('change', e => {
    const cb = e.target.closest('input[data-vf-check]')
    if (!cb) return
    const nodeId = cb.dataset.vfCheck
    setNodeVisibility(store, nodeId, cb.checked)
    ensureSelectionVisible()
    refreshAfterVisibilityChange(true)
    renderGoalControls()
    renderVisibilityDialog()
    onGraphChanged()
  })

  $('visibility-dialog').addEventListener('click', e => {
    const quick = e.target.closest('[data-vf-quick]')
    if (!quick) return
    const mode = quick.dataset.vfQuick
    if (mode === 'all') {
      setHiddenNodeIds(store, [], null)
    } else if (mode === 'none') {
      setHiddenNodeIds(store, store.graph.nodes.map(n => n.id), null)
    } else if (mode === 'learned' || mode === 'unlearned') {
      const wantLearned = mode === 'learned'
      const hidden = []
      for (const n of store.graph.nodes) {
        if ((store.childrenOf.get(n.id) || []).length) continue
        const isLit = n.level === 2
        if (isLit !== wantLearned) hidden.push(n.id)
      }
      setHiddenNodeIds(store, hidden, null)
      // 隐藏全部子节点都被隐藏的容器，保持状态干净一致
      const extraHidden = new Set(store.graph.hiddenNodeIds)
      for (const n of store.graph.nodes) {
        if ((store.childrenOf.get(n.id) || []).length && !isNodeVisible(store, n.id)) {
          extraHidden.add(n.id)
        }
      }
      setHiddenNodeIds(store, [...extraHidden], null)
    }
    ensureSelectionVisible()
    refreshAfterVisibilityChange(true)
    renderGoalControls()
    renderVisibilityDialog()
    onGraphChanged()
  })

  $('vf-toggle-expand').addEventListener('click', () => {
    const containerIds = store.graph.nodes
      .filter(n => (store.childrenOf.get(n.id) || []).length > 0)
      .map(n => n.id)
    const anyExpanded = containerIds.some(id => !vfCollapsed.has(id))
    if (anyExpanded) containerIds.forEach(id => vfCollapsed.add(id))
    else vfCollapsed.clear()
    renderVisibilityDialog()
  })

  $('vf-fit-btn').addEventListener('click', () => fitAll(true))

  // 左上面包屑
  function renderBreadcrumbs(pathNodes) {
    const nav = $('breadcrumbs')
    if (!pathNodes.length) {
      nav.hidden = true
      return
    }
    nav.hidden = false
    const parts = [`<button data-crumb="root">全景</button>`]
    for (const n of pathNodes) {
      parts.push('<span class="sep">/</span>')
      parts.push(`<button data-crumb="${esc(n.id)}">${esc(n.name)}</button>`)
    }
    nav.innerHTML = parts.join('')
  }

  $('breadcrumbs').addEventListener('click', e => {
    const btn = e.target.closest('button[data-crumb]')
    if (!btn) return
    const val = btn.dataset.crumb
    if (val === 'root') {
      fitAll()
    } else {
      flyToNode(val, false)
    }
  })

  // 右下动态层级尺
  function renderLevelRuler(levels, activeIdx, zoom) {
    const box = $('level-ruler')
    const key = levels.map(l => l.label).join(',')
    if (box.dataset.key !== key) {
      box.dataset.key = key
      box.innerHTML = levels
        .map(
          (lv, i) =>
            `<button data-level-idx="${i}" title="${esc(lv.label)} ${esc(lv.name)}">${esc(lv.label)}</button>`
        )
        .join('')
    }
    Array.from(box.children).forEach((btn, i) => {
      btn.classList.toggle('active', i === activeIdx)
    })
    $('zoom-readout').textContent = `${Math.round(zoom * 100)}%`
  }

  $('level-ruler').addEventListener('click', e => {
    const btn = e.target.closest('button[data-level-idx]')
    if (!btn) return
    flyToLevel(Number(btn.dataset.levelIdx))
  })
  $('zoom-readout').addEventListener('click', () => fitAll())

  // Minimap 折叠切换
  $('btn-minimap-toggle').addEventListener('click', () => {
    const box = $('minimap-box')
    const collapsed = box.classList.toggle('collapsed')
    $('btn-minimap-toggle').textContent = collapsed ? '🗺' : '−'
  })

  // 右侧按需浮卡：节点详情
  function renderInspector() {
    const aside = $('inspector')
    const node = store.selectedId ? store.byId.get(store.selectedId) : null
    if (!node) {
      aside.hidden = true
      document.body.classList.remove('inspector-open')
      return
    }
    aside.hidden = false
    document.body.classList.add('inspector-open')

    const ancestors = getAncestors(store, node.id).slice(0, -1)
    $('node-path').textContent = ancestors.length ? ancestors.map(a => a.name).join(' / ') : '顶层板块'
    $('node-title').textContent = node.name

    const stat = store.statsOf.get(node.id)
    const state = store.effectiveStateOf.get(node.id)

    if (stat?.isContainer) {
      $('leaf-mastery-box').hidden = true
      $('container-summary-box').hidden = false
      const own = node.level === 2 ? '本身已学 · 子项 ' : ''
      $('container-count').textContent = `${own}${stat.mastered} / ${stat.total} 已点亮`
      $('container-bar').style.width = `${Math.round(stat.ratio * 100)}%`
    } else {
      $('container-summary-box').hidden = true
      $('leaf-mastery-box').hidden = false
      $('derived-hint').textContent =
        state === 'mastered'
          ? '已点亮'
          : state === 'learning'
            ? '学习推进中'
            : state === 'unlocked'
              ? '当前可学前沿'
              : '先修未全部点亮'
      $('level-buttons').innerHTML = LEVEL_LABELS.map(
        (label, i) => `<button data-lvl="${i}" class="${node.level === i ? 'active' : ''}">${label}</button>`
      ).join('')
    }

    // 可选标注颜色
    const activeColorObj = TAG_COLORS.find(c => c.value === node.color) || TAG_COLORS[0]
    $('color-name').textContent = activeColorObj.name
    $('color-swatches').innerHTML = TAG_COLORS.map(
      c =>
        `<button class="swatch ${c.value ? '' : 'none'} ${node.color === c.value ? 'active' : ''}"
          data-color="${c.value || ''}" title="${c.name}"
          style="${c.value ? `background:${c.value};border-color:${c.value}` : ''}"></button>`
    ).join('')

    // 先修依赖芯片
    const prereqs = (store.prereqsOf.get(node.id) || []).map(id => store.byId.get(id)).filter(Boolean)
    $('node-prereqs').innerHTML = prereqs.length
      ? prereqs
          .map(p => {
            const pLit = store.effectiveStateOf.get(p.id) === 'mastered'
            return `<button class="chip ${pLit ? '' : 'dim'}" data-jump="${esc(p.id)}">
              <span class="dot"></span>${esc(p.name)}</button>`
          })
          .join('')
      : '<span class="sub-hint">无先修要求</span>'

    // 跨领域弱关联芯片
    const related = (store.relatedOf.get(node.id) || [])
      .map(r => ({ node: store.byId.get(r.nodeId), label: r.edge.label }))
      .filter(r => r.node)
    $('related-section').hidden = !related.length
    $('node-related').innerHTML = related
      .map(
        r =>
          `<button class="chip" data-jump="${esc(r.node.id)}" title="${esc(r.label || '')}">${esc(r.node.name)}</button>`
      )
      .join('')

    // 学习笔记
    const noteEl = $('node-note')
    if (document.activeElement !== noteEl) noteEl.value = node.note || ''

    // 参考资料链接
    const linksBox = $('node-links')
    linksBox.innerHTML = node.links.length
      ? node.links
          .map(
            (l, idx) =>
              `<div class="link-row">
                <a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.title)}</a>
                <button class="icon-btn" data-del-link="${idx}" title="移除链接">×</button>
              </div>`
          )
          .join('')
      : '<span class="sub-hint">暂无外部资料</span>'
  }

  // 右侧卡片交互事件
  $('btn-close-inspector').addEventListener('click', () => {
    store.selectedId = null
    renderInspector()
    onViewChanged()
  })

  $('level-buttons').addEventListener('click', e => {
    const btn = e.target.closest('button[data-lvl]')
    const node = store.byId.get(store.selectedId)
    if (!btn || !node) return
    node.level = Number(btn.dataset.lvl)
    rebuildIndex(store)
    renderInspector()
    renderGoalControls()
    onGraphChanged()
  })

  $('color-swatches').addEventListener('click', e => {
    const btn = e.target.closest('button[data-color]')
    const node = store.byId.get(store.selectedId)
    if (!btn || !node) return
    node.color = btn.dataset.color || null
    renderInspector()
    onGraphChanged()
  })

  $('btn-zoom-in-node').addEventListener('click', () => {
    if (store.selectedId) flyToNode(store.selectedId, false)
  })

  $('btn-arrange-node').addEventListener('click', () => {
    if (!store.selectedId) return
    arrangeContainer(store, store.selectedId)
    onGraphChanged()
    showToast('已局部整理该板块内部排布')
  })

  $('inspector-node').addEventListener('click', e => {
    const jump = e.target.closest('[data-jump]')
    if (jump) {
      const targetId = jump.dataset.jump
      store.selectedId = targetId
      renderInspector()
      flyToNode(targetId, true)
      onViewChanged()
    }
    const delLink = e.target.closest('[data-del-link]')
    if (delLink) {
      const node = store.byId.get(store.selectedId)
      if (!node) return
      node.links.splice(Number(delLink.dataset.delLink), 1)
      renderInspector()
      onGraphChanged()
    }
  })

  $('node-note').addEventListener('input', () => {
    const node = store.byId.get(store.selectedId)
    if (!node) return
    node.note = $('node-note').value
    onGraphChanged()
  })

  $('btn-add-link').addEventListener('click', () => {
    const node = store.byId.get(store.selectedId)
    if (!node) return
    const url = prompt('输入资料链接（论文、文档或代码仓库 URL）：')
    if (!url || !url.trim()) return
    const cleanUrl = url.trim()
    const title = prompt('链接标题（留空则使用 URL）：', '') || cleanUrl
    node.links.push({ title: title.trim() || cleanUrl, url: cleanUrl })
    renderInspector()
    onGraphChanged()
  })

  $('btn-edit-node').addEventListener('click', () => {
    const node = store.byId.get(store.selectedId)
    if (node) openNodeDialog(node)
  })

  $('btn-add-child').addEventListener('click', () => {
    if (store.selectedId) openNodeDialog(null, store.selectedId)
  })

  // ---- 新建 / 编辑节点弹窗 ----
  function openNodeDialog(editNode = null, defaultParentId = null) {
    const dlg = $('node-dialog')
    $('node-dialog-title').textContent = editNode ? '编辑知识点' : defaultParentId ? '拆出子节点' : '新建知识点 / 板块'
    $('nf-name').value = editNode ? editNode.name : ''
    $('nf-error').textContent = ''
    $('nf-delete').hidden = !editNode

    const targetParent = editNode ? editNode.parentId : defaultParentId
    const parentOpts = ['<option value="">（作为顶层板块）</option>']
    for (const n of store.graph.nodes) {
      if (editNode && !canSetParent(store, editNode.id, n.id)) continue
      const prefix = '　'.repeat(store.depthOf.get(n.id) || 0)
      parentOpts.push(
        `<option value="${esc(n.id)}" ${targetParent === n.id ? 'selected' : ''}>${prefix}${esc(n.name)}</option>`
      )
    }
    $('nf-parent').innerHTML = parentOpts.join('')

    const existingPrereqs = new Set(editNode ? store.prereqsOf.get(editNode.id) || [] : [])
    const existingRelated = new Set(editNode ? (store.relatedOf.get(editNode.id) || []).map(r => r.nodeId) : [])
    const others = store.graph.nodes.filter(n => !editNode || n.id !== editNode.id)

    function renderChecklist(containerId, selectedSet, filterText = '') {
      const q = filterText.trim().toLowerCase()
      const filtered = others.filter(n => !q || n.name.toLowerCase().includes(q))
      $(containerId).innerHTML = filtered.length
        ? filtered
            .map(
              n =>
                `<label><input type="checkbox" value="${esc(n.id)}" ${selectedSet.has(n.id) ? 'checked' : ''}>${esc(n.name)}</label>`
            )
            .join('')
        : '<span class="sub-hint">无匹配节点</span>'
    }

    const prereqPicked = new Set(existingPrereqs)
    const relatedPicked = new Set(existingRelated)
    $('nf-prereq-filter').value = ''
    $('nf-related-filter').value = ''
    renderChecklist('nf-prereqs', prereqPicked)
    renderChecklist('nf-related', relatedPicked)

    $('nf-prereqs').onchange = e => {
      if (e.target.type === 'checkbox') {
        if (e.target.checked) prereqPicked.add(e.target.value)
        else prereqPicked.delete(e.target.value)
      }
    }
    $('nf-related').onchange = e => {
      if (e.target.type === 'checkbox') {
        if (e.target.checked) relatedPicked.add(e.target.value)
        else relatedPicked.delete(e.target.value)
      }
    }
    $('nf-prereq-filter').oninput = e => renderChecklist('nf-prereqs', prereqPicked, e.target.value)
    $('nf-related-filter').oninput = e => renderChecklist('nf-related', relatedPicked, e.target.value)

    $('nf-delete').onclick = () => {
      if (!editNode) return
      const descCount = store.childrenOf.get(editNode.id)?.length || 0
      const tip = descCount
        ? `确认删除「${editNode.name}」及其下属全部子节点、笔记和连线？`
        : `确认删除「${editNode.name}」及其笔记和连线？`
      if (!confirm(tip)) return
      const oldParentId = editNode.parentId
      removeNodeAndSubtree(store, editNode.id)
      recenterAncestors(store, oldParentId)
      dlg.close()
      renderInspector()
      renderGoalControls()
      onGraphChanged()
    }

    $('node-form').onsubmit = e => {
      e.preventDefault()
      const name = $('nf-name').value.trim()
      if (!name) {
        $('nf-error').textContent = '请输入名称'
        return
      }
      const newParentId = $('nf-parent').value || null
      if (editNode && !canSetParent(store, editNode.id, newParentId)) {
        $('nf-error').textContent = '不能将节点移入自身或子节点下'
        return
      }

      // 先修防环校验
      if (editNode) {
        for (const pid of prereqPicked) {
          if (wouldCreatePrereqCycle(store, pid, editNode.id)) {
            $('nf-error').textContent = `先修「${store.byId.get(pid)?.name}」依赖当前节点，会形成循环`
            return
          }
        }
      }

      let targetNode = editNode
      const prevParentId = editNode ? editNode.parentId : null
      if (!targetNode) {
        const slot = findSlotForNewNode(store, newParentId, [...prereqPicked])
        targetNode = {
          id: uid('n'),
          name,
          parentId: newParentId,
          x: slot.x,
          y: slot.y,
          radius: slot.radius,
          color: null,
          level: 0,
          note: '',
          links: [],
        }
        store.graph.nodes.push(targetNode)
      } else {
        targetNode.name = name
        if (targetNode.parentId !== newParentId) {
          // 跨容器移动时重新放置到目标容器空位
          targetNode.parentId = newParentId
          rebuildIndex(store)
          const slot = findSlotForNewNode(store, newParentId, [...prereqPicked])
          targetNode.x = slot.x
          targetNode.y = slot.y
          targetNode.radius = slot.radius
        }
      }

      // 更新与该节点相关的 prereq（入边）和 related 边
      store.graph.edges = store.graph.edges.filter(
        edge =>
          !(edge.type === 'prereq' && edge.to === targetNode.id) &&
          !(edge.type === 'related' && (edge.from === targetNode.id || edge.to === targetNode.id))
      )
      for (const pid of prereqPicked) {
        store.graph.edges.push({ id: uid('e'), from: pid, to: targetNode.id, type: 'prereq', label: '' })
      }
      for (const rid of relatedPicked) {
        store.graph.edges.push({ id: uid('e'), from: targetNode.id, to: rid, type: 'related', label: '' })
      }

      rebuildIndex(store)
      if (prevParentId && prevParentId !== targetNode.parentId) {
        recenterAncestors(store, prevParentId)
      }
      recenterAncestors(store, targetNode.parentId)
      store.selectedId = targetNode.id
      dlg.close()
      renderInspector()
      renderGoalControls()
      onGraphChanged()
      if (!editNode) flyToNode(targetNode.id, true)
    }

    dlg.showModal()
    $('nf-name').focus()
  }

  // ---- 快速搜索弹窗 (Ctrl+K) ----
  function renderSearchResults(q = '') {
    const query = q.trim().toLowerCase()
    const items = []
    for (const n of store.graph.nodes) {
      if (!query || [n.name, n.note, ...(n.aliases || [])].some(v => v.toLowerCase().includes(query))) {
        const path = getAncestors(store, n.id)
          .slice(0, -1)
          .map(a => a.name)
          .join(' / ')
        const hiddenTag = isNodeVisible(store, n.id) ? '' : ' · 已隐藏'
        items.push({ kind: 'node', node: n, title: n.name, sub: (path || '顶层板块') + hiddenTag })
      }
    }
    $('search-results').innerHTML = items.length
      ? items
          .slice(0, 24)
          .map(
            (it, idx) => `<button type="button" class="search-item" data-idx="${idx}">
              <span>${esc(it.title)}</span>
              <span class="search-item-sub">${esc(it.sub)}</span>
            </button>`
          )
          .join('')
      : '<div class="sub-hint" style="padding:10px">没有匹配的知识点</div>'
    $('search-results')._items = items
  }

  function openSearch() {
    $('search-input').value = ''
    renderSearchResults('')
    $('search-dialog').showModal()
    $('search-input').focus()
  }

  $('btn-search').addEventListener('click', openSearch)
  $('search-dialog').addEventListener('click', e => {
    if (e.target === $('search-dialog')) $('search-dialog').close()
  })
  $('search-input').addEventListener('input', e => renderSearchResults(e.target.value))
  $('search-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const first = $('search-results').querySelector('.search-item')
      if (first) first.click()
    }
  })
  $('search-results').addEventListener('click', e => {
    const btn = e.target.closest('.search-item')
    if (!btn) return
    const item = $('search-results')._items?.[Number(btn.dataset.idx)]
    if (!item) return
    $('search-dialog').close()
    if (!isNodeVisible(store, item.node.id)) {
      setNodeVisibility(store, item.node.id, true)
      recenterAll(store)
      renderGoalControls()
      onGraphChanged()
    }
    store.selectedId = item.node.id
    renderInspector()
    flyToNode(item.node.id, true)
    onViewChanged()
  })

  // ---- 排版设置弹窗 ----
  let hasServerSettings = false
  let draftPreset = store.layoutSettings.preset
  let draftRootArr = store.layoutSettings.rootArrangement

  const PRESET_SVGS = {
    'hierarchy-up': `<svg class="layout-preset-svg" viewBox="0 0 42 36" aria-hidden="true">
      <path d="M13 26 L21 12 M29 26 L21 12" stroke="currentColor" stroke-opacity="0.35" stroke-width="1.2"/>
      <circle cx="21" cy="10" r="3.6" fill="currentColor"/>
      <circle cx="12" cy="26" r="3.2" fill="none" stroke="currentColor" stroke-width="1.4"/>
      <circle cx="30" cy="26" r="3.2" fill="none" stroke="currentColor" stroke-width="1.4"/>
    </svg>`,
    'flow-lr': `<svg class="layout-preset-svg" viewBox="0 0 42 36" aria-hidden="true">
      <path d="M10 18 L21 11 M10 18 L21 25 M21 11 L32 18 M21 25 L32 18" stroke="currentColor" stroke-opacity="0.35" stroke-width="1.2"/>
      <circle cx="9" cy="18" r="3.1" fill="none" stroke="currentColor" stroke-width="1.4"/>
      <circle cx="21" cy="11" r="2.9" fill="none" stroke="currentColor" stroke-width="1.4"/>
      <circle cx="21" cy="25" r="2.9" fill="none" stroke="currentColor" stroke-width="1.4"/>
      <circle cx="33" cy="18" r="3.4" fill="currentColor"/>
    </svg>`,
    radial: `<svg class="layout-preset-svg" viewBox="0 0 42 36" aria-hidden="true">
      <circle cx="21" cy="18" r="11" fill="none" stroke="currentColor" stroke-opacity="0.22" stroke-dasharray="2 2"/>
      <circle cx="21" cy="18" r="3.5" fill="currentColor"/>
      <circle cx="21" cy="7" r="2.6" fill="none" stroke="currentColor" stroke-width="1.3"/>
      <circle cx="31" cy="22" r="2.6" fill="none" stroke="currentColor" stroke-width="1.3"/>
      <circle cx="11" cy="22" r="2.6" fill="none" stroke="currentColor" stroke-width="1.3"/>
    </svg>`,
    'compact-grid': `<svg class="layout-preset-svg" viewBox="0 0 42 36" aria-hidden="true">
      <rect x="8" y="8" width="7" height="7" rx="2" fill="currentColor"/>
      <rect x="17.5" y="8" width="7" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/>
      <rect x="27" y="8" width="7" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/>
      <rect x="8" y="20" width="7" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/>
      <rect x="17.5" y="20" width="7" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/>
      <rect x="27" y="20" width="7" height="7" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/>
    </svg>`,
  }

  function updateLayoutMenuBadge() {
    const el = $('menu-layout-badge')
    if (el) el.textContent = getLayoutPresetName(store.layoutSettings?.preset)
  }

  function renderLayoutSettingsForm(cfg) {
    const lay = normalizeLayoutSettings(cfg)
    draftPreset = lay.preset
    draftRootArr = lay.rootArrangement

    $('st-preset-grid').innerHTML = LAYOUT_PRESET_META.map(
      p => `<button type="button" class="layout-preset-card ${p.id === draftPreset ? 'active' : ''}" data-pick-preset="${esc(p.id)}">
        ${PRESET_SVGS[p.id] || ''}
        <span class="layout-preset-text">
          <span class="layout-preset-name">${esc(p.name)}</span>
          <span class="layout-preset-desc">${esc(p.desc)}</span>
        </span>
      </button>`
    ).join('')

    $('st-root-arrangement').innerHTML = ROOT_ARRANGEMENT_META.map(
      r => `<button type="button" class="${r.id === draftRootArr ? 'active' : ''}" data-pick-root="${esc(r.id)}">${esc(r.name)}</button>`
    ).join('')

    $('st-layout-spacing').value = String(lay.spacing)
    $('st-spacing-val').textContent = `${lay.spacing.toFixed(2)}×`
    $('st-layout-padding').value = String(lay.padding)
    $('st-padding-val').textContent = `${lay.padding.toFixed(2)}×`
    $('st-preserve-order').checked = lay.preserveOrder
    $('st-auto-layout-switch').checked = lay.autoLayoutOnSwitch
  }

  $('st-preset-grid').addEventListener('click', e => {
    const card = e.target.closest('button[data-pick-preset]')
    if (!card) return
    draftPreset = card.dataset.pickPreset
    $('st-preset-grid').querySelectorAll('.layout-preset-card').forEach(el => {
      el.classList.toggle('active', el.dataset.pickPreset === draftPreset)
    })
  })

  $('st-root-arrangement').addEventListener('click', e => {
    const btn = e.target.closest('button[data-pick-root]')
    if (!btn) return
    draftRootArr = btn.dataset.pickRoot
    $('st-root-arrangement').querySelectorAll('button').forEach(el => {
      el.classList.toggle('active', el.dataset.pickRoot === draftRootArr)
    })
  })

  $('st-layout-spacing').addEventListener('input', e => {
    $('st-spacing-val').textContent = `${Number(e.target.value).toFixed(2)}×`
  })
  $('st-layout-padding').addEventListener('input', e => {
    $('st-padding-val').textContent = `${Number(e.target.value).toFixed(2)}×`
  })

  $('st-layout-reset').addEventListener('click', () => {
    renderLayoutSettingsForm(DEFAULT_LAYOUT_SETTINGS)
  })

  function readLayoutForm() {
    return normalizeLayoutSettings({
      preset: draftPreset,
      rootArrangement: draftRootArr,
      spacing: Number($('st-layout-spacing').value),
      padding: Number($('st-layout-padding').value),
      preserveOrder: $('st-preserve-order').checked,
      autoLayoutOnSwitch: $('st-auto-layout-switch').checked,
    })
  }

  async function openSettingsDialog() {
    $('st-error').textContent = ''
    renderLayoutSettingsForm(store.layoutSettings)
    try {
      const cfg = await loadSettings()
      hasServerSettings = Boolean(cfg)
      if (cfg?.layout) {
        store.layoutSettings = normalizeLayoutSettings(cfg.layout)
        localStorage.setItem('mymind_layout_settings', JSON.stringify(store.layoutSettings))
        renderLayoutSettingsForm(store.layoutSettings)
        updateLayoutMenuBadge()
      }
      $('settings-dialog').showModal()
    } catch (err) {
      showToast(err.message)
    }
  }

  async function commitSettings(applyLayoutNow = false) {
    const nextLayout = readLayoutForm()
    store.layoutSettings = nextLayout
    localStorage.setItem('mymind_layout_settings', JSON.stringify(nextLayout))
    updateLayoutMenuBadge()

    if (hasServerSettings) {
      try {
        await saveSettings({ layout: nextLayout })
      } catch (err) {
        $('st-error').textContent = err.message
        return
      }
    }

    $('settings-dialog').close()
    if (applyLayoutNow) {
      ctx.autoLayoutAll(nextLayout)
    } else {
      recenterAll(store)
      onViewChanged()
      showToast(`已保存排版设置（当前预设：${getLayoutPresetName(nextLayout.preset)}）`)
    }
  }

  $('settings-form').addEventListener('submit', e => {
    e.preventDefault()
    void commitSettings(false)
  })
  $('st-save-and-apply').addEventListener('click', () => void commitSettings(true))

  // ---- 右上角「⋯」折叠菜单 ----
  const menuPop = $('menu-popover')
  $('btn-menu').addEventListener('click', e => {
    e.stopPropagation()
    $('menu-theme-btn').textContent = store.theme === 'dark' ? '切换浅色模式' : '切换深色模式'
    updateLayoutMenuBadge()
    menuPop.hidden = !menuPop.hidden
  })
  document.addEventListener('click', e => {
    if (!menuPop.hidden && !e.target.closest('.menu-wrap')) menuPop.hidden = true
  })
  menuPop.addEventListener('click', e => {
    const btn = e.target.closest('button[data-action]')
    if (!btn) return
    menuPop.hidden = true
    const action = btn.dataset.action
    if (action === 'new-root') openNodeDialog(null, null)
    else if (action === 'auto-layout') ctx.autoLayoutAll()
    else if (action === 'arrange-current') ctx.arrangeCurrentLevel()
    else if (action === 'fit-all') fitAll()
    else if (action === 'manage-spaces') openSpacesDialog()
    else if (action === 'toggle-theme') toggleTheme()
    else if (action === 'open-settings') void openSettingsDialog()
    else if (action === 'import-json') $('import-file').click()
    else if (action === 'export-json') ctx.exportJson()
  })

  updateLayoutMenuBadge()

  return {
    renderSpaceRail,
    renderGoalControls,
    renderBreadcrumbs,
    renderLevelRuler,
    renderInspector,
    openSearch,
    openNodeDialog,
    openSpacesDialog,
    openVisibilityDialog,
    restoreAllVisible,
    updateLayoutMenuBadge,
  }
}
