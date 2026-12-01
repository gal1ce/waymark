import { useEffect, useRef, useState, type CSSProperties } from 'react'
import BoardView, { type BoardHistory } from './Board'
import type { Board } from './api'
import { t } from './i18n'

/** How a canvas page is split on this device: how many views, and where the lines between them are (0–1). */
type SplitState = { n: number; fx: number; fy: number }
const GAP = 8
const clamp = (v: number) => Math.min(0.85, Math.max(0.15, v))

/** A canvas page shown in one to four views of the same board. Each view moves, zooms and turns on its own (one shows
 *  the part being read, another is zoomed in where one writes); what is drawn or written in one shows in all of them,
 *  and they share one undo history. Full screen takes all the views along. */
export default function SplitBoards({ pageId, name, board, onChange }: { pageId: number; name: string; board: Board; onChange: (b: Board) => void }) {
  const key = 'ctu.split:' + pageId
  const [st, setSt] = useState<SplitState>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? 'null') as SplitState | null
      if (v && v.n >= 1 && v.n <= 4) return { n: v.n, fx: clamp(v.fx ?? 0.5), fy: clamp(v.fy ?? 0.5) }
    } catch { /* the default */ }
    return { n: 1, fx: 0.5, fy: 0.5 }
  })
  const save = (v: SplitState) => { setSt(v); try { localStorage.setItem(key, JSON.stringify(v)) } catch { /* only a preference */ } }
  const host = useRef<HTMLDivElement>(null)
  const hist = useRef<BoardHistory>({ past: [], future: [] })
  // wide or tall decides which way two and three views sit (side by side on a desk, one over the other on an upright tablet)
  const [size, setSize] = useState({ w: 1, h: 1 })
  useEffect(() => {
    const el = host.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const wide = size.w >= size.h
  const { n, fx, fy } = st
  const cols = n === 4 || n === 3 || (n === 2 && wide), rows = n === 4 || n === 3 || (n === 2 && !wide)
  const style: CSSProperties = {
    gridTemplateColumns: cols ? `${fx}fr ${1 - fx}fr` : '1fr',
    gridTemplateRows: rows ? `${fy}fr ${1 - fy}fr` : '1fr',
  }
  /** where each view sits: three views give the first one a whole side (the left, or the top when upright) */
  const place = (i: number): CSSProperties => {
    if (n !== 3) return {}
    if (i === 0) return wide ? { gridRow: '1 / 3', gridColumn: '1' } : { gridColumn: '1 / 3', gridRow: '1' }
    return wide ? { gridColumn: '2', gridRow: String(i) } : { gridRow: '2', gridColumn: String(i) }
  }

  /** dragging a line between views: the share of the width (or height) the first ones get */
  const dragLine = (axis: 'x' | 'y') => (e: React.PointerEvent) => {
    const el = host.current
    if (!el) return
    e.preventDefault(); e.stopPropagation()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const r = el.getBoundingClientRect(), k = r.width / Math.max(1, el.offsetWidth)   // the page's zoom
    let last = st
    const mv = (ev: PointerEvent) => {
      const f = axis === 'x' ? (ev.clientX - r.left - (GAP / 2) * k) / (r.width - GAP * k) : (ev.clientY - r.top - (GAP / 2) * k) / (r.height - GAP * k)
      last = { ...last, [axis === 'x' ? 'fx' : 'fy']: clamp(f) }
      setSt(last)
    }
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); save(last) }
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
  }
  // the lines one can drag, in px inside the page: across the whole page, or only beside the big view when there are three
  const W = size.w, H = size.h, lx = fx * (W - GAP) + GAP / 2, ly = fy * (H - GAP) + GAP / 2
  const vLine = cols ? { left: lx, top: n === 3 && !wide ? ly + GAP / 2 : 0, bottom: 0, height: n === 3 && !wide ? H - ly - GAP / 2 : undefined } : null
  const hLine = rows ? { top: ly, left: n === 3 && wide ? lx + GAP / 2 : 0, right: 0, width: n === 3 && wide ? W - lx - GAP / 2 : undefined } : null

  return (
    <div className={'split n' + n} ref={host} style={style}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="split-cell" style={place(i)}>
          <BoardView mode="page" name={name} board={board} onChange={onChange} hist={hist.current} viewKey={pageId + ':' + i}
            fullHost={host} split={{ n, set: (k) => save({ ...st, n: k }) }} />
        </div>
      ))}
      {vLine && <div className="split-line v" role="separator" aria-orientation="vertical" aria-label={t('Drag to resize the views')} title={t('Drag to resize the views')}
        style={{ left: vLine.left, top: vLine.top, height: vLine.height ?? '100%' }} onPointerDown={dragLine('x')} onDoubleClick={() => save({ ...st, fx: 0.5 })} />}
      {hLine && <div className="split-line h" role="separator" aria-orientation="horizontal" aria-label={t('Drag to resize the views')} title={t('Drag to resize the views')}
        style={{ top: hLine.top, left: hLine.left, width: hLine.width ?? '100%' }} onPointerDown={dragLine('y')} onDoubleClick={() => save({ ...st, fy: 0.5 })} />}
    </div>
  )
}
