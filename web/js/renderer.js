// Canvas 2D 单色明暗矢量地图渲染引擎：任意深度 LOD、聚合连线、最底层节点附着 Session 胶囊与 Minimap。

import { clamp, worldToScreen } from './camera.js'
import { getGraphBounds } from './layout.js'
import { getGoalAnalysis } from './state.js'

// 干脆的 LOD 切换阈值：折叠态全程保持清晰不发淡，跨过临界点直接展开子节点，消除空洞半透帧
const T_OPEN = 162
const T_CHILD_FULL = 176

// 字体映射：英文数字优先 Computer Modern Roman / Typewriter，中文按用途分宋体、黑体、楷体
const FONT_BODY = '"CMRoman", "SimSun", "NSimSun", serif'
const FONT_HEADING = '"CMRoman", "SimHei", sans-serif'
const FONT_SUBTITLE = '"CMRoman", "KaiTi", "STKaiti", serif'
const FONT_MONO = '"CMTypewriter", "Consolas", monospace'

export const THEME_META = [
  { id: 'stem', name: '理工蓝图', desc: '点阵底纹 · 透明正圆 · 冷石/石墨' },
  { id: 'humanities', name: '人文宣纸', desc: '书页细横纹 · 书框圆角 · 宣纸/松烟墨' },
  { id: 'arts', name: '艺廊画册', desc: '纯净展墙 · 锐角展签 · 石膏白/美术馆黑' },
  { id: 'minimal', name: '极简素纸', desc: '无底纹 · 纯中性黑白' },
]

const THEME_PRESETS = {
  stem: {
    gridStyle: 'dots',
    containerShape: 'circle',
    cardRadius: 12,
    containerRadius: 16,
    headerFont: FONT_BODY,
    light: {
      bg: '#f4f5f8',
      dot: 'rgba(116, 126, 146, 0.28)',
      territoryBorder: 'rgba(24, 30, 42, 0.19)',
      territoryDimBorder: 'rgba(84, 94, 114, 0.14)',
      headerBg: '#f9fafc',
      cardMasteredBg: '#ffffff',
      cardLearningBg: '#fbfcfd',
      cardUnlockedBg: '#f5f7fa',
      cardLockedBg: '#eceff4',
      cardLitBg: '#ffffff',
      cardLitBorder: 'rgba(16, 20, 28, 0.86)',
      cardLearningBorder: 'rgba(38, 46, 58, 0.56)',
      cardUnlockedBorder: 'rgba(64, 74, 90, 0.42)',
      cardLockedBorder: 'rgba(104, 116, 134, 0.30)',
      ink: '#12161e',
      inkMid: '#2b3444',
      inkDim: '#4d5768',
      muted: '#646e80',
      glowMastered: 'rgba(15, 23, 42, 0.12)',
      glowBlurMastered: 14,
      glowOffsetYMastered: 3,
      shadowSel: 'rgba(15, 23, 42, 0.15)',
      edgeLit: 'rgba(18, 22, 30, 0.72)',
      edgeMid: 'rgba(50, 58, 72, 0.44)',
      edgeDim: 'rgba(92, 104, 124, 0.30)',
      edgeFocus: 'rgba(12, 16, 22, 0.90)',
      related: 'rgba(76, 86, 106, 0.34)',
      relatedFocus: 'rgba(18, 22, 30, 0.72)',
      pillBg: '#ffffff',
      pillBorder: 'rgba(20, 24, 31, 0.24)',
      pillActiveBg: '#141820',
      pillActiveInk: '#ffffff',
      selectionRing: 'rgba(16, 20, 28, 0.92)',
      selectionHalo: 'rgba(18, 22, 30, 0.09)',
      progressTrack: 'rgba(20, 24, 31, 0.11)',
      progressFill: 'rgba(18, 22, 30, 0.84)',
      miniViewport: 'rgba(18, 22, 30, 0.76)',
      miniViewportFill: 'rgba(18, 22, 30, 0.07)',
    },
    dark: {
      bg: '#11141a',
      dot: 'rgba(176, 190, 216, 0.16)',
      territoryBorder: 'rgba(226, 235, 252, 0.24)',
      territoryDimBorder: 'rgba(165, 178, 204, 0.14)',
      headerBg: '#181c25',
      cardMasteredBg: '#2b3446',
      cardLearningBg: '#202736',
      cardUnlockedBg: '#1c222f',
      cardLockedBg: '#181d28',
      cardLitBg: '#202736',
      cardLitBorder: 'rgba(255, 255, 255, 0.92)',
      cardLearningBorder: 'rgba(222, 232, 250, 0.68)',
      cardUnlockedBorder: 'rgba(192, 204, 226, 0.50)',
      cardLockedBorder: 'rgba(166, 178, 204, 0.38)',
      ink: '#ffffff',
      inkMid: '#e2e8f4',
      inkDim: '#c6d0e2',
      muted: '#94a0b6',
      glowMastered: 'rgba(232, 242, 255, 0.25)',
      glowBlurMastered: 16,
      glowOffsetYMastered: 0,
      shadowSel: 'rgba(240, 246, 255, 0.24)',
      edgeLit: 'rgba(240, 246, 255, 0.74)',
      edgeMid: 'rgba(196, 206, 226, 0.44)',
      edgeDim: 'rgba(148, 160, 184, 0.28)',
      edgeFocus: 'rgba(255, 255, 255, 0.94)',
      related: 'rgba(172, 184, 208, 0.34)',
      relatedFocus: 'rgba(238, 244, 255, 0.78)',
      pillBg: '#1d2330',
      pillBorder: 'rgba(228, 236, 252, 0.28)',
      pillActiveBg: '#f4f7fc',
      pillActiveInk: '#11141a',
      selectionRing: 'rgba(255, 255, 255, 0.94)',
      selectionHalo: 'rgba(236, 244, 255, 0.14)',
      progressTrack: 'rgba(240, 245, 255, 0.16)',
      progressFill: 'rgba(248, 251, 255, 0.90)',
      miniViewport: 'rgba(242, 247, 255, 0.82)',
      miniViewportFill: 'rgba(242, 247, 255, 0.10)',
    },
  },
  humanities: {
    gridStyle: 'ruled',
    containerShape: 'frame',
    cardRadius: 7,
    containerRadius: 10,
    headerFont: FONT_BODY,
    light: {
      bg: '#f5f0e6',
      dot: 'rgba(130, 112, 86, 0.13)',
      territoryBorder: 'rgba(66, 52, 34, 0.22)',
      territoryDimBorder: 'rgba(116, 100, 78, 0.15)',
      headerBg: '#fbf7ee',
      cardMasteredBg: '#fffdf8',
      cardLearningBg: '#faf5ea',
      cardUnlockedBg: '#f2ebdd',
      cardLockedBg: '#eae2d2',
      cardLitBg: '#fffdf8',
      cardLitBorder: 'rgba(38, 30, 20, 0.84)',
      cardLearningBorder: 'rgba(68, 56, 40, 0.56)',
      cardUnlockedBorder: 'rgba(98, 84, 64, 0.42)',
      cardLockedBorder: 'rgba(132, 116, 94, 0.32)',
      ink: '#231e18',
      inkMid: '#3f362b',
      inkDim: '#645849',
      muted: '#7a6d5c',
      glowMastered: 'rgba(56, 42, 22, 0.11)',
      glowBlurMastered: 14,
      glowOffsetYMastered: 3,
      shadowSel: 'rgba(56, 42, 22, 0.16)',
      edgeLit: 'rgba(42, 34, 24, 0.72)',
      edgeMid: 'rgba(84, 70, 52, 0.44)',
      edgeDim: 'rgba(124, 108, 86, 0.30)',
      edgeFocus: 'rgba(30, 24, 16, 0.92)',
      related: 'rgba(110, 94, 72, 0.36)',
      relatedFocus: 'rgba(42, 34, 24, 0.76)',
      pillBg: '#fffdf8',
      pillBorder: 'rgba(56, 44, 28, 0.25)',
      pillActiveBg: '#2a231b',
      pillActiveInk: '#fdf9f1',
      selectionRing: 'rgba(35, 28, 20, 0.92)',
      selectionHalo: 'rgba(42, 34, 24, 0.09)',
      progressTrack: 'rgba(42, 34, 24, 0.11)',
      progressFill: 'rgba(42, 34, 24, 0.82)',
      miniViewport: 'rgba(42, 34, 24, 0.76)',
      miniViewportFill: 'rgba(42, 34, 24, 0.07)',
    },
    dark: {
      bg: '#121518',
      dot: 'rgba(220, 216, 206, 0.055)',
      territoryBorder: 'rgba(234, 228, 216, 0.24)',
      territoryDimBorder: 'rgba(168, 174, 184, 0.15)',
      headerBg: '#191d22',
      cardMasteredBg: '#2b323c',
      cardLearningBg: '#20262e',
      cardUnlockedBg: '#1b2027',
      cardLockedBg: '#171b21',
      cardLitBg: '#20262e',
      cardLitBorder: 'rgba(248, 240, 224, 0.92)',
      cardLearningBorder: 'rgba(224, 218, 206, 0.66)',
      cardUnlockedBorder: 'rgba(190, 192, 198, 0.48)',
      cardLockedBorder: 'rgba(156, 162, 172, 0.36)',
      ink: '#faf5ec',
      inkMid: '#e2dfd8',
      inkDim: '#c2c5cc',
      muted: '#949aa4',
      glowMastered: 'rgba(248, 238, 218, 0.24)',
      glowBlurMastered: 16,
      glowOffsetYMastered: 0,
      shadowSel: 'rgba(248, 240, 224, 0.24)',
      edgeLit: 'rgba(246, 238, 224, 0.74)',
      edgeMid: 'rgba(198, 198, 202, 0.44)',
      edgeDim: 'rgba(148, 154, 164, 0.28)',
      edgeFocus: 'rgba(255, 250, 240, 0.94)',
      related: 'rgba(176, 180, 188, 0.34)',
      relatedFocus: 'rgba(244, 236, 222, 0.78)',
      pillBg: '#1e232a',
      pillBorder: 'rgba(238, 232, 220, 0.28)',
      pillActiveBg: '#f5eee0',
      pillActiveInk: '#121518',
      selectionRing: 'rgba(250, 244, 232, 0.94)',
      selectionHalo: 'rgba(248, 238, 218, 0.14)',
      progressTrack: 'rgba(242, 236, 226, 0.16)',
      progressFill: 'rgba(248, 242, 230, 0.90)',
      miniViewport: 'rgba(248, 242, 230, 0.82)',
      miniViewportFill: 'rgba(248, 242, 230, 0.10)',
    },
  },
  arts: {
    gridStyle: 'none',
    containerShape: 'circle',
    cardRadius: 4,
    containerRadius: 6,
    headerFont: FONT_SUBTITLE,
    light: {
      bg: '#f5f3ef',
      dot: 'transparent',
      territoryBorder: 'rgba(28, 25, 22, 0.20)',
      territoryDimBorder: 'rgba(98, 92, 84, 0.14)',
      headerBg: '#faf8f5',
      cardMasteredBg: '#ffffff',
      cardLearningBg: '#fbfaf7',
      cardUnlockedBg: '#f3f1ec',
      cardLockedBg: '#eae7e1',
      cardLitBg: '#ffffff',
      cardLitBorder: 'rgba(20, 18, 16, 0.88)',
      cardLearningBorder: 'rgba(54, 50, 46, 0.56)',
      cardUnlockedBorder: 'rgba(84, 79, 73, 0.42)',
      cardLockedBorder: 'rgba(122, 116, 108, 0.30)',
      ink: '#171513',
      inkMid: '#36322e',
      inkDim: '#5b5650',
      muted: '#736d66',
      glowMastered: 'rgba(24, 20, 16, 0.11)',
      glowBlurMastered: 16,
      glowOffsetYMastered: 4,
      shadowSel: 'rgba(24, 20, 16, 0.15)',
      edgeLit: 'rgba(24, 22, 20, 0.72)',
      edgeMid: 'rgba(66, 62, 57, 0.44)',
      edgeDim: 'rgba(112, 106, 98, 0.30)',
      edgeFocus: 'rgba(16, 14, 12, 0.92)',
      related: 'rgba(94, 88, 80, 0.34)',
      relatedFocus: 'rgba(24, 22, 20, 0.74)',
      pillBg: '#ffffff',
      pillBorder: 'rgba(24, 22, 20, 0.24)',
      pillActiveBg: '#171513',
      pillActiveInk: '#faf8f5',
      selectionRing: 'rgba(20, 18, 16, 0.94)',
      selectionHalo: 'rgba(24, 22, 20, 0.08)',
      progressTrack: 'rgba(24, 22, 20, 0.11)',
      progressFill: 'rgba(24, 22, 20, 0.84)',
      miniViewport: 'rgba(24, 22, 20, 0.76)',
      miniViewportFill: 'rgba(24, 22, 20, 0.07)',
    },
    dark: {
      bg: '#0e0f12',
      dot: 'transparent',
      territoryBorder: 'rgba(236, 240, 248, 0.22)',
      territoryDimBorder: 'rgba(164, 170, 184, 0.14)',
      headerBg: '#16181d',
      cardMasteredBg: '#262932',
      cardLearningBg: '#1c1f26',
      cardUnlockedBg: '#171a20',
      cardLockedBg: '#14161b',
      cardLitBg: '#1c1f26',
      cardLitBorder: 'rgba(255, 255, 255, 0.94)',
      cardLearningBorder: 'rgba(224, 228, 238, 0.66)',
      cardUnlockedBorder: 'rgba(190, 196, 210, 0.48)',
      cardLockedBorder: 'rgba(158, 165, 180, 0.36)',
      ink: '#ffffff',
      inkMid: '#e4e7ef',
      inkDim: '#c6cbd6',
      muted: '#949aa8',
      glowMastered: 'rgba(255, 255, 255, 0.24)',
      glowBlurMastered: 18,
      glowOffsetYMastered: 0,
      shadowSel: 'rgba(255, 255, 255, 0.24)',
      edgeLit: 'rgba(244, 246, 252, 0.74)',
      edgeMid: 'rgba(196, 202, 214, 0.44)',
      edgeDim: 'rgba(148, 154, 168, 0.28)',
      edgeFocus: 'rgba(255, 255, 255, 0.96)',
      related: 'rgba(174, 180, 194, 0.34)',
      relatedFocus: 'rgba(240, 244, 250, 0.78)',
      pillBg: '#1a1d24',
      pillBorder: 'rgba(236, 240, 248, 0.28)',
      pillActiveBg: '#f6f7fa',
      pillActiveInk: '#0e0f12',
      selectionRing: 'rgba(255, 255, 255, 0.96)',
      selectionHalo: 'rgba(255, 255, 255, 0.14)',
      progressTrack: 'rgba(240, 244, 252, 0.16)',
      progressFill: 'rgba(250, 252, 255, 0.92)',
      miniViewport: 'rgba(244, 246, 252, 0.82)',
      miniViewportFill: 'rgba(244, 246, 252, 0.10)',
    },
  },
  minimal: {
    gridStyle: 'none',
    containerShape: 'circle',
    cardRadius: 10,
    containerRadius: 14,
    headerFont: FONT_BODY,
    light: {
      bg: '#fafafa',
      dot: 'transparent',
      territoryBorder: 'rgba(24, 24, 24, 0.18)',
      territoryDimBorder: 'rgba(90, 90, 90, 0.13)',
      headerBg: '#ffffff',
      cardMasteredBg: '#ffffff',
      cardLearningBg: '#fcfcfc',
      cardUnlockedBg: '#f6f6f6',
      cardLockedBg: '#efefef',
      cardLitBg: '#ffffff',
      cardLitBorder: 'rgba(16, 16, 16, 0.88)',
      cardLearningBorder: 'rgba(48, 48, 48, 0.56)',
      cardUnlockedBorder: 'rgba(78, 78, 78, 0.42)',
      cardLockedBorder: 'rgba(118, 118, 118, 0.30)',
      ink: '#141414',
      inkMid: '#333333',
      inkDim: '#595959',
      muted: '#707070',
      glowMastered: 'rgba(0, 0, 0, 0.10)',
      glowBlurMastered: 14,
      glowOffsetYMastered: 3,
      shadowSel: 'rgba(0, 0, 0, 0.14)',
      edgeLit: 'rgba(20, 20, 20, 0.72)',
      edgeMid: 'rgba(60, 60, 60, 0.44)',
      edgeDim: 'rgba(105, 105, 105, 0.30)',
      edgeFocus: 'rgba(10, 10, 10, 0.92)',
      related: 'rgba(90, 90, 90, 0.34)',
      relatedFocus: 'rgba(20, 20, 20, 0.74)',
      pillBg: '#ffffff',
      pillBorder: 'rgba(20, 20, 20, 0.24)',
      pillActiveBg: '#141414',
      pillActiveInk: '#ffffff',
      selectionRing: 'rgba(16, 16, 16, 0.92)',
      selectionHalo: 'rgba(20, 20, 20, 0.08)',
      progressTrack: 'rgba(20, 20, 20, 0.11)',
      progressFill: 'rgba(20, 20, 20, 0.84)',
      miniViewport: 'rgba(20, 20, 20, 0.76)',
      miniViewportFill: 'rgba(20, 20, 20, 0.07)',
    },
    dark: {
      bg: '#101012',
      dot: 'transparent',
      territoryBorder: 'rgba(240, 240, 244, 0.22)',
      territoryDimBorder: 'rgba(168, 168, 176, 0.14)',
      headerBg: '#17171a',
      cardMasteredBg: '#2a2a30',
      cardLearningBg: '#202025',
      cardUnlockedBg: '#1b1b20',
      cardLockedBg: '#16161a',
      cardLitBg: '#202025',
      cardLitBorder: 'rgba(255, 255, 255, 0.92)',
      cardLearningBorder: 'rgba(224, 224, 232, 0.64)',
      cardUnlockedBorder: 'rgba(192, 192, 202, 0.48)',
      cardLockedBorder: 'rgba(160, 160, 172, 0.36)',
      ink: '#ffffff',
      inkMid: '#e2e2e8',
      inkDim: '#c2c2cc',
      muted: '#9696a2',
      glowMastered: 'rgba(240, 240, 255, 0.24)',
      glowBlurMastered: 16,
      glowOffsetYMastered: 0,
      shadowSel: 'rgba(244, 244, 255, 0.24)',
      edgeLit: 'rgba(244, 244, 248, 0.74)',
      edgeMid: 'rgba(198, 198, 208, 0.44)',
      edgeDim: 'rgba(148, 148, 160, 0.28)',
      edgeFocus: 'rgba(255, 255, 255, 0.94)',
      related: 'rgba(176, 176, 188, 0.34)',
      relatedFocus: 'rgba(240, 240, 246, 0.78)',
      pillBg: '#1d1d22',
      pillBorder: 'rgba(240, 240, 245, 0.28)',
      pillActiveBg: '#f4f4f5',
      pillActiveInk: '#101012',
      selectionRing: 'rgba(255, 255, 255, 0.94)',
      selectionHalo: 'rgba(244, 244, 250, 0.14)',
      progressTrack: 'rgba(244, 244, 248, 0.16)',
      progressFill: 'rgba(248, 248, 252, 0.90)',
      miniViewport: 'rgba(244, 244, 248, 0.82)',
      miniViewportFill: 'rgba(244, 244, 248, 0.10)',
    },
  },
}

function resolveTheme(store) {
  const preset = THEME_PRESETS[store.themePreset] || THEME_PRESETS.stem
  const mode = store.theme === 'dark' ? 'dark' : 'light'
  return { ...preset, ...preset[mode] }
}

function hexToRgba(hex, alpha) {
  if (!hex || hex[0] !== '#' || (hex.length !== 7 && hex.length !== 4)) return null
  let r, g, b
  if (hex.length === 7) {
    r = parseInt(hex.slice(1, 3), 16)
    g = parseInt(hex.slice(3, 5), 16)
    b = parseInt(hex.slice(5, 7), 16)
  } else {
    r = parseInt(hex[1] + hex[1], 16)
    g = parseInt(hex[2] + hex[2], 16)
    b = parseInt(hex[3] + hex[3], 16)
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rad, y)
  ctx.arcTo(x + w, y, x + w, y + h, rad)
  ctx.arcTo(x + w, y + h, x, y + h, rad)
  ctx.arcTo(x, y + h, x, y, rad)
  ctx.arcTo(x, y, x + w, y, rad)
  ctx.closePath()
}

function truncateText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxWidth) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, Math.max(1, lo)) + '…'
}

function drawAdaptiveBackdrop(ctx, cam, w, h, theme) {
  if (theme.gridStyle === 'none') return

  if (theme.gridStyle === 'ruled') {
    // 人文宣纸：自适应书页细横纹，保留温润典籍手稿感
    let step = 44 * cam.zoom
    while (step < 28) step *= 2
    while (step > 72) step /= 2
    const offsetY = ((-cam.y * cam.zoom + h / 2) % step + step) % step
    ctx.strokeStyle = theme.dot
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let y = offsetY; y < h; y += step) {
      const py = Math.round(y) + 0.5
      ctx.moveTo(0, py)
      ctx.lineTo(w, py)
    }
    ctx.stroke()
    return
  }

  if (theme.gridStyle === 'crosshair') {
    // 艺廊画册：大间距极淡策展十字准星，极高留白
    let step = 96 * cam.zoom
    while (step < 64) step *= 2
    while (step > 156) step /= 2
    const offsetX = ((-cam.x * cam.zoom + w / 2) % step + step) % step
    const offsetY = ((-cam.y * cam.zoom + h / 2) % step + step) % step
    ctx.strokeStyle = theme.dot
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = offsetX; x < w; x += step) {
      const px = Math.round(x) + 0.5
      for (let y = offsetY; y < h; y += step) {
        const py = Math.round(y) + 0.5
        ctx.moveTo(px - 3, py)
        ctx.lineTo(px + 3, py)
        ctx.moveTo(px, py - 3)
        ctx.lineTo(px, py + 3)
      }
    }
    ctx.stroke()
    return
  }

  // 理工蓝图：自适应倍频数学点阵
  let step = 36 * cam.zoom
  while (step < 24) step *= 2
  while (step > 68) step /= 2

  const offsetX = ((-cam.x * cam.zoom + w / 2) % step + step) % step
  const offsetY = ((-cam.y * cam.zoom + h / 2) % step + step) % step

  ctx.fillStyle = theme.dot
  for (let x = offsetX; x < w; x += step) {
    for (let y = offsetY; y < h; y += step) {
      ctx.fillRect(Math.round(x), Math.round(y), 1.5, 1.5)
    }
  }
}

function drawStatusGlyph(ctx, x, y, r, state, theme, isContainer, ratio) {
  ctx.save()
  if (isContainer) {
    // 容器极简环形进度
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.strokeStyle = theme.progressTrack
    ctx.lineWidth = 2
    ctx.stroke()
    if (ratio > 0) {
      ctx.beginPath()
      ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio)
      ctx.strokeStyle = theme.progressFill
      ctx.lineWidth = 2
      ctx.stroke()
    }
    ctx.restore()
    return
  }

  if (state === 'mastered') {
    // 点亮实心圆 + 极简对勾
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fillStyle = theme.ink
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(x - r * 0.42, y + r * 0.04)
    ctx.lineTo(x - r * 0.1, y + r * 0.36)
    ctx.lineTo(x + r * 0.44, y - r * 0.34)
    ctx.strokeStyle = theme.cardMasteredBg
    ctx.lineWidth = 1.7
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke()
  } else if (state === 'learning') {
    // 半亮半圆
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.strokeStyle = theme.ink
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(x, y - r)
    ctx.arc(x, y, r, -Math.PI / 2, Math.PI / 2, true)
    ctx.closePath()
    ctx.fillStyle = theme.ink
    ctx.fill()
  } else if (state === 'unlocked') {
    // 当前可学前沿：清晰空心圆 + 中心轻点
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.strokeStyle = theme.ink
    ctx.lineWidth = 1.4
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(x, y, r * 0.32, 0, Math.PI * 2)
    ctx.fillStyle = theme.ink
    ctx.fill()
  } else {
    // 待解锁：淡暗空心圆
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.strokeStyle = theme.muted
    ctx.lineWidth = 1.2
    ctx.stroke()
  }
  ctx.restore()
}

export function renderMainCanvas(canvas, store, cam, uiState = {}) {
  const rect = canvas.getBoundingClientRect()
  const w = Math.max(1, rect.width)
  const h = Math.max(1, rect.height)
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
  const needW = Math.round(w * dpr)
  const needH = Math.round(h * dpr)
  if (canvas.width !== needW || canvas.height !== needH) {
    canvas.width = needW
    canvas.height = needH
  }

  const ctx = canvas.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  const theme = resolveTheme(store)
  ctx.fillStyle = theme.bg
  ctx.fillRect(0, 0, w, h)
  drawAdaptiveBackdrop(ctx, cam, w, h, theme)

  if (!store.graph.nodes.length) {
    ctx.save()
    ctx.font = `400 15px ${FONT_SUBTITLE}`
    ctx.fillStyle = theme.muted
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('空白独立分区 · 点击右上角「⋯」新建第一个顶层板块', w / 2, h / 2)
    ctx.restore()
    return { hitNodes: [], hitSessions: [], width: w, height: h }
  }

  const goalInfo = store.activeGoalId ? getGoalAnalysis(store, store.activeGoalId) : null
  const focusIds = goalInfo ? goalInfo.focusIds : null
  const selectedId = store.selectedId
  const hoveredId = uiState.hoveredNodeId || null
  const hoveredSessionKey = uiState.hoveredSessionKey || null
  const selectedSessionId = store.selectedSessionId

  // 拖拽子节点时锁定其祖先容器保持展开，防止在缩放临界点附近拖回时大圆突然合拢
  const pinnedOpenIds = new Set()
  if (uiState.draggingNodeId) {
    let cur = store.byId.get(uiState.draggingNodeId)
    while (cur && cur.parentId) {
      pinnedOpenIds.add(cur.parentId)
      cur = store.byId.get(cur.parentId)
    }
  }

  // 收集当前帧可见项、折叠映射与命中区域
  const territories = []
  const cards = []
  const sessionPills = []
  const repOf = new Map() // nodeId -> 当前可见的代表节点 ID（用于边聚合）
  const repCenter = new Map() // repId -> { x, y, halfW, halfH, isTerritory }

  function mapSubtreeRep(nodeId, repId) {
    repOf.set(nodeId, repId)
    for (const c of store.childrenOf.get(nodeId) || []) {
      mapSubtreeRep(c.id, repId)
    }
  }

  function measureCardWidth(node, isContainer, sr) {
    ctx.font = `400 ${isContainer ? 14.5 : 13.5}px ${FONT_BODY}`
    const textW = ctx.measureText(node.name).width
    const extra = (isContainer ? 52 : 44) + (node.color ? 12 : 0) + (node.sessions.length ? 22 : 0)
    const minW = isContainer ? 124 : 98
    const maxW = isContainer ? 224 : 204
    const ideal = Math.max(minW, Math.min(maxW, textW + extra))
    return clamp(Math.max(ideal, sr * (isContainer ? 1.15 : 1.5)), minW, maxW)
  }

  function collect(node, parentFade, depth) {
    const wp = store.worldPosOf.get(node.id)
    if (!wp) return
    const sp = worldToScreen(cam, wp.x, wp.y, w, h)
    const sr = node.radius * cam.zoom

    // 粗略视口裁剪（保留一定边距以免连线突然消失）
    const margin = Math.max(240, sr + 120)
    const inView = sp.x + margin >= 0 && sp.x - margin <= w && sp.y + margin >= 0 && sp.y - margin <= h

    const children = store.childrenOf.get(node.id) || []
    const isContainer = children.length > 0
    const focusAlpha = !focusIds || focusIds.has(node.id) ? 1 : 0.24

    if (!isContainer) {
      repOf.set(node.id, node.id)
      const cardW = measureCardWidth(node, false, sr)
      const cardH = clamp(sr * 0.82, 34, 46)
      repCenter.set(node.id, { x: sp.x, y: sp.y, halfW: cardW / 2, halfH: cardH / 2, isTerritory: false })
      if (inView) {
        cards.push({
          node,
          x: sp.x,
          y: sp.y,
          w: cardW,
          h: cardH,
          sr,
          isContainer: false,
          fade: parentFade * focusAlpha,
          depth,
        })
      }
      return
    }

    // 干脆的层级切换：sr < T_OPEN 时折叠卡始终保持 100% 清晰；跨过 T_OPEN 立即展开并清晰呈现子节点，绝不出现发灰半透空窗
    const forceOpen = pinnedOpenIds.has(node.id)
    if (sr < T_OPEN && !forceOpen) {
      mapSubtreeRep(node.id, node.id)
      const cardW = measureCardWidth(node, true, sr)
      const cardH = clamp(sr * 0.52, 52, 72)
      repCenter.set(node.id, { x: sp.x, y: sp.y, halfW: cardW / 2, halfH: cardH / 2, isTerritory: false })
      if (inView) {
        cards.push({
          node,
          x: sp.x,
          y: sp.y,
          w: cardW,
          h: cardH,
          sr,
          isContainer: true,
          fade: parentFade * focusAlpha,
          depth,
        })
      }
      return
    }

    const childFade = forceOpen ? 1 : 0.65 + 0.35 * clamp((sr - T_OPEN) / (T_CHILD_FULL - T_OPEN), 0, 1)
    const territoryAlpha = forceOpen ? 1 : 0.72 + 0.28 * clamp((sr - T_OPEN) / (T_CHILD_FULL - T_OPEN), 0, 1)

    // 展开态：先画领地，再递归子节点
    repOf.set(node.id, node.id)
    repCenter.set(node.id, { x: sp.x, y: sp.y, halfW: sr * 0.75, halfH: sr * 0.75, isTerritory: true })
    if (inView) {
      territories.push({
        node,
        x: sp.x,
        y: sp.y,
        sr,
        openRatio: territoryAlpha,
        fade: parentFade * focusAlpha,
        depth,
        showHeader: true,
      })
    }

    if (childFade > 0.04) {
      for (const child of children) {
        collect(child, parentFade * childFade, depth + 1)
      }
    }
  }

  for (const root of store.childrenOf.get(null) || []) {
    collect(root, 1, 0)
  }

  const hitNodes = []
  const hitSessions = []

  // 1. 绘制展开的板块领地轮廓（透明底 + 极细圆环，保留背景点阵通透质感）
  for (const t of territories) {
    const { node, x, y, sr, openRatio, fade } = t
    const lit = store.litOf.get(node.id) ?? 0.66
    const stat = store.statsOf.get(node.id)
    const isSelected = node.id === selectedId
    const isHovered = node.id === hoveredId

    ctx.save()
    ctx.globalAlpha = clamp(openRatio * fade, 0, 1)

    if (theme.containerShape === 'frame') {
      // 人文宣纸：透明典籍书框（圆角方框），书页细横纹通透穿过
      const frameR = clamp(sr * 0.14, 14, 28)
      roundRectPath(ctx, x - sr, y - sr, sr * 2, sr * 2, frameR)
    } else {
      ctx.beginPath()
      ctx.arc(x, y, sr, 0, Math.PI * 2)
    }
    ctx.lineWidth = isSelected ? 1.5 : isHovered ? 1.25 : 1
    ctx.strokeStyle = isSelected
      ? theme.selectionRing
      : node.color
        ? hexToRgba(node.color, 0.48)
        : lit > 0.74
          ? theme.territoryBorder
          : theme.territoryDimBorder
    ctx.stroke()

    // 领地顶部极简标题标签（常规细字重，清爽克制）
    if (!t.showHeader) {
      ctx.restore()
      continue
    }
    const titleFont = `400 ${clamp(Math.round(sr * 0.064), 12.5, 14)}px ${theme.headerFont}`
    ctx.font = titleFont
    const countText = stat ? `${stat.mastered}/${stat.total}` : ''
    const labelText = node.name
    const labelW = ctx.measureText(labelText).width
    ctx.font = `400 12px ${FONT_MONO}`
    const countW = countText ? ctx.measureText(countText).width + 8 : 0
    ctx.font = titleFont
    const colorDotW = node.color ? 12 : 0
    const badgeW = node.sessions.length ? 18 : 0
    const pillW = labelW + countW + colorDotW + badgeW + 22
    const pillH = 24
    const pillX = x - pillW / 2
    const pillY = y - sr - pillH * 0.52

    roundRectPath(ctx, pillX, pillY, pillW, pillH, 12)
    ctx.fillStyle = theme.headerBg
    ctx.globalAlpha = clamp(openRatio * fade * (0.82 + 0.18 * lit), 0, 1)
    ctx.fill()
    ctx.strokeStyle = isSelected
      ? theme.selectionRing
      : node.color
        ? hexToRgba(node.color, 0.54)
        : lit > 0.74
          ? theme.territoryBorder
          : theme.territoryDimBorder
    ctx.lineWidth = isSelected ? 1.4 : 1
    ctx.stroke()

    let curX = pillX + 11
    if (node.color) {
      ctx.beginPath()
      ctx.arc(curX + 3, pillY + pillH / 2, 3.2, 0, Math.PI * 2)
      ctx.fillStyle = node.color
      ctx.fill()
      curX += 12
    }
    ctx.fillStyle = lit > 0.74 ? theme.ink : theme.inkMid
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillText(labelText, curX, pillY + pillH / 2 + 0.5)
    curX += labelW + 7

    if (countText) {
      ctx.font = `400 12px ${FONT_MONO}`
      ctx.fillStyle = theme.muted
      ctx.fillText(countText, curX, pillY + pillH / 2 + 0.5)
      curX += countW
    }
    if (node.sessions.length) {
      ctx.font = `400 11px ${FONT_MONO}`
      ctx.fillStyle = theme.muted
      ctx.fillText(`·${node.sessions.length}`, curX, pillY + pillH / 2 + 0.5)
    }

    hitNodes.push({
      node,
      x: pillX,
      y: pillY,
      w: pillW,
      h: pillH,
      kind: 'territory-header',
      sr,
    })

    // 若展开态容器本身挂有“总览讲解” Session，选中时在标题下方顺滑挂出
    if (node.sessions.length && (isSelected || sr >= 210)) {
      sessionPills.push({
        node,
        anchorX: x,
        anchorY: pillY + pillH + 6,
        fade: openRatio * fade,
      })
    }

    ctx.restore()
  }

  // 2. 绘制边（支持跨折叠板块自动聚合去重）
  const edgeBuckets = new Map()
  for (const e of store.graph.edges) {
    const ru = repOf.get(e.from)
    const rv = repOf.get(e.to)
    if (!ru || !rv || ru === rv) continue
    const key = e.type === 'related' ? (ru < rv ? `r:${ru}:${rv}` : `r:${rv}:${ru}`) : `p:${ru}:${rv}`
    const existing = edgeBuckets.get(key)
    const touchesSel = e.from === selectedId || e.to === selectedId || ru === selectedId || rv === selectedId
    const touchesHov = e.from === hoveredId || e.to === hoveredId || ru === hoveredId || rv === hoveredId
    const inGoal = !focusIds || (focusIds.has(e.from) && focusIds.has(e.to))
    if (!existing) {
      edgeBuckets.set(key, {
        from: ru,
        to: rv,
        type: e.type,
        count: 1,
        touchesSel,
        touchesHov,
        inGoal,
      })
    } else {
      existing.count += 1
      existing.touchesSel ||= touchesSel
      existing.touchesHov ||= touchesHov
      existing.inGoal ||= inGoal
    }
  }

  for (const edge of edgeBuckets.values()) {
    const a = repCenter.get(edge.from)
    const b = repCenter.get(edge.to)
    if (!a || !b) continue

    const dx = b.x - a.x
    const dy = b.y - a.y
    const dist = Math.hypot(dx, dy)
    if (dist < 18) continue

    const litA = store.litOf.get(edge.from) ?? 0.66
    const litB = store.litOf.get(edge.to) ?? 0.66
    const bothLit = litA >= 0.95 && litB >= 0.95
    const focusAlpha = edge.inGoal ? 1 : 0.16

    // 计算起止点（稍微从卡片中心向外收缩到边缘附近）
    const ux = dx / dist
    const uy = dy / dist
    const startPad = Math.min(dist * 0.32, Math.hypot(ux * a.halfW, uy * a.halfH) + 3)
    const endPad = Math.min(dist * 0.32, Math.hypot(ux * b.halfW, uy * b.halfH) + 6)
    const sx = a.x + ux * startPad
    const sy = a.y + uy * startPad
    const ex = b.x - ux * endPad
    const ey = b.y - uy * endPad

    // 柔和弯曲控制点
    const curveOffset = Math.min(34, dist * 0.14) * (edge.type === 'related' ? 1.2 : 0.7)
    const mx = (sx + ex) / 2 - uy * curveOffset
    const my = (sy + ey) / 2 + ux * curveOffset

    ctx.save()
    ctx.globalAlpha = focusAlpha

    ctx.beginPath()
    ctx.moveTo(sx, sy)
    ctx.quadraticCurveTo(mx, my, ex, ey)

    if (edge.type === 'related') {
      ctx.setLineDash([4, 5])
      ctx.lineWidth = edge.touchesSel || edge.touchesHov ? 1.5 : 1
      ctx.strokeStyle = edge.touchesSel || edge.touchesHov ? theme.relatedFocus : theme.related
      ctx.stroke()
    } else {
      ctx.lineWidth = edge.touchesSel || edge.touchesHov ? 1.9 : bothLit ? 1.65 : 1.15
      ctx.strokeStyle =
        edge.touchesSel || edge.touchesHov
          ? theme.edgeFocus
          : bothLit
            ? theme.edgeLit
            : litA >= 0.82 || litB >= 0.82
              ? theme.edgeMid
              : theme.edgeDim
      ctx.stroke()

      // 极简方向小箭头
      const angle = Math.atan2(ey - my, ex - mx)
      const head = edge.touchesSel ? 6.5 : 5.2
      ctx.beginPath()
      ctx.moveTo(ex, ey)
      ctx.lineTo(ex - head * Math.cos(angle - 0.42), ey - head * Math.sin(angle - 0.42))
      ctx.lineTo(ex - head * Math.cos(angle + 0.42), ey - head * Math.sin(angle + 0.42))
      ctx.closePath()
      ctx.fillStyle = ctx.strokeStyle
      ctx.fill()
    }
    ctx.restore()
  }

  // 3. 绘制叶节点与折叠容器卡片
  for (const item of cards) {
    const { node, x, y, w: cw, h: ch, sr, isContainer, fade, isGhostFolded } = item
    const state = store.effectiveStateOf.get(node.id) || 'locked'
    const lit = store.litOf.get(node.id) ?? 0.45
    const stat = store.statsOf.get(node.id)
    const isSelected = node.id === selectedId
    const isHovered = node.id === hoveredId

    const left = x - cw / 2
    const top = y - ch / 2
    const radius = isContainer ? theme.containerRadius : theme.cardRadius

    // 单色明暗体系：学过真正点亮发光，未学清晰可读但柔和退后
    const isMastered = state === 'mastered'
    const isWellLit = isMastered || (isContainer && stat && stat.ratio >= 0.65)
    const stateOpacity = isSelected ? 1 : isHovered ? Math.min(1, lit + 0.14) : lit

    ctx.save()
    ctx.globalAlpha = clamp(fade * stateOpacity, 0.14, 1)

    // 选中态柔和外晕
    if (isSelected && !isGhostFolded) {
      roundRectPath(ctx, left - 4, top - 4, cw + 8, ch + 8, radius + 3)
      ctx.fillStyle = node.color ? hexToRgba(node.color, 0.16) : theme.selectionHalo
      ctx.fill()
    }

    // 已掌握节点点亮外晕（深色模式为柔白微光，浅色模式为清脆抬升阴影）
    if (isWellLit || isSelected) {
      ctx.shadowColor = isSelected ? theme.shadowSel : theme.glowMastered
      ctx.shadowBlur = isSelected ? 20 : theme.glowBlurMastered
      ctx.shadowOffsetY = isSelected ? theme.glowOffsetYMastered : theme.glowOffsetYMastered
    }

    roundRectPath(ctx, left, top, cw, ch, radius)
    ctx.fillStyle = isMastered
      ? theme.cardMasteredBg
      : state === 'learning'
        ? theme.cardLearningBg
        : state === 'unlocked'
          ? theme.cardUnlockedBg
          : theme.cardLockedBg
    ctx.fill()
    ctx.shadowColor = 'transparent'

    // 仅在用户主动标注颜色时，给予极克制底晕与细边框
    if (node.color) {
      const tint = hexToRgba(node.color, store.theme === 'dark' ? 0.12 : 0.055)
      if (tint) {
        ctx.fillStyle = tint
        ctx.fill()
      }
    }

    ctx.lineWidth = isSelected ? 1.9 : isMastered ? 1.6 : state === 'learning' ? 1.3 : 1.15
    if (isSelected) {
      ctx.strokeStyle = node.color || theme.selectionRing
    } else if (node.color) {
      ctx.strokeStyle = hexToRgba(node.color, isMastered ? 0.92 : 0.65)
    } else if (isMastered) {
      ctx.strokeStyle = theme.cardLitBorder
    } else if (state === 'learning') {
      ctx.strokeStyle = theme.cardLearningBorder
    } else if (state === 'unlocked') {
      ctx.strokeStyle = theme.cardUnlockedBorder
    } else {
      ctx.strokeStyle = theme.cardLockedBorder
    }
    ctx.stroke()

    // 左侧状态图标
    const glyphR = isContainer ? 7 : 5.5
    const glyphX = left + (isContainer ? 18 : 15)
    const glyphY = isContainer ? top + ch * 0.42 : y
    drawStatusGlyph(ctx, glyphX, glyphY, glyphR, state, theme, isContainer, stat?.ratio || 0)

    // 文本标题：章节与正文均用 Computer Modern Roman + 宋体（常规字重，清晰清秀不显粗）
    const textLeft = glyphX + glyphR + 8
    const rightReserve = (node.color ? 14 : 0) + (node.sessions.length ? 22 : 0) + 10
    const maxTextW = Math.max(36, cw - (textLeft - left) - rightReserve)
    ctx.font = `400 ${isContainer ? 14.5 : 13.5}px ${FONT_BODY}`
    ctx.fillStyle = isMastered || state === 'learning' || isSelected ? theme.ink : state === 'unlocked' ? theme.inkMid : theme.inkDim
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(truncateText(ctx, node.name, maxTextW), textLeft, glyphY + 0.5)

    // 右上极简手动颜色标注点
    if (node.color) {
      ctx.beginPath()
      ctx.arc(left + cw - 11, top + 11, 3.5, 0, Math.PI * 2)
      ctx.fillStyle = node.color
      ctx.fill()
    }

    // 折叠容器底部极简进度条与计数
    if (isContainer && stat) {
      const barX = left + 14
      const barY = top + ch - 13
      const barW = cw - 54
      roundRectPath(ctx, barX, barY, barW, 3.5, 2)
      ctx.fillStyle = theme.progressTrack
      ctx.fill()
      if (stat.ratio > 0) {
        roundRectPath(ctx, barX, barY, Math.max(4, barW * stat.ratio), 3.5, 2)
        ctx.fillStyle = node.color || theme.progressFill
        ctx.fill()
      }
      ctx.font = `400 11.5px ${FONT_MONO}`
      ctx.fillStyle = theme.muted
      ctx.textAlign = 'right'
      ctx.fillText(`${stat.mastered}/${stat.total}`, left + cw - 12, barY + 1.5)
    }

    // 若节点附着了 AI 讲解 Session：
    // - 缩放较远且未选中时：仅显示角落微角标（如 A·G 或数字）
    // - 放大至最底层（sr >= 46）或选中节点时：在节点正下方顺滑挂出 Session 胶囊！
    if (node.sessions.length && !isGhostFolded) {
      const showExpandedPills = isSelected || (!isContainer && sr >= 46)
      if (showExpandedPills) {
        sessionPills.push({
          node,
          anchorX: x,
          anchorY: top + ch + 7,
          fade,
        })
      } else {
        const badgeText = buildCompactSessionBadge(node.sessions)
        ctx.font = `400 10.5px ${FONT_MONO}`
        const bw = ctx.measureText(badgeText).width + 8
        const bx = left + cw - bw - 6
        const by = top + ch - 16
        roundRectPath(ctx, bx, by, bw, 13, 6)
        ctx.fillStyle = theme.progressTrack
        ctx.fill()
        ctx.fillStyle = theme.muted
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(badgeText, bx + bw / 2, by + 6.8)
      }
    }

    if (!isGhostFolded) {
      hitNodes.push({
        node,
        x: left,
        y: top,
        w: cw,
        h: ch,
        kind: isContainer ? 'folded' : 'leaf',
        sr,
      })
    }

    ctx.restore()
  }

  // 4. 在最底层 / 选中节点正下方绘制附着的 AI 讲解 Session 胶囊挂件
  for (const group of sessionPills) {
    const { node, anchorX, anchorY, fade } = group
    const sessions = node.sessions
    if (!sessions.length) continue

    const pillH = 22
    const gap = 5
    const maxPillW = 196
    let curY = anchorY

    // 极简连接短竖线，体现“附着在节点最下方”
    ctx.save()
    ctx.globalAlpha = clamp(fade * 0.55, 0, 1)
    ctx.beginPath()
    ctx.moveTo(anchorX, anchorY - 7)
    ctx.lineTo(anchorX, anchorY)
    ctx.strokeStyle = theme.pillBorder
    ctx.lineWidth = 1.2
    ctx.stroke()
    ctx.restore()

    for (const s of sessions) {
      const prefix = s.provider === 'antigravity' ? 'AGY' : 'GPT'
      ctx.font = `400 12px ${FONT_SUBTITLE}`
      const rawTitle = s.title || 'AI 讲解'
      const prefixW = 28
      const titleW = Math.min(maxPillW - prefixW - 22, ctx.measureText(rawTitle).width)
      const pw = Math.max(92, prefixW + titleW + 24)
      const px = anchorX - pw / 2
      const key = `${node.id}:${s.id}`
      const active = selectedId === node.id && selectedSessionId === s.id
      const hovered = hoveredSessionKey === key

      ctx.save()
      ctx.globalAlpha = clamp(fade * (active || hovered ? 1 : 0.92), 0, 1)
      roundRectPath(ctx, px, curY, pw, pillH, 11)
      ctx.fillStyle = active ? theme.pillActiveBg : theme.pillBg
      ctx.fill()
      ctx.strokeStyle = active ? theme.pillActiveBg : hovered ? theme.selectionRing : theme.pillBorder
      ctx.lineWidth = hovered || active ? 1.3 : 1
      ctx.stroke()

      // 平台短标（Computer Modern Typewriter 等宽）
      ctx.font = `400 10.5px ${FONT_MONO}`
      ctx.fillStyle = active ? theme.pillActiveInk : theme.muted
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillText(prefix, px + 9, curY + pillH / 2 + 0.5)

      // 附着讲解副标题（Computer Modern Roman + 楷体）
      ctx.font = `400 12px ${FONT_SUBTITLE}`
      ctx.fillStyle = active ? theme.pillActiveInk : theme.ink
      const shown = truncateText(ctx, rawTitle, pw - prefixW - 18)
      ctx.fillText(shown, px + 36, curY + pillH / 2 + 0.5)
      ctx.restore()

      hitSessions.push({
        node,
        session: s,
        key,
        x: px,
        y: curY,
        w: pw,
        h: pillH,
      })

      curY += pillH + gap
    }
  }

  return { hitNodes, hitSessions, width: w, height: h }
}

function buildCompactSessionBadge(sessions) {
  const hasAg = sessions.some(s => s.provider === 'antigravity')
  const hasGpt = sessions.some(s => s.provider === 'chatgpt')
  if (hasAg && hasGpt) return `A·G ${sessions.length}`
  if (hasAg) return sessions.length > 1 ? `A×${sessions.length}` : 'AGY'
  return sessions.length > 1 ? `G×${sessions.length}` : 'GPT'
}

export function hitTestScene(scene, sx, sy) {
  if (!scene) return null
  // 先测最上层的 Session 附着胶囊
  for (let i = scene.hitSessions.length - 1; i >= 0; i--) {
    const item = scene.hitSessions[i]
    if (sx >= item.x && sx <= item.x + item.w && sy >= item.y && sy <= item.y + item.h) {
      return { type: 'session', ...item }
    }
  }
  // 再逆序测节点卡片与领地标题
  for (let i = scene.hitNodes.length - 1; i >= 0; i--) {
    const item = scene.hitNodes[i]
    if (sx >= item.x && sx <= item.x + item.w && sy >= item.y && sy <= item.y + item.h) {
      return { type: 'node', ...item }
    }
  }
  return null
}

// 绘制右下角极简 Minimap，并返回世界坐标转换信息以便拖框跳转
export function renderMinimap(canvas, store, cam, mainW, mainH) {
  const rect = canvas.getBoundingClientRect()
  if (rect.width < 10 || rect.height < 10) return null
  const w = rect.width
  const h = rect.height
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const needW = Math.round(w * dpr)
  const needH = Math.round(h * dpr)
  if (canvas.width !== needW || canvas.height !== needH) {
    canvas.width = needW
    canvas.height = needH
  }

  const ctx = canvas.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const theme = resolveTheme(store)

  ctx.clearRect(0, 0, w, h)

  const bounds = getGraphBounds(store) || { minX: -500, minY: -350, maxX: 500, maxY: 350 }
  const pad = 120
  const worldMinX = bounds.minX - pad
  const worldMinY = bounds.minY - pad
  const worldW = Math.max(200, bounds.maxX - bounds.minX + pad * 2)
  const worldH = Math.max(200, bounds.maxY - bounds.minY + pad * 2)
  const scale = Math.min((w - 16) / worldW, (h - 16) / worldH)
  const ox = (w - worldW * scale) / 2 - worldMinX * scale
  const oy = (h - worldH * scale) / 2 - worldMinY * scale

  // 绘制顶层板块轮廓与叶节点点亮状态（清爽雷达风格，无重叠黑块）
  for (const n of store.graph.nodes) {
    const wp = store.worldPosOf.get(n.id)
    if (!wp) continue
    const d = store.depthOf.get(n.id) || 0
    const isLeaf = !(store.childrenOf.get(n.id) || []).length
    if (d !== 0 && !isLeaf) continue
    const lit = store.litOf.get(n.id) ?? 0.45
    const mx = wp.x * scale + ox
    const my = wp.y * scale + oy

    ctx.save()
    ctx.beginPath()
    if (d === 0) {
      const mr = Math.max(8, n.radius * scale)
      if (theme.containerShape === 'frame') {
        roundRectPath(ctx, mx - mr, my - mr, mr * 2, mr * 2, 4)
      } else {
        ctx.arc(mx, my, mr, 0, Math.PI * 2)
      }
      ctx.strokeStyle = n.color ? hexToRgba(n.color, 0.55) : theme.territoryBorder
      ctx.lineWidth = 1
      ctx.stroke()
    } else {
      ctx.arc(mx, my, 2.2, 0, Math.PI * 2)
      ctx.fillStyle = n.color || theme.ink
      ctx.globalAlpha = 0.2 + 0.72 * lit
      ctx.fill()
    }
    ctx.restore()
  }

  // 绘制当前视口框
  const viewHalfW = mainW / 2 / cam.zoom
  const viewHalfH = mainH / 2 / cam.zoom
  const vx = (cam.x - viewHalfW) * scale + ox
  const vy = (cam.y - viewHalfH) * scale + oy
  const vw = viewHalfW * 2 * scale
  const vh = viewHalfH * 2 * scale

  ctx.save()
  ctx.fillStyle = theme.miniViewportFill
  ctx.strokeStyle = theme.miniViewport
  ctx.lineWidth = 1.2
  ctx.fillRect(vx, vy, vw, vh)
  ctx.strokeRect(vx, vy, vw, vh)
  ctx.restore()

  return {
    toWorld(mx, my) {
      return { x: (mx - ox) / scale, y: (my - oy) / scale }
    },
  }
}
