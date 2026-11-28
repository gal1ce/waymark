import type { CSSProperties } from 'react'
import type { Board, BoardGrid } from './api'

/* How a board looks behind its cards and ink: the colour of the board, its ruling and the decoration over the ruling.
   Everything here moves and scales with the camera except the dark edges, which belong to the window. */

export type Cam = { x: number; y: number; z: number }

/** A colour the person picked themselves: always `#rrggbb` (what <input type=color> gives) */
export const isHex = (c?: string): c is string => !!c && /^#[0-9a-f]{6}$/i.test(c)

/** Relative luminance (WCAG) of a #rrggbb colour */
export function luminance(hex: string): number {
  const ch = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5)
}
/** Whether light ink reads better on this colour than dark ink (the luminance where both contrasts are equal) */
export const isDark = (hex: string) => luminance(hex) < 0.18

/** Which set of colours the board's subtree takes: the app's own, or forced dark (blackboard) or forced light */
export function boardTone(b: Board): 'theme' | 'dark' | 'light' {
  if (isHex(b.bg)) return isDark(b.bg) ? 'dark' : 'light'
  return b.look === 'chalk' ? 'dark' : 'theme'
}

/** The look fields of a board, the ones a canvas block in a document passes through with its content */
export const LOOK_KEYS = ['look', 'bg', 'grid', 'gridColor', 'gridAlpha', 'gridSize', 'patches', 'dust', 'vignette', 'textFont', 'textSize', 'mathFollows'] as const
export type LookKey = (typeof LOOK_KEYS)[number]
export const pickLook = (b: Partial<Board>): Partial<Board> =>
  Object.fromEntries(LOOK_KEYS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]])) as Partial<Board>

export const GRID_SIZE = 24
/** the default strength of the ruling's thin lines, per tone (the ruling's own CSS uses the same numbers) */
export const defaultAlpha = (tone: 'theme' | 'dark' | 'light') => (tone === 'dark' ? 0.05 : 0.1)

/** The ruling as CSS backgrounds. Colours come from --grid-dot, --grid-line and --grid-major; a board with its own
 *  line colour or strength sets those itself (`rulingVars`). */
export function ruling(grid: BoardGrid, cam: Cam, size = GRID_SIZE, px = 1): CSSProperties {
  const sz = (g: number) => `${g * cam.z}px ${g * cam.z}px`
  const pos = `${cam.x}px ${cam.y}px`
  // `px`: how thick one screen pixel is where the ruling is drawn (1 / zoom inside the zoomed board)
  const line = (c: string) => [`linear-gradient(to right, ${c} ${px}px, transparent ${px}px)`, `linear-gradient(to bottom, ${c} ${px}px, transparent ${px}px)`]
  switch (grid) {
    case 'none': return { backgroundImage: 'none' }
    case 'dots': return { backgroundImage: `radial-gradient(circle, var(--grid-dot) ${px}px, transparent ${1.2 * px}px)`, backgroundSize: sz(size), backgroundPosition: pos }
    case 'squares': return { backgroundImage: line('var(--grid-line)').join(', '), backgroundSize: sz(size), backgroundPosition: pos }
    case 'major': return { backgroundImage: [...line('var(--grid-line)'), ...line('var(--grid-major)')].join(', '), backgroundSize: [size, size, size * 5, size * 5].map(sz).join(', '), backgroundPosition: pos }
  }
}

/** The ruling's colours when the board has its own line colour or strength; nothing otherwise (the CSS defaults) */
export function rulingVars(b: Board, tone: 'theme' | 'dark' | 'light'): Record<string, string> {
  if (!isHex(b.gridColor) && b.gridAlpha === undefined) return {}
  const base = isHex(b.gridColor) ? b.gridColor : tone === 'dark' ? '#ffffff' : 'var(--accent)'
  const a = b.gridAlpha ?? defaultAlpha(tone)
  const mix = (k: number) => `color-mix(in srgb, ${base} ${Math.round(Math.min(1, a * k) * 1000) / 10}%, transparent)`
  return { '--grid-line': mix(1), '--grid-major': mix(1.7), '--grid-dot': mix(3) }
}

// ---------------------------------------------------------------- textures, drawn once in the page
/** a small seeded random generator, so a board looks the same on every visit */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Tileable value noise in [0, 1], N×N, made of octaves with `periods` cells across the tile */
function noise(N: number, periods: number[], weights: number[], seed: number): Float32Array {
  const out = new Float32Array(N * N)
  const r = rng(seed)
  const fade = (t: number) => t * t * (3 - 2 * t)
  let total = 0
  periods.forEach((P, o) => {
    const lat = Array.from({ length: P * P }, r)
    const w = weights[o]
    total += w
    for (let y = 0; y < N; y++) {
      const gy = (y / N) * P, y0 = Math.floor(gy), ty = fade(gy - y0)
      for (let x = 0; x < N; x++) {
        const gx = (x / N) * P, x0 = Math.floor(gx), tx = fade(gx - x0)
        const v = (i: number, j: number) => lat[((j + P) % P) * P + ((i + P) % P)]
        const top = v(x0, y0) + (v(x0 + 1, y0) - v(x0, y0)) * tx
        const bot = v(x0, y0 + 1) + (v(x0 + 1, y0 + 1) - v(x0, y0 + 1)) * tx
        out[y * N + x] += w * (top + (bot - top) * ty)
      }
    }
  })
  for (let i = 0; i < out.length; i++) out[i] /= total
  return out
}
const smooth = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t) }

const made = new Map<string, string>()
function draw(key: string, N: number, px: (n: number, i: number) => [number, number, number, number], n: Float32Array): string {
  const hit = made.get(key)
  if (hit) return hit
  const cv = document.createElement('canvas')
  cv.width = cv.height = N
  const ctx = cv.getContext('2d')
  if (!ctx) return ''
  const img = ctx.createImageData(N, N)
  for (let i = 0; i < N * N; i++) img.data.set(px(n[i], i), i * 4)
  ctx.putImageData(img, 0, 0)
  const url = `url(${cv.toDataURL('image/png')})`
  made.set(key, url)
  return url
}

/** how many board pixels one tile of a texture covers */
export const TILE = 960

/** Clouds of coverage: the ruling shows where they are and fades out between them, as a grid drawn on a board and
 *  half wiped off. Used as a mask (its alpha). */
export const patchMask = () => draw('patches', 192, (v) => [0, 0, 0, Math.round(255 * smooth(0.42, 0.6, v))],
  noise(192, [3, 6, 12, 24], [0.5, 0.26, 0.15, 0.09], 7))

/** Faint chalk dust: soft lighter smudges where something was written and wiped away */
export const dustTexture = (light: boolean) => draw(light ? 'dust-l' : 'dust-d', 192,
  (v) => (light ? [40, 45, 60, Math.round(255 * 0.05 * smooth(0.5, 0.85, v))] : [255, 255, 255, Math.round(255 * 0.07 * smooth(0.48, 0.85, v))]),
  noise(192, [4, 8, 16, 32], [0.45, 0.28, 0.17, 0.1], 23))

/** The layers behind the cards: the board's colour, the ruling (masked into patches when asked), the dust and the
 *  dark edges. They are drawn inside the zoomed board (so a picture's blend mode reaches them), each covering exactly
 *  the part of the board in view: `view` is the board's size on screen. Lines and dots stay one screen pixel thick. */
export function layers(b: Board, cam: Cam, grid: BoardGrid, view: { w: number; h: number }) {
  const z = cam.z, pad = 2 / z
  const place: CSSProperties = { left: -cam.x / z - pad, top: -cam.y / z - pad, width: view.w / z + 2 * pad, height: view.h / z + 2 * pad }
  // inside each layer, its own corner is at the board point (left, top): offset the patterns so they keep to the board
  const local: Cam = { x: cam.x / z + pad, y: cam.y / z + pad, z: 1 }
  const tile = `${TILE}px ${TILE}px`, pos = `${local.x}px ${local.y}px`
  const g: CSSProperties = { ...place, ...ruling(grid, local, b.gridSize ?? GRID_SIZE, 1 / z) }
  if (b.patches && grid !== 'none') {
    const m = patchMask()
    Object.assign(g, { maskImage: m, WebkitMaskImage: m, maskSize: tile, WebkitMaskSize: tile, maskPosition: pos, WebkitMaskPosition: pos, maskRepeat: 'repeat', WebkitMaskRepeat: 'repeat' })
  }
  const dust = b.dust ? { ...place, backgroundImage: dustTexture(boardTone(b) === 'light' || (boardTone(b) === 'theme' && document.documentElement.dataset.theme !== 'dark')), backgroundSize: tile, backgroundPosition: pos } : undefined
  return { paper: place, grid: g, dust, vignette: b.vignette ? place : undefined }
}
