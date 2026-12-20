/* A 3D scene (scenecore.ts) drawn with three.js. Loaded only when a scene is shown (React.lazy), so the rest of the
   app never pays for three. Drawn on demand, not in a loop: after a change, a turn or a resize. A scene that has
   scrolled out of sight gives its WebGL context back and leaves a still picture, so a long chat of scenes never
   runs out of contexts (browsers allow about 16). Labels and notes are HTML over the canvas, so $maths$ is KaTeX. */

import katex from 'katex'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { labelHtml, type Anchor } from './graphcore'
import { readScene, type SceneSetup, type SPrim, type V3 } from './scenecore'
import { t } from './i18n'

export type SceneCam = { az: number; el: number; zoom?: number }
export const SCENE_CAM: SceneCam = { az: 35, el: 24 }

const katexHtml = (src: string) => { try { return katex.renderToString(src, { throwOnError: false, strict: 'ignore' }) } catch { return src } }

/** a CSS colour (a var, oklch, a name) as three.js sees it: drawn on a pixel and read back */
const colourCache = new Map<string, THREE.Color>()
function cssColour(css: string, host: Element): THREE.Color {
  const val = css.startsWith('var(') ? getComputedStyle(host).getPropertyValue(css.slice(4, -1)).trim() || '#888' : css
  const hit = colourCache.get(val)
  if (hit) return hit.clone()
  const c = document.createElement('canvas'); c.width = c.height = 1
  const g = c.getContext('2d')!
  g.fillStyle = '#888'; g.fillStyle = val; g.fillRect(0, 0, 1, 1)
  const [r, gg, b] = g.getImageData(0, 0, 1, 1).data
  const col = new THREE.Color().setRGB(r / 255, gg / 255, b / 255, THREE.SRGBColorSpace)
  colourCache.set(val, col)
  return col.clone()
}
const NAMED: Record<string, string> = { blue: 'var(--c-blue)', red: 'var(--c-red)', green: 'var(--c-green)', orange: 'var(--c-orange)', purple: 'var(--c-purple)', ink: 'var(--c-ink)', black: 'var(--c-ink)', gray: 'var(--t3)', grey: 'var(--t3)' }

/** blue → teal → yellow → red, for heights */
function heat(k: number, out: THREE.Color) {
  const stops = [[0.23, 0.36, 0.78], [0.16, 0.66, 0.62], [0.96, 0.8, 0.26], [0.85, 0.26, 0.2]]
  const x = Math.min(0.999, Math.max(0, k)) * 3, i = Math.floor(x), f = x - i
  const a = stops[i], b = stops[i + 1]
  out.setRGB(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, THREE.SRGBColorSpace)
}

type Tag = { p: V3; text: string; anchor: Anchor; note?: boolean }

function bounds(prims: SPrim[]): { c: THREE.Vector3; r: number; box: THREE.Box3 } {
  const box = new THREE.Box3(), v = new THREE.Vector3()
  const add = (x: number, y: number, z: number) => { if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) box.expandByPoint(v.set(x, y, z)) }
  for (const p of prims) {
    if (p.t === 'surface') for (let i = 0; i < p.pts.length; i += 3) add(p.pts[i], p.pts[i + 1], p.pts[i + 2])
    else if (p.t === 'line') p.pts.forEach((q) => add(...q))
    else add(...p.p)
  }
  if (box.isEmpty()) return { c: new THREE.Vector3(), r: 2, box }
  const s = new THREE.Sphere(); box.getBoundingSphere(s)
  return { c: s.center, r: Math.max(0.3, s.radius), box }
}

type Fit = { c: THREE.Vector3; r: number; dist: number }
/** where the camera stands so the scene fills most of the view: the corners
 *  of its points are projected (seen from the scene's first view) and the distance scaled until the widest one sits at the edge (a sphere round the
 *  scene is too loose for most shapes) */
function fitCamera(prims: SPrim[], camera: THREE.PerspectiveCamera, aspect: number, from: SceneCam): Fit {
  const { c, r } = bounds(prims)
  const cam = camera.clone()
  cam.aspect = aspect
  const az = (from.az * Math.PI) / 180, el = (from.el * Math.PI) / 180
  const dir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el))
  let dist = r / Math.sin((cam.fov * Math.PI) / 360)
  // the shape's own points (a surface's every few), not its box: a box's corners stick out past most shapes
  const corners: THREE.Vector3[] = []
  const add = (x: number, y: number, z: number) => { if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) corners.push(new THREE.Vector3(x, y, z)) }
  for (const p of prims) {
    if (p.t === 'surface') { const k = Math.max(1, Math.floor(p.pts.length / 3 / 1500)); for (let i = 0; i < p.pts.length; i += 3 * k) add(p.pts[i], p.pts[i + 1], p.pts[i + 2]) }
    else if (p.t === 'line') { const k = Math.max(1, Math.floor(p.pts.length / 300)); p.pts.forEach((q, i) => { if (i % k === 0 || i === p.pts.length - 1) add(...q) }) }
    else add(...p.p)
  }
  for (let pass = 0; pass < 3 && corners.length; pass++) {
    cam.position.copy(c).addScaledVector(dir, dist)
    cam.near = dist / 100; cam.far = dist * 10
    cam.lookAt(c); cam.updateProjectionMatrix(); cam.updateMatrixWorld()
    const most = Math.max(...corners.map((p) => { const q = p.clone().project(cam); return Math.max(Math.abs(q.x), Math.abs(q.y)) }))
    if (!Number.isFinite(most) || most <= 0) break
    dist *= Math.max(0.5, Math.min(2, most / 0.8))   // labels and notes need a margin
  }
  return { c, r, dist }
}

/** the scene's objects, and the labels to place over them */
function build(setup: SceneSetup, host: Element, size: number, chalk: boolean, mats: LineMaterial[]): { group: THREE.Group; tags: Tag[] } {
  const group = new THREE.Group(), tags: Tag[] = []
  const ink = chalk ? new THREE.Color('#ecebe4') : cssColour('var(--c-ink)', host)
  const colourOf = (name: string) => {
    if (chalk && (name === 'ink' || name === 'black')) return ink.clone()
    const c = cssColour(NAMED[name] ?? name, host)
    return chalk ? c.lerp(new THREE.Color('#ffffff'), 0.3) : c
  }
  const lineMat = (col: THREE.Color, width: number, dashed?: boolean, alpha = 1) => {
    const m = new LineMaterial({ color: col, linewidth: width, dashed: !!dashed, dashSize: size * 0.05, gapSize: size * 0.035, transparent: alpha < 1, opacity: alpha, worldUnits: false })
    mats.push(m)
    return m
  }
  const segs = (pairs: number[], mat: LineMaterial) => {
    const g = new LineSegmentsGeometry(); g.setPositions(pairs)
    const l = new LineSegments2(g, mat)
    if (mat.dashed) l.computeLineDistances()
    return l
  }
  for (const line of setup.lines) for (const p of line.prims) {
    if (p.t === 'surface') {
      const { nu, nv, pts } = p
      const pos = new Float32Array(pts.length)
      const ok = new Uint8Array(nu * nv)
      let z0 = Infinity, z1 = -Infinity
      for (let k = 0; k < nu * nv; k++) {
        const x = pts[k * 3], y = pts[k * 3 + 1], z = pts[k * 3 + 2]
        ok[k] = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? 1 : 0
        if (ok[k]) { pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z; z0 = Math.min(z0, z); z1 = Math.max(z1, z) }
      }
      const col = colourOf(p.s.color)
      if (!p.s.wire) {
        const idx: number[] = []
        for (let i = 0; i < nu - 1; i++) for (let j = 0; j < nv - 1; j++) {
          const a = i * nv + j, b = a + 1, c = a + nv, d = c + 1
          if (ok[a] && ok[b] && ok[c] && ok[d]) idx.push(a, c, b, b, c, d)
        }
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
        g.setIndex(idx)
        g.computeVertexNormals()
        let vc = false
        if (p.s.heat) {
          const cols = new Float32Array(pos.length), c = new THREE.Color(), lo = p.zr?.[0] ?? z0, hi = p.zr?.[1] ?? z1
          for (let k = 0; k < nu * nv; k++) { heat((pos[k * 3 + 2] - lo) / Math.max(1e-9, hi - lo), c); cols.set([c.r, c.g, c.b], k * 3) }
          g.setAttribute('color', new THREE.BufferAttribute(cols, 3)); vc = true
        }
        const m = new THREE.MeshPhongMaterial({ color: vc ? 0xffffff : col, vertexColors: vc, side: THREE.DoubleSide, shininess: 40, specular: 0x222222,
          transparent: true, opacity: 0.92, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })
        group.add(new THREE.Mesh(g, m))
      }
      if (!p.s.solid) {
        // the grid's lines: every one on a wire surface, about twenty each way on a filled one
        const step = p.s.wire ? Math.max(1, Math.round((nu - 1) / 40)) : Math.max(1, Math.round((nu - 1) / 20))
        const pairs: number[] = []
        const seg = (a: number, b: number) => { if (ok[a] && ok[b]) pairs.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]) }
        for (let i = 0; i < nu; i += step) for (let j = 0; j < nv - 1; j++) seg(i * nv + j, i * nv + j + 1)
        for (let j = 0; j < nv; j += step) for (let i = 0; i < nu - 1; i++) seg(i * nv + j, (i + 1) * nv + j)
        if (pairs.length) {
          const wc = p.s.wire ? col : p.s.heat ? ink.clone() : col.clone().multiplyScalar(chalk ? 1.25 : 0.6)
          group.add(segs(pairs, lineMat(wc, p.s.wire ? 1.4 : 1, false, p.s.wire ? 1 : 0.45)))
        }
      }
      continue
    }
    if (p.t === 'line') {
      const col = colourOf(p.s.color)
      const P = p.pts.map((q) => new THREE.Vector3(...q))
      let tip: { at: THREE.Vector3; dir: THREE.Vector3 } | null = null
      if (p.arrow && P.length >= 2) {
        const a = P[P.length - 2], b = P[P.length - 1], dir = b.clone().sub(a)
        const len = dir.length()
        if (len > 1e-9) {
          dir.normalize()
          const h = Math.min(size * 0.07, len * 0.4)
          tip = { at: b.clone(), dir }
          P[P.length - 1] = b.clone().addScaledVector(dir, -h * 0.9)
          const cone = new THREE.Mesh(new THREE.ConeGeometry(h * 0.36, h, 18), new THREE.MeshBasicMaterial({ color: col }))
          cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir)
          cone.position.copy(b).addScaledVector(dir, -h / 2)
          group.add(cone)
        }
      }
      const pairs: number[] = []
      if (p.segs) P.forEach((q) => pairs.push(q.x, q.y, q.z))
      else for (let i = 0; i + 1 < P.length; i++) {
        if ([P[i], P[i + 1]].every((q) => Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z))) pairs.push(P[i].x, P[i].y, P[i].z, P[i + 1].x, P[i + 1].y, P[i + 1].z)
      }
      if (pairs.length) group.add(segs(pairs, lineMat(col, p.s.thick ? 4 : p.segs ? 1.6 : 2.4, p.s.dashed)))
      if (p.label) {
        // an arrow's label at its tip, a segment's at its middle, a curve's at its end
        const v = tip ? tip.at : p.pts.length === 2 ? new THREE.Vector3(...p.pts[0]).lerp(new THREE.Vector3(...p.pts[1]), 0.5) : new THREE.Vector3(...p.pts[p.pts.length - 1])
        tags.push({ p: [v.x, v.y, v.z], text: p.label.text, anchor: p.label.anchor })
      }
      continue
    }
    const col = colourOf(p.s.color)
    const dot = new THREE.Mesh(new THREE.SphereGeometry(size * (p.t === 'note' ? 0.018 : 0.025), 16, 12), new THREE.MeshBasicMaterial({ color: col }))
    dot.position.set(...p.p)
    group.add(dot)
    if (p.label) tags.push({ p: p.p, text: p.label.text, anchor: p.label.anchor, note: p.t === 'note' })
  }
  return { group, tags }
}

const DIRS: Record<Anchor, [number, number]> = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0], ne: [0.75, -0.75], nw: [-0.75, -0.75], se: [0.75, 0.75], sw: [-0.75, 0.75], c: [0, 0] }

function disposeGroup(g: THREE.Object3D) {
  g.traverse((o) => {
    const m = o as THREE.Mesh
    m.geometry?.dispose()
    const mat = m.material as THREE.Material | THREE.Material[] | undefined
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose()
  })
}

/** The scene at a size. `src` is the scene's lines (sliders already set). Dragging turns it unless `still`;
 *  on a touch screen a scene in the flow of a page turns only sideways, so the page still scrolls through it. */
export default function SceneView({ src, height, cam, onCam, still, big }: {
  src: string; height: number; cam?: SceneCam; onCam?: (c: SceneCam) => void
  /** a picture of the scene (a card on a board, a page being read): it doesn't turn */
  still?: boolean
  /** shown on its own (enlarged): the wheel zooms and a finger turns it any way */
  big?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const tagBox = useRef<HTMLDivElement>(null)
  const leaders = useRef<SVGSVGElement>(null)
  const [w, setW] = useState(480)
  const [live, setLive] = useState(false)
  const [shot, setShot] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const setup = useMemo(() => readScene(src), [src])
  const chalk = setup.chalk
  const view = useRef<SceneCam>({ ...SCENE_CAM, ...setup.view, ...cam })
  useEffect(() => { if (cam) { view.current = { ...view.current, ...cam }; redraw.current() } }, [cam?.az, cam?.el, cam?.zoom]) // eslint-disable-line react-hooks/exhaustive-deps
  const redraw = useRef<() => void>(() => {})
  const tagsRef = useRef<Tag[]>([])
  const [tags, setTags] = useState<Tag[]>([])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.max(120, el.clientWidth)))
    ro.observe(el)
    // drawn only while near the screen
    const io = new IntersectionObserver(([e]) => setLive(e.isIntersecting), { rootMargin: '300px' })
    io.observe(el)
    return () => { ro.disconnect(); io.disconnect() }
  }, [])

  // the renderer: made when the scene comes near the screen, given back when it leaves
  const three = useRef<{ r: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; group: THREE.Group | null; mats: LineMaterial[]; fit: Fit; fitted?: boolean } | null>(null)
  const fitFor = useRef('')
  useEffect(() => {
    const el = box.current
    if (!live || !el) return
    let r: THREE.WebGLRenderer
    try { r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }) } catch { setFailed(true); return }
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    r.domElement.className = 'scene-canvas'
    el.prepend(r.domElement)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000)
    camera.up.set(0, 0, 1)
    scene.add(camera)
    scene.add(new THREE.AmbientLight(0xffffff, 1.4))
    const sun = new THREE.DirectionalLight(0xffffff, 1.8)
    sun.position.set(2, 3, 4)
    camera.add(sun)
    three.current = { r, scene, camera, group: null, mats: [], fit: { c: new THREE.Vector3(), r: 2, dist: 8 } }
    const lost = (e: Event) => { e.preventDefault(); setFailed(true) }
    r.domElement.addEventListener('webglcontextlost', lost)
    return () => {
      const th = three.current
      if (th) {
        try { setShot(th.r.domElement.toDataURL('image/png')) } catch { /* a lost context has no picture */ }
        if (th.group) disposeGroup(th.group)
        th.r.dispose(); th.r.forceContextLoss(); th.r.domElement.remove()
      }
      three.current = null
    }
  }, [live])

  // what to draw: rebuilt when the lines (or the theme's ink) change
  useEffect(() => {
    const th = three.current, el = box.current
    if (!th || !el) return
    if (th.group) { th.scene.remove(th.group); disposeGroup(th.group) }
    const prims = setup.lines.flatMap((l) => l.prims)
    // the camera is fitted to the shape once: moving a slider or playing an animation changes only numbers,
    // and refitting on every frame would make the scene swim
    const shape = src.split('\n').filter((l) => !/^\s*[a-zA-Zα-ω](?:_\w+)?\s*=\s*[^{}]*$/.test(l) || /^\s*[xyz]\s*=/.test(l)).join('\n')
    if (fitFor.current !== shape || !th.fitted) {
      th.fit = fitCamera(prims, th.camera, w / height, view.current)
      th.fitted = true
      fitFor.current = shape
    }
    const fit = th.fit
    th.mats = []
    const { group, tags } = build(setup, el, fit.r, chalk, th.mats)
    th.group = group
    th.scene.add(group)
    tagsRef.current = tags
    setTags(tags)
    redraw.current()
  }, [setup, chalk, live]) // eslint-disable-line react-hooks/exhaustive-deps

  // drawing once: the camera from the view, the canvas, then the labels where their points landed
  redraw.current = () => {
    const th = three.current
    if (!th) return
    const { r, camera, fit, mats } = th
    const v = view.current, az = (v.az * Math.PI) / 180, el = (v.el * Math.PI) / 180
    const dist = fit.dist / (v.zoom ?? 1)
    camera.aspect = w / height
    camera.position.set(fit.c.x + dist * Math.cos(el) * Math.cos(az), fit.c.y + dist * Math.cos(el) * Math.sin(az), fit.c.z + dist * Math.sin(el))
    camera.near = dist / 100; camera.far = dist * 10
    camera.lookAt(fit.c)
    camera.updateProjectionMatrix()
    r.setSize(w, height, false)
    r.domElement.style.width = w + 'px'; r.domElement.style.height = height + 'px'
    mats.forEach((m) => m.resolution.set(w, height))
    r.render(th.scene, camera)
    const tb = tagBox.current, svg = leaders.current
    if (!tb || !svg) return
    const q = new THREE.Vector3()
    tagsRef.current.forEach((g, i) => {
      const node = tb.children[i] as HTMLElement | undefined
      const ln = svg.children[i] as SVGLineElement | undefined
      if (!node) return
      q.set(...g.p).project(camera)
      const behind = q.z > 1
      const x = (q.x + 1) / 2 * w, y = (1 - q.y) / 2 * height
      const [dx, dy] = DIRS[g.anchor] ?? DIRS.ne
      const off = g.note ? 46 : 9
      const bx = x + dx * off, by = y + dy * off
      node.style.visibility = behind ? 'hidden' : 'visible'
      // the label on its side of the spot, but kept inside the picture (a note near the edge slides back in)
      const ow = node.offsetWidth, oh = node.offsetHeight
      const left = Math.max(4, Math.min(w - ow - 4, dx > 0.1 ? bx : dx < -0.1 ? bx - ow : bx - ow / 2))
      const top = Math.max(4, Math.min(height - oh - 4, dy > 0.1 ? by : dy < -0.1 ? by - oh : by - oh / 2))
      node.style.left = left + 'px'; node.style.top = top + 'px'
      if (ln) {
        ln.setAttribute('x1', String(x)); ln.setAttribute('y1', String(y))
        ln.setAttribute('x2', String(Math.max(left, Math.min(left + ow, bx)))); ln.setAttribute('y2', String(Math.max(top, Math.min(top + oh, by))))
        ln.style.visibility = g.note && !behind ? 'visible' : 'hidden'
      }
    })
  }
  useEffect(() => { redraw.current() }, [w, height, tags])

  // turning: one finger or the mouse; two fingers (or the wheel in a big view) zoom
  const touch = useRef(new Map<number, { x: number; y: number }>())
  const start = useRef<{ v: SceneCam; d?: number } | null>(null)
  const commit = useRef<number | undefined>(undefined)
  const moved = (nv: SceneCam) => {
    view.current = nv
    redraw.current()
    window.clearTimeout(commit.current)
    commit.current = window.setTimeout(() => onCam?.({ az: Math.round(nv.az), el: Math.round(nv.el), ...(nv.zoom && Math.abs(nv.zoom - 1) > 0.01 ? { zoom: +nv.zoom.toFixed(2) } : {}) }), 300)
  }
  const spread = () => { const p = [...touch.current.values()]; return p.length >= 2 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0 }
  const handlers = still ? {} : {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      touch.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      start.current = { v: { ...view.current }, d: touch.current.size >= 2 ? spread() : undefined }
    },
    onPointerMove: (e: React.PointerEvent) => {
      const s = start.current, p0 = touch.current.get(e.pointerId)
      if (!s || !p0) return
      if (touch.current.size >= 2) {
        touch.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
        if (s.d) moved({ ...s.v, zoom: Math.min(8, Math.max(0.3, (s.v.zoom ?? 1) * (spread() / s.d))) })
        return
      }
      const first = [...touch.current.values()][0]
      const dx = e.clientX - first.x, dy = e.clientY - first.y
      const level = e.shiftKey || (e.pointerType === 'touch' && !big)
      moved({ ...s.v, az: s.v.az - dx * 0.5, el: level ? s.v.el : Math.max(-89, Math.min(89, s.v.el + dy * 0.4)) })
    },
    onPointerUp: (e: React.PointerEvent) => {
      touch.current.delete(e.pointerId)
      start.current = touch.current.size ? { v: { ...view.current }, d: undefined } : null
      if (touch.current.size === 1) { const [id, p] = [...touch.current.entries()][0]; touch.current.set(id, p) }
    },
    onPointerCancel: (e: React.PointerEvent) => { touch.current.delete(e.pointerId); start.current = null },
    onWheel: big ? (e: React.WheelEvent) => { e.stopPropagation(); moved({ ...view.current, zoom: Math.min(8, Math.max(0.3, (view.current.zoom ?? 1) * Math.exp(-e.deltaY * 0.0015))) }) } : undefined,
  }
  const html = useMemo(() => tags.map((g) => labelHtml(g.text, katexHtml)), [tags])
  return (
    <div className={'scene' + (chalk ? ' chalk' : '') + (still ? ' still' : '') + (big ? ' big' : '')} ref={box} style={{ height }} role="img"
      aria-label={t('3D scene')} {...handlers}>
      {!three.current && shot && <img className="scene-shot" src={shot} alt="" draggable={false} />}
      {failed && <div className="scene-fail">{t('This device could not draw the 3D scene')}</div>}
      <svg ref={leaders} className="scene-leaders" width={w} height={height}>{tags.map((_, i) => <line key={i} />)}</svg>
      <div ref={tagBox} className="scene-tags">
        {tags.map((g, i) => <span key={i} className={'scene-tag' + (g.note ? ' note' : '')} dangerouslySetInnerHTML={{ __html: html[i] }} />)}
      </div>
    </div>
  )
}
