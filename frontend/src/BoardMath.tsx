import katex from 'katex'
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MathPart } from './api'
import { labelHtml } from './graphcore'
import { fixCommands } from './mathtex'
import { t } from './i18n'

/* Two cards for a teacher's board. A formula written large with its parts named, each name above or below its part
   with a short arrow down (or up) to it, the part and its name in the same colour: the way the parts of a metric are
   labelled "shell thickness", "apparent speed" on a lecture slide. And the key to the symbols: each symbol in colour
   beside what it means. */

/** the colours parts take in turn: one per part, the same on the formula and on its name */
export const PART_COLORS = ['var(--c-blue)', 'var(--c-orange)', 'var(--c-green)', 'var(--c-purple)', 'var(--c-red)', 'var(--c-amber, var(--c-orange))']
const NAMED: Record<string, string> = { blue: 'var(--c-blue)', red: 'var(--c-red)', green: 'var(--c-green)', orange: 'var(--c-orange)', purple: 'var(--c-purple)', amber: 'var(--c-amber, var(--c-orange))', ink: 'var(--c-ink)' }
export const partColor = (p: MathPart, k: number) => (p.color && NAMED[p.color]) || (p.color && /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : PART_COLORS[k % PART_COLORS.length])

const tex = (src: string, display: boolean, trust = false) => {
  try {
    return katex.renderToString(fixCommands(src), { displayMode: display, throwOnError: false, strict: 'ignore', output: 'html',
      trust: trust ? (c: { command: string }) => c.command === '\\htmlClass' : false })
  } catch { return src }
}
const inline = (s: string) => tex(s, false)
const balanced = (s: string) => { let d = 0; for (const c of s) { if (c === '{') d++; else if (c === '}' && --d < 0) return false } return d === 0 }

/** The formula with each part it names wrapped in \htmlClass{wmp wmp-k}, so it can be found on screen. A part is
 *  found where it is written whole: never inside a command's name (r in \frac), never half of one (\in in \int), and
 *  never overlapping a part found before it. Returns which parts were found. */
export function markParts(src: string, parts: MathPart[]): { tex: string; found: boolean[] } {
  const ranges: { a: number; b: number; k: number }[] = []
  const found = parts.map(() => false)
  parts.forEach((p, k) => {
    const of = (p.of ?? '').trim()
    if (!of || !balanced(of)) return
    for (let i = src.indexOf(of); i >= 0; i = src.indexOf(of, i + 1)) {
      const a = i, b = i + of.length
      // inside a command's name: letters run back to a backslash
      if (/^[a-zA-Z]/.test(of)) { let j = a - 1; while (j >= 0 && /[a-zA-Z]/.test(src[j])) j--; if (j >= 0 && src[j] === '\\' && j < a) continue }
      if (src[a - 1] === '\\') continue
      // half of a longer command: \in in \int
      if (/\\[a-zA-Z]+$/.test(of) && /[a-zA-Z]/.test(src[b] ?? '')) continue
      if (ranges.some((r) => a < r.b && b > r.a)) continue
      // its braces must close inside the formula's own groups: the text before it has to be able to stand open
      ranges.push({ a, b, k }); found[k] = true
      break
    }
  })
  ranges.sort((x, y) => y.a - x.a)
  let out = src
  for (const r of ranges) {
    const sub = /[\^_]\s*$/.test(out.slice(0, r.a))
    const open = sub ? `{\\htmlClass{wmp wmp-${r.k}}{` : `\\htmlClass{wmp wmp-${r.k}}{`
    out = out.slice(0, r.a) + open + out.slice(r.a, r.b) + (sub ? '}}' : '}') + out.slice(r.b)
  }
  return { tex: out, found }
}

type Lab = { k: number; x: number; y: number; w: number; h: number; above: boolean; ax: number; ay: number; bx: number; by: number }

/** A formula written large with its parts named. Grows to hold its names; a formula wider than its card is set smaller. */
export const MathCard = memo(function MathCard({ src, parts = [], head, note, size = 38 }: { src: string; parts?: MathPart[]; head?: string; note?: string; size?: number }) {
  const { html, found } = useMemo(() => {
    if (!parts.length) return { html: tex(src, true), found: [] as boolean[] }
    const m = markParts(src, parts)
    const h = tex(m.tex, true, true)
    // a part that broke the formula: drawn without its names rather than as an error
    if (h.includes('katex-error')) return { html: tex(src, true), found: parts.map(() => false) }
    return { html: h, found: m.found }
  }, [src, parts])
  const fx = useRef<HTMLDivElement>(null)
  const labRefs = useRef<(HTMLDivElement | null)[]>([])
  const [scale, setScale] = useState(1)
  const [lay, setLay] = useState<{ labs: Lab[]; top: number; bot: number } | null>(null)
  const [width, setWidth] = useState(0)
  const [fontsIn, setFontsIn] = useState(0)
  useLayoutEffect(() => {
    const el = fx.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    document.fonts?.ready.then(() => setFontsIn((n) => n + 1)).catch(() => {})
    return () => ro.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = fx.current
    if (!el) return
    const k = el.querySelector<HTMLElement>('.katex-display > .katex, .katex')
    if (!k) return
    // a formula wider than the card is set smaller until it fits (never below 55 %)
    const room = el.clientWidth, need = k.scrollWidth / scale
    const fit = need > room ? Math.max(0.55, room / need) : 1
    if (Math.abs(fit - scale) > 0.01) { setScale(fit); return }
    const z = el.getBoundingClientRect().width / Math.max(1, el.offsetWidth) || 1   // the board's zoom
    const base = el.getBoundingClientRect()
    const spots = parts.map((_, i) => {
      if (!found[i]) return null
      const n = el.querySelector<HTMLElement>(`.wmp-${i}`)
      if (!n) return null
      // the part's ink, not its box: KaTeX lifts a fraction's numerator and drops its denominator outside the box of
      // the span round them, so the box alone would put the arrow's tip in the middle of the fraction
      const r = inkOf(n)
      return { l: (r.left - base.left) / z, r: (r.right - base.left) / z, t: (r.top - base.top) / z, b: (r.bottom - base.top) / z }
    })
    const W = el.clientWidth
    // the names: a part in the formula's upper half (a numerator, an exponent) is named above it, one in the lower half
    // (a denominator) below; a name that would run into one already placed goes to the other side, then a row further
    const kx = el.querySelector<HTMLElement>('.katex')?.getBoundingClientRect()
    const midY = kx ? ((kx.top + kx.bottom) / 2 - base.top) / z : el.offsetHeight / 2
    const order = parts.map((p, i) => ({ p, i, s: spots[i] })).filter((o) => o.s).sort((a, b) => (a.s!.l + a.s!.r) - (b.s!.l + b.s!.r))
    const rows: { above: [number, number][][]; below: [number, number][][] } = { above: [], below: [] }
    const labs: Lab[] = []
    /** where a name of width w can sit in a row near cx, or null */
    const spotIn = (row: [number, number][] | undefined, cx: number, w: number): number | null => {
      const x0 = Math.max(0, Math.min(W - w, cx - w / 2))
      const free = (x: number) => x >= 0 && x + w <= W && !(row ?? []).some(([l, r]) => x < r + 14 && x + w > l - 14)
      if (free(x0)) return x0
      for (let d = 8; d <= 90; d += 8) { if (free(x0 + d)) return x0 + d; if (free(x0 - d)) return x0 - d }
      return null
    }
    for (const o of order) {
      const node = labRefs.current[o.i]
      if (!node) continue
      const w = node.offsetWidth, h = node.offsetHeight, s = o.s!
      const cx = (s.l + s.r) / 2
      const want = o.p.side ? o.p.side === 'above' : (s.t + s.b) / 2 <= midY + 2
      const sides = o.p.side ? [want] : [want, !want]
      let put: { above: boolean; row: number; x: number } | null = null
      for (let row = 0; row < 4 && !put; row++) {
        for (const above of sides) {
          const x = spotIn((above ? rows.above : rows.below)[row], cx, w)
          if (x != null) { put = { above, row, x }; break }
        }
      }
      if (!put) put = { above: want, row: (want ? rows.above : rows.below).length, x: Math.max(0, Math.min(W - w, cx - w / 2)) }
      const list = put.above ? rows.above : rows.below
      ;(list[put.row] ??= []).push([put.x, put.x + w])
      labs.push({ k: o.i, x: put.x, y: put.row, w, h, above: put.above, ax: cx, ay: put.above ? s.t : s.b, bx: Math.max(put.x + 8, Math.min(put.x + w - 8, cx)), by: 0 })
    }
    // rows stack away from the formula; the arrow runs from the name to just short of its part
    const rh = Math.max(24, ...labs.map((l) => l.h)) + 8, gap = 30
    const upRows = rows.above.length, downRows = rows.below.length
    const top = upRows ? upRows * rh + gap : 0, bot = downRows ? downRows * rh + gap : 0
    for (const l of labs) {
      if (l.above) { l.y = top - gap - (l.y + 1) * rh + 4; l.by = l.y + l.h + 2; l.ay = top + l.ay - 3 }
      else { l.y = top + el.offsetHeight + gap + l.y * rh + 2; l.by = l.y - 2; l.ay = top + l.ay + 3 }
    }
    const next = { labs, top, bot }
    if (JSON.stringify(next) !== JSON.stringify(lay)) setLay(next)
  }, [html, width, scale, fontsIn, parts, found]) // eslint-disable-line react-hooks/exhaustive-deps

  const curve = (l: Lab) => {
    const x1 = l.bx, y1 = l.by, x2 = l.ax, y2 = l.ay
    const mx = (x1 + x2) / 2 + (x2 - x1) * 0.15, my = (y1 + y2) / 2
    const tx = x2 - mx, ty = y2 - my, tl = Math.hypot(tx, ty) || 1, ux = tx / tl, uy = ty / tl, a = 7
    return `M${x1.toFixed(1)} ${y1.toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`
      + ` M${(x2 - a * ux - a * 0.55 * uy).toFixed(1)} ${(y2 - a * uy + a * 0.55 * ux).toFixed(1)} L${x2.toFixed(1)} ${y2.toFixed(1)} L${(x2 - a * ux + a * 0.55 * uy).toFixed(1)} ${(y2 - a * uy - a * 0.55 * ux).toFixed(1)}`
  }
  const vars = Object.fromEntries(parts.map((p, i) => [`--mp${i}`, partColor(p, i)]))
  return (
    <div className="mathcard" style={vars as React.CSSProperties}>
      {head && <div className="mc-head" dangerouslySetInnerHTML={{ __html: labelHtml(head, inline) }} />}
      <div className="mc-eq" style={{ paddingTop: lay?.top ?? 0, paddingBottom: lay?.bot ?? 0 }}>
        <div className="mc-fx" ref={fx} style={{ fontSize: size * scale }} dangerouslySetInnerHTML={{ __html: html }} />
        {lay && (
          <svg className="mc-arrows" aria-hidden>
            {lay.labs.map((l) => <path key={l.k} d={curve(l)} style={{ stroke: partColor(parts[l.k], l.k) }} />)}
          </svg>
        )}
        {parts.map((p, i) => {
          const l = lay?.labs.find((x) => x.k === i)
          return found[i] ? (
            <div key={i} ref={(n) => { labRefs.current[i] = n }} className={'mc-lab' + (l?.above === false ? ' below' : '')}
              style={{ left: l?.x ?? 0, top: l?.y ?? 0, visibility: l ? 'visible' : 'hidden', color: partColor(p, i) }}
              dangerouslySetInnerHTML={{ __html: labelHtml(p.label, inline) }} />
          ) : null
        })}
      </div>
      {note && <div className="mc-note" dangerouslySetInnerHTML={{ __html: labelHtml(note, inline) }} />}
      {/* names of parts that aren't written in the formula as given: listed, so nothing the coach said is lost */}
      {parts.some((_, i) => !found[i]) && (
        <ul className="mc-rest">
          {parts.map((p, i) => (found[i] ? null : <li key={i}><span dangerouslySetInnerHTML={{ __html: inline(p.of) }} style={{ color: partColor(p, i) }} /> <span dangerouslySetInnerHTML={{ __html: labelHtml(p.label, inline) }} /></li>))}
        </ul>
      )}
    </div>
  )
})

/** The key to a board's symbols: each symbol in colour, what it means beside it. */
export const LegendCard = memo(function LegendCard({ rows, head }: { rows: { sym: string; text: string }[]; head?: string }) {
  return (
    <div className="legend">
      <div className="lg-head" dangerouslySetInnerHTML={{ __html: labelHtml(head || t('What the symbols mean'), inline) }} />
      <dl>
        {rows.map((r, i) => (
          <div key={i} className="lg-row">
            <dt dangerouslySetInnerHTML={{ __html: inline(r.sym.replace(/^\$|\$$/g, '')) }} />
            <dd dangerouslySetInnerHTML={{ __html: labelHtml(r.text, inline) }} />
          </div>
        ))}
      </dl>
    </div>
  )
})

/** the rectangle round everything drawn inside an element (its glyphs and rules) */
function inkOf(n: HTMLElement): { left: number; right: number; top: number; bottom: number } {
  const r0 = n.getBoundingClientRect()
  let left = r0.left, right = r0.right, top = r0.top, bottom = r0.bottom
  for (const c of n.querySelectorAll<HTMLElement>('.mord, .mbin, .mrel, .mop, .mopen, .mclose, .mpunct, .frac-line, .sqrt > .vlist-t')) {
    const r = c.getBoundingClientRect()
    if (r.width < 0.5 || r.height < 0.5) continue
    left = Math.min(left, r.left); right = Math.max(right, r.right); top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom)
  }
  return { left, right, top, bottom }
}
