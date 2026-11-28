import katex from 'katex'
import type { CSSProperties, ReactNode } from 'react'
import type { Arrow } from './api'
import { Slider } from './controls'
import { FONT_GROUPS, FONT_STACK, type FontKey } from './fonts'
import { labelHtml } from './graphcore'
import { t as tr } from './i18n'

/* How an arrow is drawn: its width, heads (which ends, what shape), a hand-drawn wobble, dashes or dots, a glow,
   chalk grain, see-through; and its label: a pill on the line or plain words beside it, in a font and size. */

type Pt = { x: number; y: number }
export type ArrowGeo = { a: Pt; b: Pt; c: Pt; mid: Pt; d: string }
export type ArrowLook = Pick<Arrow, 'color' | 'width' | 'head' | 'tip' | 'rough' | 'line' | 'glow' | 'chalk' | 'alpha' | 'plain' | 'labelFont' | 'labelSize'>
export const ARROW_LOOK_KEYS = ['color', 'width', 'head', 'tip', 'rough', 'line', 'glow', 'chalk', 'alpha', 'plain', 'labelFont', 'labelSize'] as const

const katexHtml = (src: string) => { try { return katex.renderToString(src, { throwOnError: false, strict: 'ignore' }) } catch { return src } }
/** an arrow's label as HTML: words, with $…$ as maths */
export const arrowLabelHtml = (text: string) => labelHtml(text, katexHtml)

/** a small number from a string, so an arrow's hand-drawn wobble is the same every time */
const seedOf = (s: string) => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296 }
const q = (g: ArrowGeo, t: number): Pt => ({ x: (1 - t) ** 2 * g.a.x + 2 * (1 - t) * t * g.c.x + t * t * g.b.x, y: (1 - t) ** 2 * g.a.y + 2 * (1 - t) * t * g.c.y + t * t * g.b.y })

/** the line itself: the curve, or by hand a curve that wanders a little either side of it */
function linePath(g: ArrowGeo, rough: boolean, w: number, seed: number): string {
  if (!rough) return g.d
  const n = 26, amp = 0.8 + w * 0.35, p1 = seed * 6.28, p2 = seed * 17.3
  let d = ''
  for (let k = 0; k <= n; k++) {
    const t = k / n, p = q(g, t), p0 = q(g, Math.max(0, t - 0.02)), pN = q(g, Math.min(1, t + 0.02))
    const dx = pN.x - p0.x, dy = pN.y - p0.y, L = Math.hypot(dx, dy) || 1
    // no wobble at the ends, so the line still meets its heads and the cards
    const off = Math.sin(Math.PI * t) * amp * (Math.sin(t * 9 + p1) * 0.6 + Math.sin(t * 23 + p2) * 0.4)
    d += `${k ? 'L' : 'M'}${(p.x - (dy / L) * off).toFixed(1)} ${(p.y + (dx / L) * off).toFixed(1)}`
  }
  return d
}

/** a head at `tip`, pointing along `dir` (a unit vector out of the line) */
function headPath(tip: Pt, dir: Pt, w: number, kind: Arrow['tip'], rough: boolean, seed: number): { d: string; fill: boolean } {
  const L = 7 + w * 2.6, W = L * 0.42, n = { x: -dir.y, y: dir.x }
  const s1 = rough ? 1 + (seed - 0.5) * 0.25 : 1, s2 = rough ? 1 - (seed - 0.5) * 0.25 : 1
  const base = { x: tip.x - dir.x * L, y: tip.y - dir.y * L }
  const l = { x: base.x + n.x * W * s1, y: base.y + n.y * W * s1 }, r = { x: base.x - n.x * W * s2, y: base.y - n.y * W * s2 }
  const P = (p: Pt) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`
  if (kind === 'open') return { d: `M${P(l)}L${P(tip)}L${P(r)}`, fill: false }
  if (kind === 'bar') return { d: `M${P({ x: tip.x + n.x * W, y: tip.y + n.y * W })}L${P({ x: tip.x - n.x * W, y: tip.y - n.y * W })}`, fill: false }
  if (kind === 'dot') { const rr = 2.2 + w * 0.9; return { d: `M${tip.x - rr} ${tip.y}a${rr} ${rr} 0 1 0 ${2 * rr} 0a${rr} ${rr} 0 1 0 ${-2 * rr} 0`, fill: true } }
  return { d: `M${P(tip)}L${P(l)}L${P(r)}Z`, fill: true }
}

/** a glow and chalk grain as a CSS filter */
export const inkFilter = (glow: number | undefined, chalk: boolean | undefined, color: string) =>
  [chalk ? 'url(#chalk-grain)' : '', glow ? `drop-shadow(0 0 ${glow / 2}px ${color}) drop-shadow(0 0 ${glow * 1.6}px ${color})` : ''].filter(Boolean).join(' ') || undefined

/** One arrow's line and heads. `color` is its ink, resolved. */
export function ArrowView({ a, g, color, className }: { a: Arrow | (ArrowLook & { id: string }); g: ArrowGeo; color: string; className?: string }) {
  const w = a.width ?? 2, seed = seedOf(a.id), rough = !!a.rough
  const dash = a.line === 'dashed' ? `${w * 3} ${w * 2.4}` : a.line === 'dotted' ? `0 ${w * 2.4}` : undefined
  const unit = (from: Pt, to: Pt) => { const dx = to.x - from.x, dy = to.y - from.y, L = Math.hypot(dx, dy) || 1; return { x: dx / L, y: dy / L } }
  const heads: ReactNode[] = []
  const head = a.head ?? 'end'
  if (head === 'end' || head === 'both') { const h = headPath(g.b, unit(g.c, g.b), w, a.tip, rough, seed); heads.push(<path key="e" d={h.d} style={{ fill: h.fill ? color : 'none', stroke: color }} strokeWidth={w} strokeLinejoin="round" strokeLinecap="round" />) }
  if (head === 'start' || head === 'both') { const h = headPath(g.a, unit(g.c, g.a), w, a.tip, rough, 1 - seed); heads.push(<path key="s" d={h.d} style={{ fill: h.fill ? color : 'none', stroke: color }} strokeWidth={w} strokeLinejoin="round" strokeLinecap="round" />) }
  const style: CSSProperties = { opacity: a.alpha, filter: inkFilter(a.glow, a.chalk, color) }
  return (
    <g className={className} style={style}>
      <path d={linePath(g, rough, w, seed)} className="arrow-line" style={{ stroke: color, strokeWidth: w }} strokeDasharray={dash} />
      {heads}
    </g>
  )
}

/** Where a plain label sits: beside the middle of the line, on its upper (or left) side, clear of the line */
export function labelSpot(a: Arrow, g: ArrowGeo, size: number): Pt {
  if (!a.plain) return g.mid
  const dx = g.b.x - g.a.x, dy = g.b.y - g.a.y, L = Math.hypot(dx, dy) || 1
  let n = { x: -dy / L, y: dx / L }
  if (n.y > 0 || (Math.abs(n.y) < 0.2 && n.x > 0)) n = { x: -n.x, y: -n.y }
  const off = size * 0.9 + (a.width ?? 2) + 4
  return { x: g.mid.x + n.x * off, y: g.mid.y + n.y * off }
}

/** The arrow style window: heads, width, hand-drawn, line, glow, opacity, chalk; the label's look */
export function ArrowStyle({ look, onLook, fontName, groupName }: {
  look: ArrowLook; onLook: (p: ArrowLook, merge?: string) => void; fontName: (k: FontKey) => string; groupName: (g: (typeof FONT_GROUPS)[number]['group']) => string
}) {
  const svgLine = (body: ReactNode) => <svg width="30" height="14" viewBox="0 0 30 14" aria-hidden>{body}</svg>
  const sh = { stroke: 'currentColor', strokeWidth: 1.8, fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  const tri = (x: number, dir: 1 | -1) => <path d={`M${x} 7 l${-6 * dir} -3.5 v7 z`} fill="currentColor" />
  const heads = [
    [undefined, tr('Head at the end'), svgLine(<><line x1="3" y1="7" x2="25" y2="7" {...sh} />{tri(27, 1)}</>)],
    ['both', tr('Heads at both ends'), svgLine(<><line x1="5" y1="7" x2="25" y2="7" {...sh} />{tri(27, 1)}{tri(3, -1)}</>)],
    ['start', tr('Head at the start'), svgLine(<><line x1="5" y1="7" x2="27" y2="7" {...sh} />{tri(3, -1)}</>)],
    ['none', tr('No heads'), svgLine(<line x1="3" y1="7" x2="27" y2="7" {...sh} />)],
  ] as const
  const tips = [
    [undefined, tr('Filled head'), svgLine(<><line x1="3" y1="7" x2="22" y2="7" {...sh} /><path d="M27 7 l-7 -4 v8 z" fill="currentColor" /></>)],
    ['open', tr('Open head'), svgLine(<><line x1="3" y1="7" x2="26" y2="7" {...sh} /><path d="M20 3 L26 7 L20 11" {...sh} /></>)],
    ['dot', tr('Dot'), svgLine(<><line x1="3" y1="7" x2="22" y2="7" {...sh} /><circle cx="24.5" cy="7" r="3" fill="currentColor" /></>)],
    ['bar', tr('Bar'), svgLine(<><line x1="3" y1="7" x2="25" y2="7" {...sh} /><line x1="25" y1="2.5" x2="25" y2="11.5" {...sh} /></>)],
  ] as const
  const dashes = [[undefined, tr('Whole'), undefined], ['dashed', tr('Dashed'), '4 3.5'], ['dotted', tr('Dotted'), '0 4']] as const
  return (
    <span className="ink-style arrow-style">
      <span className="il-line">
        <span>{tr('Heads')}</span>
        <span className="glook-seg">{heads.map(([v, l, icon]) => (
          <button key={l} className={'btn ghost sm' + (look.head === v ? ' on' : '')} aria-pressed={look.head === v} title={l} aria-label={l} onClick={() => onLook({ head: v })}>{icon}</button>
        ))}</span>
      </span>
      <span className="il-line">
        <span>{tr('Head shape')}</span>
        <span className="glook-seg">{tips.map(([v, l, icon]) => (
          <button key={l} className={'btn ghost sm' + (look.tip === v ? ' on' : '')} aria-pressed={look.tip === v} title={l} aria-label={l} onClick={() => onLook({ tip: v })}>{icon}</button>
        ))}</span>
      </span>
      <span className="il-line">
        <span>{tr('Line')}</span>
        <span className="glook-seg">
          {dashes.map(([v, l, d]) => (
            <button key={l} className={'btn ghost sm' + (look.line === v ? ' on' : '')} aria-pressed={look.line === v} title={l} aria-label={l} onClick={() => onLook({ line: v })}>
              {svgLine(<line x1="3" y1="7" x2="27" y2="7" {...sh} strokeWidth={2.2} strokeDasharray={d} />)}</button>
          ))}
          <button className={'btn ghost sm' + (look.rough ? ' on' : '')} aria-pressed={!!look.rough} title={tr('A slight wobble, as drawn by hand')} onClick={() => onLook({ rough: look.rough ? undefined : true })}>{tr('By hand')}</button>
        </span>
      </span>
      <span className="il-line glook-sl">
        <span>{tr('Width')}</span>
        <Slider className="glook-slider" label={tr('Width')} min={1} max={8} step={0.5} value={look.width ?? 2} valueText={(look.width ?? 2) + ' px'} onChange={(v) => onLook({ width: v === 2 ? undefined : v }, 'arrow:width:')} />
        <span className="glook-v">{look.width ?? 2} px</span>
      </span>
      <span className="il-line glook-sl">
        <span>{tr('Glow')}</span>
        <Slider className="glook-slider" label={tr('Glow')} min={0} max={24} value={look.glow ?? 0} valueText={(look.glow ?? 0) + ' px'} onChange={(v) => onLook({ glow: v || undefined }, 'arrow:glow:')} />
        <span className="glook-v">{look.glow ?? 0} px</span>
      </span>
      <span className="il-line glook-sl">
        <span>{tr('Opacity')}</span>
        <Slider className="glook-slider" label={tr('Opacity')} min={10} max={100} value={Math.round((look.alpha ?? 1) * 100)} valueText={Math.round((look.alpha ?? 1) * 100) + '%'}
          onChange={(v) => onLook({ alpha: v === 100 ? undefined : v / 100 }, 'arrow:alpha:')} />
        <span className="glook-v">{Math.round((look.alpha ?? 1) * 100)}%</span>
      </span>
      <span className="il-line">
        <span>{tr('Texture')}</span>
        <button className={'btn ghost sm' + (look.chalk ? ' on' : '')} aria-pressed={!!look.chalk} onClick={() => onLook({ chalk: look.chalk ? undefined : true })}>{tr('Chalk grain')}</button>
      </span>
      <span className="il-h">{tr('Label')}</span>
      <span className="il-line">
        <span>{tr('Shape')}</span>
        <span className="glook-seg">
          <button className={'btn ghost sm' + (!look.plain ? ' on' : '')} aria-pressed={!look.plain} onClick={() => onLook({ plain: undefined })}>{tr('Pill')}</button>
          <button className={'btn ghost sm' + (look.plain ? ' on' : '')} aria-pressed={!!look.plain} title={tr('Words beside the line, no background')} onClick={() => onLook({ plain: true })}>{tr('Plain words')}</button>
        </span>
      </span>
      <span className="il-line">
        <span>{tr('Size')}</span>
        <span className="glook-seg">{[12, 14, 18, 24, 32].map((z) => (
          <button key={z} className={'btn ghost sm' + ((look.labelSize ?? 14) === z ? ' on' : '')} aria-pressed={(look.labelSize ?? 14) === z} onClick={() => onLook({ labelSize: z === 14 ? undefined : z })}>{z}</button>
        ))}</span>
      </span>
      <span className="il-line">
        <span>{tr('Font')}</span>
        <select className="il-select" value={look.labelFont ?? ''} aria-label={tr('Label font')} onChange={(e) => onLook({ labelFont: (e.target.value || undefined) as FontKey | undefined })}>
          <option value="">{tr('As the board')}</option>
          {FONT_GROUPS.map((g) => (
            <optgroup key={g.group} label={groupName(g.group)}>
              {g.keys.map((k) => <option key={k} value={k} style={{ fontFamily: FONT_STACK[k] }}>{fontName(k)}</option>)}
            </optgroup>
          ))}
        </select>
      </span>
    </span>
  )
}
