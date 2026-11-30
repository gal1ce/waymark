import { memo, type CSSProperties } from 'react'
import type { Stroke } from './api'
import { Slider } from './controls'
import { t as tr } from './i18n'
import { strokePath } from './ink'

/* How ink is drawn on a board: free lines and shapes (a line, a box, an ellipse), whole, dashed or dotted, with a glow,
   chalk grain or see-through, a shape filled with a wash of its colour. */

export type InkLook = Pick<Stroke, 'line' | 'glow' | 'chalk' | 'alpha' | 'fill'>
export const INK_LOOK_KEYS = ['line', 'glow', 'chalk', 'alpha', 'fill'] as const
export type ShapeKind = NonNullable<Stroke['shape']>

/** The points a stroke runs through: a shape's outline, else its own points */
export function strokeGeom(s: Pick<Stroke, 'pts' | 'shape'>): number[] {
  if (!s.shape) return s.pts
  const [x0, y0, x1, y1] = s.pts
  if (s.shape === 'line') return [x0, y0, x1, y1]
  if (s.shape === 'rect') return [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0]
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2, out: number[] = []
  for (let k = 0; k <= 72; k++) { const a = (k / 72) * Math.PI * 2; out.push(cx + rx * Math.cos(a), cy + ry * Math.sin(a)) }
  return out
}

/** whether a point is inside a filled box or ellipse */
export function insideShape(s: Stroke, x: number, y: number): boolean {
  if (!s.fill || (s.shape !== 'rect' && s.shape !== 'ellipse')) return false
  const [x0, y0, x1, y1] = s.pts
  const l = Math.min(x0, x1), r = Math.max(x0, x1), t = Math.min(y0, y1), b = Math.max(y0, y1)
  if (s.shape === 'rect') return x >= l && x <= r && y >= t && y <= b
  const rx = (r - l) / 2 || 1, ry = (b - t) / 2 || 1
  return ((x - (l + r) / 2) / rx) ** 2 + ((y - (t + b) / 2) / ry) ** 2 <= 1
}

/** A path through the points: straight for shapes, smoothed (through the midpoints) for a free line */
function centreLine(pts: number[], straight: boolean): string {
  const n = pts.length / 2
  if (n < 2) return n ? `M${pts[0]} ${pts[1]}l0.01 0` : ''
  if (straight || n < 3) return 'M' + Array.from({ length: n }, (_, i) => `${pts[2 * i].toFixed(1)} ${pts[2 * i + 1].toFixed(1)}`).join('L')
  let d = `M${pts[0].toFixed(1)} ${pts[1].toFixed(1)}`
  for (let i = 1; i < n - 1; i++) {
    const mx = (pts[2 * i] + pts[2 * i + 2]) / 2, my = (pts[2 * i + 1] + pts[2 * i + 3]) / 2
    d += `Q${pts[2 * i].toFixed(1)} ${pts[2 * i + 1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`
  }
  return d + `L${pts[2 * n - 2].toFixed(1)} ${pts[2 * n - 1].toFixed(1)}`
}

/** A free line's outline (perfect-freehand) is the costly part of drawing ink: worked out once per stroke and size.
 *  Strokes are never changed in place (a move or a recolour makes a new points array), so the array is the key. */
const OUTLINE = new WeakMap<number[], { size: number; d: string }>()
function outline(pts: number[], size: number): string {
  const c = OUTLINE.get(pts)
  if (c && c.size === size) return c.d
  const d = strokePath(pts, size)
  OUTLINE.set(pts, { size, d })
  return d
}

/** One stroke on the board. `color` is its ink, resolved (a CSS colour). Memoised: a board re-renders on every view
 *  change, and a stroke that didn't change shouldn't be drawn again. */
export const StrokeView = memo(function StrokeView({ s, color, hidden }: { s: Stroke; color: string; hidden?: boolean }) {
  const filter = [s.chalk ? 'url(#chalk-grain)' : '', s.glow ? `drop-shadow(0 0 ${s.glow / 2}px ${color}) drop-shadow(0 0 ${s.glow * 1.6}px ${color})` : ''].filter(Boolean).join(' ')
  const style: CSSProperties = { opacity: hidden ? 0 : s.alpha, filter: filter || undefined }
  // a free, whole line keeps its pen-like swell and taper; dashes, dots and shapes are drawn along their middle
  if (!s.shape && !s.line) return <path data-stroke={s.id} d={s.id === '_' ? strokePath(s.pts, s.size) : outline(s.pts, s.size)} style={{ ...style, fill: color }} />
  const w = s.size * 1.25
  const dash = s.line === 'dashed' ? `${w * 2.6} ${w * 2}` : s.line === 'dotted' ? `0 ${w * 2.1}` : undefined
  return (
    <path data-stroke={s.id} d={centreLine(strokeGeom(s), !!s.shape)} style={{ ...style, stroke: color, fill: s.fill ? color : 'none', fillOpacity: s.fill ? 0.16 : undefined }}
      strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash} />
  )
})

/** Presets and controls for how ink is drawn: for the pen before drawing, and for strokes already drawn */
export function InkStyle({ look, onLook, shapes }: { look: InkLook; onLook: (p: InkLook, merge?: string) => void; shapes: boolean }) {
  const clear: InkLook = { line: undefined, glow: undefined, chalk: undefined, alpha: undefined, fill: undefined }
  const dashIcon = (kind?: 'dashed' | 'dotted') => (
    <svg width="26" height="10" aria-hidden><line x1="3" y1="5" x2="23" y2="5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"
      strokeDasharray={kind === 'dashed' ? '5 4' : kind === 'dotted' ? '0 4.5' : undefined} /></svg>
  )
  return (
    <span className="ink-style">
      <span className="il-presets">
        <button className="btn ghost sm" title={tr('See-through and wide, for marking text')} onClick={() => onLook({ ...clear, alpha: 0.35 })}>{tr('Highlighter')}</button>
        <button className="btn ghost sm" title={tr('A line with light round it, like a trajectory')} onClick={() => onLook({ ...clear, glow: 10 })}>{tr('Glowing trail')}</button>
        <button className="btn ghost sm" title={tr('Dots with a glow, like a track in a bubble chamber')} onClick={() => onLook({ ...clear, line: 'dotted', glow: 6 })}>{tr('Particle track')}</button>
        <button className="btn ghost sm" title={tr('A grain like chalk on a board')} onClick={() => onLook({ ...clear, chalk: true })}>{tr('Chalk')}</button>
      </span>
      <span className="il-line">
        <span>{tr('Line')}</span>
        <span className="glook-seg">
          {([[undefined, tr('Whole')], ['dashed', tr('Dashed')], ['dotted', tr('Dotted')]] as const).map(([v, l]) => (
            <button key={l} className={'btn ghost sm' + (look.line === v ? ' on' : '')} aria-pressed={look.line === v} title={l} aria-label={l} onClick={() => onLook({ line: v })}>{dashIcon(v)}</button>
          ))}
        </span>
      </span>
      <span className="il-line glook-sl">
        <span>{tr('Glow')}</span>
        <Slider className="glook-slider" label={tr('Glow')} min={0} max={24} value={look.glow ?? 0} valueText={(look.glow ?? 0) + ' px'} onChange={(v) => onLook({ glow: v || undefined }, 'ink:glow:')} />
        <span className="glook-v">{look.glow ?? 0} px</span>
      </span>
      <span className="il-line glook-sl">
        <span>{tr('Opacity')}</span>
        <Slider className="glook-slider" label={tr('Opacity')} min={10} max={100} value={Math.round((look.alpha ?? 1) * 100)} valueText={Math.round((look.alpha ?? 1) * 100) + '%'}
          onChange={(v) => onLook({ alpha: v === 100 ? undefined : v / 100 }, 'ink:alpha:')} />
        <span className="glook-v">{Math.round((look.alpha ?? 1) * 100)}%</span>
      </span>
      <span className="il-line">
        <span>{tr('Texture')}</span>
        <span className="glook-seg">
          <button className={'btn ghost sm' + (look.chalk ? ' on' : '')} aria-pressed={!!look.chalk} onClick={() => onLook({ chalk: look.chalk ? undefined : true })}>{tr('Chalk grain')}</button>
          {shapes && <button className={'btn ghost sm' + (look.fill ? ' on' : '')} aria-pressed={!!look.fill} title={tr('Boxes and ellipses filled with a wash of their colour')}
            onClick={() => onLook({ fill: look.fill ? undefined : true })}>{tr('Filled')}</button>}
        </span>
      </span>
      <button className="btn ghost sm il-reset" aria-disabled={!INK_LOOK_KEYS.some((k) => look[k] !== undefined)} onClick={() => onLook(clear)}>{tr('Plain ink')}</button>
    </span>
  )
}
