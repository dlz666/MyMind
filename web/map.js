// 相机只移动外层元素，拖动节点时才更新连线。
const stage = document.querySelector('#stage')
const world = document.querySelector('#world')
const fitButton = document.querySelector('[data-act=fit]')
const clamp = z => Math.min(3, Math.max(.25, z))

export function layout(nodes, edges) {
  const rows = [], depths = new Map()
  function depth(id) {
    if (!depths.has(id)) {
      const inputs = edges.filter(e => e.type === 'prereq' && e.to === id)
      depths.set(id, inputs.length ? 1 + Math.max(...inputs.map(e => depth(e.from))) : 0)
    }
    return depths.get(id)
  }
  for (const n of nodes) (rows[depth(n.id)] ??= []).push(n)
  const positions = new Map()
  let y = 0
  for (const row of rows.reverse()) {
    for (let i = 0; i < row.length; i += 5) {
      const group = row.slice(i, i + 5)
      group.forEach((n, j) => positions.set(n.id, n.pos ?? { x: (j - (group.length - 1) / 2) * 228, y }))
      y += 146
    }
  }
  return positions
}

export function createMap(onMove, onView, deselect) {
  let camera, positions, edges, drag, moved
  const bounds = () => stage.getBoundingClientRect()
  function remember() {
    if (camera) onView({ ...camera, width: bounds().width, height: bounds().height })
  }
  function transform() {
    const { x, y, z } = camera
    world.style.transform = `translate(${x}px, ${y}px) scale(${z})`
    fitButton.textContent = Math.round(z * 100) + '%'
  }
  function fit() {
    if (!positions?.size) return
    const points = [...positions.values()]
    const xs = points.map(p => p.x), ys = points.map(p => p.y)
    const left = Math.min(...xs), right = Math.max(...xs)
    const top = Math.min(...ys), bottom = Math.max(...ys)
    const z = clamp(Math.min(1.1, (bounds().width - 28) / (right - left + 206), (bounds().height - 40) / (bottom - top + 148)))
    camera = { x: -(left + right) * z / 2, y: -(top + bottom) * z / 2, z }
    transform()
  }
  function zoom(factor, x = 0, y = 0) {
    if (!camera) return
    const z = clamp(camera.z * factor)
    camera = { x: x + (camera.x - x) * z / camera.z, y: y + (camera.y - y) * z / camera.z, z }
    transform()
    remember()
  }
  function drawEdges() {
    world.querySelector('svg').innerHTML = `<defs><marker id="arrow" markerWidth="7" markerHeight="7" refX="5" refY="3" orient="auto"><path d="M0 0L6 3L0 6" fill="#889891"/></marker></defs>` +
      edges.map(e => {
        const a = positions.get(e.from), b = positions.get(e.to)
        const dx = b.x - a.x, dy = b.y - a.y
        const t = Math.min(.48, 1 / Math.max(Math.abs(dx) / 96, Math.abs(dy) / 29))
        const end = `${b.x - dx*t} ${b.y - dy*t}`
        const mid = (a.y + b.y) / 2
        const d = Math.abs(dy) > 80 ? `C${a.x} ${mid} ${b.x} ${mid} ${end}` : `L${end}`
        return `<path class="${e.type}" d="M${a.x} ${a.y} ${d}"/>`
      }).join('')
  }
  function draw(nodes, lines, html, view, focus) {
    const visible = new Set(nodes.map(n => n.id))
    edges = lines.filter(e => visible.has(e.from) && visible.has(e.to))
    positions = layout(nodes, edges)
    world.innerHTML = '<svg width="1" height="1" aria-hidden="true"></svg>' + nodes.map(n => {
      const { x, y } = positions.get(n.id)
      return `<div class="point" data-point="${n.id}" style="left:${x}px;top:${y}px">${html(n)}</div>`
    }).join('')
    drawEdges()
    if (!nodes.length) { camera = null; return }
    if (view && view.width === bounds().width && view.height === bounds().height) camera = { ...view }
    else fit()
    const p = positions.get(focus)
    if (p && (Math.abs(camera.x + p.x * camera.z) > bounds().width / 2 - 108 ||
              Math.abs(camera.y + p.y * camera.z) > bounds().height / 2 - 80)) {
      camera = { x: -p.x, y: -p.y, z: 1 }
    }
    transform()
    remember()
  }

  stage.onwheel = e => {
    e.preventDefault()
    const r = bounds()
    zoom(Math.exp(-e.deltaY * .0015), e.clientX - r.x - r.width / 2, e.clientY - r.y - r.height / 2)
  }
  stage.onpointerdown = e => {
    if (!camera || e.button !== 0) return
    moved = false
    const point = e.target.closest('[data-point]')
    const id = point?.dataset.point
    drag = { point, id, x: e.clientX, y: e.clientY, start: id ? positions.get(id) : camera }
  }
  stage.onpointermove = e => {
    if (!drag) return
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 5) return
    stage.setPointerCapture(e.pointerId)
    drag.moved = true
    const { point, id, start } = drag
    if (point) {
      const x = start.x + dx / camera.z, y = start.y + dy / camera.z
      positions.set(id, { x, y })
      point.style.left = x + 'px'
      point.style.top = y + 'px'
      drawEdges()
    } else {
      camera = { ...start, x: start.x + dx, y: start.y + dy }
      transform()
    }
  }
  stage.onpointerup = stage.onpointercancel = () => {
    moved = drag?.moved
    if (moved) {
      if (drag.id) onMove(drag.id, positions.get(drag.id))
      else remember()
    }
    drag = null
  }
  stage.onclick = e => { if (e.target === stage && !moved) deselect() }
  return { draw, zoom, fit() { fit(); remember() } }
}
