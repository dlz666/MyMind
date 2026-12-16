// MyMind 主入口：总装画布交互、60fps 渲染调度、Minimap 拖拽、快捷键与数据导入导出。

import {
  flushPendingSave,
  initSpaces,
  loadSpaceGraph,
  onSaveStatus,
  openAntigravitySession,
  openChatGptSession,
  saveGraphNow,
  scheduleSaveGraph,
} from './api.js'
import { cancelCameraMotion, createCamera, fitBounds, flyTo, screenToWorld, stepCamera, zoomAtScreenPoint } from './camera.js'
import { arrangeContainer, getActiveLevelIndex, getBreadcrumbPath, getGraphBounds, getLevelZoomTargets, recenterAll, recenterAncestors, syncLayout } from './layout.js'
import { hitTestScene, renderMainCanvas, renderMinimap } from './renderer.js'
import { applyGraphToStore, canSetParent, createStore, normalizeGraph, rebuildIndex, validateGraphClient } from './state.js'
import { createTreeView } from './tree-view.js'
import { geminiLink } from './gemini.js'
import { createUI, showToast } from './ui-panel.js'

const $ = id => document.getElementById(id)

async function boot() {
  const spaces = await initSpaces()
  const savedSpaceId = localStorage.getItem('mymind_active_space')
  const initialSpace = spaces.find(s => s.id === savedSpaceId) || spaces[0]
  const rawGraph = await loadSpaceGraph(initialSpace.id)
  const store = createStore(rawGraph, spaces, initialSpace.id)
  recenterAll(store)

  document.documentElement.dataset.theme = store.theme
  document.documentElement.dataset.preset = store.themePreset

  const canvas = $('map-canvas')
  const minimapCanvas = $('minimap-canvas')
  const treeContainer = $('tree-view')
  const cam = createCamera(store.graph.viewport)

  let viewMode = localStorage.getItem('mymind_view_mode') === 'tree' ? 'tree' : 'map'
  let lastScene = null
  let lastMinimap = null
  let rafId = null
  let needsDraw = true
  let hoveredNodeId = null
  let hoveredSessionKey = null
  let levelTargets = []

  // 保存状态柔和反馈
  let statusHideTimer = null
  onSaveStatus((status, msg) => {
    const el = $('save-status')
    clearTimeout(statusHideTimer)
    el.classList.remove('visible', 'error')
    if (status === 'saving') {
      el.textContent = '保存中…'
      el.classList.add('visible')
    } else if (status === 'saved') {
      el.textContent = msg || '已保存'
      el.classList.add('visible')
      statusHideTimer = setTimeout(() => el.classList.remove('visible'), 1800)
    } else if (status === 'error') {
      el.textContent = msg || '保存失败'
      el.classList.add('error')
      showToast(msg || '保存失败', 3600)
    }
  })

  function snapshotGraph() {
    store.graph.viewport = {
      x: Math.round(cam.x * 10) / 10,
      y: Math.round(cam.y * 10) / 10,
      zoom: Math.round(cam.zoom * 1000) / 1000,
    }
    return store.graph
  }

  function setViewMode(mode) {
    viewMode = mode === 'tree' ? 'tree' : 'map'
    localStorage.setItem('mymind_view_mode', viewMode)
    document.body.classList.toggle('mode-tree', viewMode === 'tree')
    treeContainer.hidden = viewMode !== 'tree'
    $('view-switch')
      .querySelectorAll('button[data-view]')
      .forEach(btn => btn.classList.toggle('active', btn.dataset.view === viewMode))
    if (viewMode === 'tree') {
      treeView.render(store)
    } else {
      requestDraw()
    }
  }

  $('view-switch').addEventListener('click', e => {
    const btn = e.target.closest('button[data-view]')
    if (btn) setViewMode(btn.dataset.view)
  })

  function requestDraw() {
    if (viewMode === 'tree') {
      treeView.render(store)
      return
    }
    needsDraw = true
    if (!rafId) rafId = requestAnimationFrame(tick)
  }

  function persistGraph() {
    scheduleSaveGraph(store.activeSpaceId, snapshotGraph, 260)
    requestDraw()
  }

  function applyPreset(preset) {
    store.themePreset = preset || 'stem'
    document.documentElement.dataset.preset = store.themePreset
    requestDraw()
  }

  let switchingSpace = false
  async function switchSpace(spaceId) {
    if (switchingSpace || !spaceId) return
    const target = store.spaces.find(s => s.id === spaceId)
    if (!target) return
    if (spaceId === store.activeSpaceId && store.graph.nodes) return
    switchingSpace = true
    try {
      await flushPendingSave()
      // 保存当前分区的最新视口
      if (store.spaces.some(s => s.id === store.activeSpaceId)) {
        await saveGraphNow(store.activeSpaceId, snapshotGraph()).catch(() => {})
      }
      const nextRaw = await loadSpaceGraph(target.id)
      store.activeSpaceId = target.id
      localStorage.setItem('mymind_active_space', target.id)
      applyGraphToStore(store, nextRaw)
      recenterAll(store)
      applyPreset(target.theme)
      hoveredNodeId = null
      hoveredSessionKey = null
      cancelCameraMotion(cam)
      ui.renderSpaceRail()
      ui.renderGoalControls()
      ui.renderInspector()
      if (store.graph.nodes.length) {
        fitAll(false)
      } else {
        Object.assign(cam, { x: 0, y: 0, zoom: 0.85 })
      }
      requestDraw()
    } catch (err) {
      showToast(`切换分区失败：${err.message}`)
    } finally {
      switchingSpace = false
    }
  }

  function fitAll(animate = true) {
    const bounds = getGraphBounds(store)
    fitBounds(cam, bounds, canvas.clientWidth, canvas.clientHeight, 96, animate)
    requestDraw()
  }

  function flyToNode(nodeId, closeFocus = false) {
    if (viewMode === 'tree') {
      treeView.expandAncestors(store, nodeId)
      treeView.render(store)
      const row = treeContainer.querySelector(`[data-tree-node="${CSS.escape(nodeId)}"]`)
      row?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    const node = store.byId.get(nodeId)
    const wp = store.worldPosOf.get(nodeId)
    if (!node || !wp) return
    const isContainer = (store.childrenOf.get(nodeId) || []).length > 0
    // 确保所有祖先容器都完全展开（screenR >= 220px），避免深层节点被外层遮挡
    let minAncestorZoom = 0.6
    let ancId = node.parentId
    while (ancId) {
      const anc = store.byId.get(ancId)
      if (!anc) break
      minAncestorZoom = Math.max(minAncestorZoom, 224 / Math.max(18, anc.radius))
      ancId = anc.parentId
    }
    const desiredScreenR = isContainer ? (closeFocus ? 250 : 230) : closeFocus ? 68 : 56
    const targetZoom = Math.max(minAncestorZoom, desiredScreenR / Math.max(14, node.radius))
    // 若右侧浮卡已打开，略向右偏移相机中心让目标节点稳稳居中在左侧剩余画布中央
    const inspectorOpen = !$('inspector').hidden
    const offsetWorldX = inspectorOpen ? 168 / targetZoom : 0
    flyTo(cam, wp.x + offsetWorldX, wp.y, targetZoom, 360)
    requestDraw()
  }

  function flyToLevel(idx) {
    const target = levelTargets[idx]
    if (!target) return
    if (idx === 0) {
      fitAll(true)
      return
    }
    // 如果当前选中了节点，以选中节点为中心平滑飞跃到该层级；否则以当前视口中心缩放
    const anchor = store.selectedId ? store.worldPosOf.get(store.selectedId) : null
    flyTo(cam, anchor ? anchor.x : cam.x, anchor ? anchor.y : cam.y, target.zoom, 360)
    requestDraw()
  }

  function arrangeCurrentLevel() {
    const path = getBreadcrumbPath(store, cam)
    const targetContainerId =
      store.selectedId && (store.childrenOf.get(store.selectedId) || []).length
        ? store.selectedId
        : path.length
          ? path[path.length - 1].id
          : null
    arrangeContainer(store, targetContainerId)
    persistGraph()
    const name = targetContainerId ? store.byId.get(targetContainerId)?.name : '顶层板块'
    showToast(`已局部整理「${name}」内部排布`)
  }

  function toggleTheme() {
    store.theme = store.theme === 'dark' ? 'light' : 'dark'
    localStorage.setItem('mymind_theme', store.theme)
    document.documentElement.dataset.theme = store.theme
    requestDraw()
  }

  function exportJson() {
    const sp = store.spaces.find(s => s.id === store.activeSpaceId)
    const suffix = sp ? `-${sp.name}` : ''
    const blob = new Blob([JSON.stringify(snapshotGraph(), null, 2)], { type: 'application/json' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = `MyMind${suffix}.json`
    link.click()
    URL.revokeObjectURL(link.href)
  }

  const ui = createUI({
    store,
    onGraphChanged: persistGraph,
    onViewChanged: requestDraw,
    flyToNode,
    flyToLevel,
    fitAll,
    arrangeCurrentLevel,
    toggleTheme,
    exportJson,
    switchSpace,
    applyPreset,
  })

  const treeView = createTreeView(treeContainer, {
    onSelectNode(nodeId) {
      store.selectedId = nodeId
      store.selectedSessionId = null
      ui.renderInspector()
      treeView.render(store)
    },
    onSelectSession(nodeId, sessionId) {
      store.selectedId = nodeId
      store.selectedSessionId = sessionId
      ui.renderInspector()
      treeView.render(store)
    },
    onCycleMastery(nodeId) {
      const node = store.byId.get(nodeId)
      if (!node || (store.childrenOf.get(nodeId) || []).length) return
      node.level = (node.level + 1) % 3
      rebuildIndex(store)
      ui.renderGoalControls()
      ui.renderInspector()
      persistGraph()
    },
    onLocateInMap(nodeId) {
      store.selectedId = nodeId
      store.selectedSessionId = null
      ui.renderInspector()
      setViewMode('map')
      flyToNode(nodeId, true)
    },
    onAddChild(parentId) {
      ui.openNodeDialog(null, parentId)
    },
    onNewRoot() {
      ui.openNodeDialog(null, null)
    },
    getContainerIds() {
      return store.graph.nodes
        .filter(n => (store.childrenOf.get(n.id) || []).length > 0)
        .map(n => n.id)
    },
    onLocalRedraw() {
      treeView.render(store)
    },
  })

  // 导入 JSON（仅替换当前分区，校验通过才落盘，失败保留原数据；自动兼容初版草稿格式）
  $('import-file').addEventListener('change', async () => {
    const file = $('import-file').files[0]
    $('import-file').value = ''
    if (!file) return
    let nextGraph
    try {
      const parsed = JSON.parse(await file.text())
      nextGraph = normalizeGraph(parsed)
      validateGraphClient(nextGraph)
      const spName = store.spaces.find(s => s.id === store.activeSpaceId)?.name || '当前分区'
      if (!confirm(`确认用导入的 ${nextGraph.nodes.length} 个节点替换「${spName}」？原数据会自动留存 .bak 备份。`)) {
        return
      }
      await saveGraphNow(store.activeSpaceId, nextGraph)
    } catch (err) {
      alert(`无法导入，原数据未更改。\n原因：${err.message || 'JSON 格式非法'}`)
      return
    }
    applyGraphToStore(store, nextGraph)
    recenterAll(store)
    ui.renderGoalControls()
    ui.renderInspector()
    fitAll(true)
    showToast('已成功导入到当前分区')
  })

  $('btn-home').addEventListener('click', () => fitAll(true))

  // 主渲染循环（静止时自动停帧，零后台耗电）
  function tick(now) {
    rafId = null
    const moving = stepCamera(cam, now)
    if (needsDraw || moving) {
      needsDraw = false
      lastScene = renderMainCanvas(canvas, store, cam, {
        hoveredNodeId,
        hoveredSessionKey,
        draggingNodeId: drag && drag.mode === 'node' && drag.moved ? drag.node.id : null,
      })
      if (!$('minimap-box').classList.contains('collapsed')) {
        lastMinimap = renderMinimap(minimapCanvas, store, cam, lastScene.width, lastScene.height)
      }
      levelTargets = getLevelZoomTargets(store, lastScene.width, lastScene.height)
      const activeIdx = getActiveLevelIndex(levelTargets, cam.zoom)
      ui.renderLevelRuler(levelTargets, activeIdx, cam.zoom)
      ui.renderBreadcrumbs(getBreadcrumbPath(store, cam))
    }
    if (moving || needsDraw) {
      rafId = requestAnimationFrame(tick)
    }
  }

  // ---- 画布指针交互（拖拽平移、惯性、节点自由拖拽、Alt 拖入换父级、点击 Session） ----
  let drag = null
  let spaceDown = false
  let lastClickTime = 0
  let lastClickTarget = null

  function getCanvasXY(e) {
    const rect = canvas.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.button !== 1) return
    canvas.setPointerCapture(e.pointerId)
    cancelCameraMotion(cam)
    const pt = getCanvasXY(e)
    const hit = spaceDown || e.button === 1 ? null : hitTestScene(lastScene, pt.x, pt.y)

    if (hit && hit.type === 'node') {
      const wp = store.worldPosOf.get(hit.node.id) || { x: hit.node.x, y: hit.node.y }
      drag = {
        mode: 'node',
        node: hit.node,
        hitKind: hit.kind,
        startX: pt.x,
        startY: pt.y,
        origWorldX: wp.x,
        origWorldY: wp.y,
        moved: false,
      }
      canvas.classList.add('grabbing')
      return
    }

    if (hit && hit.type === 'session') {
      drag = {
        mode: 'session',
        node: hit.node,
        session: hit.session,
        startX: pt.x,
        startY: pt.y,
        moved: false,
      }
      return
    }

    drag = {
      mode: 'pan',
      startX: pt.x,
      startY: pt.y,
      lastX: pt.x,
      lastY: pt.y,
      lastTime: performance.now(),
      vx: 0,
      vy: 0,
      moved: false,
    }
    canvas.classList.add('grabbing')
  })

  canvas.addEventListener('pointermove', e => {
    const pt = getCanvasXY(e)
    if (!drag) {
      const hit = spaceDown ? null : hitTestScene(lastScene, pt.x, pt.y)
      const nextHovNode = hit && hit.type === 'node' ? hit.node.id : null
      const nextHovSess = hit && hit.type === 'session' ? hit.key : null
      canvas.classList.toggle('pointer', Boolean(hit))
      if (nextHovNode !== hoveredNodeId || nextHovSess !== hoveredSessionKey) {
        hoveredNodeId = nextHovNode
        hoveredSessionKey = nextHovSess
        requestDraw()
      }
      return
    }

    const dx = pt.x - drag.startX
    const dy = pt.y - drag.startY
    if (Math.hypot(dx, dy) > 4) drag.moved = true

    if (drag.mode === 'pan') {
      const stepX = pt.x - drag.lastX
      const stepY = pt.y - drag.lastY
      const now = performance.now()
      const dt = Math.max(8, now - drag.lastTime)
      cam.x -= stepX / cam.zoom
      cam.y -= stepY / cam.zoom
      drag.vx = drag.vx * 0.45 + (stepX / dt) * 16 * 0.55
      drag.vy = drag.vy * 0.45 + (stepY / dt) * 16 * 0.55
      drag.lastX = pt.x
      drag.lastY = pt.y
      drag.lastTime = now
      requestDraw()
      return
    }

    if (drag.mode === 'node' && drag.moved) {
      // 按世界坐标 1:1 紧跟光标，同时逐帧连续贴合祖先圆心与半径，全程零跳变
      const targetWX = drag.origWorldX + dx / cam.zoom
      const targetWY = drag.origWorldY + dy / cam.zoom
      const parentW = drag.node.parentId
        ? store.worldPosOf.get(drag.node.parentId) || { x: 0, y: 0 }
        : { x: 0, y: 0 }
      drag.node.x = targetWX - parentW.x
      drag.node.y = targetWY - parentW.y
      recenterAncestors(store, drag.node.parentId, false)
      requestDraw()
    }
  })

  canvas.addEventListener('pointerup', e => {
    if (!drag) return
    const cur = drag
    drag = null
    canvas.classList.remove('grabbing')
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId)

    const now = performance.now()

    if (cur.mode === 'pan') {
      if (cur.moved) {
        cam.vx = cur.vx
        cam.vy = cur.vy
        scheduleSaveGraph(store.activeSpaceId, snapshotGraph, 800)
        requestDraw()
      } else {
        // 单击空白画布：收起右侧浮卡，回归 100% 纯净视野
        if (store.selectedId || store.selectedSessionId) {
          store.selectedId = null
          store.selectedSessionId = null
          ui.renderInspector()
          requestDraw()
        }
      }
      return
    }

    if (cur.mode === 'session') {
      const key = `s:${cur.node.id}:${cur.session.id}`
      const isDouble = lastClickTarget === key && now - lastClickTime < 340
      lastClickTarget = key
      lastClickTime = now

      store.selectedId = cur.node.id
      store.selectedSessionId = cur.session.id
      ui.renderInspector()
      requestDraw()

      if (isDouble) {
        if (cur.session.provider === 'gemini') {
          const link = geminiLink(cur.session.url)
          if (link) window.open(link.url, '_blank', 'noopener,noreferrer')
        } else if (cur.session.provider === 'antigravity') {
          void openAntigravitySession({ sessionId: cur.session.sessionId, project: cur.session.project })
            .then(r => showToast(r.message))
            .catch(err => showToast(err.message))
        } else {
          void openChatGptSession({ url: cur.session.url, openDesktop: !cur.session.url })
            .then(r => showToast(r.message))
            .catch(err => showToast(err.message))
        }
      }
      return
    }

    if (cur.mode === 'node') {
      if (cur.moved) {
        const prevParentId = cur.node.parentId
        // 按住 Alt 拖放时，可更换所属父容器（带包含环校验）
        if (e.altKey) {
          const pt = getCanvasXY(e)
          const wp = screenToWorld(cam, pt.x, pt.y, canvas.clientWidth, canvas.clientHeight)
          let dropContainer = null
          let bestRadius = Infinity
          for (const candidate of store.graph.nodes) {
            if (candidate.id === cur.node.id) continue
            if (!canSetParent(store, cur.node.id, candidate.id)) continue
            const cp = store.worldPosOf.get(candidate.id)
            if (!cp) continue
            if (Math.hypot(wp.x - cp.x, wp.y - cp.y) <= candidate.radius && candidate.radius < bestRadius) {
              dropContainer = candidate
              bestRadius = candidate.radius
            }
          }
          const nextParentId = dropContainer ? dropContainer.id : null
          if (nextParentId !== cur.node.parentId) {
            const oldWorld = store.worldPosOf.get(cur.node.id)
            const newParentWorld = nextParentId ? store.worldPosOf.get(nextParentId) : { x: 0, y: 0 }
            cur.node.parentId = nextParentId
            cur.node.x = Math.round(oldWorld.x - newParentWorld.x)
            cur.node.y = Math.round(oldWorld.y - newParentWorld.y)
            rebuildIndex(store)
            recenterAncestors(store, prevParentId)
            showToast(dropContainer ? `已移入「${dropContainer.name}」` : '已移至顶层')
          }
        }
        recenterAncestors(store, cur.node.parentId, true)
        if (!cur.node.parentId) {
          cur.node.x = Math.round(cur.node.x * 10) / 10
          cur.node.y = Math.round(cur.node.y * 10) / 10
        }
        persistGraph()
        return
      }

      const key = `n:${cur.node.id}`
      const isDouble = lastClickTarget === key && now - lastClickTime < 340
      lastClickTarget = key
      lastClickTime = now

      store.selectedId = cur.node.id
      store.selectedSessionId = null
      ui.renderInspector()
      requestDraw()

      if (isDouble) {
        flyToNode(cur.node.id, true)
      }
    }
  })

  // 光标锚点丝滑滚轮/触控板缩放
  canvas.addEventListener(
    'wheel',
    e => {
      e.preventDefault()
      const pt = getCanvasXY(e)
      // 兼顾鼠标滚轮与触控板细腻双指缩放
      const intensity = e.ctrlKey ? 0.008 : 0.0014
      const clampedDelta = Math.max(-180, Math.min(180, e.deltaY))
      const factor = Math.exp(-clampedDelta * intensity)
      zoomAtScreenPoint(cam, factor, pt.x, pt.y, canvas.clientWidth, canvas.clientHeight)
      requestDraw()
    },
    { passive: false }
  )

  // Minimap 点击与拖框导航
  let miniDragging = false
  function panFromMinimap(e) {
    if (!lastMinimap) return
    const rect = minimapCanvas.getBoundingClientRect()
    const target = lastMinimap.toWorld(e.clientX - rect.left, e.clientY - rect.top)
    cancelCameraMotion(cam)
    cam.x = target.x
    cam.y = target.y
    requestDraw()
  }
  minimapCanvas.addEventListener('pointerdown', e => {
    miniDragging = true
    minimapCanvas.setPointerCapture(e.pointerId)
    panFromMinimap(e)
  })
  minimapCanvas.addEventListener('pointermove', e => {
    if (miniDragging) panFromMinimap(e)
  })
  minimapCanvas.addEventListener('pointerup', e => {
    miniDragging = false
    if (minimapCanvas.hasPointerCapture(e.pointerId)) minimapCanvas.releasePointerCapture(e.pointerId)
  })

  // 全局快捷键
  window.addEventListener('keydown', e => {
    const tag = document.activeElement?.tagName
    const editing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      ui.openSearch()
      return
    }
    if (e.code === 'Space' && !editing) {
      spaceDown = true
      return
    }
    if (e.key === 'Escape') {
      if (document.querySelector('dialog[open]')) return
      if (store.selectedSessionId) {
        store.selectedSessionId = null
        ui.renderInspector()
        requestDraw()
      } else if (store.selectedId) {
        store.selectedId = null
        ui.renderInspector()
        requestDraw()
      } else if (store.activeGoalId) {
        store.activeGoalId = null
        ui.renderGoalControls()
        requestDraw()
      }
      return
    }
    if (editing) return
    if (e.key.toLowerCase() === 't' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      setViewMode(viewMode === 'tree' ? 'map' : 'tree')
    } else if (e.key === '0') {
      if (viewMode === 'map') fitAll(true)
    } else if (e.key === '=' || e.key === '+') {
      zoomAtScreenPoint(cam, 1.28, canvas.clientWidth / 2, canvas.clientHeight / 2, canvas.clientWidth, canvas.clientHeight)
      requestDraw()
    } else if (e.key === '-') {
      zoomAtScreenPoint(cam, 1 / 1.28, canvas.clientWidth / 2, canvas.clientHeight / 2, canvas.clientWidth, canvas.clientHeight)
      requestDraw()
    }
  })

  window.addEventListener('keyup', e => {
    if (e.code === 'Space') spaceDown = false
  })

  new ResizeObserver(() => requestDraw()).observe(canvas)
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => requestDraw())
  }

  ui.renderSpaceRail()
  ui.renderGoalControls()
  ui.renderInspector()
  // 首次打开平滑适应全图并同步当前视图模式
  fitAll(false)
  setViewMode(viewMode)
  requestDraw()
}

void boot()
