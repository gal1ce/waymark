/* A 3D scene (scenecore.ts) drawn with three.js. Loaded only when a scene is shown (React.lazy), so the rest of the
   app never pays for three. Drawn on demand: after a change, a turn or a resize; in a loop only while something in
   it moves (deep space twinkles, flowing grid lines, spin), and never for a still picture. A scene that has
   scrolled out of sight gives its WebGL context back and leaves a still picture, so a long chat of scenes never
   runs out of contexts (browsers allow about 16). Labels and notes are HTML over the canvas, so $maths$ is KaTeX. */

import katex from 'katex'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { labelHtml, type Anchor } from './graphcore'
import { readScene, solidPoints, type SceneSetup, type SPrim, type SStyle, type V3 } from './scenecore'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { t, useLang } from './i18n'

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

type Tag = { p: V3; text: string; anchor: Anchor; note?: boolean; axis?: boolean; from?: V3; free?: boolean }

function bounds(prims: SPrim[]): { c: THREE.Vector3; r: number; box: THREE.Box3 } {
  const box = new THREE.Box3(), v = new THREE.Vector3()
  const add = (x: number, y: number, z: number) => { if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) box.expandByPoint(v.set(x, y, z)) }
  for (const p of prims) {
    if (p.t === 'surface') for (let i = 0; i < p.pts.length; i += 3) add(p.pts[i], p.pts[i + 1], p.pts[i + 2])
    else if (p.t === 'solid') solidPoints(p).forEach((q) => add(...q))
    else if (p.t === 'line') p.pts.forEach((q) => add(...q))
    else if (p.t === 'text') continue
    else if (p.t === 'beam') { add(...p.a); add(...p.b) }
    else if (p.t === 'blackhole') { const [x, y, z] = p.p; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) add(x + dx * p.out * 0.75, y + dy * p.out * 0.75, z); add(x, y, z + p.r * 2.5); add(x, y, z - p.r * 2.5) }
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
function fitCamera(prims: SPrim[], camera: THREE.PerspectiveCamera, aspect: number, from: SceneCam, room: [number, number] = [0.8, 0.8], whole = false): Fit {
  const { c, r } = bounds(prims)
  const cam = camera.clone()
  cam.aspect = aspect
  const az = (from.az * Math.PI) / 180, el = (from.el * Math.PI) / 180
  const dir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el))
  cam.clearViewOffset()
  let dist = r / Math.sin((cam.fov * Math.PI) / 360)
  // the shape's own points (a surface's every few), not its box: a box's corners stick out past most shapes
  const corners: THREE.Vector3[] = []
  const add = (x: number, y: number, z: number) => { if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) corners.push(new THREE.Vector3(x, y, z)) }
  for (const p of prims) {
    if (p.t === 'surface') { const k = Math.max(1, Math.floor(p.pts.length / 3 / 1500)); for (let i = 0; i < p.pts.length; i += 3 * k) add(p.pts[i], p.pts[i + 1], p.pts[i + 2]) }
    else if (p.t === 'solid') solidPoints(p).forEach((q) => add(...q))
    else if (p.t === 'line') { const k = Math.max(1, Math.floor(p.pts.length / 300)); p.pts.forEach((q, i) => { if (i % k === 0 || i === p.pts.length - 1) add(...q) }) }
    else if (p.t === 'text') continue
    else if (p.t === 'beam') { add(...p.a); add(...p.b) }
    else if (p.t === 'blackhole') { const [x, y, z] = p.p; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) add(x + dx * p.out * (whole ? 0.82 : 0.75), y + dy * p.out * (whole ? 0.82 : 0.75), z); add(x, y, z + p.r * 2.5); add(x, y, z - p.r * 2.5) }
    else add(...p.p)
  }
  for (let pass = 0; pass < 3 && corners.length; pass++) {
    cam.position.copy(c).addScaledVector(dir, dist)
    cam.near = dist / 100; cam.far = dist * 10
    cam.lookAt(c); cam.updateProjectionMatrix(); cam.updateMatrixWorld()
    const most = Math.max(...corners.map((p) => { const q = p.clone().project(cam); return Math.max(Math.abs(q.x) / room[0], Math.abs(q.y) / room[1]) }))
    if (!Number.isFinite(most) || most <= 0) break
    dist *= Math.max(0.5, Math.min(2, most))   // labels and notes need a margin (on a board: the columns either side)
  }
  return { c, r, dist }
}

/** a lit, slightly rough surface (see-through when glass): the look of a model on a teacher's desk */
function meshMat(col: THREE.Color, o: { vc?: boolean; glass?: boolean; chalk?: boolean } = {}) {
  return new THREE.MeshStandardMaterial({
    color: o.vc ? 0xffffff : col, vertexColors: !!o.vc, side: THREE.DoubleSide, roughness: o.chalk ? 0.85 : 0.5, metalness: 0.02,
    transparent: !!o.glass, opacity: o.glass ? 0.3 : 1, depthWrite: !o.glass,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  })
}

const GRID_VS = `
varying vec2 vUv; varying vec3 vN; varying vec3 vP;
#ifdef USE_COLOR
varying vec3 vC;
#endif
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vP = mv.xyz; vN = normalMatrix * normal;
#ifdef USE_COLOR
  vC = color;
#endif
  gl_Position = projectionMatrix * mv;
}`
const GRID_FS = `
uniform float uTime; uniform vec2 uLines; uniform float uFlow; uniform vec3 uCol; uniform float uSpace; uniform float uGlass;
varying vec2 vUv; varying vec3 vN; varying vec3 vP;
#ifdef USE_COLOR
varying vec3 vC;
#endif
void main() {
  vec2 g = vUv * uLines; g.y -= uTime * uFlow;
  vec2 w = max(fwidth(g), vec2(1e-4));
  vec2 d = abs(fract(g - 0.5) - 0.5) / w;
  // lines that crowd together on screen (a throat, a far edge) fade, so they read as lines and never as a blur of light
  vec2 thin = clamp(1.0 / (w * 9.0), 0.1, 1.0);
  float core = max((1.0 - smoothstep(0.0, 1.25, d.x)) * thin.x, (1.0 - smoothstep(0.0, 1.25, d.y)) * thin.y);
  float halo = max((1.0 - smoothstep(0.0, 6.0, d.x)) * thin.x, (1.0 - smoothstep(0.0, 6.0, d.y)) * thin.y);
  vec3 base = uCol;
#ifdef USE_COLOR
  base = vC;
#endif
  vec3 n = normalize(vN), v = normalize(-vP);
  float facing = abs(dot(n, v)), rim = pow(1.0 - facing, 2.5);
  vec3 c; float a;
  if (uSpace > 0.5) {
    // light on black, added up: the near side brighter, the rim glowing, every line a thread of light
    vec3 lineC = mix(base, vec3(1.0), 0.45);
    c = base * (0.012 + 0.09 * rim) + lineC * (0.75 * core + 0.04 * halo);
    c *= gl_FrontFacing ? 1.0 : 0.45;
    a = 1.0;
  } else {
    // chalk on a board: the shape filled with the board, shaded a touch, its grid in chalk with grain
    float grain = fract(sin(dot(floor(gl_FragCoord.xy * 0.7), vec2(12.9898, 78.233))) * 43758.5453);
    vec3 fill = mix(vec3(0.085, 0.092, 0.089), base, 0.22) * (0.7 + 0.45 * facing);
    vec3 chalk = mix(vec3(0.93, 0.925, 0.89), base, 0.3);
    c = mix(fill, chalk, core * (0.65 + 0.35 * grain) + 0.08 * halo);
    a = mix(0.93, 0.35, uGlass) + core * 0.5;
  }
  gl_FragColor = vec4(c, min(a, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

/** a surface or solid drawn as its grid: threads of light in deep space, chalk lines on a board. The lines come from
 *  the shape's own (u, v), so a funnel's rings and spokes are its parameter lines, and they can stream (flow). */
function gridMat(col: THREE.Color, o: { space: boolean; lines: [number, number]; flow?: number; vc?: boolean; glass?: boolean }, time: { value: number }) {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: time, uLines: { value: new THREE.Vector2(...o.lines) }, uFlow: { value: o.flow ?? 0 }, uCol: { value: col },
      uSpace: { value: o.space ? 1 : 0 }, uGlass: { value: o.glass ? 1 : 0 } },
    vertexShader: GRID_VS, fragmentShader: GRID_FS, vertexColors: !!o.vc, side: THREE.DoubleSide,
    transparent: true, depthWrite: !o.space, blending: o.space ? THREE.AdditiveBlending : THREE.NormalBlending,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  })
}

/** a lit surface with its (u, v) grid drawn into it: crisp lines of any number at any zoom, fading where they crowd,
 *  and able to stream (flow). The model look: shaded like the others, its grid like ink on it */
function gridLit(col: THREE.Color, line: THREE.Color, o: { lines: [number, number]; flow?: number; vc?: boolean; glass?: boolean; strength?: number }, time: { value: number }) {
  const m = meshMat(col, { vc: o.vc, glass: o.glass })
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time
    sh.uniforms.uLines = { value: new THREE.Vector2(...o.lines) }
    sh.uniforms.uFlow = { value: o.flow ?? 0 }
    sh.uniforms.uLine = { value: line }
    sh.uniforms.uStrength = { value: o.strength ?? 0.85 }
    sh.vertexShader = 'varying vec2 vGUv;\n' + sh.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n  vGUv = uv;')
    sh.fragmentShader = 'uniform float uTime; uniform vec2 uLines; uniform float uFlow; uniform vec3 uLine; uniform float uStrength; varying vec2 vGUv;\n'
      + sh.fragmentShader.replace('#include <tonemapping_fragment>', `{
    vec2 g = vGUv * uLines; g.y -= uTime * uFlow;
    vec2 w = max(fwidth(g), vec2(1e-4)), d = abs(fract(g - 0.5) - 0.5) / w;
    vec2 thin = clamp(1.0 / (w * 9.0), 0.1, 1.0);
    float core = max((1.0 - smoothstep(0.0, 1.1, d.x)) * thin.x, (1.0 - smoothstep(0.0, 1.1, d.y)) * thin.y);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, uLine, core * uStrength);
  }
  #include <tonemapping_fragment>`)
  }
  m.customProgramCacheKey = () => 'grid-lit'
  return m
}

const BH_FS = `
uniform float uTime; uniform vec3 uCenter; uniform float uRs; uniform float uOut; uniform vec3 uCol;
uniform mat4 uInvProj; uniform mat4 uCamWorld;
varying vec2 vNdc;
float h1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(float x, float seed) { float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(h1(i + seed), h1(i + 1.0 + seed), f); }
void main() {
  vec4 pv = uInvProj * vec4(vNdc, 1.0, 1.0);
  vec3 rd = normalize((uCamWorld * vec4(pv.xyz / pv.w, 0.0)).xyz);
  vec3 o = (cameraPosition - uCenter) / uRs;
  // where this pixel's line of sight meets the plane of the disk (drawn flat, as in a drawing, not bent)
  float t = -o.z / rd.z;
  if (t <= 0.0 || abs(rd.z) < 1e-5) { gl_FragColor = vec4(0.0); return; }
  vec2 q = o.xy + rd.xy * t;
  float r = length(q);
  float rin = 3.0;
  float fr = max(fwidth(r), 1e-4);                 // how much radius one pixel covers here
  // the hole: black, with a crisp edge
  float hole = 1.0 - smoothstep(rin - fr, rin + fr, r);
  float spin = 0.9 * pow(max(r, rin), -1.5) * uTime;
  float a = atan(q.y, q.x) - spin;
  // many thin rings, each broken into arcs of its own, brighter near the hole and thinning out to the edge
  float D = 7.0;
  float k = r * D, id = floor(k), fk = fract(k);
  float lb = h1(id), lw = 0.55 + 0.9 * h1(id + 7.3);
  float dpx = abs(fk - 0.5) / D / fr;              // distance to the ring's centre, in pixels
  float line = 1.0 - smoothstep(0.45 * lw, 0.45 * lw + 0.9, dpx);
  float arcs = smoothstep(0.35, 0.55, vnoise(a * (3.0 + 9.0 * h1(id + 3.1)) + 6.2831 * h1(id + 1.7), id * 13.0));
  float crowd = clamp(fr * D * 1.6, 0.0, 1.0);      // rings closer than a pixel: their average, not a moire
  float rings = mix(line * arcs * (0.35 + 0.65 * lb), 0.32 * (0.35 + 0.65 * lb), crowd);
  // bands: wide light and dark zones across the radius, as in the drawing
  float band = 0.45 + 0.55 * vnoise(r * 1.6, 11.0);
  float env = smoothstep(rin, rin + 0.25, r) * (1.0 - smoothstep(uOut * 0.7, uOut, r));
  float inner = 0.55 + 1.6 * exp(-(r - rin) * 0.55);
  float lum = (0.3 + rings * 1.1) * band * env * inner;
  // grains: dots scattered through the disk, and sprayed thinly past its edge
  vec2 g = vec2(cos(a), sin(a)) * r * 6.0;      // grains fixed in the turning disk
  vec2 cell = floor(g), fc = fract(g);
  float pick = h2(cell);
  vec2 at = vec2(h2(cell + 3.7), h2(cell + 9.1)) * 0.8 + 0.1;
  float grain = 1.0 - smoothstep(0.3, 0.9, length((fc - at) / max(fwidth(g), vec2(1e-4))));
  float speck = step(0.93, h2(cell + 5.5)) * grain * env;   // dark specks in the disk, as in an engraving
  lum *= 1.0 - 0.6 * speck;
  float spray = r < uOut ? 0.0 : 0.05 * exp(-(r - uOut) * 0.9);
  lum += step(1.0 - spray, pick) * grain * (0.5 + 0.5 * h2(cell + 1.3));
  vec3 col = mix(uCol, vec3(1.0), 0.75) * min(lum, 1.4);
  float alpha = max(hole, clamp(lum, 0.0, 1.0));
  gl_FragColor = vec4(col * (1.0 - hole), alpha);
}`

/** a black hole drawn as an illustrator draws one: a black hole in the middle of a tilted disk of fine rings broken
 *  into arcs and scattered grains, turning faster inside; each pixel finds its point on the disk, so lines stay a
 *  pixel thin at any size */
function blackHole(p: { p: V3; r: number; out: number }, col: THREE.Color, time: { value: number }) {
  const m = new THREE.ShaderMaterial({
    uniforms: { uTime: time, uCenter: { value: new THREE.Vector3(...p.p) }, uRs: { value: p.r }, uOut: { value: p.out / p.r }, uCol: { value: col },
      uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() } },
    vertexShader: 'varying vec2 vNdc; void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: BH_FS, depthTest: false, depthWrite: false, transparent: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  })
  const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m)
  q.frustumCulled = false
  q.renderOrder = -1000
  q.onBeforeRender = (_r, _s, cam) => { m.uniforms.uInvProj.value.copy(cam.projectionMatrixInverse); m.uniforms.uCamWorld.value.copy(cam.matrixWorld) }
  return q
}

/** a soft round light with four thin spikes, white: tinted by its sprite's colour */
let flareTex: THREE.CanvasTexture | null = null
function flare() {
  if (flareTex) return flareTex
  const c = document.createElement('canvas'); c.width = c.height = 256
  const g = c.getContext('2d')!
  const rg = g.createRadialGradient(128, 128, 0, 128, 128, 128)
  rg.addColorStop(0, 'rgba(255,255,255,1)'); rg.addColorStop(0.06, 'rgba(255,255,255,0.95)'); rg.addColorStop(0.2, 'rgba(255,255,255,0.3)')
  rg.addColorStop(0.5, 'rgba(255,255,255,0.06)'); rg.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = rg; g.fillRect(0, 0, 256, 256)
  g.globalCompositeOperation = 'lighter'
  for (const [w, h] of [[256, 3], [3, 256]]) {
    const lg = w > h ? g.createLinearGradient(0, 0, 256, 0) : g.createLinearGradient(0, 0, 0, 256)
    lg.addColorStop(0, 'rgba(255,255,255,0)'); lg.addColorStop(0.5, 'rgba(255,255,255,0.8)'); lg.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = lg; g.fillRect(128 - w / 2, 128 - h / 2, w, h)
  }
  flareTex = new THREE.CanvasTexture(c)
  flareTex.colorSpace = THREE.SRGBColorSpace
  return flareTex
}

/** the scene's objects, and the labels to place over them */
function build(setup: SceneSetup, host: Element, size: number, chalk: boolean, mats: LineMaterial[], time: { value: number }): { group: THREE.Group; tags: Tag[] } {
  const group = new THREE.Group(), tags: Tag[] = []
  const space = setup.look === 'space', dark = chalk || space
  const WHITE = new THREE.Color('#ffffff')
  const ink = chalk ? new THREE.Color('#ecebe4') : space ? new THREE.Color('#dfe8ff') : cssColour('var(--c-ink)', host)
  const colourOf = (name: string) => {
    if (dark && (name === 'ink' || name === 'black')) return ink.clone()
    const c = cssColour(NAMED[name] ?? name, host)
    return chalk ? c.lerp(WHITE, 0.3) : space ? c.lerp(WHITE, 0.12) : c
  }
  /** a colour's edge: darker on paper, lighter on a blackboard, light itself in space */
  const edgeOf = (c: THREE.Color) => (space ? c.clone().lerp(WHITE, 0.6) : chalk ? c.clone().lerp(WHITE, 0.45) : c.clone().multiplyScalar(0.45))
  /** an object's material: lit on paper and on the board; in space it gives light, so it glows */
  const lit = (col: THREE.Color, glass?: boolean) => (space
    ? new THREE.MeshBasicMaterial({ color: col.clone().lerp(WHITE, 0.25).multiplyScalar(1.15), transparent: !!glass, opacity: glass ? 0.4 : 1 })
    : meshMat(col, { chalk, glass }))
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
  const Y = new THREE.Vector3(0, 1, 0)
  /** an arrow as an object: a round shaft and a cone, lit like the rest (a vector, a force, a velocity) */
  const arrow3d = (a: THREE.Vector3, b: THREE.Vector3, col: THREE.Color, thick: boolean, fine: boolean) => {
    const dir = b.clone().sub(a), len = dir.length()
    if (len < 1e-9) return
    dir.normalize()
    const rad = size * (fine ? 0.006 : 0.0105) * (thick ? 1.6 : 1)
    const h = Math.min(size * (fine ? 0.07 : 0.11), len * 0.4), hr = rad * (fine ? 3.2 : 2.7)
    const mat = lit(col)
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, len - h * 0.95, 20), mat)
    shaft.quaternion.setFromUnitVectors(Y, dir)
    shaft.position.copy(a).addScaledVector(dir, (len - h * 0.95) / 2)
    const head = new THREE.Mesh(new THREE.ConeGeometry(hr, h, 28), mat)
    head.quaternion.setFromUnitVectors(Y, dir)
    head.position.copy(b).addScaledVector(dir, -h / 2)
    group.add(shaft, head)
  }
  /** a solid with its edges drawn crisp (the creases, not every triangle) */
  const withEdges = (geo: THREE.BufferGeometry, mesh: THREE.Mesh, col: THREE.Color, st: SStyle) => {
    if (!st.wire) group.add(mesh)
    const eg = new LineSegmentsGeometry().fromEdgesGeometry(new THREE.EdgesGeometry(geo, 28))
    const l = new LineSegments2(eg, lineMat(st.wire ? col : edgeOf(col), st.wire ? 1.6 : 1.4, st.dashed))
    l.position.copy(mesh.position); l.quaternion.copy(mesh.quaternion)
    if (st.wire) {
      const wg = new LineSegmentsGeometry().fromWireframeGeometry(new THREE.WireframeGeometry(geo))
      const w = new LineSegments2(wg, lineMat(col, 1, false, 0.55))
      w.position.copy(mesh.position); w.quaternion.copy(mesh.quaternion)
      group.add(w)
    }
    if (!st.solid || st.wire) group.add(l)
  }
  for (const line of setup.lines) for (const p of line.prims) {
    if (p.t === 'solid') {
      const col = colourOf(p.s.color), A = new THREE.Vector3(...p.a), B = new THREE.Vector3(...p.b)
      let geo: THREE.BufferGeometry, at = A.clone(), top: THREE.Vector3
      const turnTo = (m: THREE.Object3D) => { const d = B.clone().sub(A); if (d.lengthSq() > 1e-12) m.quaternion.setFromUnitVectors(Y, d.normalize()) }
      if (p.kind === 'box') {
        geo = new THREE.BoxGeometry(Math.abs(B.x - A.x) || 1e-3, Math.abs(B.y - A.y) || 1e-3, Math.abs(B.z - A.z) || 1e-3)
        at = A.clone().add(B).multiplyScalar(0.5); top = new THREE.Vector3(at.x, at.y, Math.max(A.z, B.z))
      } else if (p.kind === 'sphere') {
        geo = new THREE.SphereGeometry(p.r, 72, 48); top = A.clone().add(new THREE.Vector3(0, 0, p.r))
      } else if (p.kind === 'torus') {
        geo = new THREE.TorusGeometry(p.r, p.r2, 48, 120); top = A.clone().add(new THREE.Vector3(p.r, 0, p.r2))
      } else {
        const len = A.distanceTo(B)
        geo = new THREE.CylinderGeometry(p.kind === 'cone' ? 0 : p.r, p.r, len, 96, 1, false)
        at = A.clone().add(B).multiplyScalar(0.5); top = B.clone()
      }
      const lines: [number, number] = p.s.lines ?? (p.kind === 'box' ? [4, 4] : p.kind === 'torus' ? [36, 14] : p.kind === 'sphere' ? [24, 12] : [24, 6])
      const mesh = new THREE.Mesh(geo, dark ? gridMat(col, { space, lines, flow: p.s.flow, glass: p.s.glass }, time) : meshMat(col, { glass: p.s.glass, chalk }))
      mesh.position.copy(at)
      if (p.kind === 'cylinder' || p.kind === 'cone') turnTo(mesh)
      withEdges(geo, mesh, col, p.s)
      if (p.label) tags.push({ p: [top.x, top.y, top.z], text: p.label.text, anchor: p.label.anchor })
      continue
    }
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
      const grid = !p.s.wire && !p.s.solid
      if (!p.s.wire) {
        const idx: number[] = []
        for (let i = 0; i < nu - 1; i++) for (let j = 0; j < nv - 1; j++) {
          const a = i * nv + j, b = a + 1, c = a + nv, d = c + 1
          if (ok[a] && ok[b] && ok[c] && ok[d]) idx.push(a, c, b, b, c, d)
        }
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
        if (grid) {
          const uv = new Float32Array(nu * nv * 2)
          for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) uv.set([i / (nu - 1), j / (nv - 1)], (i * nv + j) * 2)
          g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
        }
        g.setIndex(idx)
        g.computeVertexNormals()
        let vc = false
        if (p.s.heat) {
          const cols = new Float32Array(pos.length), c = new THREE.Color(), lo = p.zr?.[0] ?? z0, hi = p.zr?.[1] ?? z1
          for (let k = 0; k < nu * nv; k++) { heat((pos[k * 3 + 2] - lo) / Math.max(1e-9, hi - lo), c); cols.set([c.r, c.g, c.b], k * 3) }
          g.setAttribute('color', new THREE.BufferAttribute(cols, 3)); vc = true
        }
        const lines = p.s.lines ?? [24, 24]
        group.add(new THREE.Mesh(g, !grid ? meshMat(col, { vc, glass: p.s.glass, chalk })
          : dark ? gridMat(col, { space, lines, flow: p.s.flow, vc, glass: p.s.glass }, time)
          : gridLit(col, vc ? new THREE.Color('#1d2333') : edgeOf(col), { lines, flow: p.s.flow, vc, glass: p.s.glass, strength: vc ? 0.5 : 0.8 }, time)))
      }
      if (!p.s.solid && !grid) {
        // the grid: every line of a wire surface; on a filled one a light grid of about a dozen lines each way, enough
        // to read the shape's bend without hiding its colour
        const step = p.s.wire ? Math.max(1, Math.round((nu - 1) / 40)) : Math.max(1, Math.round((nu - 1) / 12))
        const pairs: number[] = []
        const seg = (a: number, b: number) => { if (ok[a] && ok[b]) pairs.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]) }
        for (let i = 0; i < nu; i += step) for (let j = 0; j < nv - 1; j++) seg(i * nv + j, i * nv + j + 1)
        for (let j = 0; j < nv; j += step) for (let i = 0; i < nu - 1; i++) seg(i * nv + j, (i + 1) * nv + j)
        if (pairs.length) {
          const wc = p.s.wire ? (space ? col.clone().lerp(WHITE, 0.4).multiplyScalar(1.4) : col) : p.s.heat ? (chalk ? ink.clone() : new THREE.Color('#1d2333')) : edgeOf(col)
          group.add(segs(pairs, lineMat(wc, p.s.wire ? 1.4 : 0.9, false, p.s.wire ? 1 : 0.3)))
        }
      }
      continue
    }
    if (p.t === 'line') {
      const col = colourOf(p.s.color)
      const P = p.pts.map((q) => new THREE.Vector3(...q))
      const fine = p.s.color === 'gray' && !!p.arrow   // the axes: thin, quiet, out of the way
      let tip: THREE.Vector3 | null = null
      if (p.arrow && P.length === 2 && !fine) {
        arrow3d(P[0], P[1], col, !!p.s.thick, false)
        tip = P[1]
      } else {
        if (p.arrow && P.length >= 2) {
          const a = P[P.length - 2], b = P[P.length - 1], dir = b.clone().sub(a), len = dir.length()
          if (len > 1e-9) {
            dir.normalize()
            const h = Math.min(size * 0.06, len * 0.3)
            tip = b.clone()
            P[P.length - 1] = b.clone().addScaledVector(dir, -h * 0.9)
            const cone = new THREE.Mesh(new THREE.ConeGeometry(h * 0.3, h, 24), lit(col))
            cone.quaternion.setFromUnitVectors(Y, dir)
            cone.position.copy(b).addScaledVector(dir, -h / 2)
            group.add(cone)
          }
        }
        const finite = (q: THREE.Vector3) => Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z)
        if (!p.segs && !p.s.dashed && P.length > 2 && P.every(finite)) {
          // a curve in space as a tube: it has depth and light like the surface it runs on
          const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(P), Math.min(600, P.length * 2), size * 0.006 * (p.s.thick ? 1.7 : 1), 10, false)
          group.add(new THREE.Mesh(tube, lit(col)))
        } else {
          const pairs: number[] = []
          if (p.segs) P.forEach((q) => pairs.push(q.x, q.y, q.z))
          else for (let i = 0; i + 1 < P.length; i++) if (finite(P[i]) && finite(P[i + 1])) pairs.push(P[i].x, P[i].y, P[i].z, P[i + 1].x, P[i + 1].y, P[i + 1].z)
          if (pairs.length) group.add(segs(pairs, lineMat(space && !fine ? col.clone().lerp(WHITE, 0.3).multiplyScalar(1.5) : col, p.s.thick ? 3.5 : fine ? 1.2 : p.segs ? 1.6 : 2.2, p.s.dashed, fine ? 0.8 : 1)))
        }
      }
      if (p.label) {
        // an arrow's label at its tip, a segment's at its middle, a curve's at its end
        const v = tip ?? (p.pts.length === 2 ? new THREE.Vector3(...p.pts[0]).lerp(new THREE.Vector3(...p.pts[1]), 0.5) : new THREE.Vector3(...p.pts[p.pts.length - 1]))
        const from = tip && P.length >= 2 ? new THREE.Vector3(...p.pts[p.pts.length - 2]) : null
        tags.push({ p: [v.x, v.y, v.z], text: p.label.text, anchor: p.label.anchor, axis: fine, ...(from ? { from: [from.x, from.y, from.z] as V3 } : {}) })
      }
      continue
    }
    if (p.t === 'text') { tags.push({ p: [0, 0, 0], text: p.label.text, anchor: 'e', note: true, free: true }); continue }
    if (p.t === 'blackhole') {
      group.add(blackHole(p, colourOf(p.s.color).lerp(WHITE, 0.15), time))
      if (p.label) tags.push({ p: [p.p[0], p.p[1], p.p[2] + p.r * 1.4], text: p.label.text, anchor: p.label.anchor })
      continue
    }
    if (p.t === 'glow') {
      // a light: a sprite that faces the viewer, and a small hot core that blooms
      const col = colourOf(p.s.color), r = p.r || size * 0.25
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: flare(), color: col.clone().lerp(WHITE, 0.35).multiplyScalar(space ? 1.2 : 1),
        blending: space ? THREE.AdditiveBlending : THREE.NormalBlending, transparent: true, depthWrite: false }))
      sp.scale.setScalar(r * 2.4); sp.position.set(...p.p)
      const core = new THREE.Mesh(new THREE.SphereGeometry(r * 0.09, 24, 16), new THREE.MeshBasicMaterial({ color: WHITE.clone().multiplyScalar(space ? 3 : 1) }))
      core.position.set(...p.p)
      group.add(sp, core)
      if (p.label) tags.push({ p: p.p, text: p.label.text, anchor: p.label.anchor })
      continue
    }
    if (p.t === 'beam') {
      // rays of light: many thin lines from near a, fanning out round b, bright at the start and fading out
      const col = colourOf(p.s.color), A = new THREE.Vector3(...p.a), B = new THREE.Vector3(...p.b)
      const axis = B.clone().sub(A), L = axis.length()
      if (L > 1e-9) {
        axis.normalize()
        const s1 = new THREE.Vector3().crossVectors(axis, Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0)).normalize()
        const s2 = new THREE.Vector3().crossVectors(axis, s1)
        const n = 110, pos: number[] = [], cols: number[] = []
        const hot = col.clone().lerp(WHITE, 0.6).multiplyScalar(space ? 0.9 : 1), cold = space ? new THREE.Color(0, 0, 0) : col.clone().lerp(WHITE, 0.85)
        let seed = 7
        const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
        for (let i = 0; i < n; i++) {
          const ang = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * p.r, k = 0.45 + 0.55 * rnd(), j = p.r * 0.06
          const a0 = A.clone().addScaledVector(s1, (rnd() - 0.5) * j).addScaledVector(s2, (rnd() - 0.5) * j)
          const b0 = A.clone().addScaledVector(axis, L * k).addScaledVector(s1, Math.cos(ang) * rr * k).addScaledVector(s2, Math.sin(ang) * rr * k)
          pos.push(a0.x, a0.y, a0.z, b0.x, b0.y, b0.z)
          const h = hot.clone().multiplyScalar(0.5 + 0.5 * rnd())
          cols.push(h.r, h.g, h.b, cold.r, cold.g, cold.b)
        }
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
        g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3))
        group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false,
          blending: space ? THREE.AdditiveBlending : THREE.NormalBlending, opacity: space ? 1 : 0.6 })))
      }
      if (p.label) tags.push({ p: p.b, text: p.label.text, anchor: p.label.anchor })
      continue
    }
    const col = colourOf(p.s.color)
    // in space a note's dot is a small steady light, not a star: it marks the place without blooming over it
    const dot = new THREE.Mesh(new THREE.SphereGeometry(size * (p.t === 'note' ? (space ? 0.011 : 0.016) : 0.022), 20, 14),
      space ? new THREE.MeshBasicMaterial({ color: col.clone().lerp(WHITE, 0.5).multiplyScalar(0.85) }) : lit(col))
    dot.position.set(...p.p)
    group.add(dot)
    if (p.label) tags.push({ p: p.p, text: p.label.text, anchor: p.label.anchor, note: p.t === 'note' })
  }
  floor(setup, group, size, dark, ink, lineMat, segs)
  return { group, tags }
}

/** A light grid square under the shape, as in a textbook's 3D figure: it shows which way is down and how far away
 *  things are, and each labelled point drops a dashed line to it. Ordinary shapes get one by themselves; the drawn
 *  ones (a black hole, a wormhole, lights, 4D shapes) and deep space only when asked (floor on). */
function floor(setup: SceneSetup, group: THREE.Group, size: number, dark: boolean, ink: THREE.Color,
  lineMat: (c: THREE.Color, w: number, dashed?: boolean, alpha?: number) => LineMaterial, segs: (pairs: number[], m: LineMaterial) => LineSegments2) {
  if (setup.floor === 'off' || (setup.floor !== 'on' && (setup.special || setup.look === 'space'))) return
  const prims = setup.lines.flatMap((l) => l.prims)
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity
  const add = (x: number, y: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); z0 = Math.min(z0, z); z1 = Math.max(z1, z)
  }
  let shapes = 0
  for (const p of prims) {
    if (p.t === 'surface') { shapes++; for (let i = 0; i < p.pts.length; i += 3) add(p.pts[i], p.pts[i + 1], p.pts[i + 2]) }
    else if (p.t === 'solid') { shapes++; solidPoints(p).forEach((q) => add(...q)) }
    else if (p.t === 'line') { if (!(p.s.color === 'gray' && p.arrow)) { shapes++; p.pts.forEach((q) => add(...q)) } }
    else if (p.t === 'point' || p.t === 'note') add(...p.p)
  }
  if (!shapes || !Number.isFinite(x0)) return
  // a round step (1, 2 or 5 × 10^k) giving about ten squares across the larger side, the square a step past the shape
  const span = Math.max(x1 - x0, y1 - y0, (z1 - z0) * 0.5, 1e-6)
  const raw = span / 10, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map((k) => k * mag).find((k) => k >= raw) ?? raw
  const gx0 = Math.floor(x0 / step - 1) * step, gx1 = Math.ceil(x1 / step + 1) * step
  const gy0 = Math.floor(y0 / step - 1) * step, gy1 = Math.ceil(y1 / step + 1) * step
  // a flat shape lies on its floor; anything with height stands a little above it
  const fz = z1 - z0 < span * 0.02 ? z0 - span * 0.002 : z0 - (z1 - z0) * 0.06
  const pairs: number[] = []
  for (let x = gx0; x <= gx1 + step / 2; x += step) pairs.push(x, gy0, fz, x, gy1, fz)
  for (let y = gy0; y <= gy1 + step / 2; y += step) pairs.push(gx0, y, fz, gx1, y, fz)
  const col = dark ? ink.clone() : ink.clone()
  group.add(segs(pairs, lineMat(col, 1, false, dark ? 0.14 : 0.16)))
  // the square's edge a touch stronger, so it reads as a sheet seen in perspective
  group.add(segs([gx0, gy0, fz, gx1, gy0, fz, gx1, gy0, fz, gx1, gy1, fz, gx1, gy1, fz, gx0, gy1, fz, gx0, gy1, fz, gx0, gy0, fz], lineMat(col, 1.2, false, dark ? 0.3 : 0.32)))
  // drops from the labelled points to the floor
  const drops: number[] = []
  for (const p of prims) if (p.t === 'point' && p.p[2] - fz > span * 0.04) drops.push(p.p[0], p.p[1], p.p[2], p.p[0], p.p[1], fz)
  if (drops.length) group.add(segs(drops, lineMat(col, 1.1, true, 0.5)))
  void size
}

/** A wide scene with notes is laid out as a board split in two: the shape in the left half, the title and the notes
 *  in the right half, with arrows from the notes about parts of the shape. Fractions of the width; null when the
 *  scene is drawn plainly (narrow, or nothing written on it). */
type Board = { mx: number; room: number } | null
const BOARD_W = 640
function boardOf(w: number, prims: SPrim[]): Board {
  if (w < BOARD_W || !prims.some((p) => p.t === 'note' || p.t === 'text')) return null
  // the left half, less its margins, is the shape's
  return { mx: 0.25, room: 0.42 }
}
const boardKey = (b: Board) => (b ? `${b.mx}` : '')

/** A note's words as a board shows them: its **heading**, its formulas large, the rest small. A short bit of words
 *  right after a formula (a unit, a comma) stays on the formula's line. Off a board the parts run on as one line. */
function noteHtml(text: string, render: (tex: string) => string): string {
  const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const m = /^\s*\*\*(.+?)\*\*\s*([\s\S]*)$/.exec(text)
  const head = m ? `<span class="bh">${esc(m[1])}</span>` : ''
  const parts = (m ? m[2] : text).split('$')
  let out = '', open = false
  for (let i = 0; i < parts.length; i++) {
    const x = parts[i]
    if (i % 2) {
      const big = x.trim().length > 5 && /=|\\approx|\\propto|\\[dt]?frac|\\sqrt|\\int|\\sum/.test(x)
      if (big) { out += `<span class="bf">${render(x)}`; open = true; continue }
      out += render(x)
    } else {
      if (open) {
        // a unit or a comma right after the formula ("$r_s \approx 3$ km,") stays on its line; words go below it
        const keep = /^\s*(?:[,.;:]|\S{1,3}(?:[,.;:]|(?=\s*$)))/.exec(x)?.[0] ?? ''
        out += esc(keep) + '</span>'; open = false
        const rest = x.slice(keep.length)
        if (rest.trim()) out += `<span class="bs">${esc(rest)}</span>`
      } else if (x.trim()) out += `<span class="bs">${esc(x)}</span>`
    }
  }
  if (open) out += '</span>'
  return head + out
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
export default function SceneView({ src, height: given, cam, onCam, still, big, onPick, title, plain }: {
  src: string; height: number; cam?: SceneCam; onCam?: (c: SceneCam) => void
  /** the picture's title: written at the head of the board when the scene is laid out as one */
  title?: string
  /** set: a click (not a drag) on the shape gives the point it hit, and the side of the picture it is on */
  onPick?: (p: V3, side: Anchor) => void
  /** a picture of the scene (a card on a board, a page being read): it doesn't turn */
  still?: boolean
  /** shown on its own (enlarged): the wheel zooms and a finger turns it any way */
  big?: boolean
  /** never laid out as a board of its own (it is a picture on one): its notes are callouts by the shape */
  plain?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const tagBox = useRef<HTMLDivElement>(null)
  const leaders = useRef<SVGSVGElement>(null)
  const [w, setW] = useState(480)
  // a board with more on it than fits the picture's height, written at a readable size, makes the picture taller
  const [boardH, setBoardH] = useState(0)
  const height = Math.max(given, Math.min(boardH, Math.round(given * 1.6)))
  const [live, setLive] = useState(false)
  const [shot, setShot] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  // a context the browser took back while the scene was on screen (too many at once) is made again, a few times at most
  const [again, setAgain] = useState(0)
  const setup = useMemo(() => readScene(src), [src])
  const chalk = setup.chalk
  const view = useRef<SceneCam>({ ...SCENE_CAM, ...setup.view, ...cam })
  useEffect(() => { if (cam) { view.current = { ...view.current, ...cam }; redraw.current() } }, [cam?.az, cam?.el, cam?.zoom]) // eslint-disable-line react-hooks/exhaustive-deps
  const redraw = useRef<() => void>(() => {})
  const tagsRef = useRef<Tag[]>([])
  const [tags, setTags] = useState<Tag[]>([])
  const titleEl = useRef<HTMLDivElement>(null)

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
  const three = useRef<{ r: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; group: THREE.Group | null; mats: LineMaterial[]; fit: Fit; fitted?: boolean
    time: { value: number }; comp?: EffectComposer; compSize?: string } | null>(null)
  const fitFor = useRef('')
  useEffect(() => {
    const el = box.current
    if (!live || !el) return
    let r: THREE.WebGLRenderer
    try { r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }) } catch { setFailed(true); return }
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    r.toneMapping = THREE.NeutralToneMapping
    r.domElement.className = 'scene-canvas'
    el.prepend(r.domElement)
    const scene = new THREE.Scene()
    // soft light from all round (a room's reflections) and a key light over the viewer's shoulder: shapes read by
    // their shading, the way a model on a desk does
    const pm = new THREE.PMREMGenerator(r)
    const env = pm.fromScene(new RoomEnvironment(), 0.04).texture
    pm.dispose()
    scene.environment = env
    scene.environmentIntensity = 0.75
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000)
    camera.up.set(0, 0, 1)
    scene.add(camera)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8890a0, 0.5))
    const sun = new THREE.DirectionalLight(0xffffff, 1.5)
    sun.position.set(-1.5, 2.5, 3)
    camera.add(sun)
    three.current = { r, scene, camera, group: null, mats: [], fit: { c: new THREE.Vector3(), r: 2, dist: 8 }, time: { value: 0 } }
    const lost = (e: Event) => { e.preventDefault(); setAgain((n) => (n < 3 ? n + 1 : n)) }
    r.domElement.addEventListener('webglcontextlost', lost)
    return () => {
      const th = three.current
      // giving the context back on purpose is not a loss to report
      r.domElement.removeEventListener('webglcontextlost', lost)
      if (th) {
        try { setShot(th.r.domElement.toDataURL('image/png')) } catch { /* a lost context has no picture */ }
        if (th.group) disposeGroup(th.group)
        th.comp?.dispose()
        env.dispose()
        th.r.dispose(); th.r.forceContextLoss(); th.r.domElement.remove()
      }
      three.current = null
    }
  }, [live, again])

  // what to draw: rebuilt when the lines (or the theme's ink) change
  useEffect(() => {
    const th = three.current, el = box.current
    if (!th || !el) return
    if (th.group) { th.scene.remove(th.group); disposeGroup(th.group) }
    const prims = setup.lines.flatMap((l) => l.prims)
    // the camera is fitted to the shape once: moving a slider or playing an animation changes only numbers,
    // and refitting on every frame would make the scene swim
    const shape = src.split('\n').filter((l) => !/^\s*[a-zA-Zα-ω](?:_\w+)?\s*=\s*[^{}]*$/.test(l) || /^\s*[xyz]\s*=/.test(l)).join('\n')
    const board = boardOf(w, prims)
    // refitted when the shape, the layout or the picture's proportions change (a box settling into its size)
    const fitKey = shape + boardKey(board) + '|' + Math.round((w / height) * 8)
    if (fitFor.current !== fitKey || !th.fitted) {
      // on a board the shape keeps to its own part of the picture and leaves the rest to the notes and the board
      // a black hole on a board is turned on its side, tall in its half (the camera rolled a quarter turn), so its
    // width on screen is what the fit sees as height: the room is given the other way round
    // (not on a teaching board's picture, where it sits among cards drawn upright: there it lies as it is seen)
    const tall = !!board && !plain && prims.some((p) => p.t === 'blackhole')
    const room: [number, number] = !board ? [0.8, 0.8] : tall ? [0.62 * height / w, 0.7 * board.room * w / height] : [board.room, 0.84]
    th.fit = fitCamera(prims, th.camera, w / height, view.current, room, !!board)
      th.fitted = true
      fitFor.current = fitKey
    }
    const fit = th.fit
    th.mats = []
    const { group, tags } = build(setup, el, fit.r, chalk, th.mats, th.time)
    const hole = prims.some((q) => q.t === 'blackhole')
    th.scene.background = setup.look === 'space' ? new THREE.Color(hole ? '#000000' : '#05070c') : null
    th.r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    th.group = group
    th.scene.add(group)
    tagsRef.current = tags
    setTags(tags)
    redraw.current()
  }, [setup, chalk, live, again, boardKey(boardOf(w, setup.lines.flatMap((l) => l.prims))), Math.round((w / height) * 8)]) // eslint-disable-line react-hooks/exhaustive-deps

  // drawing once: the camera from the view, the canvas, then the labels where their points landed
  redraw.current = () => {
    const th = three.current
    if (!th) return
    const { r, camera, fit, mats } = th
    const v = view.current, az = (v.az * Math.PI) / 180, el = (v.el * Math.PI) / 180
    const dist = fit.dist / (v.zoom ?? 1)
    camera.aspect = w / height
    camera.position.set(fit.c.x + dist * Math.cos(el) * Math.cos(az), fit.c.y + dist * Math.cos(el) * Math.sin(az), fit.c.z + dist * Math.sin(el))
    camera.near = dist / 100; camera.far = Math.max(dist * 10, fit.r * 40)
    camera.lookAt(fit.c)
    // on a board the shape is drawn left of the middle: the picture is the same, moved over
    const shift = boardOf(w, setup.lines.flatMap((l) => l.prims))
    if (shift && !plain && setup.lines.some((l) => l.prims.some((p) => p.t === 'blackhole'))) { camera.rotateZ(-Math.PI / 2 + 0.25); camera.updateMatrixWorld() }
    if (shift) camera.setViewOffset(w, height, (0.5 - shift.mx) * w, 0, w, height)
    else camera.clearViewOffset()
    camera.updateProjectionMatrix()
    r.setSize(w, height, false)
    r.domElement.style.width = w + 'px'; r.domElement.style.height = height + 'px'
    mats.forEach((m) => m.resolution.set(w, height))
    // a drawn black hole is crisp lines: no glow round them
    if (setup.look === 'space' && !setup.lines.some((l) => l.prims.some((p) => p.t === 'blackhole'))) {
      // deep space: what gives light blooms a little into the dark round it
      if (!th.comp) {
        const comp = new EffectComposer(r)
        comp.addPass(new RenderPass(th.scene, camera))
        comp.addPass(new UnrealBloomPass(new THREE.Vector2(w, height), 0.55, 0.4, 0.72))
        comp.addPass(new OutputPass())
        th.comp = comp
      }
      const key = `${w}x${height}x${r.getPixelRatio()}`
      if (th.compSize !== key) { th.comp.setPixelRatio(r.getPixelRatio()); th.comp.setSize(w, height); th.compSize = key }
      th.comp.render()
    } else r.render(th.scene, camera)
    const tb = tagBox.current, svg = leaders.current
    if (!tb || !svg) return
    const q = new THREE.Vector3()
    const placed: { l: number; t: number; r: number; b: number }[] = []
    const bd = boardOf(w, setup.lines.flatMap((l) => l.prims)), board = !!bd
    const root = tb.parentElement, ttl = titleEl.current
    root?.classList.toggle('board', board)
    // a note's leader: a gentle curve from the words to the spot, with an open arrowhead there (as drawn in chalk)
    const curve = (x1: number, y1: number, x2: number, y2: number, bend: number, head: boolean) => {
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, L = Math.hypot(x2 - x1, y2 - y1) || 1
      const cx = mx - ((y2 - y1) / L) * L * bend, cy = my + ((x2 - x1) / L) * L * bend
      let d = `M${x1.toFixed(1)} ${y1.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`
      if (head) {
        const tx = x2 - cx, ty = y2 - cy, tl = Math.hypot(tx, ty) || 1, ux = tx / tl, uy = ty / tl, a = 9
        d += ` M${(x2 - a * ux - a * 0.5 * uy).toFixed(1)} ${(y2 - a * uy + a * 0.5 * ux).toFixed(1)} L${x2.toFixed(1)} ${y2.toFixed(1)} L${(x2 - a * ux + a * 0.5 * uy).toFixed(1)} ${(y2 - a * uy - a * 0.5 * ux).toFixed(1)}`
      }
      return d
    }
    if (bd) {
      // the board: the picture split in two, with a margin all round. The shape is drawn in the left half; the right
      // half has the title, then the notes about parts of the shape (in the order of their spots, top to bottom, so
      // their arrows don't cross), then the other notes, one under another. A note about a part has an arrow to it.
      const pad = 24, left = Math.round(w / 2 + pad / 2), width = w - left - pad
      const spot = new Map<number, { x: number; y: number; behind: boolean }>()
      const tied: number[] = [], free: number[] = []
      tagsRef.current.forEach((g, i) => {
        if (!g.note || !tb.children[i]) return
        if (g.free) { free.push(i); return }
        q.set(...g.p).project(camera)
        spot.set(i, { x: (q.x + 1) / 2 * w, y: (1 - q.y) / 2 * height, behind: q.z > 1 })
        tied.push(i)
      })
      tied.sort((a, b) => spot.get(a)!.y - spot.get(b)!.y)
      const node = (i: number) => tb.children[i] as HTMLElement
      let scale = 1
      for (let pass = 0; pass < 5; pass++) {
        root?.style.setProperty('--bscale', String(scale))
        let y = pad
        if (ttl) { ttl.style.left = left + 'px'; ttl.style.top = y + 'px'; ttl.style.maxWidth = width + 'px'; y += ttl.offsetHeight + 20 * scale }
        for (const i of [...tied, ...free]) {
          const n = node(i)
          n.style.maxWidth = width + 'px'; n.style.left = left + 'px'; n.style.top = y + 'px'; n.style.visibility = 'visible'
          y += n.offsetHeight + 16 * scale
        }
        // fill the column's height: grow a short board, shrink a long one
        const used = y - 16 * scale - pad, room = height - pad * 2, next = Math.min(1.4, Math.max(0.6, scale * Math.sqrt(room / used)))
        if (used <= room && (Math.abs(next - scale) < 0.03 || next <= scale)) break
        if (used > room && scale <= 0.85) {
          // too much to write it smaller and still read it: the picture grows to hold it instead
          const need = Math.ceil(y - 16 * scale + pad)
          if (need > height && need !== boardH) setBoardH(need)
          break
        }
        scale = used > room ? Math.max(0.85, Math.min(next, scale * 0.96)) : next
      }
      for (const i of free) { const ln = svg.children[i] as SVGPathElement | undefined; if (ln) ln.style.visibility = 'hidden' }
      for (const i of tied) {
        const ln = svg.children[i] as SVGPathElement | undefined, sp = spot.get(i)!, n = node(i)
        if (!ln) continue
        if (sp.behind) { ln.style.visibility = 'hidden'; continue }
        // from just left of the note's heading to the spot, bowed gently, with its head at the spot
        const x1 = left - 8, y1 = n.offsetTop + Math.min(13, n.offsetHeight / 2)
        const L = Math.hypot(sp.x - x1, sp.y - y1) || 1, x2 = sp.x - ((sp.x - x1) / L) * 5, y2 = sp.y - ((sp.y - y1) / L) * 5
        ln.setAttribute('d', curve(x1, y1, x2, y2, y1 < sp.y ? 0.1 : -0.1, true))
        ln.style.visibility = 'visible'
      }
    } else root?.style.removeProperty('--bscale')
    tagsRef.current.forEach((g, i) => {
      if (board && g.note) return
      const node = tb.children[i] as HTMLElement | undefined
      const ln = svg.children[i] as SVGPathElement | undefined
      if (!node) return
      node.style.maxWidth = ''
      if (g.free) {
        // words tied to no point, on a narrow picture: stacked in its top left corner
        const top = placed.filter((o) => o.l < 20).reduce((m, o) => Math.max(m, o.b + 6), 6)
        node.style.left = '6px'; node.style.top = top + 'px'; node.style.visibility = 'visible'
        placed.push({ l: 6, t: top, r: 6 + node.offsetWidth, b: top + node.offsetHeight })
        if (ln) ln.style.visibility = 'hidden'
        return
      }
      q.set(...g.p).project(camera)
      const behind = q.z > 1
      const x = (q.x + 1) / 2 * w, y = (1 - q.y) / 2 * height
      let [dx, dy] = DIRS[g.anchor] ?? DIRS.ne
      if (g.from) {
        // an arrow's label goes on past its tip, the way the arrow points on screen, so it never sits on the head
        const f = new THREE.Vector3(...g.from).project(camera)
        const sx = (q.x - f.x) * w, sy = -(q.y - f.y) * height, L = Math.hypot(sx, sy)
        if (L > 1) { dx = sx / L; dy = sy / L }
      }
      const off = g.note ? 46 : g.axis ? 16 : g.from ? 12 : 9
      const bx = x + dx * off, by = y + dy * off
      node.style.visibility = behind ? 'hidden' : 'visible'
      // the label on its side of the spot, but kept inside the picture (a note near the edge slides back in)
      const ow = node.offsetWidth, oh = node.offsetHeight
      const left = Math.max(4, Math.min(w - ow - 4, dx > 0.1 ? bx : dx < -0.1 ? bx - ow : bx - ow / 2))
      let top = Math.max(4, Math.min(height - oh - 4, dy > 0.1 ? by : dy < -0.1 ? by - oh : by - oh / 2))
      const top0 = top
      // a label never covers another one: it moves down (or up near the bottom) until it is clear
      if (!behind) {
        const down = top + oh < height * 0.8
        for (let k = 0; k < 8; k++) {
          const hit = placed.find((o) => left < o.r + 4 && left + ow > o.l - 4 && top < o.b + 4 && top + oh > o.t - 4)
          if (!hit) break
          top = down ? hit.b + 6 : hit.t - oh - 6
        }
        top = Math.max(4, Math.min(height - oh - 4, top))
      }
      if (!behind) placed.push({ l: left, t: top, r: left + ow, b: top + oh })
      node.style.left = left + 'px'; node.style.top = top + 'px'
      if (ln) {
        ln.setAttribute('d', curve(Math.max(left, Math.min(left + ow, bx)), Math.max(top, Math.min(top + oh, by)), x, y, 0, false))
        // a note always has its leader; a label gets one when it had to move off its spot
        ln.style.visibility = (g.note || Math.abs(top - top0) > 1) && !behind ? 'visible' : 'hidden'
      }
    })
  }
  useEffect(() => { redraw.current() }, [w, height, tags, title])

  // turning: one finger or the mouse; two fingers (or the wheel in a big view) zoom
  const touch = useRef(new Map<number, { x: number; y: number }>())
  const start = useRef<{ v: SceneCam; d?: number } | null>(null)

  // something in the scene moves: stars twinkle in deep space, grid lines flow, the scene spins. A loop runs then, only
  // while the scene is near the screen and the tab is shown, and not at all for a still picture or with reduced motion
  const moving = !still && (setup.look === 'space' || !!setup.spin || setup.lines.some((l) => l.prims.some((q) => 's' in q && !!q.s.flow)))
  useEffect(() => {
    if (!live || !moving || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let raf = 0, last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const th = three.current
      if (th && !document.hidden) {
        th.time.value += dt
        if (setup.spin && !start.current) view.current = { ...view.current, az: view.current.az + setup.spin * dt }
        redraw.current()
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [live, moving, setup.spin, again]) // eslint-disable-line react-hooks/exhaustive-deps
  const commit = useRef<number | undefined>(undefined)
  const moved = (nv: SceneCam) => {
    view.current = nv
    redraw.current()
    window.clearTimeout(commit.current)
    commit.current = window.setTimeout(() => onCam?.({ az: Math.round(nv.az), el: Math.round(nv.el), ...(nv.zoom && Math.abs(nv.zoom - 1) > 0.01 ? { zoom: +nv.zoom.toFixed(2) } : {}) }), 300)
  }
  const spread = () => { const p = [...touch.current.values()]; return p.length >= 2 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0 }
  const downAt = useRef<{ x: number; y: number } | null>(null)
  const pick = (e: React.PointerEvent) => {
    const th = three.current, el = box.current
    if (!onPick || !th?.group || !el) return
    const r = el.getBoundingClientRect()
    const nx = ((e.clientX - r.left) / r.width) * 2 - 1, ny = -((e.clientY - r.top) / r.height) * 2 + 1
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(nx, ny), th.camera)
    const hit = ray.intersectObjects(th.group.children.filter((o) => (o as THREE.Mesh).isMesh), false)[0]
    if (!hit) return
    const k = (v: number) => Math.round(v * 100) / 100
    onPick([k(hit.point.x), k(hit.point.y), k(hit.point.z)], (nx > 0.2 ? 'nw' : 'ne') as Anchor)
  }
  const handlers = still ? {} : {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return
      downAt.current = { x: e.clientX, y: e.clientY }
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
      const d = downAt.current
      if (d && touch.current.size === 1 && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) pick(e)
      downAt.current = null
      touch.current.delete(e.pointerId)
      start.current = touch.current.size ? { v: { ...view.current }, d: undefined } : null
      if (touch.current.size === 1) { const [id, p] = [...touch.current.entries()][0]; touch.current.set(id, p) }
    },
    onPointerCancel: (e: React.PointerEvent) => { touch.current.delete(e.pointerId); start.current = null },
    onWheel: big ? (e: React.WheelEvent) => { e.stopPropagation(); moved({ ...view.current, zoom: Math.min(8, Math.max(0.3, (view.current.zoom ?? 1) * Math.exp(-e.deltaY * 0.0015))) }) } : undefined,
  }
  const html = useMemo(() => tags.map((g) => (g.note ? noteHtml(g.text, katexHtml) : labelHtml(g.text, katexHtml))), [tags])
  const [lang] = useLang()
  // the board's title in capitals, as chalked at the head of a board (its formulas left as they are)
  // a title "Name: what it says" is the name in capitals with what it says under it, smaller
  const titleHtml = useMemo(() => {
    if (!title) return ''
    const up = (x: string) => x.split('$').map((y, i) => (i % 2 ? y : y.toLocaleUpperCase(lang === 'tr' ? 'tr-TR' : 'en-US'))).join('$')
    const cut = /^([^$:]{3,60}):\s+(.+)$/.exec(title)
    return cut ? `${labelHtml(up(cut[1]), katexHtml)}<span class="sub">${labelHtml(cut[2], katexHtml)}</span>` : labelHtml(up(title), katexHtml)
  }, [title, lang])
  return (
    <div className={'scene' + (chalk ? ' chalk' : '') + (setup.look === 'space' ? ' space' : '') + (still ? ' still' : '') + (big ? ' big' : '') + (onPick ? ' picking' : '')} ref={box} style={{ height }} role="img"
      aria-label={t('3D scene')} {...handlers}>
      {!three.current && shot && <img className="scene-shot" src={shot} alt="" draggable={false} />}
      {failed && <div className="scene-fail">{t('This device could not draw the 3D scene')}</div>}
      <svg ref={leaders} className="scene-leaders" width={w} height={height}>{tags.map((_, i) => <path key={i} />)}</svg>
      {title && <div ref={titleEl} className="scene-btitle" dangerouslySetInnerHTML={{ __html: titleHtml }} />}
      <div ref={tagBox} className="scene-tags">
        {tags.map((g, i) => <span key={i} className={'scene-tag' + (g.note ? ' note' : '') + (g.free ? ' free' : '') + (g.axis ? ' axis' : '')} dangerouslySetInnerHTML={{ __html: html[i] }} />)}
      </div>
    </div>
  )
}
