// 60fps 自由画布相机：拖拽平移、惯性缓动、光标锚点无级缩放与平滑飞跃动画。

export const MIN_ZOOM = 0.14
export const MAX_ZOOM = 14.0

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val))
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3)
}

export function createCamera(initial = {}) {
  return {
    x: Number.isFinite(initial.x) ? initial.x : 0,
    y: Number.isFinite(initial.y) ? initial.y : 0,
    zoom: clamp(Number.isFinite(initial.zoom) ? initial.zoom : 0.72, MIN_ZOOM, MAX_ZOOM),
    vx: 0,
    vy: 0,
    anim: null,
  }
}

export function worldToScreen(cam, wx, wy, viewW, viewH) {
  return {
    x: (wx - cam.x) * cam.zoom + viewW / 2,
    y: (wy - cam.y) * cam.zoom + viewH / 2,
  }
}

export function screenToWorld(cam, sx, sy, viewW, viewH) {
  return {
    x: (sx - viewW / 2) / cam.zoom + cam.x,
    y: (sy - viewH / 2) / cam.zoom + cam.y,
  }
}

export function cancelCameraMotion(cam) {
  cam.anim = null
  cam.vx = 0
  cam.vy = 0
}

export function zoomAtScreenPoint(cam, factor, sx, sy, viewW, viewH) {
  cam.anim = null
  const before = screenToWorld(cam, sx, sy, viewW, viewH)
  cam.zoom = clamp(cam.zoom * factor, MIN_ZOOM, MAX_ZOOM)
  cam.x = before.x - (sx - viewW / 2) / cam.zoom
  cam.y = before.y - (sy - viewH / 2) / cam.zoom
}

export function flyTo(cam, targetX, targetY, targetZoom, duration = 360) {
  cam.vx = 0
  cam.vy = 0
  cam.anim = {
    startX: cam.x,
    startY: cam.y,
    startZoom: cam.zoom,
    targetX,
    targetY,
    targetZoom: clamp(targetZoom, MIN_ZOOM, MAX_ZOOM),
    startTime: null,
    duration,
  }
}

export function fitBounds(cam, bounds, viewW, viewH, padding = 90, animate = true) {
  if (!bounds) {
    if (animate) flyTo(cam, 0, 0, 0.85)
    else Object.assign(cam, { x: 0, y: 0, zoom: 0.85 })
    return
  }
  const bw = Math.max(120, bounds.maxX - bounds.minX)
  const bh = Math.max(120, bounds.maxY - bounds.minY)
  const cx = (bounds.minX + bounds.maxX) / 2
  const cy = (bounds.minY + bounds.maxY) / 2
  const zoom = clamp(
    Math.min((viewW - padding * 2) / bw, (viewH - padding * 2) / bh),
    MIN_ZOOM,
    2.4
  )
  if (animate) {
    flyTo(cam, cx, cy, zoom, 400)
  } else {
    cancelCameraMotion(cam)
    cam.x = cx
    cam.y = cy
    cam.zoom = zoom
  }
}

export function stepCamera(cam, now) {
  let moving = false

  if (cam.anim) {
    const a = cam.anim
    if (a.startTime === null) a.startTime = now
    const t = clamp((now - a.startTime) / a.duration, 0, 1)
    const e = easeOutCubic(t)
    cam.x = a.startX + (a.targetX - a.startX) * e
    cam.y = a.startY + (a.targetY - a.startY) * e
    // 对数插值缩放，视觉速度最均匀丝滑
    cam.zoom = Math.exp(Math.log(a.startZoom) + (Math.log(a.targetZoom) - Math.log(a.startZoom)) * e)
    if (t >= 1) {
      cam.x = a.targetX
      cam.y = a.targetY
      cam.zoom = a.targetZoom
      cam.anim = null
    } else {
      moving = true
    }
    return moving
  }

  // 拖拽后的自然惯性减速
  if (Math.hypot(cam.vx, cam.vy) > 0.12) {
    cam.x -= cam.vx / cam.zoom
    cam.y -= cam.vy / cam.zoom
    cam.vx *= 0.89
    cam.vy *= 0.89
    moving = true
  } else {
    cam.vx = 0
    cam.vy = 0
  }
  return moving
}
