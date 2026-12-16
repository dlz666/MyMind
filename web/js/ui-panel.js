// 极简悬浮 UI 管理：左上胶囊、层级尺、右侧按需节点详情卡、附着 Session 绑定器与本地讲解速览。

import {
  createSpace,
  deleteSpace,
  fetchAntigravitySessions,
  loadSettings,
  openAntigravitySession,
  openChatGptSession,
  previewAntigravitySession,
  previewChatGptSession,
  previewGeminiSession,
  readGeminiShare,
  readChatGptShare,
  saveSettings,
  updateSpace,
} from './api.js'
import { arrangeContainer, findSlotForNewNode, recenterAncestors, syncLayout } from './layout.js'
import { createGeminiPicker, geminiLink } from './gemini.js'
import { createChatGptPicker, shareLink } from './chatgpt-picker.js'
import { THEME_META } from './renderer.js'
import {
  canSetParent,
  getAncestors,
  getGoalAnalysis,
  LEVEL_LABELS,
  rebuildIndex,
  removeNodeAndSubtree,
  sessionTag,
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

// 轻量安全文本格式化（支持代码块、行内代码与换行）
function formatSafeMarkdown(text) {
  const parts = String(text || '').split(/```(?:[\w+-]*\n)?([\s\S]*?)```/g)
  let html = ''
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      html += `<pre>${esc(parts[i].trim())}</pre>`
    } else {
      const safe = esc(parts[i])
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\n/g, '<br>')
      html += safe
    }
  }
  return html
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
      spaceTrigger.innerHTML = `<span class="sp-badge">${esc(cur.icon || cur.name[0])}</span>
        <span class="sp-cur-name">${esc(cur.name)}</span>
        <span class="sp-caret">▾</span>`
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
            <span class="sp-opt-theme">${esc(themeLabel(sp.theme))}</span>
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
          <label class="sp-label-toggle" title="在左侧栏显示下方小字">
            <input type="checkbox" class="sp-edit-show-label" ${sp.showLabel ? 'checked' : ''}>
            <span>小字</span>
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

  // 左上主线聚焦切换器
  function renderGoalControls() {
    const sel = $('goal-select')
    const cur = store.activeGoalId || ''
    const opts = ['<option value="">全部图谱</option>']
    for (const g of store.graph.goals) {
      opts.push(`<option value="${esc(g.id)}" ${g.id === cur ? 'selected' : ''}>主线 · ${esc(g.name)}</option>`)
    }
    sel.innerHTML = opts.join('')

    const info = store.activeGoalId ? getGoalAnalysis(store, store.activeGoalId) : null
    $('btn-goal-clear').hidden = !info
    const nextBtn = $('btn-goal-next')
    if (info) {
      const first = info.nextSteps[0]
      nextBtn.hidden = false
      nextBtn.textContent = first
        ? `${info.mastered}/${info.total} · 下一步：${first.name}`
        : `${info.mastered}/${info.total} · 已全部点亮`
      nextBtn.onclick = () => {
        if (first) {
          store.selectedId = first.id
          store.selectedSessionId = null
          renderInspector()
          flyToNode(first.id, true)
        }
      }
    } else {
      nextBtn.hidden = true
    }
  }

  $('goal-select').addEventListener('change', () => {
    store.activeGoalId = $('goal-select').value || null
    renderGoalControls()
    onViewChanged()
  })

  $('btn-goal-clear').addEventListener('click', () => {
    store.activeGoalId = null
    renderGoalControls()
    onViewChanged()
  })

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

  // 右侧按需浮卡：节点详情 vs 讲解 Session 速览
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

    const activeSession = store.selectedSessionId
      ? node.sessions.find(s => s.id === store.selectedSessionId)
      : null

    if (activeSession) {
      $('inspector-node').hidden = true
      $('inspector-session').hidden = false
      void renderSessionPreview(node, activeSession)
      return
    }

    $('inspector-session').hidden = true
    $('inspector-node').hidden = false

    const ancestors = getAncestors(store, node.id).slice(0, -1)
    $('node-path').textContent = ancestors.length ? ancestors.map(a => a.name).join(' / ') : '顶层板块'
    $('node-title').textContent = node.name

    const stat = store.statsOf.get(node.id)
    const state = store.effectiveStateOf.get(node.id)

    if (stat?.isContainer) {
      $('leaf-mastery-box').hidden = true
      $('container-summary-box').hidden = false
      $('container-count').textContent = `${stat.mastered} / ${stat.total} 已点亮`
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

    // 附着的 AI 讲解 Session
    const sessBox = $('node-sessions')
    if (!node.sessions.length) {
      sessBox.innerHTML = '<div class="sub-hint">暂无附着讲解，可点击右上「+ 绑定讲解」挂接 Antigravity、ChatGPT 或 Gemini 对话。</div>'
    } else {
      sessBox.innerHTML = node.sessions
        .map(s => {
          const tag = sessionTag(s)
          const sub = s.summary || s.project || s.projectName || s.updatedAt || s.url || s.sessionId
          return `<div class="session-card" data-open-session="${esc(s.id)}">
            <span class="provider-tag">${tag}</span>
            <div class="session-card-main">
              <div class="session-card-title">${esc(s.title)}</div>
              <div class="session-card-sub">${esc(sub)}</div>
            </div>
            <button class="icon-btn" data-unbind-session="${esc(s.id)}" title="移除绑定">×</button>
          </div>`
        })
        .join('')
    }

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
    store.selectedSessionId = null
    renderInspector()
    onViewChanged()
  })
  $('btn-close-session').addEventListener('click', () => {
    store.selectedId = null
    store.selectedSessionId = null
    renderInspector()
    onViewChanged()
  })
  $('btn-back-to-node').addEventListener('click', () => {
    store.selectedSessionId = null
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

  $('node-sessions').addEventListener('click', e => {
    const unbind = e.target.closest('button[data-unbind-session]')
    const node = store.byId.get(store.selectedId)
    if (!node) return
    if (unbind) {
      e.stopPropagation()
      const sid = unbind.dataset.unbindSession
      node.sessions = node.sessions.filter(s => s.id !== sid)
      if (store.selectedSessionId === sid) store.selectedSessionId = null
      rebuildIndex(store)
      renderInspector()
      onGraphChanged()
      return
    }
    const card = e.target.closest('[data-open-session]')
    if (card) {
      store.selectedSessionId = card.dataset.openSession
      renderInspector()
      onViewChanged()
    }
  })

  $('inspector-node').addEventListener('click', e => {
    const jump = e.target.closest('[data-jump]')
    if (jump) {
      const targetId = jump.dataset.jump
      store.selectedId = targetId
      store.selectedSessionId = null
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

  // 附着 Session 本地讲解速览与跳回原工具
  async function renderSessionPreview(node, session) {
    const isAg = session.provider === 'antigravity'
    const isGemini = session.provider === 'gemini'
    const gemLink = isGemini && geminiLink(session.url)
    const share = gemLink?.public ? gemLink : !isAg && shareLink(session.url)
    const projectOnly = !share && !isAg && !session.sessionId && (!session.url || session.projectUrl === session.url)
    const provider = isGemini ? 'GEMINI' : isAg ? 'ANTIGRAVITY' : 'CHATGPT'
    $('pv-provider').textContent = provider + (share ? ' · 分享' : '')
    $('pv-time').textContent = session.updatedAt || ''
    $('pv-title').textContent = session.title || 'AI 讲解'
    $('pv-project').textContent = isAg
      ? `项目：${session.project || '默认项目'} · ID: ${session.sessionId.slice(0, 8)}…`
      : session.projectName
        ? `ChatGPT Project：${session.projectName}`
        : session.url || 'ChatGPT 会话'

    const sumEl = $('pv-summary')
    sumEl.value = session.summary || ''
    sumEl.oninput = () => {
      session.summary = sumEl.value
      onGraphChanged()
    }

    const actions = $('pv-actions')
    if (isAg) {
      actions.innerHTML = `
        <button class="primary-btn" id="pv-open-ag-desktop">在 Antigravity 打开</button>
        <button class="subtle-btn" id="pv-open-ag-term">终端 agy 续聊</button>
        <button class="subtle-btn" id="pv-copy-id">复制 ID</button>
      `
      $('pv-open-ag-desktop').onclick = async () => {
        try {
          if (navigator.clipboard && session.sessionId) {
            await navigator.clipboard.writeText(session.sessionId).catch(() => {})
          }
          const res = await openAntigravitySession({
            sessionId: session.sessionId,
            project: session.project,
            mode: 'desktop',
          })
          showToast(res.message)
        } catch (err) {
          showToast(err.message)
        }
      }
      $('pv-open-ag-term').onclick = async () => {
        try {
          const res = await openAntigravitySession({
            sessionId: session.sessionId,
            project: session.project,
            mode: 'terminal',
          })
          showToast(res.message)
        } catch (err) {
          showToast(err.message)
        }
      }
      $('pv-copy-id').onclick = async () => {
        await navigator.clipboard?.writeText(session.sessionId).catch(() => {})
        showToast('已复制会话 ID')
      }
    } else {
      actions.innerHTML = `
        ${session.url ? `<button class="primary-btn" id="pv-open-gpt-url">${share ? '打开分享页' : projectOnly ? '打开项目' : '打开对话'}</button>` : ''}
        ${!projectOnly && session.projectUrl ? '<button class="subtle-btn" id="pv-open-project">所属项目</button>' : ''}
        ${share ? '<button class="subtle-btn" id="pv-read-share">读取并缓存</button>'
          : isGemini ? '' : '<button class="subtle-btn" id="pv-open-gpt-app">打开桌面端</button>'}
      `
      const projectBtn = $('pv-open-project')
      if (projectBtn) projectBtn.onclick = () => openChatGptSession({ url: session.projectUrl }).catch(err => showToast(err.message))
      const urlBtn = $('pv-open-gpt-url')
      if (urlBtn) {
        urlBtn.onclick = async () => {
          try {
            if (isGemini) {
              if (gemLink) window.open(gemLink.url, '_blank', 'noopener,noreferrer')
              return
            }
            const res = await openChatGptSession({ url: session.url, openDesktop: false })
            showToast(res.message)
          } catch (err) {
            showToast(err.message)
          }
        }
      }
      if (share) $('pv-read-share').onclick = async e => {
        const button = e.currentTarget
        button.disabled = true
        try {
          const reader = isGemini ? readGeminiShare : readChatGptShare
          const data = await reader(share.url)
          if (store.selectedId !== node.id || store.selectedSessionId !== session.id) return
          if (isGemini) session.sessionId = data.sessionId
          if (data.title && (session.title === 'ChatGPT 讲解' || session.title.startsWith('分享对话 · ') || session.title.startsWith('Gemini · '))) {
            session.title = data.title
          }
          if (isGemini || data.title) onGraphChanged()
          showToast(data.count ? '已更新本机缓存' : '未读到正文，仍可打开分享页。')
          renderInspector()
        } catch (err) {
          showToast(err.message)
        } finally {
          button.disabled = false
        }
      }
      if (!share && !isGemini) $('pv-open-gpt-app').onclick = async () => {
        try {
          const res = await openChatGptSession({ openDesktop: true })
          showToast(res.message)
        } catch (err) {
          showToast(err.message)
        }
      }
    }

    const box = $('pv-transcript')
    if (isGemini && !share) {
      $('pv-msg-count').textContent = ''
      box.textContent = '私人对话请在已登录 Gemini 的浏览器中打开。可在上方填写摘录。'
      return
    }
    if (projectOnly) {
      $('pv-msg-count').textContent = ''
      box.textContent = session.url ? '已绑定整个项目。若要速览具体对话，请再绑定项目中的会话。'
        : '此项目没有可用链接。可在本地 AI 设置中配置项目网址后重新绑定。'
      return
    }
    $('pv-msg-count').textContent = '加载中…'
    box.innerHTML = '<div class="sub-hint">正在读取本地讲解记录…</div>'

    try {
      const id = isGemini ? session.sessionId : share?.id || session.sessionId
      const preview = isGemini ? previewGeminiSession : isAg ? previewAntigravitySession : previewChatGptSession
      const res = id ? await preview(id) : { messages: [] }

      // 防止异步返回时用户已切换别的节点/会话
      if (store.selectedId !== node.id || store.selectedSessionId !== session.id) return

      const msgs = res.messages || []
      if (share && msgs.length) $('pv-read-share').textContent = '更新缓存'
      $('pv-msg-count').textContent = msgs.length ? `${msgs.length} 条记录` : ''
      if (!msgs.length) {
        if (share) {
          box.textContent = '已绑定分享链接。可打开分享页，或点击「读取并缓存」尝试保存公开正文。'
          return
        }
        box.innerHTML = isAg
          ? '<div class="sub-hint">未在本地 brain 目录找到该会话的文字 transcript，可点击上方按钮直接跳回 Antigravity 查看。</div>'
          : '<div class="sub-hint">ChatGPT 对话托管于云端，可点上方按钮直接打开原会话；或在「本地 AI 设置」指定导出包开启离线速览。</div>'
        return
      }

      box.innerHTML = msgs
        .slice(-30)
        .map(
          m => `<div class="msg ${m.role === 'user' ? 'user' : 'assistant'}">
            <div class="msg-role">${m.role === 'user' ? '提问' : 'AI 讲解'}</div>
            <div>${formatSafeMarkdown(m.text.slice(0, 2200) + (m.text.length > 2200 ? '\n…（已截断，点上方按钮查看完整会话）' : ''))}</div>
          </div>`
        )
        .join('')
    } catch (err) {
      $('pv-msg-count').textContent = ''
      box.innerHTML = `<div class="sub-hint">读取失败：${esc(err.message)}</div>`
    }
  }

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
          sessions: [],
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
      store.selectedSessionId = null
      dlg.close()
      renderInspector()
      renderGoalControls()
      onGraphChanged()
      if (!editNode) flyToNode(targetNode.id, true)
    }

    dlg.showModal()
    $('nf-name').focus()
  }

  // ---- 绑定 AI 讲解 Session 弹窗 ----
  let agCache = null
  const gpt = createChatGptPicker(store, esc)
  const gemini = createGeminiPicker(store, esc)
  let pickedAgSession = null
  let activeTab = 'antigravity'
  let agFilterRaf = 0
  let binderLoadSeq = 0

  function switchBinderTab(tab) {
    activeTab = tab
    $('session-dialog').querySelectorAll('.tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tab)
    })
    $('tab-antigravity').hidden = tab !== 'antigravity'
    $('tab-chatgpt').hidden = tab !== 'chatgpt'
    $('tab-gemini').hidden = tab !== 'gemini'
    if (tab === 'gemini') void gemini.refresh()
    else if (tab === 'chatgpt') void gpt.refresh()
    else void loadAntigravity()
    $('sf-error').textContent = ''
  }

  $('session-dialog').querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      if (activeTab !== btn.dataset.tab) switchBinderTab(btn.dataset.tab)
      localStorage.setItem('mymind_binder_tab', activeTab)
      if (activeTab === 'chatgpt') $('gpt-url').focus()
      if (activeTab === 'gemini') $('gem-url').focus()
    })
  })

  // 链接粘贴到默认标签时也能识别 Gemini。
  $('gpt-url').addEventListener('input', () => {
    if (!geminiLink($('gpt-url').value)) return
    $('gem-url').value = $('gpt-url').value
    $('gpt-url').value = ''
    switchBinderTab('gemini')
    $('gem-url').dispatchEvent(new Event('input'))
    $('gem-url').focus()
  })

  function markPickerSelected(listEl, activeBtn) {
    listEl.querySelector('.picker-item.selected')?.classList.remove('selected')
    activeBtn?.classList.add('selected')
  }

  function sessionsSignature(sessions) {
    return (sessions || []).map(s => `${s.id}:${s.modified || ''}:${s.title || ''}`).join('\n')
  }

  function renderAgPickerList(query = '') {
    const q = query.trim().toLowerCase()
    const list = (agCache?.sessions || []).filter(
      s => !q || (s._searchText ?? `${s.title}\n${s.id}`.toLowerCase()).includes(q)
    )
    const box = $('ag-session-list')
    if (!list.length) {
      box.innerHTML = '<div class="sub-hint" style="padding:8px">未匹配到本机 Antigravity 会话</div>'
      return
    }
    box.innerHTML = list
      .slice(0, 80)
      .map(
        s => `<button type="button" class="picker-item ${pickedAgSession?.id === s.id ? 'selected' : ''}" data-ag-id="${esc(s.id)}">
          <div style="min-width:0;flex:1">
            <div class="picker-title">${esc(s.title)}</div>
            <div class="picker-meta">${esc(s.id.slice(0, 8))} · ${s.hasTranscript ? '可速览记录' : '仅元数据'}</div>
          </div>
          <span class="picker-meta">${esc(s.modified)}</span>
        </button>`
      )
      .join('')
  }

  $('ag-search').addEventListener('input', e => {
    const val = e.target.value
    cancelAnimationFrame(agFilterRaf)
    agFilterRaf = requestAnimationFrame(() => renderAgPickerList(val))
  })
  $('ag-session-list').addEventListener('click', e => {
    const btn = e.target.closest('[data-ag-id]')
    if (!btn) return
    pickedAgSession = (agCache?.sessions || []).find(s => s.id === btn.dataset.agId) || null
    markPickerSelected($('ag-session-list'), btn)
  })

  function hydrateAntigravity(agRes, prevAgSig = '') {
    for (const s of agRes.sessions || []) {
      s._searchText = `${s.title || ''}\n${s.id || ''}`.toLowerCase()
    }
    agCache = agRes

    $('ag-hint').textContent = agRes.cliWarning
      ? `提示：${agRes.cliWarning}（已自动读取本地目录 ${agRes.sessions.length} 条记录）`
      : `已读取本机 ${agRes.sessions.length} 条 Antigravity 会话`

    const projSel = $('ag-project')
    const prevProj = prevAgSig ? projSel.value : ''
    const projects = agRes.projects || ['MyMind']
    const activeProj = projects.includes(prevProj) ? prevProj : agRes.defaultProject
    projSel.innerHTML = projects
      .map(p => `<option value="${esc(p)}" ${p === activeProj ? 'selected' : ''}>项目：${esc(p)}</option>`)
      .join('')

    const nextAgSig = sessionsSignature(agRes.sessions)
    if (!prevAgSig || nextAgSig !== prevAgSig) {
      const box = $('ag-session-list')
      const prevScroll = prevAgSig ? box.scrollTop : 0
      renderAgPickerList($('ag-search').value)
      if (prevScroll) box.scrollTop = prevScroll
    }
  }

  function openSessionBinder() {
    const node = store.byId.get(store.selectedId)
    if (!node) return
    pickedAgSession = null
    gpt.reset()
    gemini.reset()
    $('session-dialog-title').textContent = `为「${node.name}」绑定 AI 讲解`
    $('ag-search').value = ''
    $('ag-custom-title').value = ''
    $('sf-error').textContent = ''
    const previous = localStorage.getItem('mymind_binder_tab')
    switchBinderTab(['gemini', 'antigravity'].includes(previous) ? previous : 'chatgpt')

    $('session-dialog').showModal()
    if (activeTab === 'chatgpt') $('gpt-url').focus()
    if (activeTab === 'gemini') $('gem-url').focus()
  }

  async function loadAntigravity() {
    const hadCache = Boolean(agCache)
    const prevAgSig = hadCache ? sessionsSignature(agCache.sessions) : ''
    if (hadCache) {
      hydrateAntigravity(agCache)
    } else {
      $('ag-hint').textContent = ''
      $('ag-session-list').innerHTML = '<div class="sub-hint" style="padding:8px">正在读取本机 Antigravity 会话…</div>'
    }

    const dlg = $('session-dialog')
    const seq = ++binderLoadSeq
    $('ag-session-list').scrollTop = 0

    try {
      const agRes = await fetchAntigravitySessions()
      if (seq !== binderLoadSeq) return
      if (!dlg.open) {
        agCache = agRes
        return
      }
      hydrateAntigravity(agRes, prevAgSig)
    } catch (err) {
      if (seq === binderLoadSeq && !hadCache) $('ag-hint').textContent = `读取失败：${err.message}`
    }
  }

  $('btn-bind-session').addEventListener('click', openSessionBinder)

  $('sf-confirm').addEventListener('click', () => {
    const node = store.byId.get(store.selectedId)
    if (!node) return
    if (activeTab === 'antigravity') {
      if (!pickedAgSession) {
        $('sf-error').textContent = '请先在列表中选择一条 Antigravity 会话'
        return
      }
      const title = $('ag-custom-title').value.trim() || pickedAgSession.title
      const newSess = {
        id: uid('s'),
        provider: 'antigravity',
        sessionId: pickedAgSession.id,
        url: '',
        project: $('ag-project').value || '',
        projectName: '',
        title,
        summary: '',
        updatedAt: pickedAgSession.modified || '',
      }
      node.sessions.push(newSess)
      rebuildIndex(store)
      $('session-dialog').close()
      renderInspector()
      onGraphChanged()
      showToast(`已绑定讲解「${title}」`)
      return
    }

    let binding
    try {
      binding = activeTab === 'gemini' ? gemini.binding() : gpt.binding()
    } catch (err) {
      $('sf-error').textContent = err.message
      return
    }
    const duplicate = node.sessions.some(s => {
      if (s.provider !== binding.provider) return false
      if (binding.url && s.url === binding.url) return true
      if (binding.provider === 'gemini') {
        return s.sessionId === binding.sessionId || geminiLink(s.url)?.id === geminiLink(binding.url).id
      }
      if (binding.sessionId) return (shareLink(s.url)?.id || s.sessionId) === binding.sessionId
      return !s.sessionId && binding.projectId && s.projectId === binding.projectId
    })
    if (duplicate) {
      $('sf-error').textContent = '这条记录已经绑定到当前节点'
      return
    }
    const newSess = { id: uid('s'), ...binding }
    node.sessions.push(newSess)
    rebuildIndex(store)
    $('session-dialog').close()
    renderInspector()
    onGraphChanged()
    showToast(`已绑定「${binding.title}」`)
  })

  // ---- 快速搜索弹窗 (Ctrl+K) ----
  function renderSearchResults(q = '') {
    const query = q.trim().toLowerCase()
    const items = []
    for (const n of store.graph.nodes) {
      if (!query || n.name.toLowerCase().includes(query) || n.note.toLowerCase().includes(query)) {
        const path = getAncestors(store, n.id)
          .slice(0, -1)
          .map(a => a.name)
          .join(' / ')
        items.push({ kind: 'node', node: n, title: n.name, sub: path || '顶层板块' })
      }
      for (const s of n.sessions) {
        if (query && [s.title, s.summary, s.projectName, s.sessionId, s.projectId, s.url].some(v => v?.toLowerCase().includes(query))) {
          items.push({
            kind: 'session',
            node: n,
            session: s,
            title: `${sessionTag(s)} · ${s.title}`,
            sub: `附着于 ${n.name}`,
          })
        }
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
      : '<div class="sub-hint" style="padding:10px">没有匹配的知识点或讲解</div>'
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
    store.selectedId = item.node.id
    store.selectedSessionId = item.kind === 'session' ? item.session.id : null
    renderInspector()
    flyToNode(item.node.id, true)
    onViewChanged()
  })

  // ---- 学习主线管理弹窗 ----
  function renderGoalsDialog() {
    const listBox = $('goals-list')
    listBox.innerHTML = store.graph.goals.length
      ? store.graph.goals
          .map(g => {
            const info = getGoalAnalysis(store, g.id)
            return `<div class="goal-row">
              <div>
                <div style="font-weight:600">${esc(g.name)}</div>
                <div class="sub-hint">已点亮 ${info?.mastered || 0} / ${info?.total || 0}</div>
              </div>
              <div class="row-actions">
                <button type="button" class="subtle-btn" data-focus-goal="${esc(g.id)}">聚焦</button>
                <button type="button" class="icon-btn" data-del-goal="${esc(g.id)}" title="删除主线">×</button>
              </div>
            </div>`
          })
          .join('')
      : '<div class="sub-hint">暂无学习主线</div>'

    $('gf-targets').innerHTML = store.graph.nodes
      .map(n => `<label><input type="checkbox" value="${esc(n.id)}">${esc(n.name)}</label>`)
      .join('')
  }

  $('goals-list').addEventListener('click', e => {
    const focusBtn = e.target.closest('[data-focus-goal]')
    if (focusBtn) {
      store.activeGoalId = focusBtn.dataset.focusGoal
      $('goals-dialog').close()
      renderGoalControls()
      onViewChanged()
      return
    }
    const delBtn = e.target.closest('[data-del-goal]')
    if (delBtn) {
      const gid = delBtn.dataset.delGoal
      store.graph.goals = store.graph.goals.filter(g => g.id !== gid)
      if (store.activeGoalId === gid) store.activeGoalId = null
      renderGoalsDialog()
      renderGoalControls()
      onGraphChanged()
    }
  })

  $('goal-form').addEventListener('submit', e => {
    e.preventDefault()
    const name = $('gf-name').value.trim()
    const targetNodeIds = Array.from($('gf-targets').querySelectorAll(':checked'), el => el.value)
    if (!name || !targetNodeIds.length) {
      $('gf-error').textContent = '请输入主线名称并至少勾选一个目标节点'
      return
    }
    $('gf-error').textContent = ''
    const goal = { id: uid('goal'), name, color: null, targetNodeIds, note: '' }
    store.graph.goals.push(goal)
    store.activeGoalId = goal.id
    $('gf-name').value = ''
    renderGoalsDialog()
    renderGoalControls()
    onGraphChanged()
  })

  // ---- 本地 AI 设置弹窗 ----
  let settings
  $('gpt-settings').onclick = async () => {
    await openSettingsDialog()
    if ($('settings-dialog').open) $('st-gpt-export').focus()
  }
  async function openSettingsDialog() {
    $('st-error').textContent = ''
    try {
      const cfg = await loadSettings()
      if (!cfg) {
        showToast('请通过 python server.py 启动本地服务以编辑 AI 设置')
        return
      }
      settings = cfg
      $('st-ag-project').value = cfg.antigravity?.defaultProject || ''
      $('st-ag-mode').value = cfg.antigravity?.openMode || 'desktop'
      $('st-ag-dir').value = cfg.antigravity?.dataDir || '~/.gemini/antigravity'
      $('st-gpt-export').value = cfg.chatgpt?.exportJsonPath || ''
      $('st-gpt-projects').value = (cfg.chatgpt?.projects || [])
        .map(p => `${p.name} | ${p.url}`)
        .join('\n')
      $('settings-dialog').showModal()
    } catch (err) {
      showToast(err.message)
    }
  }

  $('settings-form').addEventListener('submit', async e => {
    e.preventDefault()
    const projects = $('st-gpt-projects')
      .value.split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        const [name, url] = line.split('|').map(s => s.trim())
        return { name: name || 'ChatGPT', url: url || '' }
      })
    const payload = {
      antigravity: {
        ...settings.antigravity,
        dataDir: $('st-ag-dir').value.trim() || '~/.gemini/antigravity',
        defaultProject: $('st-ag-project').value.trim() || 'MyMind',
        openMode: $('st-ag-mode').value,
      },
      chatgpt: {
        ...settings.chatgpt,
        exportJsonPath: $('st-gpt-export').value.trim(),
        projects,
      },
    }
    try {
      await saveSettings(payload)
      $('settings-dialog').close()
      if ($('session-dialog').open && activeTab === 'chatgpt') {
        gpt.reset()
        void gpt.refresh()
      }
      showToast('已保存本地 AI 设置')
    } catch (err) {
      $('st-error').textContent = err.message
    }
  })

  // ---- 右上角「⋯」折叠菜单 ----
  const menuPop = $('menu-popover')
  $('btn-menu').addEventListener('click', e => {
    e.stopPropagation()
    $('menu-theme-btn').textContent = store.theme === 'dark' ? '切换浅色模式' : '切换深色模式'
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
    else if (action === 'arrange-current') ctx.arrangeCurrentLevel()
    else if (action === 'fit-all') fitAll()
    else if (action === 'manage-goals') {
      renderGoalsDialog()
      $('goals-dialog').showModal()
    } else if (action === 'manage-spaces') openSpacesDialog()
    else if (action === 'toggle-theme') toggleTheme()
    else if (action === 'ai-settings') void openSettingsDialog()
    else if (action === 'import-json') $('import-file').click()
    else if (action === 'export-json') ctx.exportJson()
  })

  return {
    renderSpaceRail,
    renderGoalControls,
    renderBreadcrumbs,
    renderLevelRuler,
    renderInspector,
    openSearch,
    openNodeDialog,
    openSpacesDialog,
  }
}
