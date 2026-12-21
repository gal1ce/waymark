/* 3D scenes written line by line, like graphs and diagrams; Scene.tsx draws them with three.js. Coordinates are
   maths ones: x and y across, z up. Numbers may be expressions and use the block's sliders (a = 2).

     box (0, 0, 0) (2, 2, 2) blue                                  a box between two opposite corners
     sphere (0, 0, 0) 1.5                                          a ball: centre and radius
     cylinder (0, 0, 0) (0, 0, 2) 1                                bottom centre, top centre, radius (any direction)
     cone (0, 0, 0) (0, 0, 2) 1                                    base centre, tip, radius
     torus (0, 0, 0) 2 0.6                                         centre, ring radius, tube radius (around z)
     surface z = sin(x) cos(y) {-3 < x < 3, -3 < y < 3} blue        z over a rectangle
     surface z = abs(gamma(x + i y)) {-4 < x < 4, -3 < y < 3, 0 < z < 6} heat   i makes it complex; z is cut to 0..6
     surface (cos u (2 + cos v), sin u (2 + cos v), sin v) {0 < u < 2pi, 0 < v < 2pi} wire    a parametric surface
     curve (cos t, sin t, t/4) {0 < t < 12} red                    a curve in space
     point (0, 0, 1) "A" ne                                        a dot with a label
     arrow (0, 0, 0) (1, 0, 1) green "$\vec F$" n                  an arrow with a label at its tip
     line (0, 0, 0) (1, 1, 0) (1, 1, 1) dashed                     a polyline
     note (1, 0, 0.8) "$K = \frac{1}{R_1 R_2}$ here" e             a callout: a dot, a leader line and a bubble
     text "$S = \frac{k_B A}{4 \ell_P^2}$ entropy"                  words or a formula on the board beside the shape, tied to no point
     axes 3                                                        x y z axes of this length
     floor off                                                     no floor grid under the shape (it has one by itself)
     polytope 600cell purple                                       a 4D polytope seen in 3D: 5cell 16cell tesseract 24cell 600cell
     rotate4 xw a                                                  turns 4D polytopes in a plane (xw yw zw xy xz yz) by an angle
     blackhole (0, 0, 0) 1 10                                      a black hole: centre, horizon radius, outer edge of its disk (drawn: rings, grains)
     wormhole 1 2.5 blue flow                                      a wormhole in folded space: throat radius, half the gap between the sheets
     glow (0, 0, 2) 0.8 blue                                       a light: a glowing star of this size
     beam (0, 0, 2) (0, 0, 5) 1.5 blue                             a spray of light rays from a point, spreading to this radius
     look chalk                                                    a blackboard: black ground, chalk lines
     look space                                                    glowing grid lines on a dark ground, light that blooms
     spin 8                                                        the scene turns by itself, degrees a second
     view 30 20                                                    the camera's turn and height in degrees

   Words after a shape: a colour (blue red green orange purple ink gray), glass (see-through), wire (lines only), solid (no lines),
   heat (coloured by height), dashed, thick, res 80 (grid size of a surface), lines 24 (or lines 48 12: grid lines drawn
   on a surface each way), flow 1 (the grid lines stream along v, -1 the other way; with look space or chalk). */

import { compileExpr, evalNum, type Anchor } from './graphcore'

export type V3 = [number, number, number]
export type SLabel = { text: string; anchor: Anchor }
export type SStyle = { color: string; wire?: boolean; solid?: boolean; heat?: boolean; dashed?: boolean; thick?: boolean; glass?: boolean
  /** grid lines streaming along v, so many a second (negative: the other way) */
  flow?: number
  /** how many grid lines a surface shows along u and along v */
  lines?: [number, number] }
export type SceneLook = 'plain' | 'chalk' | 'space'
export type SolidKind = 'box' | 'sphere' | 'cylinder' | 'cone' | 'torus'
export type SPrim =
  /** a grid of nu × nv points, row by row (u slow, v fast); NaN where the formula has no value */
  | { t: 'surface'; nu: number; nv: number; pts: Float32Array; s: SStyle; zr?: [number, number] }
  | { t: 'line'; pts: V3[]; s: SStyle; arrow?: boolean; label?: SLabel; segs?: boolean }
  | { t: 'point'; p: V3; s: SStyle; label?: SLabel }
  | { t: 'note'; p: V3; s: SStyle; label: SLabel }
  /** a named solid: a box between corners a and b; a sphere round a; a cylinder or cone from a to b; a torus round a (r: ring, r2: tube) */
  | { t: 'solid'; kind: SolidKind; a: V3; b: V3; r: number; r2: number; s: SStyle; label?: SLabel }
  /** a black hole at p: horizon radius r, its disk of hot matter out to `out`, drawn by tracing bent light */
  | { t: 'blackhole'; p: V3; r: number; out: number; s: SStyle; label?: SLabel }
  /** words on the board beside the shape, tied to no point */
  | { t: 'text'; label: SLabel }
  /** a light: a glowing star of radius r at p */
  | { t: 'glow'; p: V3; r: number; s: SStyle; label?: SLabel }
  /** rays of light from a, spreading to radius r round b */
  | { t: 'beam'; a: V3; b: V3; r: number; s: SStyle; label?: SLabel }
export type SceneLine = { prims: SPrim[]; error?: string }
export type SceneSetup = { chalk: boolean; look: SceneLook; spin?: number; view?: { az: number; el: number }; lines: SceneLine[]
  /** the floor under the shape (a light grid square, with dashed drops from its points): on by itself for ordinary
   *  shapes, `floor off` leaves it out, `floor on` asks for it under anything */
  floor?: 'on' | 'off'
  /** something drawn in its own way (a black hole, a wormhole, a light, a 4D shape): no floor unless asked */
  special?: boolean }

/** what a new scene block starts with */
export const SCENE_STARTER = 'surface z = sin(x) cos(y) {-3 < x < 3, -3 < y < 3}\naxes 3\nnote (1.57, 0, 1) "a top: $z = 1$" ne'

export const SCENE_COLORS = ['blue', 'red', 'green', 'orange', 'purple', 'ink', 'gray', 'grey', 'black'] as const
const ANCHORS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'c'])

type Tok = { k: 'pt'; v: string } | { k: 'str'; v: string } | { k: 'brace'; v: string } | { k: 'word'; v: string }

function tokens(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  const close = (o: string, c: string, what: string) => {
    let d = 0, j = i
    for (; j < src.length; j++) { if (src[j] === o) d++; else if (src[j] === c && --d === 0) break }
    if (j >= src.length) throw new Error(`${what} needs its closing ${c}`)
    return j
  }
  while (i < src.length) {
    const c = src[i]
    if (c === ' ' || c === '\t') { i++; continue }
    if (c === '"') {
      const j = src.indexOf('"', i + 1)
      if (j < 0) throw new Error('A label needs its closing "')
      out.push({ k: 'str', v: src.slice(i + 1, j) }); i = j + 1; continue
    }
    if (c === '(') { const j = close('(', ')', 'A point'); out.push({ k: 'pt', v: src.slice(i + 1, j) }); i = j + 1; continue }
    if (c === '{') { const j = close('{', '}', 'A range'); out.push({ k: 'brace', v: src.slice(i + 1, j) }); i = j + 1; continue }
    const m = /^[^\s"({]+/.exec(src.slice(i))!
    out.push({ k: 'word', v: m[0] }); i += m[0].length
  }
  return out
}

/** split at commas outside brackets */
function parts(s: string): string[] {
  const out: string[] = []
  let d = 0, cur = ''
  for (const c of s) {
    if (c === '(' || c === '[') d++
    else if (c === ')' || c === ']') d--
    if (c === ',' && d === 0) { out.push(cur); cur = '' } else cur += c
  }
  out.push(cur)
  return out.map((x) => x.trim())
}

/** "lo < name < hi" pieces of a range: {-3 < x < 3, 0 < z < 6} */
function ranges(s: string, vars: Record<string, number>): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {}
  for (const p of parts(s)) {
    const m = /^(.+?)\s*(?:<=?|≤)\s*([a-zA-Z])\s*(?:<=?|≤)\s*(.+)$/.exec(p)
    if (!m) throw new Error(`Write a range as lo < ${'x'} < hi, not "${p}"`)
    const lo = evalNum(m[1], vars), hi = evalNum(m[3], vars)
    if (!(hi > lo)) throw new Error(`In "${p}" the upper end must be bigger`)
    out[m[2]] = [lo, hi]
  }
  return out
}

const num = (s: string, vars: Record<string, number>) => evalNum(s, vars)
function point(s: string, vars: Record<string, number>): V3 {
  const p = parts(s)
  if (p.length !== 3) throw new Error(`A point in space has three numbers: (x, y, z), not (${s})`)
  return [num(p[0], vars), num(p[1], vars), num(p[2], vars)]
}

const NUM = /^-?\d*\.?\d+$/

function style(words: string[], fallback: string): { s: SStyle; res?: number; rest: string[] } {
  const s: SStyle = { color: fallback }
  const rest: string[] = []
  let res: number | undefined
  for (let k = 0; k < words.length; k++) {
    const w = words[k].toLowerCase()
    if ((SCENE_COLORS as readonly string[]).includes(w)) s.color = w
    else if (w === 'wire') s.wire = true
    else if (w === 'solid') s.solid = true
    else if (w === 'glass') s.glass = true
    else if (w === 'heat') s.heat = true
    else if (w === 'dashed') s.dashed = true
    else if (w === 'thick') s.thick = true
    else if (w === 'res' && words[k + 1]) { res = Math.round(Number(words[++k])); if (!(res >= 4 && res <= 200)) throw new Error('res is a number from 4 to 200') }
    else if (w === 'flow') { s.flow = NUM.test(words[k + 1] ?? '') ? Number(words[++k]) : 1 }
    else if (w === 'lines') {
      const a = Number(words[k + 1]), b = NUM.test(words[k + 2] ?? '') ? Number(words[k + 2]) : a
      if (!(a >= 1 && a <= 200 && b >= 1 && b <= 200)) throw new Error('lines is how many grid lines, 1 to 200: lines 24, or lines 48 12')
      k += NUM.test(words[k + 2] ?? '') ? 2 : 1
      s.lines = [Math.round(a), Math.round(b)]
    }
    else rest.push(words[k])
  }
  return { s, res, rest }
}

function labelOf(toks: Tok[], k: number): SLabel | undefined {
  const t = toks[k]
  if (!t || t.k !== 'str') return undefined
  const a = toks[k + 1]
  return { text: t.v, anchor: (a?.k === 'word' && ANCHORS.has(a.v) ? a.v : 'ne') as Anchor }
}

/* ---------------------------------------------------------------- 4D polytopes */
const PHI = (1 + Math.sqrt(5)) / 2
type V4 = [number, number, number, number]
function signs(v: number[]): number[][] {
  let out: number[][] = [[]]
  for (const x of v) out = out.flatMap((p) => (x === 0 ? [[...p, 0]] : [[...p, x], [...p, -x]]))
  return out
}
function perms(v: number[], evenOnly = false): number[][] {
  const out: number[][] = []
  const rec = (rest: number[], cur: number[], par: number) => {
    if (!rest.length) { if (!evenOnly || par % 2 === 0) out.push(cur); return }
    rest.forEach((x, i) => rec([...rest.slice(0, i), ...rest.slice(i + 1)], [...cur, x], par + i))
  }
  rec(v, [], 0)
  return out
}
const uniq = (vs: number[][]) => [...new Map(vs.map((v) => [v.map((x) => x.toFixed(6)).join(','), v])).values()]
const POLYTOPES: Record<string, () => V4[]> = {
  '5cell': () => {
    const r5 = 1 / Math.sqrt(5)
    return [[1, 1, 1, -r5], [1, -1, -1, -r5], [-1, 1, -1, -r5], [-1, -1, 1, -r5], [0, 0, 0, 4 * r5]] as V4[]
  },
  '16cell': () => uniq(perms([1, 0, 0, 0]).flatMap(signs)) as V4[],
  tesseract: () => signs([1, 1, 1, 1]) as V4[],
  '24cell': () => uniq(perms([1, 1, 0, 0]).flatMap(signs)) as V4[],
  '600cell': () => uniq([
    ...perms([1, 0, 0, 0]).flatMap(signs),
    ...signs([0.5, 0.5, 0.5, 0.5]),
    ...perms([PHI / 2, 0.5, 1 / (2 * PHI), 0], true).flatMap(signs),
  ]) as V4[],
}
const POLY_ALIAS: Record<string, string> = { '8cell': 'tesseract', hypercube: 'tesseract', simplex: '5cell', pentachoron: '5cell', '16-cell': '16cell', '24-cell': '24cell', '600-cell': '600cell', '5-cell': '5cell' }
/** a polytope's corners (circumradius 1) and its edges: the pairs at the shortest distance */
export function polytope(name: string): { v: V4[]; e: [number, number][] } {
  const key = POLY_ALIAS[name.toLowerCase()] ?? name.toLowerCase()
  const make = POLYTOPES[key]
  if (!make) throw new Error(`No polytope "${name}": try 5cell, 16cell, tesseract, 24cell or 600cell`)
  const raw = make(), r = Math.hypot(...raw[0])
  const v = raw.map((p) => p.map((x) => x / r) as V4)
  let dmin = Infinity
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) dmin = Math.min(dmin, Math.hypot(...v[i].map((x, k) => x - v[j][k])))
  const e: [number, number][] = []
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) if (Math.hypot(...v[i].map((x, k) => x - v[j][k])) < dmin * 1.001) e.push([i, j])
  return { v, e }
}
const AXIS4: Record<string, number> = { x: 0, y: 1, z: 2, w: 3 }
function turn4(v: V4, plane: string, a: number): V4 {
  const i = AXIS4[plane[0]], j = AXIS4[plane[1]], c = Math.cos(a), s = Math.sin(a), out = [...v] as V4
  out[i] = v[i] * c - v[j] * s; out[j] = v[i] * s + v[j] * c
  return out
}

/* ---------------------------------------------------------------- reading */
export function readScene(src: string, vals: Record<string, number> = {}): SceneSetup {
  const setup: SceneSetup = { chalk: false, look: 'plain', lines: [] }
  // in deep space surfaces are drawn finer: their grid lines glow and show every kink
  const fine = /^\s*look\s+space/im.test(src)
  const vars: Record<string, number> = { ...vals }
  const turns: { plane: string; a: number }[] = []
  // rotate4 lines apply to every polytope, wherever they are written, with the block's numbers (a = 0.4) known
  const pre: Record<string, number> = { ...vals }
  for (const raw of src.split('\n')) {
    const m = /^\s*([a-zA-Zα-ω](?:_\w+)?)\s*=\s*([^{}]+)$/.exec(raw.replace(/\s#.*$/, ''))
    if (m && !/^[xyz]$/.test(m[1])) { try { pre[m[1]] = num(m[2], pre) } catch { /* reported on its line */ } }
  }
  for (const raw of src.split('\n')) {
    const m = /^\s*rotate4\s+(.+)$/i.exec(raw)
    if (!m) continue
    const ws = m[1].trim().split(/\s+/)
    for (let k = 0; k + 1 < ws.length; k += 2) {
      const plane = ws[k].toLowerCase()
      if (/^[xyzw]{2}$/.test(plane) && plane[0] !== plane[1]) { try { turns.push({ plane, a: num(ws[k + 1], pre) }) } catch { /* reported below */ } }
    }
  }
  let colour = 0
  const nextColour = () => (['blue', 'red', 'green', 'purple', 'orange'] as const)[colour++ % 5]
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s#.*$/, '').trim()
    const out: SceneLine = { prims: [] }
    setup.lines.push(out)
    if (!line || line.startsWith('#')) continue
    try {
      const pm = /^([a-zA-Zα-ω](?:_\w+)?)\s*=\s*(.+)$/.exec(line)
      if (pm && !/^[xyz]$/.test(pm[1])) { vars[pm[1]] = num(pm[2], vars); continue }
      const head = line.split(/\s+/)[0].toLowerCase()
      const restSrc = line.slice(head.length).trim()
      if (head === 'floor') {
        const k = (restSrc || 'on').toLowerCase()
        if (k !== 'on' && k !== 'off') throw new Error('floor is on or off')
        setup.floor = k; continue
      }
      if (['blackhole', 'wormhole', 'glow', 'beam', 'polytope'].includes(head)) setup.special = true
      if (head === 'look') {
        const k = restSrc.toLowerCase()
        if (k !== 'chalk' && k !== 'space' && k !== 'plain') throw new Error('look is chalk, space or plain')
        setup.look = k; setup.chalk = k === 'chalk'; continue
      }
      if (head === 'spin') {
        const v = num(restSrc || '8', vars)
        if (!Number.isFinite(v)) throw new Error('spin is degrees a second: spin 8')
        setup.spin = v; continue
      }
      if (head === 'view') {
        const [az, el] = restSrc.split(/\s+/).map((x) => num(x, vars))
        if (!Number.isFinite(az) || !Number.isFinite(el)) throw new Error('view needs two angles: view 30 20')
        setup.view = { az, el }; continue
      }
      if (head === 'rotate4') {
        if (!turns.length) throw new Error('rotate4 needs a plane and an angle: rotate4 xw 0.5')
        continue
      }
      if (head === 'surface') { out.prims.push(surface(restSrc, vars, nextColour(), fine ? 110 : 60)); continue }
      const toks = tokens(restSrc)
      const words = toks.filter((t) => t.k === 'word').map((t) => t.v).filter((w) => !ANCHORS.has(w))
      const pts = toks.filter((t) => t.k === 'pt').map((t) => t.v)
      const lab = labelOf(toks, toks.findIndex((t) => t.k === 'str'))
      if (head === 'curve') {
        const br = toks.find((t) => t.k === 'brace')
        if (pts.length !== 1) throw new Error('A curve is one point written with t: curve (cos t, sin t, t) {0 < t < 6}')
        const r = br ? ranges(br.v, vars) : { t: [0, 1] as [number, number] }
        const [t0, t1] = r.t ?? (() => { throw new Error('The range of a curve is in t: {0 < t < 6}') })()
        const fs = parts(pts[0]).map((e) => compileExpr(e, ['t', ...Object.keys(vars)]))
        if (fs.length !== 3) throw new Error('A curve in space has three parts: (x(t), y(t), z(t))')
        const bad = fs.flatMap((f) => f.free)
        if (bad.length) throw new Error(`“${bad[0]}” isn't defined`)
        const { s, rest } = style(words, nextColour())
        if (rest.length) throw new Error(`Unknown word "${rest[0]}"`)
        const n = 400, P: V3[] = []
        for (let k = 0; k <= n; k++) {
          const v = { ...vars, t: t0 + ((t1 - t0) * k) / n }
          P.push([fs[0].f(v), fs[1].f(v), fs[2].f(v)])
        }
        out.prims.push({ t: 'line', pts: P, s, label: lab }); continue
      }
      if (head === 'point' || head === 'note') {
        if (pts.length !== 1) throw new Error(`${head} takes one point: ${head} (1, 2, 3) "A"`)
        const { s, rest } = style(words, 'ink')
        if (rest.length) throw new Error(`Unknown word "${rest[0]}"`)
        const p = point(pts[0], vars)
        if (head === 'note') {
          if (!lab) throw new Error('A note needs its words: note (1, 0, 1) "here" e')
          out.prims.push({ t: 'note', p, s, label: lab })
        } else out.prims.push({ t: 'point', p, s, label: lab })
        continue
      }
      if (head === 'arrow' || head === 'line') {
        if (pts.length < 2 || (head === 'arrow' && pts.length !== 2)) throw new Error(head === 'arrow' ? 'An arrow goes between two points' : 'A line needs at least two points')
        const { s, rest } = style(words, 'ink')
        if (rest.length) throw new Error(`Unknown word "${rest[0]}"`)
        out.prims.push({ t: 'line', pts: pts.map((p) => point(p, vars)), s, arrow: head === 'arrow', label: lab }); continue
      }
      if (head === 'text') {
        if (!lab || pts.length) throw new Error('text takes only its words: text "$E = mc^2$ energy"')
        out.prims.push({ t: 'text', label: lab }); continue
      }
      if (head === 'blackhole') {
        const { s, rest } = style(words, 'ink')
        const ns = rest.map((w) => num(w, vars))
        if (pts.length !== 1 || ns.length > 2) throw new Error('blackhole (centre) horizon-radius disk-edge: blackhole (0, 0, 0) 1 10')
        const r = ns[0] ?? 1, o = ns[1] ?? 10 * r
        if (!(r > 0 && o > 3 * r)) throw new Error('The horizon is more than 0 and the disk reaches past 3 horizons')
        out.prims.push({ t: 'blackhole', p: point(pts[0], vars), r, out: o, s, label: lab }); continue
      }
      if (head === 'wormhole') {
        // two sheets of space joined by a throat, the sheets folded round to each other on one side (an embedding diagram).
        // Each sheet is a square with a funnel: r runs from the throat out to the square's edge, the height rises like
        // tanh of a square root (straight up at the throat, flat at the edge); the fold is half a tube
        const { s, rest } = style(words, nextColour())
        const ns = rest.map((w) => num(w, vars))
        if (ns.length > 2) throw new Error('wormhole throat-radius half-gap: wormhole 1 2.5')
        const b = ns[0] ?? 1, h = ns[1] ?? 2.5 * b, L = 4 * b
        if (!(b > 0 && h > 0)) throw new Error('The throat and the gap are more than 0')
        // round near the throat, turning square only towards the edge (v³), so the funnel's rings stay circles
        const q = `(1 + (1/max(abs(cos u), abs(sin u)) - 1) v^3)`
        const R = `(${b} + v (${L} ${q} - ${b}))`
        const Z = `${h} tanh(1.5 sqrt(v (${L} ${q} - ${b})/${b}))`
        const res = fine ? 110 : 80
        const sheet = (sign: string) => surface(`(${R} cos u, ${R} sin u, ${sign}${Z}) {0 < u < 2pi, 0 < v < 1}`, vars, s.color, res)
        const top = sheet(''), bottom = sheet('-')
        const fold = surface(`(-${L} - ${h} sin u, v, ${h} cos u) {0 < u < pi, -${L} < v < ${L}}`, vars, s.color, 40)
        const f = s.flow ?? 0, n = s.lines?.[0] ?? 48, m = s.lines?.[1] ?? 14
        top.s = { ...s, lines: [n, m], flow: f ? -0.4 * f : undefined }
        bottom.s = { ...s, lines: [n, m], flow: f ? 0.4 * f : undefined }
        fold.s = { ...s, lines: [Math.max(2, Math.round((Math.PI * h * n) / (8 * L))), Math.max(2, Math.round(n / 4))], flow: undefined }
        out.prims.push(top, bottom, fold)
        if (lab) out.prims.push({ t: 'note', p: [b, 0, 0], s: { color: 'ink' }, label: lab })
        continue
      }
      if (head === 'glow' || head === 'beam') {
        const { s, rest } = style(words, 'blue')
        const ns = rest.map((w) => num(w, vars))
        if (pts.length !== (head === 'glow' ? 1 : 2) || ns.length > 1) throw new Error(head === 'glow' ? 'glow (centre) size: glow (0, 0, 2) 0.8 blue' : 'beam (from) (to) spread: beam (0, 0, 2) (0, 0, 5) 1.5 blue')
        if (ns.some((x) => !(x > 0))) throw new Error('A size is more than 0')
        const a = point(pts[0], vars)
        if (head === 'glow') out.prims.push({ t: 'glow', p: a, r: ns[0] ?? 0, s, label: lab })
        else out.prims.push({ t: 'beam', a, b: point(pts[1], vars), r: ns[0] ?? 1, s, label: lab })
        continue
      }
      if (head === 'box' || head === 'sphere' || head === 'cylinder' || head === 'cone' || head === 'torus') {
        const { s, rest } = style(words, nextColour())
        const ns = rest.map((w) => num(w, vars))
        const need = head === 'box' ? [2, 0] : head === 'sphere' ? [1, 1] : head === 'torus' ? [1, 2] : [2, 1]
        if (pts.length !== need[0] || ns.length !== need[1]) {
          throw new Error({ box: 'box (corner) (opposite corner)', sphere: 'sphere (centre) radius', cylinder: 'cylinder (bottom centre) (top centre) radius',
            cone: 'cone (base centre) (tip) radius', torus: 'torus (centre) ring-radius tube-radius' }[head])
        }
        const a = point(pts[0], vars), b = pts[1] ? point(pts[1], vars) : a
        if ([...a, ...b, ...ns].some((x) => !Number.isFinite(x))) throw new Error('A number here has no value')
        if (ns.some((x) => x <= 0)) throw new Error('A radius is more than 0')
        out.prims.push({ t: 'solid', kind: head, a, b, r: ns[0] ?? 0, r2: ns[1] ?? 0, s, label: lab }); continue
      }
      if (head === 'axes') {
        const L = restSrc ? num(restSrc.split(/\s+/)[0], vars) : 2
        const s: SStyle = { color: 'gray' }
        out.prims.push(
          { t: 'line', pts: [[-L, 0, 0], [L, 0, 0]], s, arrow: true, label: { text: '$x$', anchor: 'e' } },
          { t: 'line', pts: [[0, -L, 0], [0, L, 0]], s, arrow: true, label: { text: '$y$', anchor: 'e' } },
          { t: 'line', pts: [[0, 0, -L], [0, 0, L]], s, arrow: true, label: { text: '$z$', anchor: 'n' } },
        )
        continue
      }
      if (head === 'polytope') {
        const [name, ...more] = restSrc.split(/\s+/)
        const { s, rest } = style(more, nextColour())
        let scale = 1.5
        for (let k = 0; k < rest.length; k++) {
          if (rest[k] === 'scale' && rest[k + 1]) scale = num(rest[++k], vars)
          else throw new Error(`Unknown word "${rest[k]}"`)
        }
        const P = polytope(name ?? '')
        // turned in 4D, then seen from w = 2.5 (perspective): the far cell small inside, the near one big
        const d = 2.5
        const p3 = P.v.map((v0) => {
          let v = v0
          for (const tn of turns) v = turn4(v, tn.plane, tn.a)
          const k = (scale * d) / (d - v[3])
          return [v[0] * k, v[1] * k, v[2] * k] as V3
        })
        out.prims.push({ t: 'line', pts: P.e.flatMap(([a, b]) => [p3[a], p3[b]]), s, segs: true })
        continue
      }
      throw new Error(`Unknown shape "${head}": box, sphere, cylinder, cone, torus, surface, curve, point, arrow, line, note, axes, floor, text, blackhole, wormhole, glow, beam, polytope`)
    } catch (e) {
      out.error = (e as Error).message
      out.prims = []
    }
  }
  // a black hole is light in the dark: its scene is always the dark one
  if (setup.look === 'plain' && setup.lines.some((l) => l.prims.some((q) => q.t === 'blackhole'))) setup.look = 'space'
  return setup
}

const STYLE_WORD = new RegExp(`^(${[...SCENE_COLORS, 'wire', 'solid', 'glass', 'heat', 'dashed', 'thick', 'res', 'flow', 'lines', '-?\\d*\\.?\\d+'].join('|')})$`, 'i')

function surface(src: string, vars: Record<string, number>, colour: string, dflt = 60): Extract<SPrim, { s: SStyle }> {
  const names = Object.keys(vars)
  let body = src.trim(), brace = '', tail = ''
  const b = body.indexOf('{')
  if (b >= 0) {
    const e = body.indexOf('}', b)
    if (e < 0) throw new Error('A range needs its closing }')
    brace = body.slice(b + 1, e); tail = body.slice(e + 1); body = body.slice(0, b).trim()
  } else {
    // no range: the style words are the last words of the line
    const ws = body.split(/\s+/)
    let k = ws.length
    while (k > 1 && STYLE_WORD.test(ws[k - 1])) k--
    tail = ws.slice(k).join(' '); body = ws.slice(0, k).join(' ')
  }
  const { s, res, rest } = style(tail.split(/\s+/).filter(Boolean), colour)
  if (rest.length) throw new Error(`Unknown word "${rest[0]}"`)
  const r = brace ? ranges(brace, vars) : {}
  const n = res ?? dflt
  let fx: (u: number, v: number) => V3
  let U: [number, number], V: [number, number]
  const zm = /^z\s*=\s*(.+)$/.exec(body)
  if (zm) {
    const f = compileExpr(zm[1], ['x', 'y', ...names])
    if (f.free.length) throw new Error(`“${f.free[0]}” isn't defined`)
    U = r.x ?? [-3, 3]; V = r.y ?? [-3, 3]
    fx = (x, y) => [x, y, f.f({ ...vars, x, y })]
  } else if (body.startsWith('(') && body.endsWith(')')) {
    const fs = parts(body.slice(1, -1)).map((e) => compileExpr(e, ['u', 'v', ...names]))
    if (fs.length !== 3) throw new Error('A parametric surface has three parts: (x(u,v), y(u,v), z(u,v))')
    const bad = fs.flatMap((f) => f.free)
    if (bad.length) throw new Error(`“${bad[0]}” isn't defined`)
    U = r.u ?? [0, 1]; V = r.v ?? [0, 1]
    fx = (u, v) => { const e = { ...vars, u, v }; return [fs[0].f(e), fs[1].f(e), fs[2].f(e)] }
  } else throw new Error('Write a surface as z = f(x, y) or as (x(u,v), y(u,v), z(u,v)), with a range in braces')
  const pts = new Float32Array((n + 1) * (n + 1) * 3)
  const zr = r.z
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    const p = fx(U[0] + ((U[1] - U[0]) * i) / n, V[0] + ((V[1] - V[0]) * j) / n)
    if (zr && Number.isFinite(p[2])) p[2] = Math.min(zr[1], Math.max(zr[0], p[2]))
    pts[(i * (n + 1) + j) * 3] = Number.isFinite(p[0]) ? p[0] : NaN
    pts[(i * (n + 1) + j) * 3 + 1] = Number.isFinite(p[1]) ? p[1] : NaN
    pts[(i * (n + 1) + j) * 3 + 2] = Number.isFinite(p[2]) ? p[2] : NaN
  }
  return { t: 'surface', nu: n + 1, nv: n + 1, pts, s, zr }
}

/** points on a solid's outside, for fitting the camera round it */
export function solidPoints(p: Extract<SPrim, { t: 'solid' }>): V3[] {
  const [ax, ay, az] = p.a, [bx, by, bz] = p.b
  if (p.kind === 'box') { const out: V3[] = []; for (const x of [ax, bx]) for (const y of [ay, by]) for (const z of [az, bz]) out.push([x, y, z]); return out }
  const R = p.kind === 'torus' ? p.r + p.r2 : p.r
  const out: V3[] = []
  const ends = p.kind === 'cylinder' || p.kind === 'cone' ? [p.a, p.b] : [p.a]
  for (const [x, y, z] of ends) for (const dx of [-R, R]) for (const dy of [-R, R]) for (const dz of p.kind === 'torus' ? [-p.r2, p.r2] : [-R, R]) out.push([x + dx * 0.8, y + dy * 0.8, z + dz * 0.8])
  return out
}
