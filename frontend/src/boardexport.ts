import { toBlob, toSvg } from 'html-to-image'
import type { Board, BoardGrid } from './api'
import { layers, type Cam } from './boardlook'

/* A board as a picture: everything on it, what is in view or what is selected, as PNG (1×–3×) or SVG, with the board
   under it or on a clear background. The board's own drawing is copied off-screen, without the things that are only
   there for editing (handles, toolbars, outlines), and turned into an image there. */

export type Box = { x: number; y: number; w: number; h: number }
export type ExportOpts = {
  /** the board on screen (`.board`) */
  root: HTMLElement
  board: Board; grid: BoardGrid
  /** the part of the board to show, in board px */
  area: Box
  /** only these parts (items, strokes, arrows by id); null for all */
  keep: Set<string> | null
  transparent: boolean
  /** pixels per board px for PNG */
  scale: number
  format: 'png' | 'svg'
}

const EDITING = '.sel-tools, .rs-handle, .rs-rot, .rs-crop, .bend-handle, .stroke-sel, .marquee, .crop-ghost, .cap-ed, .arrow-label-ed, .gfig-btn, .item-grip, .arrow-preview, .item-fns, .arrow-hit'

const put = (el: HTMLElement, style: object) => {
  for (const [k, v] of Object.entries(style)) {
    if (v === undefined) continue
    const val = typeof v === 'number' && !k.startsWith('--') ? `${v}px` : String(v)
    if (k.startsWith('--')) el.style.setProperty(k, val)
    else (el.style as unknown as Record<string, string>)[k] = val
  }
}

// ---------------------------------------------------------------- fonts, carried inside the picture
/* The picture is drawn away from the page, so every font it uses goes into it as data. The faces come from the page's
   style sheets (Google Fonts' one is read by fetching it); only the families the picture uses, and of those only the
   subsets (unicode ranges) holding the characters it shows, so a picture of Turkish text takes latin and latin-ext. */
type Face = { family: string; css: string; base: string; ranges: [number, number][] | null }
const fileCache = new Map<string, Promise<string>>()
const asData = (url: string) => {
  let p = fileCache.get(url)
  if (!p) {
    p = fetch(url).then((r) => r.blob()).then((b) => new Promise<string>((ok, no) => { const f = new FileReader(); f.onload = () => ok(String(f.result)); f.onerror = no; f.readAsDataURL(b) }))
    fileCache.set(url, p)
  }
  return p
}
const sheetCache = new Map<string, Promise<string>>()
const parseFaces = (text: string, base: string): Face[] => (text.match(/@font-face\s*\{[^}]*\}/g) ?? []).flatMap((css) => {
  const fam = /font-family:\s*["']?([^;"']+)["']?/.exec(css)?.[1]?.trim()
  if (!fam) return []
  const ur = /unicode-range:\s*([^;}]+)/.exec(css)?.[1]
  const ranges = ur ? ur.split(',').map((x) => x.trim().replace(/^U\+/i, '')).map((x): [number, number] => {
    const [a, b] = x.split('-'); return [parseInt(a.replace(/\?/g, '0'), 16), parseInt((b ?? a).replace(/\?/g, 'F'), 16)]
  }) : null
  return [{ family: fam.toLowerCase(), css, base, ranges }]
})
async function allFaces(): Promise<Face[]> {
  const out: Face[] = []
  for (const sheet of Array.from(document.styleSheets)) {
    const base = sheet.href ?? location.href
    try {
      // a sheet of this site: its rules can be read
      out.push(...parseFaces(Array.from(sheet.cssRules).filter((r) => r instanceof CSSFontFaceRule).map((r) => r.cssText).join('\n'), base))
    } catch {
      // another site's (Google Fonts): fetched as text
      if (!sheet.href) continue
      let p = sheetCache.get(sheet.href)
      if (!p) { p = fetch(sheet.href).then((r) => r.text()).catch(() => ''); sheetCache.set(sheet.href, p) }
      out.push(...parseFaces(await p, sheet.href))
    }
  }
  return out
}
/** the @font-face rules the picture needs, with their files inside as data */
async function fontCss(node: HTMLElement): Promise<string> {
  const families = new Set<string>()
  const walk = (el: Element) => {
    for (const f of getComputedStyle(el).fontFamily.split(',')) families.add(f.trim().replace(/^["']|["']$/g, '').toLowerCase())
    for (const c of Array.from(el.children)) walk(c)
  }
  walk(node)
  const chars = new Set(Array.from(node.textContent ?? '').map((ch) => ch.codePointAt(0)!))
  const faces = (await allFaces()).filter((f) => families.has(f.family) && (!f.ranges || [...chars].some((c) => f.ranges!.some(([a, b]) => c >= a && c <= b))))
  const rules = await Promise.all(faces.map(async (f) => {
    // one file per face: the woff2 when there is one
    const urls = [...f.css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1])
    const url = urls.find((u) => /woff2/.test(u)) ?? urls[0]
    if (!url) return ''
    const data = await asData(new URL(url, f.base).href).catch(() => '')
    if (!data) return ''
    return f.css.replace(/src:[^;}]+/, `src: url(${data}) format('woff2')`)
  }))
  return rules.filter(Boolean).join('\n')
}

export async function exportBoard(o: ExportOpts): Promise<Blob> {
  const pad = 32
  const W = Math.ceil(o.area.w + 2 * pad), H = Math.ceil(o.area.h + 2 * pad)
  // the board's frame (its classes and colours), at the picture's size, out of sight
  const shell = o.root.cloneNode(false) as HTMLElement
  shell.removeAttribute('tabindex')
  shell.classList.remove('b-full', 'b-full-css')
  put(shell, { position: 'absolute', left: -100000, top: 0, width: W, height: H, border: '0', borderRadius: '0', boxShadow: 'none', zoom: '1', overflow: 'hidden', cursor: 'default' })
  const defs = o.root.querySelector('.board-defs')
  if (defs) shell.appendChild(defs.cloneNode(true))
  const world = o.root.querySelector('.world')!.cloneNode(true) as HTMLElement
  const cam: Cam = { x: pad - o.area.x, y: pad - o.area.y, z: 1 }
  world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(1)`
  world.querySelectorAll(EDITING).forEach((e) => e.remove())
  world.querySelectorAll('.item.on, .item.cropping, .arrow.on').forEach((e) => e.classList.remove('on', 'cropping'))
  // the board under the drawing, laid out for the picture's area; or nothing under it
  const lay = layers(o.board, cam, o.grid, { w: W, h: H })
  const fit: [string, object | undefined][] = [['.board-paper', lay.paper], ['.board-grid', lay.grid], ['.board-dust', lay.dust], ['.board-vignette', lay.vignette]]
  for (const [sel, st] of fit) {
    const el = world.querySelector<HTMLElement>(sel)
    if (!el) continue
    if (o.transparent || !st) el.remove(); else put(el, st)
  }
  if (o.transparent) put(shell, { background: 'transparent', backgroundColor: 'transparent' })
  // only the selection
  if (o.keep) {
    world.querySelectorAll<HTMLElement>('[data-item]').forEach((e) => { if (!o.keep!.has(e.dataset.item!)) e.remove() })
    world.querySelectorAll<SVGElement>('[data-stroke]').forEach((e) => { if (!o.keep!.has(e.dataset.stroke!)) e.remove() })
    world.querySelectorAll<HTMLElement>('[data-arrow]').forEach((e) => { if (!o.keep!.has(e.dataset.arrow!)) e.remove() })
  }
  shell.appendChild(world)
  o.root.parentElement!.appendChild(shell)
  try {
    await document.fonts.ready
    const fontEmbedCSS = await fontCss(shell)
    const opts = { width: W, height: H, pixelRatio: o.format === 'png' ? o.scale : 1, cacheBust: true, fontEmbedCSS, style: { left: '0px', top: '0px', position: 'relative' } }
    if (o.format === 'svg') {
      const url = await toSvg(shell, opts)
      return new Blob([decodeURIComponent(url.slice(url.indexOf(',') + 1))], { type: 'image/svg+xml' })
    }
    const blob = await toBlob(shell, opts)
    if (!blob) throw new Error('the picture came out empty')
    return blob
  } finally {
    shell.remove()
  }
}

/** hands a file to the browser to save */
export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** a file name from a page title: letters, digits and dashes */
export const fileName = (title: string, ext: string) =>
  (title.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'board') + '.' + ext
