import { t as tr } from './i18n'
import { isTouch } from './interact'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical, ArrowDownToLine, ArrowLeftRight,
  BringToFront, Captions, Circle, ChevronsDownUp, Shapes, Slash, Square, Paintbrush, ClipboardCopy, Crop, ImageUp, Palette, Minus, Plus, RotateCw, TextAlignCenter, TextAlignEnd, TextAlignJustify, TextAlignStart, ClipboardPaste, Ellipsis, MessageSquareText, Scissors, SendToBack, SquareDashedMousePointer,
  ChartSpline, Rotate3d, Copy, Expand, LayoutGrid, ImageDown, Maximize2, Minimize2, Presentation, Eraser, GripHorizontal, GripVertical, RotateCcw, Compass, Pencil, Hand, ImagePlus, MousePointer2, MoveUpRight, PenLine, Redo2, Trash2, Type, Undo2, WandSparkles,
} from 'lucide-react'
import katex from 'katex'
import { labelHtml } from './graphcore'
import { strokePath } from './ink'
import { api, type Arrow, type Board, type BoardGrid, type CanvasItem, type ChalkBg, type End, type Stroke } from './api'
import { boardTone, defaultAlpha, GRID_SIZE, isDark, isHex, layers, LOOK_KEYS, rulingVars, type Cam } from './boardlook'
import { joins, morph, morphAt, read, redraw, type Morph } from './tidy'
import { classify, warm } from './inkmodel'
import { GraphFigure, GraphLookMenu, STARTER } from './Graph'
import { Picture, PictureMode, SceneFigure } from './figure'
import { LegendCard, MathCard } from './BoardMath'
import { colsFor, place as placePlan, planBoard, type Laid } from './teach'
import { SCENE_STARTER } from './scenecore'
import { overlayRoot, zoomOf } from './page'
import { MdEditor, NoteMd } from './NoteMd'
import CtxMenu from './CtxMenu'
import { exportBoard, fileName, saveFile } from './boardexport'
import { ArrowStyle, ArrowView, ARROW_LOOK_KEYS, arrowLabelHtml, labelSpot, type ArrowLook } from './arrowstyle'
import { InkStyle, INK_LOOK_KEYS, insideShape, strokeGeom, StrokeView, type InkLook, type ShapeKind } from './inkstyle'
import ColorPick from './ColorPick'
import { Slider } from './controls'
import { DEFAULT_FONT, DEFAULT_SIZE, FONT_GROUPS, FONT_SCALE, FONT_STACK, looksTurkish, stepSize, type FontKey } from './fonts'

export type Tool = 'select' | 'hand' | 'text' | 'graph' | 'scene' | 'image' | 'arrow' | 'pen' | 'shape' | 'eraser'
type Pt = { x: number; y: number }

export const INKS = ['ink', 'blue', 'red', 'green', 'amber', 'purple'] as const
export const TONES = ['sheet', 'blue', 'amber', 'green', 'rose', 'clear'] as const
const SIZES = [2, 4, 8, 16]
/** an ink by name (it follows the board's tone) or the person's own #rrggbb (drawn as picked) */
const ink = (c?: string) => (isHex(c) ? c : `var(--c-${c && (INKS as readonly string[]).includes(c) ? c : 'ink'})`)

const uid = () => Math.random().toString(36).slice(2, 10)
const EMPTY: Board = { items: [], arrows: [], strokes: [] }
export const CHALK_BGS: ChalkBg[] = ['black', 'slate', 'green', 'navy']
export const GRIDS: BoardGrid[] = ['none', 'dots', 'squares', 'major']
const gridName = (g: BoardGrid) => ({ none: tr('No lines'), dots: tr('Dots'), squares: tr('Squares'), major: tr('Squares, every fifth bolder') })[g]
const bgName = (c: ChalkBg | 'paper') => ({ paper: tr('Paper'), black: tr('Black'), slate: tr('Slate'), green: tr('Green board'), navy: tr('Navy') })[c]

type ImageItem = Extract<CanvasItem, { type: 'image' }>
type Rect = { x: number; y: number; w: number; h: number }
/** a picture's adjustments as a CSS filter */
const imgFilter = (it: ImageItem) => {
  const f = [it.invert ? 'invert(1)' : '', it.bright !== undefined ? `brightness(${it.bright / 100})` : '', it.contrast !== undefined ? `contrast(${it.contrast / 100})` : '',
    it.sat !== undefined ? `saturate(${it.sat / 100})` : ''].filter(Boolean).join(' ')
  return f || undefined
}
/** the whole picture, in board px, of a picture cropped to its card */
const fullRect = (it: ImageItem): Rect => {
  const c = it.crop ?? { x: 0, y: 0, w: 1, h: 1 }
  const w = it.w / c.w, h = it.h / c.h
  return { x: it.x - c.x * w, y: it.y - c.y * h, w, h }
}
/** the <img> inside a card, showing only the cropped part */
const cropStyle = (it: ImageItem, filter?: string): CSSProperties => {
  const c = it.crop
  return c ? { position: 'absolute', width: `${100 / c.w}%`, height: `${100 / c.h}%`, left: `${(-c.x / c.w) * 100}%`, top: `${(-c.y / c.h) * 100}%`, objectFit: 'fill', filter }
    : { filter }
}
const IMAGE_LOOK_KEYS = ['blend', 'invert', 'bright', 'contrast', 'sat', 'opacity', 'glow', 'radius', 'border'] as const

const FONT_KEYS: FontKey[] = FONT_GROUPS.flatMap((g) => g.keys)
const fontName = (k: FontKey): string => ({
  serif: tr('Serif'), sans: tr('Sans'), mono: tr('Typewriter'), oldprint: tr('19th-century print'), caslon: tr('18th-century print'),
  hand: tr('Handwriting'), print: tr('Neat handwriting'), notebook: tr('Notebook'), fineline: tr('Fine pen'), marker: tr('Felt pen'),
  quill: tr('Quill (1800s)'), copperplate: tr('Copperplate'), formal: tr('Formal script'), letter: tr('Old letter'), scrawl: tr('Quick notes'),
  chalk: tr('Chalk'), chalkhead: tr('Chalk titles'),
} satisfies Record<FontKey, string>)[k]
const groupName = (g: (typeof FONT_GROUPS)[number]['group']) => ({ print: tr('Print'), hand: tr('Handwritten'), ink: tr('1800s · ink'), board: tr('Blackboard') })[g]

/** turning: a slider, and the angles one wants most */
function RotPanel({ rot, onRot }: { rot: number; onRot: (deg: number, merge?: string) => void }) {
  return (
    <span className="rot-panel">
      <Slider label={tr('Turn')} min={-180} max={180} value={rot} valueText={rot + '°'} onChange={(v) => onRot(v, 'rot')} />
      <span className="rot-row">
        {[-15, 0, 15, 90].map((d) => (
          <button key={d} className={'btn ghost sm' + ((d === 0 ? rot === 0 : false) ? ' on' : '')} onClick={() => onRot(d === 0 ? 0 : d === 90 ? rot + 90 : rot + d)}>
            {d === 0 ? tr('Straight') : d === 90 ? '+90°' : (d > 0 ? '+' : '') + d + '°'}</button>
        ))}
        <span className="mono rot-v">{rot}°</span>
      </span>
    </span>
  )
}

const segDist = (p: Pt, a: Pt, b: Pt) => {
  const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy
  const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}
/** whether point `p` is within `r` of a stroke's ink */
function nearStroke(s: Stroke, p: Pt, r: number) {
  const g = strokeGeom(s)   // a shape's outline, a line's own points
  if (insideShape(s, p.x, p.y)) return true
  for (let i = 0; i + 3 < g.length; i += 2) if (segDist(p, { x: g[i], y: g[i + 1] }, { x: g[i + 2], y: g[i + 3] }) < r + s.size) return true
  return g.length === 2 && Math.hypot(p.x - g[0], p.y - g[1]) < r + s.size
}
type Box = { x: number; y: number; w: number; h: number }
/** the box round a stroke's ink */
function strokeBox(s: Stroke): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  const g = strokeGeom(s)
  for (let i = 0; i + 1 < g.length; i += 2) { x0 = Math.min(x0, g[i]); x1 = Math.max(x1, g[i]); y0 = Math.min(y0, g[i + 1]); y1 = Math.max(y1, g[i + 1]) }
  const r = s.size / 2 + 2
  return { x: x0 - r, y: y0 - r, w: x1 - x0 + 2 * r, h: y1 - y0 + 2 * r }
}
const union = (bs: Box[]): Box | null => {
  if (!bs.length) return null
  const x0 = Math.min(...bs.map((r) => r.x)), y0 = Math.min(...bs.map((r) => r.y))
  return { x: x0, y: y0, w: Math.max(...bs.map((r) => r.x + r.w)) - x0, h: Math.max(...bs.map((r) => r.y + r.h)) - y0 }
}
type Parts = { items: CanvasItem[]; strokes: Stroke[]; arrows: Arrow[] }
/** Copies of some parts of a board with new ids, moved by (dx, dy). An arrow comes along when both its ends do. */
function instantiate(src: Parts, dx: number, dy: number): Parts & { ids: string[] } {
  const map = new Map<string, string>()
  const items = src.items.map((i) => { const id = uid(); map.set(i.id, id); return { ...i, id, x: Math.round(i.x + dx), y: Math.round(i.y + dy) } as CanvasItem })
  const strokes = src.strokes.map((s) => { const id = uid(); map.set(s.id, id); return { ...s, id, pts: s.pts.map((v, k) => v + (k % 2 ? dy : dx)) } })
  const end = (e: End): End | null => ('item' in e ? (map.has(e.item) ? { item: map.get(e.item)! } : null) : { x: e.x + dx, y: e.y + dy })
  const arrows = src.arrows.flatMap((a) => {
    const from = end(a.from), to = end(a.to)
    if (!from || !to) return []
    const id = uid(); map.set(a.id, id)
    return [{ ...a, id, from, to }]
  })
  return { items, strokes, arrows, ids: [...map.values()] }
}
/** Moves some parts of a board by (dx, dy); arrows tied to cards follow them by themselves */
function shiftParts(src: Board, ids: Set<string>, dx: number, dy: number): Board {
  if (!dx && !dy) return src
  const end = (e: End): End => ('item' in e ? e : { x: e.x + dx, y: e.y + dy })
  return {
    ...src,
    items: src.items.map((i) => (ids.has(i.id) ? { ...i, x: Math.round(i.x + dx), y: Math.round(i.y + dy) } : i)),
    strokes: src.strokes.map((s) => (ids.has(s.id) ? { ...s, pts: s.pts.map((v, k) => Math.round((v + (k % 2 ? dy : dx)) * 2) / 2) } : s)),
    arrows: src.arrows.map((a) => (ids.has(a.id) ? { ...a, from: end(a.from), to: end(a.to) } : a)),
  }
}
/** The board clipboard: what was copied last, from any board on any page. The system clipboard gets the copied text
 *  (so it pastes into other programs); a paste whose text is that text pastes these parts instead. */
let boardClip: (Parts & { text: string; n: number }) | null = null

/** Where a line from `from` towards the centre of rect `r` crosses the rect's edge (plus a small gap). */
function clip(r: { x: number; y: number; w: number; h: number }, from: Pt, gap = 8): Pt {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2
  const dx = from.x - cx, dy = from.y - cy
  if (!dx && !dy) return { x: cx, y: cy }
  const tx = dx ? (r.w / 2 + gap) / Math.abs(dx) : Infinity, ty = dy ? (r.h / 2 + gap) / Math.abs(dy) : Infinity
  const t = Math.min(tx, ty, 1)
  return { x: cx + dx * t, y: cy + dy * t }
}

export type Geo = { a: Pt; b: Pt; c: Pt; mid: Pt; d: string }

/** The curve of an arrow: quadratic, bent sideways by `bend` × its length; ends clipped at the cards they join. */
export function arrowGeo(ar: Arrow, rect: (id: string) => { x: number; y: number; w: number; h: number } | null): Geo | null {
  const centre = (e: End): Pt | null => {
    if ('item' in e) { const r = rect(e.item); return r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : null }
    return { x: e.x, y: e.y }
  }
  const ca = centre(ar.from), cb = centre(ar.to)
  if (!ca || !cb) return null
  const bend = ar.bend ?? 0.12
  const len = Math.hypot(cb.x - ca.x, cb.y - ca.y) || 1
  const nx = -(cb.y - ca.y) / len, ny = (cb.x - ca.x) / len
  const ctl = { x: (ca.x + cb.x) / 2 + nx * bend * len, y: (ca.y + cb.y) / 2 + ny * bend * len }
  const a = 'item' in ar.from ? clip(rect(ar.from.item)!, ctl) : ca
  const b = 'item' in ar.to ? clip(rect(ar.to.item)!, ctl, 10) : cb
  // the control point moves with the clipped ends so the bend stays the same shape
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1
  const c = { x: (a.x + b.x) / 2 - ((b.y - a.y) / L) * bend * L, y: (a.y + b.y) / 2 + ((b.x - a.x) / L) * bend * L }
  const mid = { x: 0.25 * a.x + 0.5 * c.x + 0.25 * b.x, y: 0.25 * a.y + 0.5 * c.y + 0.25 * b.y }
  return { a, b, c, mid, d: `M${a.x.toFixed(1)} ${a.y.toFixed(1)}Q${c.x.toFixed(1)} ${c.y.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}` }
}

/** where the board's toolbar sits (a choice kept on this device): an edge's middle, a corner, or down a side */
type Dock = 'bottom' | 'top' | 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
const DOCKS: Dock[] = ['top-left', 'top', 'top-right', 'left', 'right', 'bottom-left', 'bottom', 'bottom-right']
const DOCK_KEY = 'ctu.board.dock'
const DOCK_LABEL: Record<Dock, 'Top left' | 'Top centre' | 'Top right' | 'Left side' | 'Right side' | 'Bottom left' | 'Bottom centre' | 'Bottom right'> = {
  'top-left': 'Top left', top: 'Top centre', 'top-right': 'Top right', left: 'Left side', right: 'Right side',
  'bottom-left': 'Bottom left', bottom: 'Bottom centre', 'bottom-right': 'Bottom right',
}
/** the place nearest a point of the board (fractions of its width and height) */
const dockAt = (fx: number, fy: number): Dock => {
  const v = fy < 0.3 ? 'top' : fy > 0.7 ? 'bottom' : null, h = fx < 0.22 ? 'left' : fx > 0.78 ? 'right' : null
  if (!v) return h ?? (fy < 0.5 ? 'top' : 'bottom')
  return h ? `${v}-${h}` as Dock : v
}

/** where a line's end sits on a graph: the point on the board, its x / y on the graph, and whether it snapped to the grid */
type GridAt = { p: Pt; gx?: number; gy?: number; hit?: boolean }

type Drag =
  | { k: 'pan'; sx: number; sy: number; cam: Cam }
  | { k: 'move'; sx: number; sy: number; start: Board; ids: string[]; moved: boolean }
  | { k: 'resize'; sx: number; sy: number; start: Board; id: string; w: number; h: number; dir: 'e' | 's' | 'se' }
  | { k: 'pen' }   // its points live in penPts, drawn by LivePen: the board doesn't re-render while ink flows
  | { k: 'shape'; kind: ShapeKind; a: Pt; b: Pt; at?: GridAt }
  | { k: 'erase'; start: Board; hit: boolean }
  | { k: 'arrow'; from: End; to: Pt }
  | { k: 'bend'; start: Board; id: string }
  /** an arrow's end dragged to a new place: onto a card it ties to the card, on empty board it is a free point */
  | { k: 'end'; start: Board; id: string; which: 'from' | 'to' }
  | { k: 'rotate'; start: Board; id: string; cx: number; cy: number }
  | { k: 'crop'; start: Board; id: string; dir: string; full: Rect; r0: Rect; sx: number; sy: number }
  | { k: 'cropPan'; start: Board; id: string; full: Rect; r0: Rect; sx: number; sy: number }
  | { k: 'marquee'; a: Pt; b: Pt }
  /** two fingers: the board zooms about their middle and follows it, and turns with them once they turn enough.
   *  w: the board point under their middle when they landed; ang: the angle between them then; turn: the view's turn */
  | { k: 'pinch'; cam: Cam; w: Pt; dist: number; ang: number; turn: number }

/** An editable board: cards of text (Markdown + LaTeX), graphs and images, freehand ink, and arrows that stay
 *  attached to the cards they join. `page` fills its parent, `block` sits inside a document at a fixed height,
 *  `scratch` is ink only (practice scratch paper). */
/** One undo history for several views of the same board (a split page): an undo in one view never brings back a state
 *  from before what was written in another. */
export type BoardHistory = { past: Board[]; future: Board[] }

export default function BoardView({ board, onChange, mode, height, onHeight, toolbar = true, name, hist, viewKey, fullHost, split }: {
  board: Board; onChange: (b: Board) => void; mode: 'page' | 'block' | 'scratch'; height?: number; onHeight?: (h: number) => void; toolbar?: boolean
  /** what the board is called (its page's title): exported pictures are named after it */
  name?: string
  /** the undo history shared with the other views of this board; each view keeps its own when left out */
  hist?: BoardHistory
  /** this view's name on this device: where it was looking (place, zoom, turn) is kept under it and comes back */
  viewKey?: string
  /** what full screen shows: the split page holding this view and the others, instead of this view alone */
  fullHost?: RefObject<HTMLElement | null>
  /** how many views the page is split into, and the way to change it (a button in the toolbar) */
  split?: { n: number; set: (n: number) => void }
}) {
  const box = useRef<HTMLDivElement>(null)
  // a board the coach wrote comes as a plan: laid out here, on guessed heights first (see the settling below)
  /** the width a lecture is laid out for: the screen's, not the pane it first opens in. Laid out once and kept, it
   *  would stay a single column of cards if it were first opened in the narrow preview beside the chat; a wide board
   *  opened there shows its top left corner at a readable size instead (fitTop), and fills the screen when enlarged */
  const roomFor = (el: HTMLElement) => Math.max(el.clientWidth, window.innerWidth - 120)
  const layOut = (x: Board, cols: number): Laid => {
    const { plan, ...rest } = x
    const laid = planBoard(plan!, plan!.append ? rest : undefined, cols)
    if (!plan!.append) laid.board = { ...rest, ...laid.board, items: laid.board.items, arrows: laid.board.arrows, strokes: laid.board.strokes }
    return laid
  }
  // one state for the board and its plan's layout, so the two always agree (StrictMode makes the first one twice)
  const [first] = useState(() => (board?.plan ? layOut(board, 3) : null))
  const settling = useRef<(Laid & { colsSet?: boolean }) | null>(first)
  const expand = (x: Board | undefined): Board => {
    if (!x?.plan) return x ?? EMPTY
    const laid = layOut(x, box.current ? colsFor(roomFor(box.current)) : 3)
    settling.current = { ...laid, colsSet: !!box.current }
    return laid.board
  }
  const [b, setB] = useState<Board>(() => first?.board ?? board ?? EMPTY)
  const latest = useRef(b)   // the board as it is now, for work that finishes later (tidying)
  latest.current = b
  /** a new text card: a sheet on paper, bare chalk on a blackboard */
  const cardTone = boardTone(b) === 'dark' ? 'clear' : 'sheet'
  const [cam, setCam] = useState<Cam>({ x: 0, y: 0, z: 1 })
  const [tool, setTool] = useState<Tool>(mode === 'scratch' ? 'pen' : 'select')
  const [sel, setSel] = useState<string[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [labelEdit, setLabelEdit] = useState<string | null>(null)
  const [graphEdit, setGraphEdit] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  // the stroke being drawn: points in a ref, shown by LivePen, so a pen move redraws one path instead of the board
  const penPts = useRef<number[]>([])
  const penListeners = useRef(new Set<() => void>())
  const penTick = () => penListeners.current.forEach((f) => f())
  // panning and pinching move the view at most once a frame, however often the pointer reports
  const viewFrame = useRef<{ id: number; cam?: Cam; turn?: number } | null>(null)
  // while the view moves, glows and chalk grain are left off (a CSS class, no re-render): a filter is worked out
  // again on every frame, which a tablet's GPU can't keep up with; they come back a moment after it stops
  const movingTimer = useRef<number | undefined>(undefined)
  const viewMoving = () => {
    const el = box.current
    if (!el) return
    el.classList.add('view-moving')
    window.clearTimeout(movingTimer.current)
    movingTimer.current = window.setTimeout(() => box.current?.classList.remove('view-moving'), 220)
  }
  useEffect(() => () => window.clearTimeout(movingTimer.current), [])
  const viewMovingRef = useRef(viewMoving)
  viewMovingRef.current = viewMoving
  const viewSoon = (c: Cam, t?: number) => {
    viewMoving()
    const f = viewFrame.current ?? (viewFrame.current = { id: 0 })
    f.cam = c
    if (t !== undefined) f.turn = t
    if (f.id) return
    f.id = requestAnimationFrame(() => {
      const v = viewFrame.current
      viewFrame.current = null
      if (!v) return
      if (v.turn !== undefined) setTurn(v.turn)
      if (v.cam) setCam(v.cam)
    })
  }
  useEffect(() => () => { if (viewFrame.current?.id) cancelAnimationFrame(viewFrame.current.id) }, [])
  const [penColor, setPenColor] = useState<string>('ink')
  const [penSize, setPenSize] = useState(4)
  /** how the pen and the shapes draw (dashes, glow, chalk, see-through, filled), kept between visits */
  const [penLook, setPenLookState] = useState<InkLook>(() => { try { return JSON.parse(localStorage.getItem('ctu.pen.look') ?? '{}') as InkLook } catch { return {} } })
  const setPenLook = (p: InkLook) => setPenLookState((cur) => {
    const next = { ...cur, ...p }
    for (const k of INK_LOOK_KEYS) if (next[k] === undefined) delete next[k]
    try { localStorage.setItem('ctu.pen.look', JSON.stringify(next)) } catch { /* only a preference */ }
    return next
  })
  const [shapeKind, setShapeKind] = useState<ShapeKind>('rect')
  /** how new arrows are drawn (colour, width, heads, line, label), kept between visits */
  const [arrowLook, setArrowLookState] = useState<ArrowLook>(() => { try { return JSON.parse(localStorage.getItem('ctu.arrow.look') ?? '{}') as ArrowLook } catch { return {} } })
  const setArrowLook = (p: ArrowLook) => setArrowLookState((cur) => {
    const next = { ...cur, ...p }
    for (const k of ARROW_LOOK_KEYS) if (next[k] === undefined) delete next[k]
    try { localStorage.setItem('ctu.arrow.look', JSON.stringify(next)) } catch { /* only a preference */ }
    return next
  })
  /** the export window: which part, which format, how large, with or without the board under it */
  const [exportOpen, setExportOpen] = useState(false)
  const [exp, setExp] = useState<{ area: 'all' | 'view' | 'selection'; format: 'png' | 'svg'; scale: number; transparent: boolean }>({ area: 'all', format: 'png', scale: 2, transparent: false })
  const [exporting, setExporting] = useState(false)
  /** the pen's style window above the board's tools */
  const [inkOpen, setInkOpen] = useState(false)
  // tidy handwriting (tidy.ts): each digit or sign is redrawn neatly the moment the pen lifts; one undo brings the ink back
  const [tidy, setTidy] = useState(() => { try { return localStorage.getItem('ctu.ink.tidy') !== 'off' } catch { return true } })
  const toggleTidy = () => setTidy((on) => { try { localStorage.setItem('ctu.ink.tidy', on ? 'off' : 'on') } catch { /* only a preference */ } return !on })
  /** the character written last: its raw strokes, the strokes standing for it now, and when (a 7 may still get its bar) */
  const lastChar = useRef<{ raw: Stroke[]; out: string[]; at: number } | null>(null)
  useEffect(() => { if (tidy && tool === 'pen') warm() }, [tidy, tool])   // the reading models load in the background
  /** the ink flowing from what was written into its neat form (a fifth of a second); the neat strokes wait hidden */
  const [flow, setFlow] = useState<{ m: Morph; hide: Set<string>; t: number } | null>(null)
  const play = (m: Morph, hide: string[]) => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const t0 = performance.now(), ids = new Set(hide)
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 200)
      if (k >= 1) { setFlow(null); return }
      setFlow({ m, hide: ids, t: 1 - (1 - k) ** 3 })
      requestAnimationFrame(step)
    }
    setFlow({ m, hide: ids, t: 0 })
    requestAnimationFrame(step)
  }
  const [space, setSpace] = useState(false)
  const [lookOpen, setLookOpen] = useState(false)
  const [dock, setDockRaw] = useState<Dock>(() => { try { const v = localStorage.getItem(DOCK_KEY) as Dock; return DOCKS.includes(v) ? v : 'bottom' } catch { return 'bottom' } })
  const setDock = (d: Dock) => { setDockRaw(d); try { localStorage.setItem(DOCK_KEY, d) } catch { /* only a preference */ } }
  const [dockOpen, setDockOpen] = useState(false)
  const [splitOpen, setSplitOpen] = useState(false)
  /** the toolbar being dragged by its grip: the place it would land on */
  const [dockTo, setDockTo] = useState<Dock | null>(null)
  /** the board's own right-click menu: where it opened (screen) and the board point under it */
  const [menu, setMenu] = useState<{ x: number; y: number; at: Pt } | null>(null)
  const [capEdit, setCapEdit] = useState<string | null>(null)
  /** the picture being cropped: its card's edges are the crop, the rest of it shows faintly around */
  const [cropId, setCropId] = useState<string | null>(null)
  /** which small window under the selection toolbar is open */
  const [pop, setPop] = useState<null | 'font' | 'ink' | 'card' | 'pos' | 'rot' | 'img' | 'stroke' | 'arrow'>(null)
  /** what the font window sets: the text, the formulas or the code */
  const [fontFor, setFontFor] = useState<'text' | 'math' | 'code'>('text')
  /** full screen: 'api' when the browser shows the board alone, 'css' when it covers the window instead (the browser
   *  said no); `fullZoom` undoes the zoom of the page the board sits in, so it is drawn at 100 % */
  const [full, setFull] = useState<null | 'api' | 'css'>(null)
  const [fullZoom, setFullZoom] = useState(1)
  const [note, setNote] = useState<string | null>(null)   // a line over the board: how to leave, or a message the app sent
  const [noteAct, setNoteAct] = useState<{ label: string; run: () => void } | null>(null)   // a button in that line (Undo)
  /** the board's size as last seen, and until when a change of size should keep the middle in the middle */
  const lastSize = useRef<{ w: number; h: number } | null>(null)
  /** the board's size on screen: the background layers cover exactly this */
  const [view, setView] = useState({ w: 0, h: 0 })
  /** the view turned about its middle, in degrees (like turning a sheet of paper on the desk): only how the board is
   *  shown, nothing on it changes. Points from the screen are turned back before the usual camera maths. */
  // a page board remembers its turn on this device (a tablet turned for writing stays turned when the page reopens)
  const turnKey = viewKey ? 'ctu.board.turn:' + viewKey : mode === 'page' ? 'ctu.board.turn:' + location.hash : null
  const [turn, setTurnRaw] = useState(() => { try { return turnKey ? Number(localStorage.getItem(turnKey)) || 0 : 0 } catch { return 0 } })
  const turnRef = useRef(0); turnRef.current = turn
  const viewRef = useRef(view); viewRef.current = view
  const setTurn = (d: number) => {
    let t = ((Math.round(d) % 360) + 540) % 360 - 180
    if (t === -180) t = 180
    setTurnRaw(t)
    // kept once the turning settles, not on every frame of a pinch
    window.clearTimeout(turnSave.current)
    turnSave.current = window.setTimeout(() => {
      try { if (turnKey) { if (t) localStorage.setItem(turnKey, String(t)); else localStorage.removeItem(turnKey) } } catch { /* only a preference */ }
    }, 400)
  }
  const turnSave = useRef<number | undefined>(undefined)
  /** a point in the board's own px (screen px over the sheet's zoom), turned back about the middle of the view */
  const unturn = (x: number, y: number, deg = turnRef.current) => {
    if (!deg) return { x, y }
    const a = (-deg * Math.PI) / 180, cx = viewRef.current.w / 2, cy = viewRef.current.h / 2, dx = x - cx, dy = y - cy
    return { x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a) }
  }
  /** a screen point as the unturned board sees it, still in screen px: drags measure their moves with it */
  const flat = (cx: number, cy: number): Pt => {
    if (!turnRef.current || !box.current) return { x: cx, y: cy }
    const r = box.current.getBoundingClientRect(), k = zoomOf(box.current), q = unturn((cx - r.left) / k, (cy - r.top) / k)
    return { x: r.left + q.x * k, y: r.top + q.y * k }
  }
  const keepMiddle = useRef(0)
  /** how the board behaves: a block shown full screen pans and selects like a page */
  const live = full ? 'page' : mode
  useEffect(() => setPop(null), [sel])
  // cropping ends when the picture is no longer the one thing selected
  useEffect(() => { if (cropId && !(sel.length === 1 && sel[0] === cropId)) setCropId(null) }, [sel, cropId])
  // the handwriting fonts load when first used: fetch them as the font list opens, so its samples show the real letters
  useEffect(() => {
    if (pop !== 'font' && !lookOpen) return
    for (const k of FONT_KEYS) {
      const name = FONT_STACK[k].split(',')[0].trim()
      if (name.startsWith("'")) document.fonts?.load(`20px ${name}`, 'AaĞğŞşİı').catch(() => { /* the fallback shows meanwhile */ })
    }
  }, [pop, lookOpen])
  const uidRef = useRef(uid())
  const [, bump] = useState(0)
  const ownHist = useRef<BoardHistory>({ past: [], future: [] })
  const hx = hist ?? ownHist.current
  const sizes = useRef(new Map<string, { w: number; h: number }>())
  const fitted = useRef(false)
  const editStart = useRef<{ before: Board; fresh: boolean } | null>(null)
  const erased = useRef(false)

  // outside changes (another block saved, page reloaded) replace the working copy when nothing is in hand
  useEffect(() => {
    if (board?.plan) {
      // the first view to open it lays it out and saves it so (the others then get the board, not the plan)
      if (settling.current && latest.current !== board) { onChange(latest.current); return }
      const nb = expand(board); setB(nb); onChange(nb); return
    }
    if (!drag && !editing) setB(board ?? EMPTY)
  }, [board]) // eslint-disable-line react-hooks/exhaustive-deps

  // the plan's columns, from the width of the window it is first opened in (before anything is painted)
  useLayoutEffect(() => {
    const l = settling.current
    if (!l || l.colsSet || !box.current || !board?.plan) return
    const cols = colsFor(roomFor(box.current))
    if (cols === l.cols) { settling.current = { ...l, colsSet: true }; return }
    const laid = layOut(board, cols)
    settling.current = { ...laid, colsSet: true }
    latest.current = laid.board
    setB(laid.board)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // settling: once every card of the plan has been drawn (its formulas set, its fonts in), the plan is laid out
  // again on the real heights, and the view shows its top at a size that reads
  const settleTries = useRef(0)
  useEffect(() => {
    const l = settling.current
    if (!l || !l.colsSet) return
    const ids = l.slots.map((s) => s.id)
    if (!ids.every((id) => sizes.current.has(id))) return
    const id = window.setTimeout(() => {
      document.fonts?.ready.then(() => {
        const cur = settling.current
        if (!cur) return
        const next = placePlan({ ...cur, board: latest.current }, (i) => sizes.current.get(i)?.h ?? latest.current.items.find((x) => x.id === i)?.h ?? 100)
        const moved = next.board.items.some((it, k) => it.y !== latest.current.items[k]?.y || it.x !== latest.current.items[k]?.x)
        settleTries.current++
        latest.current = next.board
        setB(next.board); onChange(next.board)
        // the formulas' names are placed after the formula is: once more, when they have moved the heights
        if (!moved || settleTries.current >= 3) { settling.current = null; requestAnimationFrame(() => fitTop()) }
        else settling.current = { ...cur, board: next.board }
      })
    }, 260)
    return () => window.clearTimeout(id)
  })

  // first view: the content fitted in, never zoomed past 100 % (runs once: `fitted` guards it)
  useLayoutEffect(() => {
    if (fitted.current || !box.current) return
    fitted.current = true
    // a view of a split page opens where it was left
    if (viewKey) {
      try {
        const c = JSON.parse(localStorage.getItem('ctu.board.cam:' + viewKey) ?? 'null') as Cam | null
        if (c && [c.x, c.y, c.z].every(Number.isFinite) && c.z > 0) { setCam(c); return }
      } catch { /* fitted below */ }
    }
    const el = box.current, W = el.clientWidth, H = el.clientHeight
    const items = b.items
    const xs = [...items.flatMap((i) => [i.x, i.x + i.w]), ...b.strokes.flatMap((s) => s.pts.filter((_, k) => k % 2 === 0))]
    const ys = [...items.flatMap((i) => [i.y, i.y + i.h]), ...b.strokes.flatMap((s) => s.pts.filter((_, k) => k % 2 === 1))]
    if (!xs.length) { setCam({ x: W / 2 - 160, y: Math.min(120, H / 3), z: 1 }); return }
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
    const whole = Math.min(1, (W - 80) / Math.max(1, x1 - x0), (H - 80) / Math.max(1, y1 - y0))
    // a tall board (a lecture written down the board) opens at its top as wide as reads, not shrunk to fit whole
    const across = Math.min(1, (W - 80) / Math.max(1, x1 - x0))
    if (whole < 0.6 && across > whole * 1.15 && across >= 0.45) {
      // as large as its width allows (up to life size): a lecture is read down the board, its width is what has to fit
      const z = Math.min(1, across)
      setCam({ z, x: W / 2 - ((x0 + x1) / 2) * z, y: 48 - y0 * z }); return
    }
    // a board far wider than where it is shown (a lecture laid out for a wide screen, opened in the narrow pane beside
    // the chat): it opens readable at its top left corner, to be moved across, rather than as a strip too small to read
    if (across < 0.45) {
      const z = 0.55
      setCam({ z, x: 24 - x0 * z, y: 40 - y0 * z }); return
    }
    setCam({ z: whole, x: W / 2 - ((x0 + x1) / 2) * whole, y: H / 2 - ((y0 + y1) / 2) * whole })
  })

  // where a view of a split page looks is kept a moment after it stops moving
  useEffect(() => {
    if (!viewKey || !fitted.current) return
    const id = window.setTimeout(() => { try { localStorage.setItem('ctu.board.cam:' + viewKey, JSON.stringify(cam)) } catch { /* only a preference */ } }, 500)
    return () => window.clearTimeout(id)
  }, [cam, viewKey])

  const startEdit = (id: string, fresh = false, before: Board = b) => { editStart.current = { before, fresh }; setEditing(id) }
  const endEdit = () => {
    const id = editing
    const st = editStart.current
    setEditing(null); editStart.current = null
    if (!id) return
    const cur = b.items.find((i) => i.id === id)
    if (cur?.type === 'text' && !cur.md.trim()) {
      // an empty card leaves no trace: a new one is undone, an emptied one is removed
      if (st?.fresh) { const prev = hx.past.pop() ?? { ...b, items: b.items.filter((i) => i.id !== id) }; setB(prev); onChange(prev) }
      else commit({ ...b, items: b.items.filter((i) => i.id !== id), arrows: b.arrows.filter((a) => !('item' in a.from && a.from.item === id) && !('item' in a.to && a.to.item === id)) }, st?.before)
      setSel([])
      return
    }
    if (st && JSON.stringify(st.before.items.find((i) => i.id === id)) !== JSON.stringify(cur)) {
      if (st.fresh) onChange(b)   // the creation is already in the history; the text rides along with it
      else commit(b, st.before)
    }
  }
  /** a control that sends many values (a slider, a colour being picked) makes one undo step: changes with the same
   *  key within a second of each other replace the last one */
  const merging = useRef<{ key: string; at: number } | null>(null)
  const commit = useCallback((next: Board, before: Board = b) => {
    merging.current = null
    hx.past.push(before)
    if (hx.past.length > 120) hx.past.shift()
    hx.future = []
    latest.current = next
    setB(next)
    onChange(next)
  }, [b, onChange])
  const commitMerged = (next: Board, key: string) => {
    const m = merging.current, now = performance.now()
    if (m && m.key === key && now - m.at < 1000) { m.at = now; latest.current = next; setB(next); onChange(next); return }
    commit(next)
    merging.current = { key, at: now }
  }
  const undo = () => { const p = hx.past.pop(); if (!p) return; hx.future.push(b); setB(p); onChange(p); setSel([]) }
  const redo = () => { const n = hx.future.pop(); if (!n) return; hx.past.push(b); setB(n); onChange(n) }
  const undoNow = useRef(undo)   // for a button that outlives this render (the note's Undo)
  undoNow.current = undo

  const toWorld = (cx: number, cy: number): Pt => {
    // a board inside a page is scaled with the sheet: screen pixels → the board's own pixels first
    const r = box.current!.getBoundingClientRect(), k = zoomOf(box.current), q = unturn((cx - r.left) / k, (cy - r.top) / k)
    return { x: (q.x - cam.x) / cam.z, y: (q.y - cam.y) / cam.z }
  }
  const rect = useCallback((id: string) => {
    const it = b.items.find((i) => i.id === id)
    if (!it) return null
    const s = sizes.current.get(id)
    return { x: it.x, y: it.y, w: s?.w ?? it.w, h: s?.h ?? it.h }
  }, [b.items])
  const itemAt = (cx: number, cy: number): string | null => {
    for (const el of document.elementsFromPoint(cx, cy)) {
      const id = (el as HTMLElement).closest?.('[data-item]')?.getAttribute('data-item')
      if (id && box.current?.contains(el)) return id
    }
    return null
  }

  const add = (it: CanvasItem) => { commit({ ...b, items: [...b.items, it] }); setSel([it.id]); setTool('select') }
  const viewCentre = (): Pt => { const el = box.current!; const r = el.getBoundingClientRect(); return toWorld(r.left + el.clientWidth / 2, r.top + el.clientHeight / 2) }
  const addImage = async (file: File, at?: Pt) => {
    const src = await api.notesUpload(file).catch((e) => { window.dispatchEvent(new CustomEvent('ctu:notify', { detail: { text: tr("The picture wasn't added: {e}", { e: e.message }), tone: 'err' } })); return null })
    if (!src) return
    const img = new Image()
    img.onload = () => {
      const w = Math.min(420, img.naturalWidth), h = Math.round((w * img.naturalHeight) / Math.max(1, img.naturalWidth))
      const p = at ?? viewCentre()
      add({ id: uid(), type: 'image', src, x: Math.round(p.x - w / 2), y: Math.round(p.y - h / 2), w, h })
    }
    img.src = src
  }
  const pickImage = (at?: Pt) => {
    const inp = document.createElement('input')
    inp.type = 'file'; inp.accept = 'image/png,image/jpeg,image/gif,image/webp'
    inp.onchange = () => { const f = inp.files?.[0]; if (f) addImage(f, at) }
    inp.click()
  }
  const remove = (ids: string[]) => {
    if (!ids.length) return
    const set = new Set(ids)
    commit({
      ...b,   // the board's look stays
      items: b.items.filter((i) => !set.has(i.id)),
      arrows: b.arrows.filter((a) => !set.has(a.id) && !('item' in a.from && set.has(a.from.item)) && !('item' in a.to && set.has(a.to.item))),
      strokes: b.strokes.filter((s) => !set.has(s.id)),
    })
    setSel([])
  }
  /** everything on the board goes (its look stays): one undo step, and the line that says so has an Undo button */
  const clearAll = () => {
    if (!b.items.length && !b.strokes.length && !b.arrows.length) return
    commit({ ...b, items: [], strokes: [], arrows: [] })
    setSel([]); setEditing(null); setCropId(null)
    say(tr('The page is cleared'), 6000, { label: tr('Undo'), run: () => { undoNow.current(); setNote(null); setNoteAct(null) } })
  }
  const selectAll = () => setSel([...b.items, ...b.strokes, ...b.arrows].map((x) => x.id))
  /** an arrow turned round: its head points the other way, its curve stays where it was */
  const reverseArrows = (ids: string[]) => {
    const set = new Set(ids)
    commit({ ...b, arrows: b.arrows.map((a) => (set.has(a.id) ? { ...a, from: a.to, to: a.from, bend: -(a.bend ?? 0.12) || 0 } : a)) })
  }
  /** the parts named by `ids`, with the arrows whose two ends are among them */
  const partsOf = (ids: string[]): Parts => {
    const set = new Set(ids)
    const items = b.items.filter((i) => set.has(i.id))
    const inside = (e: End) => 'item' in e && set.has(e.item)
    return { items, strokes: b.strokes.filter((s) => set.has(s.id)), arrows: b.arrows.filter((a) => set.has(a.id) || (inside(a.from) && inside(a.to))) }
  }
  const place = (src: Parts, dx: number, dy: number) => {
    const c = instantiate(src, dx, dy)
    if (!c.ids.length) return
    commit({ ...b, items: [...b.items, ...c.items], strokes: [...b.strokes, ...c.strokes], arrows: [...b.arrows, ...c.arrows] })
    setSel(c.ids)
  }
  const duplicate = (ids: string[]) => place(partsOf(ids), 24, 24)
  const textOf = (ids: string[]) => b.items.filter((i) => ids.includes(i.id) && i.type === 'text').map((i) => (i.type === 'text' ? i.md : '')).join('\n\n')
  const copy = (ids: string[], cut = false) => {
    if (!ids.length) return
    const parts = partsOf(ids), text = textOf(ids)
    boardClip = { ...structuredClone(parts), text, n: 0 }
    navigator.clipboard?.writeText(text).catch(() => { /* the board clipboard still has it */ })
    if (cut) remove(ids)
  }
  /** pastes the board clipboard: next to where it came from, or with its top-left corner at `at` */
  const paste = (at?: Pt) => {
    const clip = boardClip
    if (!clip) return false
    clip.n += 1
    const box = union([...clip.items.map((i) => ({ x: i.x, y: i.y, w: i.w, h: i.h })), ...clip.strokes.map(strokeBox)])
    if (at && box) place(clip, at.x - box.x, at.y - box.y)
    else place(clip, 24 * clip.n, 24 * clip.n)
    return true
  }
  const copyText = (ids: string[]) => { const t = textOf(ids); if (t) navigator.clipboard?.writeText(t).catch(() => {}) }
  /** to the front (drawn last) or the back; ink stays under the cards, so strokes move among strokes */
  const restack = (ids: string[], front: boolean) => {
    const set = new Set(ids)
    const order = <T extends { id: string }>(xs: T[]) => { const a = xs.filter((x) => set.has(x.id)), r = xs.filter((x) => !set.has(x.id)); return front ? [...r, ...a] : [...a, ...r] }
    commit({ ...b, items: order(b.items), strokes: order(b.strokes) })
  }
  const boundsOf = (id: string): Box | null => {
    const r = rect(id)
    if (r) return r
    const s = b.strokes.find((x) => x.id === id)
    if (s) return strokeBox(s)
    const a = b.arrows.find((x) => x.id === id), g = a && arrowGeo(a, rect)
    return g ? union([{ x: g.a.x, y: g.a.y, w: 0, h: 0 }, { x: g.b.x, y: g.b.y, w: 0, h: 0 }, { x: g.mid.x, y: g.mid.y, w: 0, h: 0 }]) : null
  }
  type AlignHow = 'left' | 'hcenter' | 'right' | 'top' | 'vmiddle' | 'bottom'
  const align = (ids: string[], how: AlignHow) => {
    const boxes = ids.flatMap((id) => { const r = boundsOf(id); return r ? [[id, r] as const] : [] })
    const all = union(boxes.map(([, r]) => r))
    if (!all || boxes.length < 2) return
    let next = b
    for (const [id, r] of boxes) {
      const dx = how === 'left' ? all.x - r.x : how === 'right' ? all.x + all.w - (r.x + r.w) : how === 'hcenter' ? all.x + all.w / 2 - (r.x + r.w / 2) : 0
      const dy = how === 'top' ? all.y - r.y : how === 'bottom' ? all.y + all.h - (r.y + r.h) : how === 'vmiddle' ? all.y + all.h / 2 - (r.y + r.h / 2) : 0
      next = shiftParts(next, new Set([id]), dx, dy)
    }
    commit(next)
  }
  /** colour or width of the selected ink (strokes and arrows) */
  const restyleInk = (p: { color?: string; size?: number }, merge?: string) => {
    const set = new Set(sel)
    const next = {
      ...b,
      strokes: b.strokes.map((s) => (set.has(s.id) ? { ...s, ...(p.color ? { color: p.color } : {}), ...(p.size ? { size: p.size } : {}) } : s)),
      arrows: b.arrows.map((a) => (set.has(a.id) && p.color ? { ...a, color: p.color } : a)),
    }
    if (merge) commitMerged(next, merge); else commit(next)
  }
  type TextItem = Extract<CanvasItem, { type: 'text' }>
  const selTexts = b.items.filter((i): i is TextItem => i.type === 'text' && sel.includes(i.id))
  /** only text cards are selected: the toolbar offers their type (font, size, ink, card, place, turn) */
  const textsOnly = selTexts.length > 0 && selTexts.length === sel.length
  const fontOf = (t: TextItem): FontKey => t.font ?? b.textFont ?? DEFAULT_FONT
  const sizeOf = (t: TextItem) => t.size ?? b.textSize ?? DEFAULT_SIZE
  /** changes every selected text card; `merge` makes a control that sends many values one undo step */
  const patchTexts = (p: Partial<TextItem>, merge?: string) => {
    const ids = new Set(selTexts.map((t) => t.id))
    const next = { ...b, items: b.items.map((i) => (ids.has(i.id) && i.type === 'text' ? ({ ...i, ...p } as CanvasItem) : i)) }
    for (const i of next.items) for (const k of Object.keys(p) as (keyof TextItem)[]) if (ids.has(i.id) && (i as TextItem)[k] === undefined) delete (i as Partial<TextItem>)[k]
    if (merge) commitMerged(next, merge); else commit(next)
  }
  const resizeText = (up: boolean) => {
    const ids = new Set(selTexts.map((t) => t.id))
    if (!ids.size) return
    commit({ ...b, items: b.items.map((i) => (ids.has(i.id) && i.type === 'text' ? { ...i, size: stepSize(sizeOf(i), up) } : i)) })
  }
  /** the picture's own proportions, from the <img> on the board */
  const naturalOf = (id: string) => {
    const img = box.current?.querySelector<HTMLImageElement>(`[data-item="${id}"] .img-frame img`)
    return img && img.naturalWidth ? { w: img.naturalWidth, h: img.naturalHeight } : null
  }
  const startCrop = (id: string) => {
    const it = b.items.find((i) => i.id === id)
    if (!it || it.type !== 'image') return
    // a picture stretched out of its proportions (Shift) gets them back first, so the crop shows it as it is
    const n = naturalOf(id)
    if (!it.crop && n && Math.abs(it.w / it.h - n.w / n.h) > 0.01) patchItem(id, { h: Math.round((it.w * n.h) / n.w) } as Partial<CanvasItem>)
    setSel([id]); setPop(null); setCropId(id)
  }
  const resetCrop = (id: string) => {
    const it = b.items.find((i) => i.id === id)
    if (!it || it.type !== 'image' || !it.crop) return
    const f = fullRect(it)
    const { crop: _, ...rest } = it
    commit({ ...b, items: b.items.map((i) => (i.id === id ? ({ ...rest, x: Math.round(f.x), y: Math.round(f.y), w: Math.round(f.w), h: Math.round(f.h) } as CanvasItem) : i)) })
  }
  /** a new file for a picture: its place, width and look stay; the crop goes, the height follows the new proportions */
  const replaceImage = (id: string) => {
    const inp = document.createElement('input')
    inp.type = 'file'; inp.accept = 'image/png,image/jpeg,image/gif,image/webp'
    inp.onchange = async () => {
      const f = inp.files?.[0]
      if (!f) return
      const src = await api.notesUpload(f).catch((e) => { window.dispatchEvent(new CustomEvent('ctu:notify', { detail: { text: tr("The picture wasn't added: {e}", { e: e.message }), tone: 'err' } })); return null })
      if (!src) return
      const img = new Image()
      img.onload = () => {
        const cur = latest.current, it = cur.items.find((i) => i.id === id)
        if (!it || it.type !== 'image') return
        const { crop: _, ...rest } = it
        commit({ ...cur, items: cur.items.map((i) => (i.id === id ? ({ ...rest, src, h: Math.round((it.w * img.naturalHeight) / Math.max(1, img.naturalWidth)) } as CanvasItem) : i)) }, cur)
      }
      img.src = src
    }
    inp.click()
  }
  const patchImage = (id: string, p: Partial<ImageItem>, merge?: string) => {
    const next = { ...b, items: b.items.map((i) => { if (i.id !== id || i.type !== 'image') return i; const n = { ...i, ...p }; for (const k of Object.keys(p) as (keyof ImageItem)[]) if (n[k] === undefined) delete n[k]; return n as CanvasItem }) }
    if (merge) commitMerged(next, merge + id); else commit(next)
  }
  /** turning applies to the selected text cards and pictures */
  const turnable = b.items.filter((i) => sel.includes(i.id) && (i.type === 'text' || i.type === 'image'))
  const setRot = (deg: number, merge?: string) => {
    const ids = new Set(turnable.map((t) => t.id))
    const r = ((Math.round(deg) % 360) + 540) % 360 - 180
    const next = { ...b, items: b.items.map((i) => { if (!ids.has(i.id)) return i; const { rot: _, ...rest } = i; return (r ? { ...rest, rot: r } : rest) as CanvasItem }) }
    if (merge) commitMerged(next, merge); else commit(next)
  }
  /** the style of the selected arrows */
  const patchArrows = (p: ArrowLook, merge?: string) => {
    const ids = new Set(sel)
    const next = { ...b, arrows: b.arrows.map((a) => {
      if (!ids.has(a.id)) return a
      const n: Arrow = { ...a, ...p }
      for (const k of ARROW_LOOK_KEYS) if (n[k] === undefined) delete n[k]
      return n
    }) }
    if (merge) commitMerged(next, merge); else commit(next)
  }
  /** the style of the selected strokes; a slider's drag is one undo step */
  const patchStrokes = (p: InkLook, merge?: string) => {
    const ids = new Set(sel)
    const next = { ...b, strokes: b.strokes.map((s) => {
      if (!ids.has(s.id)) return s
      const n: Stroke = { ...s, ...p }
      if (n.shape === 'line' || !n.shape) delete n.fill
      for (const k of INK_LOOK_KEYS) if (n[k] === undefined) delete n[k]
      return n
    }) }
    if (merge) commitMerged(next, merge); else commit(next)
  }
  const strokeAt = (p: Pt): string | null => {
    for (let k = b.strokes.length - 1; k >= 0; k--) if (nearStroke(b.strokes[k], p, 5 / cam.z)) return b.strokes[k].id
    return null
  }
  /** a point drawn on a graph moves onto its grid when it is near a grid line (each way on its own, so an upright line
   *  can still end anywhere along it): lines, boxes and ellipses then meet the graph's numbers exactly. `axes` says
   *  which ways may move (a line held level by Shift keeps its height). */
  const gridSnap = (p: Pt, axes: 'xy' | 'x' | 'y' = 'xy'): GridAt => {
    const root = box.current
    if (!root || mode === 'scratch') return { p }
    for (let k = b.items.length - 1; k >= 0; k--) {
      const it = b.items[k]
      if (it.type !== 'graph' || it.rot) continue
      const card = root.querySelector<HTMLElement>(`[data-item="${it.id}"]`), plot = card?.querySelector<HTMLElement>('.gplot')
      if (!card || !plot?.dataset.view || !plot.dataset.step) continue
      // the plot's place on the board, from its offsets inside the card (they ignore the board's zoom and turn)
      let ox = 0, oy = 0, el: HTMLElement | null = plot
      while (el && el !== card) { ox += el.offsetLeft; oy += el.offsetTop; el = el.offsetParent as HTMLElement | null }
      if (el !== card) continue
      // the drawing starts inside the frame's line; it is as wide as the inside and as tall as the plot (see GraphPlot)
      const rx = it.x + ox + plot.clientLeft, ry = it.y + oy + plot.clientTop, rw = plot.clientWidth, rh = plot.offsetHeight
      const pad = 12 / cam.z
      if (p.x < rx - pad || p.x > rx + rw + pad || p.y < ry - pad || p.y > ry + rh + pad || rw < 1 || rh < 1) continue
      const [x0, x1, y0, y1] = plot.dataset.view.split(' ').map(Number), [sx, sy] = plot.dataset.step.split(' ').map(Number)
      if (![x0, x1, y0, y1, sx, sy].every(Number.isFinite)) continue
      // a round unit under the grid's step: 1 for steps of 1, 2 or 5; 0.1 for 0.2 or 0.5 …
      const unit = (s: number) => 10 ** Math.floor(Math.log10(s) + 1e-9)
      const near = (isTouch() ? 16 : 9) / cam.z   // how close (on screen) a grid line pulls; a finger is less exact
      const out: GridAt = { p: { ...p } }
      {
        // x: always read off the graph; moved onto a grid line only when that way may move and one is near
        const g = x0 + ((p.x - rx) / rw) * (x1 - x0), u = unit(sx), gs = Math.round(g / u) * u, bx = rx + ((gs - x0) / (x1 - x0)) * rw
        if (axes !== 'y' && Math.abs(bx - p.x) < near) { out.p.x = bx; out.gx = gs; out.hit = true } else out.gx = Math.round(g * 100) / 100
      }
      {
        const g = y0 + ((ry + rh - p.y) / rh) * (y1 - y0), u = unit(sy), gs = Math.round(g / u) * u, by = ry + rh - ((gs - y0) / (y1 - y0)) * rh
        if (axes !== 'x' && Math.abs(by - p.y) < near) { out.p.y = by; out.gy = gs; out.hit = true } else out.gy = Math.round(g * 100) / 100
      }
      return out
    }
    return { p }
  }
  /** the card under the pointer, or the ink over it: ink lies above the cards, so what one drew on a graph or a
   *  picture (marks, guides, labels by hand) is what one means to pick, not the card behind it */
  const cardAt = (t: HTMLElement, p: Pt): string | null => {
    const id = t.closest('[data-item]')?.getAttribute('data-item') ?? null
    if (id && id !== editing && mode !== 'scratch') return strokeAt(p) ?? id
    return id
  }
  /** the coach's window lives outside the board: leave full screen first so it can be seen */
  const askCoach = async (context: string, x: number, y: number, pin?: (q: string, md: string) => void, where?: string) => {
    if (full) { await leaveFull(); x = window.innerWidth / 2 - 200; y = 120 }
    window.dispatchEvent(new CustomEvent('ctu:ask', { detail: { context, x, y, pin, where } }))
  }
  /** what is selected, written out for the coach: the board's title, then each card as words, formulas and sources */
  const contextOf = (ids: string[]) => {
    return b.items.filter((i) => ids.includes(i.id)).map((i) => itemText(i)).filter(Boolean).join('\n\n')
  }
  /** the board's title (its first large heading), told to the coach with a question asked on it */
  const boardTitle = () => {
    const title = b.items.find((i) => i.type === 'text' && /^#\s/.test(i.md))
    return title && title.type === 'text' ? title.md.replace(/^#+\s*/, '').split('\n')[0].trim().slice(0, 120) : name || ''
  }
  const askable = sel.some((id) => b.items.some((i) => i.id === id && itemText(i)))
  /** the coach's popup about the selection; an answer can be pinned beside it on the board, with an arrow to it */
  const pinNow = useRef<(ids: string[], q: string, md: string) => void>(() => {})
  pinNow.current = (ids, q, md) => {
    const cur = latest.current
    const box0 = union(ids.flatMap((id) => { const r = rect(id); return r ? [r] : [] }))
    if (!box0) return
    const w = 420, right = box0.x + box0.w + 64
    // beside the selection on the right where there is room, else under it
    const clash = (x: number, y: number) => cur.items.some((i) => { const r = rect(i.id); return r && x < r.x + r.w && x + w > r.x && y < r.y + r.h && y + 200 > r.y })
    const at = !clash(right, box0.y) ? { x: right, y: box0.y } : { x: box0.x, y: box0.y + box0.h + 56 }
    const id = uid()
    const card: CanvasItem = { id, type: 'text', x: Math.round(at.x), y: Math.round(at.y), w, h: 120, md: `**${q.replace(/\*/g, '')}**\n\n${md}`, tone: boardTone(cur) === 'dark' ? 'clear' : 'sheet', size: 15 }
    const arrow: Arrow = { id: uid(), from: { item: id }, to: { item: ids[0] }, bend: 0.2, rough: true, tip: 'open', width: 1.6, alpha: 0.7 }
    commit({ ...cur, items: [...cur.items, card], arrows: [...cur.arrows, arrow] }, cur)
    setSel([id])
  }
  const askAbout = (ids: string[], x: number, y: number) => {
    const context = contextOf(ids)
    if (!context.trim()) return
    const keep = [...ids]
    askCoach(context, x, y, (q, md) => pinNow.current(keep, q, md), boardTitle())
  }
  const patchItem = (id: string, p: Partial<CanvasItem>, record: boolean | string = true) => {
    const next = { ...b, items: b.items.map((i) => (i.id === id ? ({ ...i, ...p } as CanvasItem) : i)) }
    if (typeof record === 'string') commitMerged(next, record + id); else if (record) commit(next); else setB(next)
  }
  const patchArrow = (id: string, p: Partial<Arrow>, merge?: string) => {
    const next = { ...b, arrows: b.arrows.map((a) => (a.id === id ? { ...a, ...p } : a)) }
    if (merge) commitMerged(next, merge + id); else commit(next)
  }

  // keyboard: tools, delete, undo / redo, duplicate, nudge, space to pan
  const onKey = (e: React.KeyboardEvent) => {
    if (editing || labelEdit) return
    const t = e.target as HTMLElement
    // keys meant for a control (a slider, a box, a small window) are not board shortcuts: an arrow key there must not
    // also move the selection
    if (t.closest('input, textarea, select, .ctxmenu')) return
    // the keys a control uses itself (a slider's arrows, a button's Space and Enter) stay with it; letters and Esc still work
    if (t.closest('[role=slider], .st-pop, .glook-pop, .board-look') && !(e.ctrlKey || e.metaKey)
      && /^(Arrow|Home$|End$|Page| $|Enter$)/.test(e.key)) return
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicate(sel); return }
    if (mod && e.shiftKey && (e.key === '>' || e.key === '.' || e.code === 'Period')) { e.preventDefault(); resizeText(true); return }
    if (mod && e.shiftKey && (e.key === '<' || e.key === ',' || e.code === 'Comma')) { e.preventDefault(); resizeText(false); return }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'e' && mode !== 'scratch') { e.preventDefault(); setLookOpen(false); setInkOpen(false); setExp((x) => ({ ...x, area: sel.length ? 'selection' : 'all' })); setExportOpen(true); return }
    if (mod && e.key.toLowerCase() === 'c' && sel.length) { e.preventDefault(); copy(sel); return }
    if (mod && e.key.toLowerCase() === 'x' && sel.length) { e.preventDefault(); copy(sel, true); return }
    if (mod && e.key.toLowerCase() === 'a' && mode !== 'scratch') { e.preventDefault(); selectAll(); return }
    if (mod || e.altKey) return
    if (e.key === ' ') { e.preventDefault(); setSpace(true); return }
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) { e.preventDefault(); remove(sel); return }
    if (cropId && (e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); setCropId(null); return }
    if (e.key === 'Escape' && full === 'css' && !sel.length && !lookOpen) { e.preventDefault(); leaveFull(); return }
    if (e.key.toLowerCase() === 'f' && mode !== 'scratch') { e.preventDefault(); toggleFull(); return }
    if (e.key === '!' || (e.shiftKey && e.code === 'Digit1')) { e.preventDefault(); fitAll(); return }
    if (e.key === 'Escape') { setLookOpen(false); setMenu(null); setSel([]); setTool(mode === 'scratch' ? 'pen' : 'select'); return }
    if (e.key === 'Enter' && sel.length === 1 && b.items.find((i) => i.id === sel[0])?.type === 'text') { e.preventDefault(); startEdit(sel[0]); return }
    if (e.key.startsWith('Arrow') && sel.length) {
      e.preventDefault()
      const d = e.shiftKey ? 16 : 2, dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0, dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0
      commit(shiftParts(b, new Set(sel), dx, dy))
      return
    }
    // R turns the view a little to the right, Shift R to the left (only the view: nothing on the board moves)
    if (e.code === 'KeyR' && mode !== 'scratch') { e.preventDefault(); setTurn(turn + (e.shiftKey ? -15 : 15)); return }
    const keys: Record<string, Tool> = mode === 'scratch'
      ? { h: 'hand', p: 'pen', s: 'shape', e: 'eraser' }
      : { v: 'select', h: 'hand', t: 'text', g: 'graph', d: 'scene', i: 'image', a: 'arrow', p: 'pen', s: 'shape', e: 'eraser' }
    const k = keys[e.key.toLowerCase()]
    if (k) { e.preventDefault(); if (k === 'image') pickImage(); else setTool(k) }
  }

  const say = (text: string, ms = 2600, act?: { label: string; run: () => void }) => {
    setNote(text); setNoteAct(act ?? null)
    window.setTimeout(() => setNote((n) => { if (n !== text) return n; setNoteAct(null); return null }), ms)
  }
  /** what goes full screen: the split page when this is one of its views, else this board */
  const fullEl = () => fullHost?.current ?? box.current
  const enterFull = async () => {
    const el = fullEl()
    if (!el || full) return
    keepMiddle.current = performance.now() + 1500
    setFullZoom(1 / zoomOf(el))
    setMenu(null); setLookOpen(false)
    try {
      await el.requestFullscreen()
      // where the browser lets the page keep Esc (Chromium), Esc closes menus and dialogs and holding it leaves;
      // elsewhere (Firefox) Esc always leaves full screen
      const kb = (navigator as Navigator & { keyboard?: { lock?: (keys: string[]) => Promise<void> } }).keyboard
      const locked = await kb?.lock?.(['Escape']).then(() => true, () => false) ?? false
      say(locked ? tr('Full screen. F or holding Esc leaves it.') : tr('Full screen. Esc or F leaves it.'), 3200)
    } catch { setFull('css'); if (fullHost?.current) fullHost.current.classList.add('split-full-css'); say(tr('Full screen. Esc or F leaves it.'), 3200) }
  }
  const leaveFull = async () => {
    const el = fullEl()
    if (!el || !full) return
    keepMiddle.current = performance.now() + 1500
    if (document.fullscreenElement === el) await document.exitFullscreen().catch(() => {})
    else { fullHost?.current?.classList.remove('split-full-css'); setFull(null) }
  }
  const toggleFull = () => (full ? leaveFull() : enterFull())
  /** a picture of the board (see boardexport.ts): saved as a file, or put on the clipboard */
  const makePicture = async (to: 'file' | 'clipboard') => {
    const root = box.current
    if (!root || exporting) return
    if (editing) endEdit()
    const all = [...b.items.map((i) => i.id), ...b.strokes.map((x) => x.id), ...b.arrows.map((a) => a.id)]
    const ids = exp.area === 'selection' ? sel : all
    const area = exp.area === 'view'
      ? { x: -cam.x / cam.z + 32, y: -cam.y / cam.z + 32, w: Math.max(1, view.w / cam.z - 64), h: Math.max(1, view.h / cam.z - 64) }
      : union(ids.flatMap((id) => { const r = boundsOf(id); return r ? [r] : [] }))
    if (!area) { say(exp.area === 'selection' ? tr('Select something to export first') : tr('The board is empty')); return }
    setExporting(true)
    try {
      const format = to === 'clipboard' ? 'png' : exp.format
      const blob = await exportBoard({ root, board: b, grid, area, keep: exp.area === 'selection' ? new Set(sel) : null, transparent: exp.transparent, scale: exp.scale, format })
      if (to === 'clipboard') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
        say(tr('The picture is on the clipboard'))
      } else {
        const title = name ?? (document.querySelector<HTMLInputElement>('.note-title')?.value || '')
        saveFile(blob, fileName(title || tr('Board'), format))
        say(tr('Picture saved'))
      }
    } catch (e) {
      say(tr("The picture couldn't be made: {e}", { e: e instanceof Error ? e.message : String(e) }), 5000)
    } finally { setExporting(false) }
  }
  /** zooms so everything on the board is in view (at most 200 %) */
  /** a tall board (one the coach wrote) is shown from its top, as wide as reads, not shrunk to fit whole */
  const fitTop = () => {
    const el = box.current
    const all = union([...latest.current.items.flatMap((i) => { const r = rect(i.id); return r ? [r] : [] }), ...latest.current.strokes.map(strokeBox)])
    if (!el || !all) return
    const W = el.clientWidth, H = el.clientHeight
    const whole = Math.min((W - 64) / Math.max(1, all.w), (H - 110) / Math.max(1, all.h))
    const z = Math.max(0.3, Math.min(1, Math.max(whole, Math.min((W - 64) / Math.max(1, all.w), 0.62))))
    setCam({ z, x: W / 2 - (all.x + all.w / 2) * z, y: all.h * z <= H - 110 ? (H - 40) / 2 - (all.y + all.h / 2) * z : 40 - all.y * z })
  }
  const fitAll = () => {
    const el = box.current
    const all = union([...b.items.flatMap((i) => { const r = rect(i.id); return r ? [r] : [] }), ...b.strokes.map(strokeBox)])
    if (!el || !all) return
    const W = el.clientWidth, H = el.clientHeight
    const z = Math.max(0.2, Math.min(2, (W - 96) / Math.max(1, all.w), (H - 150) / Math.max(1, all.h)))
    setCam({ z, x: W / 2 - (all.x + all.w / 2) * z, y: (H - 60) / 2 - (all.y + all.h / 2) * z })
  }
  useEffect(() => {
    const on = () => {
      const now = !!document.fullscreenElement && document.fullscreenElement === fullEl()
      keepMiddle.current = performance.now() + 1500   // the browser may leave by itself (Esc)
      setFull((f) => (now ? 'api' : f === 'api' ? null : f))
      if (!now) setFullZoom(1)
    }
    document.addEventListener('fullscreenchange', on)
    return () => document.removeEventListener('fullscreenchange', on)
  }, [])
  useEffect(() => { if (!full) setFullZoom(1) }, [full])
  // entering or leaving full screen keeps what was in the middle of the board in the middle, however it was left
  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth, h = el.clientHeight, p = lastSize.current
      if (p && (w !== p.w || h !== p.h) && performance.now() < keepMiddle.current) setCam((c) => ({ ...c, x: c.x + (w - p.w) / 2, y: c.y + (h - p.h) / 2 }))
      lastSize.current = { w, h }
      setView((v) => (v.w === w && v.h === h ? v : { w, h }))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // the app's messages (a picture that failed to upload…) can't be seen outside a full-screen board: show them on it
  useEffect(() => {
    if (full !== 'api') return
    const on = (e: Event) => { const d = (e as CustomEvent<{ text: string }>).detail; if (d?.text) say(d.text, 4000) }
    window.addEventListener('ctu:notify', on)
    return () => window.removeEventListener('ctu:notify', on)
  }, [full]) // eslint-disable-line react-hooks/exhaustive-deps

  // wheel: a page or scratch board pans and Ctrl-zooms; a block inside a document only zooms with Ctrl
  useEffect(() => {
    const el = box.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      // a graph on the board zooms itself only with Alt (see GraphPlot's panKey); any other wheel is the board's
      const t = e.target as HTMLElement, gp = t.closest('.gplot')
      if (t.closest('.md-ed, .gfns') || (gp && (gp.classList.contains('pan-key') ? e.altKey : gp.matches(':focus-within')))) return
      if (e.ctrlKey || e.metaKey || live !== 'block') viewMovingRef.current()
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        const r = el.getBoundingClientRect(), k = zoomOf(el), { x: px, y: py } = unturn((e.clientX - r.left) / k, (e.clientY - r.top) / k)
        setCam((c) => {
          const z = Math.min(3, Math.max(0.2, c.z * Math.exp(-e.deltaY * 0.0018)))
          return { z, x: px - ((px - c.x) / c.z) * z, y: py - ((py - c.y) / c.z) * z }
        })
      } else if (live !== 'block') {
        e.preventDefault()
        // the wheel moves the board the way it looks, also when the view is turned
        const a = (-turnRef.current * Math.PI) / 180, dx = e.deltaX * Math.cos(a) - e.deltaY * Math.sin(a), dy = e.deltaX * Math.sin(a) + e.deltaY * Math.cos(a)
        setCam((c) => ({ ...c, x: c.x - dx, y: c.y - dy }))
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [live])

  /** a double click (or a finger's double tap): edit the text or graph under it, name an arrow, or on empty board a new
   *  text card */
  const dbl = (t: HTMLElement, cx: number, cy: number) => {
    if (mode === 'scratch' || tool !== 'select') return
    const aid = t.closest('[data-arrow]')?.getAttribute('data-arrow')
    if (aid) { setLabelEdit(aid); return }
    const id = t.closest('[data-item]')?.getAttribute('data-item')
    if (id) { const k = b.items.find((i) => i.id === id)?.type; if (k === 'text') startEdit(id); else if (k === 'graph' || k === 'scene') setGraphEdit(id); return }
    const p = toWorld(cx, cy)
    const it: CanvasItem = { id: uid(), type: 'text', md: '', x: Math.round(p.x - 20), y: Math.round(p.y - 20), w: 260, h: 60, tone: cardTone }
    commit({ ...b, items: [...b.items, it] }); setSel([it.id]); startEdit(it.id, true)
  }
  /** the last finger tap (a touch that didn't move), to see a second one as a double tap */
  const lastTap = useRef({ at: 0, x: 0, y: 0, dbl: 0 })
  const tapStart = useRef<{ x: number; y: number; at: number } | null>(null)
  const tapped = (e: React.PointerEvent) => {
    const s0 = tapStart.current
    tapStart.current = null
    if ((e.target as HTMLElement).closest('.md-ed, .board-tools, .sel-tools, .arrow-label-ed, .board-look, input, textarea')) return
    if (!s0 || Math.hypot(e.clientX - s0.x, e.clientY - s0.y) > 10 || performance.now() - s0.at > 350) return
    const l = lastTap.current, now = performance.now()
    if (now - l.at < 350 && Math.hypot(e.clientX - l.x, e.clientY - l.y) < 30) {
      lastTap.current = { at: 0, x: 0, y: 0, dbl: now }
      dbl(e.target as HTMLElement, e.clientX, e.clientY)
    } else lastTap.current = { ...l, at: now, x: e.clientX, y: e.clientY }
  }
  /** the fingers on the board now (touch only), for pinching */
  const fingers = useRef(new Map<number, Pt>())
  const pinchOf = () => {
    const [a, b2] = [...fingers.current.values()]
    const r = box.current!.getBoundingClientRect(), k = zoomOf(box.current)
    return { mid: { x: ((a.x + b2.x) / 2 - r.left) / k, y: ((a.y + b2.y) / 2 - r.top) / k }, dist: Math.max(1, Math.hypot(a.x - b2.x, a.y - b2.y)),
      ang: (Math.atan2(b2.y - a.y, b2.x - a.x) * 180) / Math.PI }
  }
  /** a pinch turns the view only once the fingers have turned this far (so zooming never tilts it by accident) */
  const pinchTurn = useRef({ on: false, base: 0 })
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return
    const target = e.target as HTMLElement
    if (e.pointerType === 'touch') {
      if (e.isPrimary) fingers.current.clear()   // a new touch: nothing is left over from the last one
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      tapStart.current = fingers.current.size === 1 ? { x: e.clientX, y: e.clientY, at: performance.now() } : null
      if (fingers.current.size >= 2) {
        // a second finger: whatever the first one started is undone, and the two zoom and move the board
        if (fingers.current.size > 2) return
        if (drag && 'start' in drag) setB(drag.start)
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        const pi = pinchOf(), q = unturn(pi.mid.x, pi.mid.y)
        pinchTurn.current = { on: false, base: 0 }
        setDrag({ k: 'pinch', cam, w: { x: (q.x - cam.x) / cam.z, y: (q.y - cam.y) / cam.z }, dist: pi.dist, ang: pi.ang, turn: turnRef.current })
        return
      }
    }
    if (target.closest('.md-ed, .board-tools, .sel-tools, .arrow-label-ed, .gfig-btn, .board-look')) return
    // a picture selected on its own is live: a drag on it turns it, its bar and sliders are its own (its grip moves it)
    if (target.closest('.fig-live .pic-draw, .fig-live .pic-bar, .fig-live .pic-sliders, .fig-live .pic-bad')) return
    setLookOpen(false); setInkOpen(false); setExportOpen(false); setDockOpen(false); setSplitOpen(false)
    setPop(null)
    box.current?.focus({ preventScroll: true })
    const p = toWorld(e.clientX, e.clientY), fp = flat(e.clientX, e.clientY)
    const pan = e.button === 1 || space || tool === 'hand'
    if (labelEdit) setLabelEdit(null)
    if (editing && !target.closest(`[data-item="${editing}"]`)) endEdit()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    if (pan) { setDrag({ k: 'pan', sx: fp.x, sy: fp.y, cam }); return }
    if (tool === 'shape' || (tool === 'pen' && e.shiftKey)) {
      // on a graph the line starts on its grid (Alt draws freely)
      const at = e.altKey ? { p } : gridSnap(p)
      setDrag({ k: 'shape', kind: tool === 'shape' ? shapeKind : 'line', a: at.p, b: at.p, at: at.hit ? at : undefined })
      return
    }
    if (tool === 'pen') { penPts.current = [Math.round(p.x * 2) / 2, Math.round(p.y * 2) / 2]; setDrag({ k: 'pen' }); return }
    if (tool === 'eraser') { erased.current = false; setDrag({ k: 'erase', start: b, hit: false }); erase(p); return }
    if (tool === 'arrow') {
      const id = itemAt(e.clientX, e.clientY)
      setDrag({ k: 'arrow', from: id ? { item: id } : { x: p.x, y: p.y }, to: p })
      return
    }
    if (tool === 'text') {
      const it: CanvasItem = { id: uid(), type: 'text', md: '', x: Math.round(p.x), y: Math.round(p.y - 20), w: 260, h: 60, tone: cardTone }
      commit({ ...b, items: [...b.items, it] }); setSel([it.id]); startEdit(it.id, true); setTool('select')
      return
    }
    if (tool === 'graph') { add({ id: uid(), type: 'graph', fns: STARTER, x: Math.round(p.x - 320), y: Math.round(p.y - 170), w: 640, h: 320 }); return }
    if (tool === 'scene') { add({ id: uid(), type: 'scene', src: SCENE_STARTER, x: Math.round(p.x - 260), y: Math.round(p.y - 190), w: 520, h: 380 }); return }
    if (tool === 'image') { pickImage(p); setTool('select'); return }
    // select tool
    if (cropId) {
      const it = b.items.find((i) => i.id === cropId)
      const h = target.closest<HTMLElement>('.rs-crop')
      if (it && it.type === 'image' && h) { setDrag({ k: 'crop', start: b, id: it.id, dir: h.dataset.dir!, full: fullRect(it), r0: { x: it.x, y: it.y, w: it.w, h: it.h }, sx: fp.x, sy: fp.y }); return }
      if (it && it.type === 'image' && target.closest(`[data-item="${cropId}"]`)) { setDrag({ k: 'cropPan', start: b, id: it.id, full: fullRect(it), r0: { x: it.x, y: it.y, w: it.w, h: it.h }, sx: fp.x, sy: fp.y }); return }
      setCropId(null)   // a click anywhere else ends cropping
    }
    const turn = target.closest<HTMLElement>('.rs-rot')
    if (turn) {
      const id = target.closest('[data-item]')!.getAttribute('data-item')!
      const r = rect(id)!
      setDrag({ k: 'rotate', start: b, id, cx: r.x + r.w / 2, cy: r.y + r.h / 2 })
      return
    }
    const handle = target.closest<HTMLElement>('.rs-handle')
    if (handle) {
      const id = target.closest('[data-item]')!.getAttribute('data-item')!
      const r = rect(id)!
      // a picture's height is its drawing's (its bar and caption come on top of it)
      const own = b.items.find((i) => i.id === id)
      setDrag({ k: 'resize', sx: fp.x, sy: fp.y, start: b, id, w: r.w, h: own?.type === 'figure' ? own.h : r.h, dir: (handle.dataset.dir as 'e' | 's' | 'se') ?? 'se' })
      return
    }
    if (target.closest('.bend-handle')) { setDrag({ k: 'bend', start: b, id: target.closest('[data-arrow]')!.getAttribute('data-arrow')! }); return }
    const endHandle = target.closest<HTMLElement>('.end-handle')
    if (endHandle) { setDrag({ k: 'end', start: b, id: target.closest('[data-arrow]')!.getAttribute('data-arrow')!, which: endHandle.dataset.end as 'from' | 'to' }); return }
    const arrowId = target.closest('[data-arrow]')?.getAttribute('data-arrow')
    if (arrowId) {
      // an arrow is picked up like a card: its free ends move, ends tied to cards stay on them
      const ids = sel.includes(arrowId) ? sel : e.shiftKey ? [...sel, arrowId] : [arrowId]
      setSel(ids)
      setDrag({ k: 'move', sx: fp.x, sy: fp.y, start: b, ids, moved: false })
      return
    }
    const id = cardAt(target, p)
    if (id) {
      if (editing === id) return
      const ids = sel.includes(id) ? sel : e.shiftKey ? [...sel, id] : [id]
      setSel(ids)
      // every card, graphs included, moves by dragging it anywhere; a graph's formulas open in their own window
      setDrag({ k: 'move', sx: fp.x, sy: fp.y, start: b, ids, moved: false })
      return
    }
    // ink is picked up like a card: click to select it, drag to move it (ink drawn over a graph comes first, see cardAt)
    const sid = mode === 'scratch' ? null : strokeAt(p)
    if (sid) {
      const ids = sel.includes(sid) ? sel : e.shiftKey ? [...sel, sid] : [sid]
      setSel(ids)
      setDrag({ k: 'move', sx: fp.x, sy: fp.y, start: b, ids, moved: false })
      return
    }
    setSel([])
    if (live === 'block' || e.pointerType === 'touch') setDrag({ k: 'pan', sx: fp.x, sy: fp.y, cam })
    else setDrag({ k: 'marquee', a: p, b: p })
  }

  /** the pen held still: a stroke that runs nearly straight becomes a line from its start to the pen, which then keeps
   *  following the pen like the line tool (its ends snap onto a graph's grid, it locks level or upright) */
  const penHold = useRef<number | undefined>(undefined)
  const straighten = () => {
    const pts = penPts.current, n = pts.length
    if (n < 8) return
    const a = { x: pts[0], y: pts[1] }, z = { x: pts[n - 2], y: pts[n - 1] }, len = Math.hypot(z.x - a.x, z.y - a.y)
    if (len * cam.z < 24) return
    let far = 0
    for (let k = 0; k < n; k += 2) far = Math.max(far, segDist({ x: pts[k], y: pts[k + 1] }, a, z))
    if (far > Math.max(10 / cam.z, len * 0.12)) return   // a curve or handwriting: left as drawn
    const s = gridSnap(a), e = lineEnd(s.p, z, false, 'line')
    penPts.current = []
    setDrag({ k: 'shape', kind: 'line', a: s.p, b: e.b, at: e.at })
    navigator.vibrate?.(12)
  }
  /** where a line or shape being drawn from `a` ends when the pointer is at `p`: Shift holds it level, upright or at
   *  15° steps (square for a box or ellipse); a line close to level or upright locks there anyway; on a graph the end
   *  snaps onto its grid (Alt: none of the locking or snapping) */
  const lineEnd = (a: Pt, p: Pt, shift: boolean, kind: ShapeKind, free = false): { b: Pt; at?: GridAt } => {
    let x = p.x, y = p.y
    const dx = p.x - a.x, dy = p.y - a.y
    if (shift) {
      if (kind === 'line') {
        // in steps of 15°: level, upright and the angles between
        const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12), len = Math.hypot(dx, dy)
        x = a.x + Math.cos(ang) * len; y = a.y + Math.sin(ang) * len
      } else { const m = Math.max(Math.abs(dx), Math.abs(dy)); x = a.x + Math.sign(dx || 1) * m; y = a.y + Math.sign(dy || 1) * m }
    } else if (kind === 'line' && !free) {
      // within 6° of level or upright it is meant to be: a finger can't draw it that exactly
      const lock = Math.tan((6 * Math.PI) / 180)
      if (Math.abs(dy) <= Math.abs(dx) * lock) y = a.y
      else if (Math.abs(dx) <= Math.abs(dy) * lock) x = a.x
    }
    if (free) return { b: { x: Math.round(x * 2) / 2, y: Math.round(y * 2) / 2 } }
    // on a graph the end goes onto the grid too; a level or upright line snaps only along itself
    const level = kind === 'line' && Math.abs(y - a.y) < 0.01, upright = kind === 'line' && Math.abs(x - a.x) < 0.01
    const axes = level ? 'x' : upright ? 'y' : !shift ? 'xy' : null
    const at = axes ? gridSnap({ x, y }, axes) : { p: { x, y } }
    return at.hit ? { b: at.p, at } : { b: { x: Math.round(x * 2) / 2, y: Math.round(y * 2) / 2 } }
  }

  /** what a card tells the board, the same functions on every render (they call the newest ones), so a card is drawn
   *  again only when it changes: a pinch, a pan or a turn of the view doesn't redraw every graph and formula */
  const cardNow = useRef({
    size: (id: string, w: number, h: number) => { const s = sizes.current.get(id); if (!s || s.w !== w || s.h !== h) { sizes.current.set(id, { w, h }); bump((x) => x + 1) } },
    text: (id: string, md: string) => patchItem(id, { md } as Partial<CanvasItem>, false),
    end: () => endEdit(),
    fns: (id: string, fns: GraphItem['fns']) => patchItem(id, { fns } as Partial<CanvasItem>),
    view: (id: string, view: NonNullable<GraphItem['view']>) => patchItem(id, { view } as Partial<CanvasItem>),
    graph: (id: string, on: boolean) => setGraphEdit(on ? id : null),
    scene: (id: string, p: { src?: string; cam?: SceneItem['cam'] }) => patchItem(id, p as Partial<CanvasItem>),
  })
  cardNow.current = {
    ...cardNow.current,
    text: (id, md) => patchItem(id, { md } as Partial<CanvasItem>, false),
    end: () => endEdit(),
    fns: (id, fns) => patchItem(id, { fns } as Partial<CanvasItem>),
    view: (id, view) => patchItem(id, { view } as Partial<CanvasItem>),
    scene: (id, p) => patchItem(id, p as Partial<CanvasItem>),
  }
  const cardFns = useRef(new Map<string, CardCbs>())
  const cardCbs = (id: string): CardCbs => {
    let c = cardFns.current.get(id)
    if (!c) {
      const n = cardNow
      c = { onSize: (w, h) => n.current.size(id, w, h), onText: (md) => n.current.text(id, md), onEndEdit: () => n.current.end(),
        onFns: (f) => n.current.fns(id, f), onView: (v) => n.current.view(id, v), onScene: (p) => n.current.scene(id, p), setGraphEdit: (on) => n.current.graph(id, on) }
      cardFns.current.set(id, c)
    }
    return c
  }

  const erase = (p: Pt) => {
    const r = 10 / cam.z
    setB((cur) => {
      const strokes = cur.strokes.filter((s) => !nearStroke(s, p, r))
      const arrows = cur.arrows.filter((a) => {
        const g = arrowGeo(a, rect)
        if (!g) return true
        for (let t = 0; t < 1; t += 0.05) {
          const q = (u: number) => ({ x: (1 - u) ** 2 * g.a.x + 2 * (1 - u) * u * g.c.x + u * u * g.b.x, y: (1 - u) ** 2 * g.a.y + 2 * (1 - u) * u * g.c.y + u * u * g.b.y })
          if (segDist(p, q(t), q(t + 0.05)) < r) return false
        }
        return true
      })
      if (strokes.length === cur.strokes.length && arrows.length === cur.arrows.length) return cur
      erased.current = true
      return { ...cur, strokes, arrows }
    })
  }

  // moving, resizing or turning something redraws the board once a frame, with the pointer's latest place: a pen
  // or a fast mouse reports far more often than a tablet can draw. Lifting the pointer applies the last one first.
  type Moved = Pick<React.PointerEvent, 'clientX' | 'clientY' | 'shiftKey' | 'altKey' | 'pointerType' | 'pointerId' | 'nativeEvent'>
  const moveFrame = useRef<{ id: number; e: Moved } | null>(null)
  const moveNow = useRef<(e: Moved) => void>(() => {})
  const flushMove = () => {
    const f = moveFrame.current
    if (!f) return
    cancelAnimationFrame(f.id)
    moveFrame.current = null
    flushSync(() => moveNow.current(f.e))
  }
  useEffect(() => () => { if (moveFrame.current) cancelAnimationFrame(moveFrame.current.id) }, [])
  const move = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch' && fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (!drag) return
    // (the pen keeps every point in a ref and draws one path; the eraser must see every point it passes)
    if (drag.k === 'pinch' || drag.k === 'pan' || drag.k === 'pen' || drag.k === 'erase') { moveNow.current(e); return }
    const ev: Moved = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey, altKey: e.altKey, pointerType: e.pointerType, pointerId: e.pointerId, nativeEvent: e.nativeEvent }
    if (moveFrame.current) { moveFrame.current.e = ev; return }
    moveFrame.current = { e: ev, id: requestAnimationFrame(() => { const f = moveFrame.current; moveFrame.current = null; if (f) moveNow.current(f.e) }) }
  }
  moveNow.current = (e: Moved) => {
    if (!drag) return
    if (drag.k === 'pinch') {
      if (fingers.current.size < 2) return
      const { mid, dist, ang } = pinchOf(), c = drag.cam, pt = pinchTurn.current
      const z = Math.min(3, Math.max(0.2, c.z * (dist / drag.dist)))
      const diff = (x: number) => ((x % 360) + 540) % 360 - 180
      // the turn starts from where the fingers are when it begins, so the view doesn't jump by the threshold
      if (!pt.on && Math.abs(diff(ang - drag.ang)) > 14) { pt.on = true; pt.base = ang }
      let t = drag.turn
      if (pt.on) {
        // once turning, the view follows the fingers exactly
        t = drag.turn + diff(ang - pt.base)
        // square angles hold on a little: upright, sideways, upside down
        // (within 3° it stays square, then eases out over the next 3°, so it never jumps)
        const sq = Math.round(t / 90) * 90, off = Math.abs(t - sq)
        if (off < 6) t = sq + Math.sign(t - sq) * Math.max(0, off - 3) * 2
      }
      // the board point that was under the fingers' middle stays under it
      const q = unturn(mid.x, mid.y, t)
      viewSoon({ z, x: q.x - drag.w.x * z, y: q.y - drag.w.y * z }, pt.on ? t : undefined)
      return
    }
    if (e.pointerType === 'touch' && fingers.current.size > 1) return
    const p = toWorld(e.clientX, e.clientY), fm = flat(e.clientX, e.clientY)
    switch (drag.k) {
      case 'pan': { const k = zoomOf(box.current); viewSoon({ ...drag.cam, x: drag.cam.x + (fm.x - drag.sx) / k, y: drag.cam.y + (fm.y - drag.sy) / k }); break }
      case 'pen': {
        // the pen held still for a moment turns a straight-ish stroke into a straight line (no Shift on a phone)
        window.clearTimeout(penHold.current)
        if (!e.altKey) penHold.current = window.setTimeout(straighten, 450)
        // every point the pointer saw since the last event (a pen reports more often than events arrive)
        const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? []
        const pts = penPts.current
        let added = false
        for (const ev of evs.length ? evs : [e.nativeEvent as PointerEvent]) {
          const q = evs.length ? toWorld(ev.clientX, ev.clientY) : p
          const x = Math.round(q.x * 2) / 2, y = Math.round(q.y * 2) / 2, n = pts.length
          if (Math.hypot(x - pts[n - 2], y - pts[n - 1]) > 1.5 / cam.z) { pts.push(x, y); added = true }
        }
        if (added) penTick()
        break
      }
      case 'shape': {
        const end = lineEnd(drag.a, p, e.shiftKey, drag.kind, e.altKey)
        setDrag({ ...drag, b: end.b, at: end.at })
        break
      }
      case 'erase': erase(p); break
      case 'arrow': setDrag({ ...drag, to: p }); break
      case 'marquee': setDrag({ ...drag, b: p }); break
      case 'move': {
        const k = zoomOf(box.current), dx = (fm.x - drag.sx) / k / cam.z, dy = (fm.y - drag.sy) / k / cam.z
        if (!drag.moved && Math.hypot(dx, dy) * cam.z < 3) return
        setB(shiftParts(drag.start, new Set(drag.ids), dx, dy))
        if (!drag.moved) setDrag({ ...drag, moved: true })
        break
      }
      case 'resize': {
        const it = drag.start.items.find((i) => i.id === drag.id)!
        const k = zoomOf(box.current)
        const ew = drag.dir !== 's', sh = drag.dir !== 'e'
        // a turned card grows along its own sides
        const a = ((it.rot ?? 0) * Math.PI) / 180, mx = (fm.x - drag.sx) / k / cam.z, my = (fm.y - drag.sy) / k / cam.z
        const ddx = mx * Math.cos(a) + my * Math.sin(a), ddy = -mx * Math.sin(a) + my * Math.cos(a)
        const w = ew ? Math.max(it.type === 'text' ? 60 : 120, drag.w + ddx) : drag.w
        let h = sh ? Math.max(it.type === 'text' ? 32 : 48, drag.h + ddy) : drag.h
        if (it.type === 'image' && !e.shiftKey && drag.dir === 'se') h = (w * it.h) / it.w
        // a text card given a height keeps it as its least height; it still grows with its text
        setB({ ...drag.start, items: drag.start.items.map((i) => (i.id !== drag.id ? i : i.type === 'text'
          ? { ...i, w: Math.round(w), ...(sh ? { h: Math.round(h), sized: true } : {}) }
          // a formula and a key grow with what is written on them: only their width is theirs to set
          : i.type === 'math' || i.type === 'legend' ? { ...i, w: Math.round(w) }
          : { ...i, w: Math.round(w), h: Math.round(h) })) })
        break
      }
      case 'crop': case 'cropPan': {
        const k = zoomOf(box.current), dx = (fm.x - drag.sx) / k / cam.z, dy = (fm.y - drag.sy) / k / cam.z
        const F = drag.full, r = drag.r0
        let L = r.x, T = r.y, R = r.x + r.w, B = r.y + r.h, full = F
        if (drag.k === 'crop') {
          // the card's edges move over the still picture, never past it, never smaller than 16 px
          if (drag.dir.includes('w')) L = Math.min(R - 16, Math.max(F.x, r.x + dx))
          if (drag.dir.includes('e')) R = Math.max(L + 16, Math.min(F.x + F.w, r.x + r.w + dx))
          if (drag.dir.includes('n')) T = Math.min(B - 16, Math.max(F.y, r.y + dy))
          if (drag.dir.includes('s')) B = Math.max(T + 16, Math.min(F.y + F.h, r.y + r.h + dy))
        } else {
          // the picture slides under the card, which stays where it is
          full = { ...F, x: Math.min(r.x, Math.max(r.x + r.w - F.w, F.x + dx)), y: Math.min(r.y, Math.max(r.y + r.h - F.h, F.y + dy)) }
        }
        const crop = { x: (L - full.x) / full.w, y: (T - full.y) / full.h, w: (R - L) / full.w, h: (B - T) / full.h }
        const whole = crop.x < 0.001 && crop.y < 0.001 && crop.w > 0.999 && crop.h > 0.999
        setB({ ...drag.start, items: drag.start.items.map((i) => { if (i.id !== drag.id || i.type !== 'image') return i; const { crop: _, ...rest } = i; return { ...rest, x: L, y: T, w: R - L, h: B - T, ...(whole ? {} : { crop }) } as CanvasItem }) })
        break
      }
      case 'rotate': {
        // the handle points away from the middle; Shift turns in steps of 15°, and it settles on square angles nearby
        let deg = (Math.atan2(p.y - drag.cy, p.x - drag.cx) * 180) / Math.PI + 90
        deg = ((deg % 360) + 540) % 360 - 180
        if (e.shiftKey) deg = Math.round(deg / 15) * 15
        else for (const sq of [-180, -90, 0, 90, 180]) if (Math.abs(deg - sq) < 4) deg = sq
        deg = Math.round(deg)
        setB({ ...drag.start, items: drag.start.items.map((i) => { if (i.id !== drag.id) return i; const { rot: _, ...rest } = i; return (deg && deg !== -180 ? { ...rest, rot: deg } : deg === -180 ? { ...rest, rot: 180 } : rest) as CanvasItem }) })
        break
      }
      case 'end': {
        const a = drag.start.arrows.find((x) => x.id === drag.id)
        if (!a) return
        const other = drag.which === 'from' ? a.to : a.from
        const id = e.altKey ? null : itemAt(e.clientX, e.clientY)
        // onto a card (not the one the other end is on): tied to it; elsewhere a free point
        const end: End = id && !('item' in other && other.item === id) ? { item: id } : { x: Math.round(p.x * 2) / 2, y: Math.round(p.y * 2) / 2 }
        setB({ ...drag.start, arrows: drag.start.arrows.map((x) => (x.id === drag.id ? { ...x, [drag.which]: end } : x)) })
        break
      }
      case 'bend': {
        const a = drag.start.arrows.find((x) => x.id === drag.id)!
        const g = arrowGeo({ ...a, bend: 0 }, rect)
        if (!g) return
        const L = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y) || 1
        const nx = -(g.b.y - g.a.y) / L, ny = (g.b.x - g.a.x) / L
        const m = { x: (g.a.x + g.b.x) / 2, y: (g.a.y + g.b.y) / 2 }
        // the handle sits at the curve's middle, which is half-way to the control point
        const bend = Math.max(-0.8, Math.min(0.8, (((p.x - m.x) * nx + (p.y - m.y) * ny) * 2) / L))
        setB({ ...drag.start, arrows: drag.start.arrows.map((x) => (x.id === drag.id ? { ...x, bend: Math.abs(bend) < 0.03 ? 0 : +bend.toFixed(3) } : x)) })
        break
      }
    }
  }

  /** after the pen lifts: the new stroke, alone or with the character just before it, redrawn neatly if it is clearly a
   *  digit or sign. Its own history step, so Ctrl Z gives the ink back exactly as written. */
  // characters are read one after another (the models answer asynchronously), against the board as it is by then
  const tidyQueue = useRef<Promise<void>>(Promise.resolve())
  const tidyStroke = (s: Stroke) => { tidyQueue.current = tidyQueue.current.then(() => tidyOne(s)).catch(() => { /* the ink stays as written */ }) }
  const tidyOne = async (s: Stroke) => {
    const prev = lastChar.current, now = () => new Set(latest.current.strokes.map((x) => x.id))
    let raw = [s], drop = [s.id], r = null
    if (prev && Date.now() - prev.at < 4000 && prev.raw.length < 3 && prev.raw[0].color === s.color
      && prev.out.every((id) => now().has(id)) && joins(prev.raw, s)) {
      const both = await read([...prev.raw, s], classify)
      if (both) { raw = [...prev.raw, s]; drop = [...prev.out, s.id]; r = both }
    }
    r ??= await read([s], classify)
    const cur = latest.current, have = now()
    if (!drop.every((id) => have.has(id))) return              // rubbed out or undone while it was being read
    if (!r) { lastChar.current = { raw: [s], out: [s.id], at: Date.now() }; return }
    const neat = redraw(raw, r), gone = new Set(drop)
    commit({ ...cur, strokes: [...cur.strokes.filter((x) => !gone.has(x.id)), ...neat] }, cur)
    play(morph(raw, neat), neat.map((x) => x.id))
    lastChar.current = { raw, out: neat.map((x) => x.id), at: Date.now() }
  }
  const up = (e: React.PointerEvent) => {
    // a move still waiting for its frame is applied first, and the rest of the lift runs with the board it made
    if (moveFrame.current) { flushMove(); upLater.current(e); return }
    upLater.current(e)
  }
  const upLater = useRef<(e: React.PointerEvent) => void>(() => {})
  upLater.current = (e: React.PointerEvent) => {
    window.clearTimeout(penHold.current)
    if (e.pointerType === 'touch') {
      fingers.current.delete(e.pointerId)
      if (e.type === 'pointerup' && !fingers.current.size) tapped(e)
      // lifting one of two pinching fingers ends the pinch; the other one does nothing until it is lifted too
      if (drag?.k === 'pinch') { if (!fingers.current.size) setDrag(null); return }
      if (fingers.current.size) return
    }
    if (!drag) return
    const d = drag
    setDrag(null)
    switch (d.k) {
      case 'pen': {
        const s: Stroke = { id: uid(), pts: penPts.current, color: penColor, size: penSize, ...penLook }
        penPts.current = []
        const drawn = { ...b, strokes: [...b.strokes, s] }
        commit(drawn)
        // tidying redraws digits and signs: only for plain handwriting
        if (tidy && !penLook.line && !penLook.alpha) tidyStroke(s)
        break
      }
      case 'shape': {
        if (Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y) * cam.z < 4) break
        const s: Stroke = { id: uid(), pts: [d.a.x, d.a.y, d.b.x, d.b.y], color: penColor, size: penSize, shape: d.kind, ...penLook }
        if (d.kind === 'line') delete s.fill
        commit({ ...b, strokes: [...b.strokes, s] })
        break
      }
      case 'erase': if (erased.current) commit(b, d.start); break
      case 'move': if (d.moved) commit(b, d.start); break
      case 'resize': case 'bend': case 'rotate': case 'crop': case 'cropPan': case 'end': commit(b, d.start); break
      case 'arrow': {
        const id = itemAt(e.clientX, e.clientY)
        const to: End = id ? { item: id } : { x: d.to.x, y: d.to.y }
        const same = 'item' in d.from && 'item' in to && d.from.item === to.item
        const short = !('item' in d.from) && !('item' in to) && Math.hypot(d.to.x - d.from.x, d.to.y - d.from.y) < 12
        if (!same && !short) {
          const ar: Arrow = { ...arrowLook, id: uid(), from: d.from, to, color: arrowLook.color ?? 'ink' }
          commit({ ...b, arrows: [...b.arrows, ar] })
          setSel([ar.id])
        }
        setTool('select')
        break
      }
      case 'marquee': {
        const x0 = Math.min(d.a.x, d.b.x), x1 = Math.max(d.a.x, d.b.x), y0 = Math.min(d.a.y, d.b.y), y1 = Math.max(d.a.y, d.b.y)
        const hits = (r: Box) => r.x < x1 && r.x + r.w > x0 && r.y < y1 && r.y + r.h > y0
        if (x1 - x0 > 4 || y1 - y0 > 4) setSel([...b.items.filter((i) => hits(rect(i.id)!)).map((i) => i.id), ...b.strokes.filter((s) => hits(strokeBox(s))).map((s) => s.id)])
        break
      }
    }
  }

  const onPaste = (e: React.ClipboardEvent) => {
    if (editing || (e.target as HTMLElement).closest('input, textarea')) return
    if (boardClip && mode !== 'scratch' && e.clipboardData.getData('text/plain') === boardClip.text && !e.clipboardData.files.length) { e.preventDefault(); paste(); return }
    const f = [...e.clipboardData.files].find((x) => x.type.startsWith('image/'))
    if (f && mode !== 'scratch') { e.preventDefault(); addImage(f); return }
    const t = e.clipboardData.getData('text/plain')
    if (t && mode !== 'scratch') {
      e.preventDefault()
      const p = viewCentre()
      add({ id: uid(), type: 'text', md: t, x: Math.round(p.x - 140), y: Math.round(p.y - 30), w: 280, h: 60, tone: cardTone })
    }
  }

  const tone = boardTone(b)
  const chalk = tone === 'dark'
  const grid: BoardGrid = b.grid ?? (chalk ? 'major' : 'dots')
  /** change the look; `merge` names a control that sends many values, so dragging it is one undo step */
  const setLook = (p: Partial<Board>, merge?: string) => {
    const next = { ...b, ...p }
    for (const k of LOOK_KEYS) if (next[k] === undefined) delete next[k]
    if (merge) commitMerged(next, merge); else commit(next)
  }
  // a turned view shows the corners of a bigger square: the paper and its lines cover that square
  const reach = turn ? Math.hypot(view.w, view.h) : 0
  const lay = turn ? layers(b, { ...cam, x: cam.x + (reach - view.w) / 2, y: cam.y + (reach - view.h) / 2 }, grid, { w: reach, h: reach }) : layers(b, cam, grid, view)
  const geos = new Map(b.arrows.map((a) => [a.id, arrowGeo(a, rect)]))
  const one = sel.length === 1 ? sel[0] : null
  const selItem = one ? b.items.find((i) => i.id === one) : undefined
  const selArrow = one ? b.arrows.find((a) => a.id === one) : undefined
  const selSet = new Set(sel)
  const selStrokes = b.strokes.filter((s) => selSet.has(s.id))
  const selArrows = b.arrows.filter((a) => selSet.has(a.id))
  /** only ink is selected (strokes and arrows): the toolbar offers its colour */
  const inkOnly = sel.length > 0 && selStrokes.length + selArrows.length === sel.length
  const placeable = sel.filter((id) => !selArrows.some((a) => a.id === id))   // what can be aligned
  const selBox = union(sel.flatMap((id) => { const r = boundsOf(id); return r ? [r] : [] }))
  /** where the selection toolbar sits: above the selection, clear of the turning handle; below it when there is no room
   *  above; pinned near the top of the board when the selection is taller than the view. Its small windows open
   *  upward unless the toolbar is near the top. (Board px; the toolbar itself is drawn at screen size.) */
  const bar = (() => {
    if (!selBox) return { y: 0, below: false, popsUp: false, sideRight: true }
    const H = box.current?.clientHeight ?? 600, z = cam.z
    // a window that changes how the selection looks opens beside it, on the side with room, so the change can be seen
    const sideRight = view.w - (cam.x + (selBox.x + selBox.w) * z) > 360 || cam.x + selBox.x * z < 360
    const turnable1 = sel.length === 1 && b.items.some((i) => i.id === sel[0] && (i.type === 'text' || i.type === 'image'))
    const gap = (turnable1 ? 46 : 10) / z
    const topScreen = cam.y + (selBox.y - gap) * z, bottomScreen = cam.y + (selBox.y + selBox.h + 10 / z) * z
    if (topScreen > 52) return { y: selBox.y - gap, below: false, popsUp: topScreen > 330, sideRight }
    if (bottomScreen < H - 120) return { y: selBox.y + selBox.h + 10 / z, below: true, popsUp: bottomScreen > 330, sideRight }
    const pinned = (56 - cam.y) / z
    return { y: pinned, below: true, popsUp: false, sideRight }
  })()
  const preview = drag?.k === 'arrow' ? arrowGeo({ id: '_', from: drag.from, to: { x: drag.to.x, y: drag.to.y }, bend: 0.12 }, rect) : null

  const tools: { t: Tool; icon: ReactNode; label: string; key: string }[] = mode === 'scratch'
    ? [{ t: 'pen', icon: <PenLine size={17} strokeWidth={1.7} />, label: tr('Pen'), key: 'P' },
      { t: 'shape', icon: <Shapes size={17} strokeWidth={1.7} />, label: tr('Shapes: line, box, ellipse (Shift: level, square, round)'), key: 'S' },
      { t: 'eraser', icon: <Eraser size={17} strokeWidth={1.7} />, label: tr('Eraser'), key: 'E' },
      { t: 'hand', icon: <Hand size={17} strokeWidth={1.7} />, label: tr('Move the paper'), key: 'H' }]
    : [{ t: 'select', icon: <MousePointer2 size={17} strokeWidth={1.7} />, label: tr('Select and move'), key: 'V' },
      { t: 'hand', icon: <Hand size={17} strokeWidth={1.7} />, label: tr('Move the board'), key: 'H' },
      { t: 'text', icon: <Type size={17} strokeWidth={1.7} />, label: tr('Text card (Markdown + LaTeX)'), key: 'T' },
      { t: 'graph', icon: <ChartSpline size={17} strokeWidth={1.7} />, label: tr('Graph'), key: 'G' },
      { t: 'scene', icon: <Rotate3d size={17} strokeWidth={1.7} />, label: tr('3D scene'), key: 'D' },
      { t: 'image', icon: <ImagePlus size={17} strokeWidth={1.7} />, label: tr('Image (or paste one)'), key: 'I' },
      { t: 'arrow', icon: <MoveUpRight size={17} strokeWidth={1.7} />, label: tr('Arrow: drag from one card to another'), key: 'A' },
      { t: 'pen', icon: <PenLine size={17} strokeWidth={1.7} />, label: tr('Pen (stop and hold for a straight line, or Shift)'), key: 'P' },
      { t: 'shape', icon: <Shapes size={17} strokeWidth={1.7} />, label: tr('Shapes: line, box, ellipse (Shift: level, square, round)'), key: 'S' },
      { t: 'eraser', icon: <Eraser size={17} strokeWidth={1.7} />, label: tr('Eraser (ink and arrows)'), key: 'E' }]

  // the toolbar goes where it was put on a page board and in full screen; a board inside a document keeps its corner
  const docked = mode === 'page' || !!full
  const upright = docked && (dock === 'left' || dock === 'right')
  /** the grip: a drag carries the toolbar to an edge or corner, a click opens the places to pick from */
  const gripDown = (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation()
    const el = box.current
    if (!el) return
    const x0 = e.clientX, y0 = e.clientY
    let moved = false, to: Dock | null = null
    const mv = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return
      moved = true
      const r = el.getBoundingClientRect()
      to = dockAt((ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height)
      setDockTo(to)
    }
    const up = () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up)
      setDockTo(null)
      if (moved && to) { setDock(to); setDockOpen(false) } else if (!moved) { setLookOpen(false); setInkOpen(false); setExportOpen(false); setDockOpen((o) => !o) }
    }
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
  }
  const cursor = drag?.k === 'pan' ? 'grabbing' : space || tool === 'hand' ? 'grab' : tool === 'pen' || tool === 'shape' ? 'crosshair' : tool === 'eraser' ? 'cell'
    : tool === 'text' ? 'text' : tool === 'arrow' || tool === 'graph' || tool === 'scene' ? 'crosshair' : 'default'

  return (
    <div className={`board b-${mode}` + (docked ? ` dock-${dock}` : '') + (tool === 'pen' || tool === 'shape' || tool === 'eraser' || tool === 'arrow' ? ' drawing' : '') + (drag?.k === 'pinch' ? ' pinching' : '') + (full ? ' b-full' + (full === 'css' && !fullHost ? ' b-full-css' : '') : '') + (tone === 'dark' ? ' look-chalk' + (isHex(b.bg) ? '' : ` chalk-${b.bg ?? 'black'}`) : tone === 'light' ? ' look-light' : '')} ref={box} tabIndex={0}
      style={{ height: mode === 'block' && !full ? height ?? 420 : undefined, ...(full && fullZoom !== 1 ? { zoom: fullZoom } : {}), cursor, ...(isHex(b.bg) ? { '--board-bg': b.bg } : {}), ...rulingVars(b, tone) } as CSSProperties}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onKeyDown={onKey} onKeyUp={(e) => { if (e.key === ' ') setSpace(false) }} onPaste={onPaste}
      // a button that turns itself off when pressed ("Plain ink", "As it was") drops the keyboard to the page: give it
      // back to the board so its shortcuts keep working
      onClick={() => window.setTimeout(() => { if (document.activeElement === document.body) box.current?.focus({ preventScroll: true }) }, 60)}
      onContextMenu={(e) => {
        // Shift + right click and the boxes one types in keep the browser's menu; scratch paper keeps the app's
        const t = e.target as HTMLElement
        if (e.shiftKey || mode === 'scratch' || t.closest('input, textarea, .md-ed, .board-tools, .board-look, .sel-tools')) return
        e.preventDefault(); e.stopPropagation()
        if (editing) endEdit()
        const p = toWorld(e.clientX, e.clientY)
        const hit = t.closest('[data-arrow]')?.getAttribute('data-arrow') ?? cardAt(t, p) ?? strokeAt(p)
        if (!hit) setSel([]); else if (!sel.includes(hit)) setSel([hit])
        setTool('select'); setLookOpen(false)
        setMenu({ x: e.clientX, y: e.clientY, at: p })
      }}
      onDoubleClick={(e) => {
        // a finger's double tap was handled already (see tapped): the browser may send its own dblclick too
        if (performance.now() - lastTap.current.dbl < 600) return
        dbl(e.target as HTMLElement, e.clientX, e.clientY)
      }}
      onDragOver={(e) => { if (mode !== 'scratch') e.preventDefault() }}
      onDrop={(e) => {
        const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'))
        if (!f || mode === 'scratch') return
        e.preventDefault(); addImage(f, toWorld(e.clientX, e.clientY))
      }}>
      
      <svg className="board-defs" aria-hidden width="0" height="0">
        {/* chalk grain for text: the letters lose specks of their ink and their edges go a little rough */}
        <filter id="chalk-grain" x="-4%" y="-4%" width="108%" height="108%">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="n" />
          <feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -3.4 0 0 0 2.75" result="mask" />
          <feComposite in="SourceGraphic" in2="mask" operator="in" result="grain" />
          <feDisplacementMap in="grain" in2="n" scale="1.1" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </svg>
      <div className="world-turn" style={turn ? { transform: `rotate(${turn}deg)`, transformOrigin: `${view.w / 2}px ${view.h / 2}px` } : undefined}>
      <div className="world" style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})` }}>
        {/* the board itself, inside the zoomed world so pictures can blend with it (see layers) */}
        <div className="board-paper" aria-hidden style={lay.paper} />
        <div className="board-grid" aria-hidden style={lay.grid} />
        {lay.dust && <div className="board-dust" aria-hidden style={lay.dust} />}
        {lay.vignette && <div className="board-vignette" aria-hidden style={lay.vignette} />}
        <svg className="ink-layer" aria-hidden>
          {b.arrows.map((a) => {
            const g = geos.get(a.id)
            if (!g) return null
            const on = sel.includes(a.id)
            return (
              <g key={a.id} data-arrow={a.id} className={'arrow' + (on ? ' on' : '')}>
                {/* the line takes a touch this wide on screen, whatever the zoom */}
                <path d={g.d} className="arrow-hit" style={{ strokeWidth: 24 / cam.z }} />
                <ArrowView a={a} g={g} color={ink(a.color)} />
                {on && one === a.id && tool === 'select' && <>
                  {([['from', g.a], ['to', g.b]] as const).map(([w, q]) => (
                    <g key={w} className={'end-handle' + ('item' in a[w] ? ' tied' : '')} data-end={w}>
                      <circle className="handle-hit" cx={q.x} cy={q.y} r={16 / cam.z} />
                      <circle className="handle-dot" cx={q.x} cy={q.y} r={6.5 / cam.z} style={{ strokeWidth: 2 / cam.z }} />
                    </g>
                  ))}
                  <g className="bend-handle">
                    <circle className="handle-hit" cx={g.mid.x} cy={g.mid.y} r={16 / cam.z} />
                    <circle className="handle-dot" cx={g.mid.x} cy={g.mid.y} r={6 / cam.z} style={{ strokeWidth: 2 / cam.z }} />
                  </g>
                </>}
              </g>
            )
          })}
          {preview && <ArrowView a={{ id: '_preview', ...arrowLook }} g={preview} color={ink(arrowLook.color)} className="arrow-preview" />}
          {drag?.k === 'marquee' && (
            <rect className="marquee" x={Math.min(drag.a.x, drag.b.x)} y={Math.min(drag.a.y, drag.b.y)} width={Math.abs(drag.b.x - drag.a.x)} height={Math.abs(drag.b.y - drag.a.y)} />
          )}
        </svg>

        {b.arrows.map((a) => {
          const g = geos.get(a.id)
          if (!g || (!a.label && labelEdit !== a.id)) return null
          return labelEdit === a.id ? (
            <input key={a.id} className="arrow-label-ed" autoFocus defaultValue={a.label ?? ''} style={{ left: g.mid.x, top: g.mid.y }}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur() }}
              onBlur={(e) => { const v = e.target.value.trim(); if (v !== (a.label ?? '')) patchArrow(a.id, { label: v || undefined }); setLabelEdit(null) }} />
          ) : (() => {
            const size = a.labelSize ?? 14, font: FontKey = a.labelFont ?? b.textFont ?? DEFAULT_FONT, at = labelSpot(a, g, size)
            return <div key={a.id} className={'arrow-label' + (a.plain ? ' plain' : '')} data-arrow={a.id}
              style={{ left: at.x, top: at.y, fontSize: size, fontFamily: FONT_STACK[font], fontStyle: font === 'serif' ? 'italic' : 'normal', ...(a.plain ? { color: ink(a.color) } : {}) }}
              dangerouslySetInnerHTML={{ __html: arrowLabelHtml(a.label ?? '') }} />
          })()
        })}

        {cropId && (() => {
          const it = b.items.find((i) => i.id === cropId)
          if (!it || it.type !== 'image') return null
          const f = fullRect(it)
          return <img className="crop-ghost" src={it.src} alt="" draggable={false} style={{ left: f.x, top: f.y, width: f.w, height: f.h, filter: imgFilter(it) }} />
        })()}
        {b.items.map((it) => (
          <Item key={it.id} it={it} cropping={cropId === it.id} mathFollows={!!b.mathFollows} font={b.textFont ?? DEFAULT_FONT} size={b.textSize ?? DEFAULT_SIZE} handles={it.type === 'image' ? CORNER : it.type === 'math' || it.type === 'legend' ? SIDE : EDGES} graphEdit={graphEdit === it.id} on={sel.includes(it.id)} solo={one === it.id} editing={editing === it.id}
            {...cardCbs(it.id)} />
        ))}

        {/* ink lies over the cards: what one draws on a graph or a picture stays in sight (it is picked by its shape, see
            strokeAt, so this layer takes no pointer) */}
        <svg className="ink-layer ink-top" aria-hidden>
          <g className="strokes">
            {b.strokes.map((s) => <StrokeView key={s.id} s={s} color={ink(s.color)} hidden={flow?.hide.has(s.id)} />)}
            {flow && morphAt(flow.m, flow.t).map((s, i) => <path key={'flow' + i} d={strokePath(s.pts, s.size)} style={{ fill: ink(s.color) }} />)}
            {drag?.k === 'pen' && <LivePen pts={penPts} listeners={penListeners} look={{ color: penColor, size: penSize, ...penLook }} color={ink(penColor)} />}
            {drag?.k === 'shape' && <StrokeView s={{ id: '_', pts: [drag.a.x, drag.a.y, drag.b.x, drag.b.y], color: penColor, size: penSize, shape: drag.kind, ...penLook, ...(drag.kind === 'line' ? { fill: undefined } : {}) }} color={ink(penColor)} />}
          </g>
          {selStrokes.map((s) => { const r = strokeBox(s); return <rect key={'sel' + s.id} className="stroke-sel" x={r.x} y={r.y} width={r.w} height={r.h} rx={4} /> })}
          {drag?.k === 'shape' && drag.at && (() => {
            // the end sits on the graph's grid: a ring there and its place on the graph, e.g. (2, 6)
            const { p: q, gx, gy } = drag.at, z = cam.z
            const num = (v?: number) => (v == null ? '·' : String(+v.toFixed(6)).replace('-', '−'))
            return <g className="grid-snap">
              <circle cx={q.x} cy={q.y} r={5 / z} strokeWidth={1.5 / z} />
              <text x={q.x + 9 / z} y={q.y - 9 / z} fontSize={12 / z} strokeWidth={3 / z}>{`(${num(gx)}, ${num(gy)})`}</text>
            </g>
          })()}
        </svg>

        {capEdit && (() => {
          const it = b.items.find((x) => x.id === capEdit), r = rect(capEdit)
          if (!it || it.type !== 'image' || !r) return null
          return (
            <input className="cap-ed" autoFocus defaultValue={it.caption ?? ''} placeholder={tr('Caption')} style={{ left: r.x, top: r.y + r.h + 8, width: Math.max(160, r.w) }}
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur() }}
              onBlur={(e) => { const v = e.target.value.trim(); if (v !== (it.caption ?? '')) patchItem(it.id, { caption: v || undefined } as Partial<CanvasItem>); setCapEdit(null) }} />
          )
        })()}

        {sel.length > 0 && selBox && !editing && tool === 'select' && !drag && !menu && !capEdit && mode !== 'scratch' && (
          <div className={'sel-tools' + (bar.popsUp ? ' pops-up' : '') + (bar.sideRight ? ' side-right' : ' side-left')} role="toolbar" aria-label={tr('Selection')}
            style={{ '--side': `${(selBox.w * cam.z) / 2 + 16}px`, left: selBox.x + selBox.w / 2, top: bar.y, transform: `translate(-50%, ${bar.below ? '0' : '-100%'})${turn ? ` rotate(${-turn}deg)` : ''} scale(${1 / cam.z})`, transformOrigin: bar.below ? '50% 0' : '50% 100%' } as CSSProperties}>
            {textsOnly && (() => {
              const first = selTexts[0], f = fontOf(first), size = sizeOf(first)
              const same = <K extends keyof TextItem>(k: K) => selTexts.every((t) => t[k] === first[k])
              const anchor = (key: NonNullable<typeof pop>, label: string, face: ReactNode, body: () => ReactNode, cls = 'icon-btn sm') => (
                <span className="st-anchor">
                  <button className={cls + (pop === key ? ' on' : '')} title={label} aria-label={label} aria-expanded={pop === key} aria-haspopup="dialog"
                    onClick={() => setPop((p) => (p === key ? null : key))}>{face}</button>
                  {pop === key && <span className={'st-pop pop-' + key} role="dialog" aria-label={label}>{body()}</span>}
                </span>
              )
              return <>
                {selItem?.type === 'text' && <>
                  <span className="st-group">
                    <button className="icon-btn sm" title={tr('Edit text  Enter')} aria-label={tr('Edit text')} onClick={() => startEdit(selItem.id)}><Pencil size={14} strokeWidth={1.7} /></button>
                    <button className="icon-btn sm" title={tr('Copy the text')} aria-label={tr('Copy the text')} onClick={() => copyText([selItem.id])}><ClipboardCopy size={14} strokeWidth={1.7} /></button>
                  </span>
                  <span className="st-sep" />
                </>}
                <span className="st-group" role="group" aria-label={tr('Type')}>
                  {anchor('font', tr('Font'), <><span className="st-font-name" style={{ fontFamily: FONT_STACK[f] }}>{same('font') ? fontName(f) : tr('Mixed')}</span><span className="st-caret" aria-hidden>▾</span></>, () => {
                    // one list of fonts for three things: the words, the formulas, the code
                    const mathNow = first.math ?? (b.mathFollows ? 'same' : 'tex'), codeNow = first.code ?? 'mono'
                    type Row = { k: string; label: string; sample: string; family: string; head?: string }
                    const sample = fontFor === 'text' ? 'Aa Ğğ Şş İı' : fontFor === 'math' ? 'x² + y = π' : 'f(x) = x * 2'
                    // the fonts in their groups, each group under its name
                    const grouped: Row[] = FONT_GROUPS.flatMap((g) => g.keys.filter((k) => fontFor === 'text' || k !== 'mono')
                      .map((k, i) => ({ k, label: fontName(k), sample, family: FONT_STACK[k], head: i === 0 ? groupName(g.group) : undefined })))
                    const rows: Row[] = fontFor === 'text' ? grouped
                      : fontFor === 'math'
                        ? [{ k: 'tex', label: tr('Classic LaTeX'), sample, family: 'KaTeX_Math, KaTeX_Main, serif' }, { k: 'same', label: tr('Same as the text'), sample, family: FONT_STACK[f] }, ...grouped]
                        : [{ k: 'mono', label: tr('Typewriter'), sample, family: FONT_STACK.mono }, { k: 'same', label: tr('Same as the text'), sample, family: FONT_STACK[f] }, ...grouped]
                    const now = fontFor === 'text' ? (same('font') ? f : '') : fontFor === 'math' ? mathNow : codeNow
                    const choose = (k: string) => {
                      if (fontFor === 'text') patchTexts({ font: k === (b.textFont ?? DEFAULT_FONT) ? undefined : (k as FontKey) })
                      else if (fontFor === 'math') patchTexts({ math: k === (b.mathFollows ? 'same' : 'tex') ? undefined : (k as FontKey | 'tex' | 'same') })
                      else patchTexts({ code: k === 'mono' ? undefined : (k as FontKey | 'same') })
                    }
                    return <>
                      <span className="seg sm font-for" role="tablist" aria-label={tr('Font for')}>
                        {([['text', tr('Text')], ['math', tr('Formulas')], ['code', tr('Code')]] as const).map(([k, l]) => (
                          <button key={k} role="tab" aria-selected={fontFor === k} className={fontFor === k ? 'on' : ''} onClick={() => setFontFor(k)}>{l}</button>
                        ))}
                      </span>
                      <span className="font-list" role="radiogroup" aria-label={tr('Font')}>
                        {rows.map((r) => (
                          <Fragment key={r.k}>
                            {r.head && <span className="fr-head" aria-hidden>{r.head}</span>}
                            <button role="radio" aria-checked={now === r.k} className={'font-row' + (now === r.k ? ' on' : '')} onClick={() => choose(r.k)}>
                              <span className="fr-sample" style={{ fontFamily: r.family }}>{r.sample}</span><span className="fr-name">{r.label}</span>
                            </button>
                          </Fragment>
                        ))}
                      </span>
                      {fontFor === 'math' && <span className="tpos-hint">{tr('Fractions, roots and big brackets keep their LaTeX shapes')}</span>}
                      {fontFor === 'text' && <>
                        <span className="font-opts">
                          <button className={'chip' + (first.caps ? ' on' : '')} aria-pressed={!!first.caps} onClick={() => patchTexts({ caps: first.caps ? undefined : true })}>{tr('ALL CAPITALS')}</button>
                          <button className={'chip' + (first.chalky ? ' on' : '')} aria-pressed={!!first.chalky} title={tr('A grain like chalk on a board')} onClick={() => patchTexts({ chalky: first.chalky ? undefined : true })}>{tr('Chalk grain')}</button>
                        </span>
                        <button className="btn ghost sm font-default" title={tr('New and unstyled cards on this board use this font and size')}
                          onClick={() => setLook({ textFont: f === DEFAULT_FONT ? undefined : f, textSize: size === DEFAULT_SIZE ? undefined : size })}>{tr('Use for the whole board')}</button>
                      </>}
                    </>
                  }, 'btn ghost sm st-font')}
                  <span className="st-size" role="group" aria-label={tr('Text size')}>
                    <button className="icon-btn sm" title={tr('Smaller text  Ctrl Shift ,')} aria-label={tr('Smaller text')} onClick={() => resizeText(false)}><Minus size={13} strokeWidth={1.8} /></button>
                    <SizeBox value={same('size') || selTexts.length === 1 ? size : null} onSet={(v) => patchTexts({ size: v })} />
                    <button className="icon-btn sm" title={tr('Bigger text  Ctrl Shift .')} aria-label={tr('Bigger text')} onClick={() => resizeText(true)}><Plus size={13} strokeWidth={1.8} /></button>
                  </span>
                  {anchor('ink', tr('Text colour'), <span className="st-ink" style={{ '--ink': first.ink ? ink(first.ink) : 'var(--t1)' } as CSSProperties}>A</span>, () => <span className="ink-grid">
                    <button className={'btn ghost sm' + (!first.ink ? ' on' : '')} aria-pressed={!first.ink} onClick={() => patchTexts({ ink: undefined })}>{tr('Automatic')}</button>
                    <span className="ink-row">
                      {INKS.map((c) => <button key={c} className={'ink-sw' + (first.ink === c ? ' on' : '')} style={{ background: ink(c) }} aria-label={tr('Ink {c}', { c })} onClick={() => patchTexts({ ink: c })} />)}
                      <ColorPick className="ink-sw" value={isHex(first.ink) ? first.ink : undefined} label={tr('Ink: your own colour')} onPick={(c) => patchTexts({ ink: c }, 'tink')} />
                    </span>
                  </span>)}
                </span>
                <span className="st-sep" />
                <span className="st-group">
                  {anchor('card', tr('Card colour'), <span className={'tone-sw ' + (isHex(first.tone) ? 'cpick on' : 't-' + (first.tone ?? 'sheet'))} style={isHex(first.tone) ? ({ '--cp': first.tone } as CSSProperties) : undefined} />, () => <span className="ink-row">
                    {TONES.map((t) => (
                      <button key={t} className={'tone-sw t-' + t + ((first.tone ?? 'sheet') === t ? ' on' : '')} aria-label={tr('Card colour {c}', { c: t })} title={t}
                        onClick={() => patchTexts({ tone: t })} />
                    ))}
                    <ColorPick className="tone-sw" value={isHex(first.tone) ? first.tone : undefined} label={tr('Card colour: your own')} onPick={(c) => patchTexts({ tone: c }, 'tone')} />
                  </span>)}
                  {anchor('pos', tr('Text position in the card'), first.align === 'center' ? <TextAlignCenter size={14} strokeWidth={1.7} /> : first.align === 'right' ? <TextAlignEnd size={14} strokeWidth={1.7} />
                    : first.align === 'justify' ? <TextAlignJustify size={14} strokeWidth={1.7} /> : <TextAlignStart size={14} strokeWidth={1.7} />, () => <>
                    <span className="tpos-grid">
                      {(['top', 'middle', 'bottom'] as const).flatMap((v) => (['left', 'center', 'right'] as const).map((h) => {
                        const on = (first.valign ?? 'top') === v && (first.align === 'justify' ? 'left' : first.align ?? 'left') === h
                        const label = ({ topleft: tr('Top left'), topcenter: tr('Top centre'), topright: tr('Top right'), middleleft: tr('Middle left'), middlecenter: tr('Centre'),
                          middleright: tr('Middle right'), bottomleft: tr('Bottom left'), bottomcenter: tr('Bottom centre'), bottomright: tr('Bottom right') })[v + h]
                        return (
                          <button key={v + h} className={'tpos' + (on ? ' on' : '')} title={label} aria-label={label} aria-pressed={on}
                            onClick={() => patchTexts({ align: first.align === 'justify' && h === 'left' ? 'justify' : h, valign: v === 'top' ? undefined : v })}>
                            <i className={`tp-${v} tp-${h}`} /></button>
                        )
                      }))}
                    </span>
                    <button className={'btn ghost sm tpos-just' + (first.align === 'justify' ? ' on' : '')} aria-pressed={first.align === 'justify'}
                      onClick={() => patchTexts({ align: first.align === 'justify' ? 'left' : 'justify' })}>
                      <TextAlignJustify size={13} strokeWidth={1.7} />{tr('Justify')}</button>
                    {(first.valign && !first.sized) && <span className="tpos-hint">{tr('Make the card taller to see it move down')}</span>}
                  </>)}
                  {anchor('rot', tr('Turn'), <RotateCw size={14} strokeWidth={1.7} />, () => <RotPanel rot={first.rot ?? 0} onRot={setRot} />)}
                  {selTexts.some((t) => t.sized) && <button className="icon-btn sm" title={tr('Fit to the text')} aria-label={tr('Fit to the text')} onClick={() => patchTexts({ sized: undefined })}><ChevronsDownUp size={14} strokeWidth={1.7} /></button>}
                </span>
              </>
            })()}
            {selItem?.type === 'image' && cropId === selItem.id && (
              <span className="st-group">
                <span className="st-l">{tr('Drag the edges to crop; drag the picture to move it inside')}</span>
                {selItem.crop && <button className="btn ghost sm" onClick={() => resetCrop(selItem.id)}>{tr('Whole picture')}</button>}
                <button className="btn primary sm" onClick={() => setCropId(null)}>{tr('Done')}</button>
              </span>
            )}
            {selItem?.type === 'image' && cropId !== selItem.id && (
              <span className="st-group">
                <button className="icon-btn sm" title={tr('Crop')} aria-label={tr('Crop')} onClick={() => startCrop(selItem.id)}><Crop size={14} strokeWidth={1.7} /></button>
                <span className="st-anchor st-beside">
                  <button className={'icon-btn sm' + (pop === 'img' || IMAGE_LOOK_KEYS.some((k) => selItem[k] !== undefined) ? ' on' : '')} title={tr('How the picture looks')} aria-label={tr('How the picture looks')}
                    aria-expanded={pop === 'img'} onClick={() => setPop((p) => (p === 'img' ? null : 'img'))}><Palette size={14} strokeWidth={1.7} /></button>
                  {pop === 'img' && <span className="st-pop pop-img" role="dialog" aria-label={tr('How the picture looks')}><ImageLook it={selItem} onPatch={(p, merge) => patchImage(selItem.id, p, merge)} /></span>}
                </span>
                <button className="icon-btn sm" title={selItem.caption ? tr('Edit caption') : tr('Add caption')} aria-label={selItem.caption ? tr('Edit caption') : tr('Add caption')} onClick={() => setCapEdit(selItem.id)}><Captions size={14} strokeWidth={1.7} /></button>
                <span className="st-anchor">
                  <button className={'icon-btn sm' + (pop === 'rot' ? ' on' : '')} title={tr('Turn')} aria-label={tr('Turn')} aria-expanded={pop === 'rot'} onClick={() => setPop((p) => (p === 'rot' ? null : 'rot'))}><RotateCw size={14} strokeWidth={1.7} /></button>
                  {pop === 'rot' && <span className="st-pop pop-rot" role="dialog" aria-label={tr('Turn')}><RotPanel rot={selItem.rot ?? 0} onRot={setRot} /></span>}
                </span>
              </span>
            )}
            {selItem?.type === 'scene' && (
              <span className="st-group">
                <button className="btn ghost sm" onClick={() => setGraphEdit(selItem.id)}><Pencil size={13} strokeWidth={1.8} />{tr('Edit scene')}</button>
              </span>
            )}
            {selItem?.type === 'graph' && (
              <span className="st-group">
                <button className="btn ghost sm" onClick={() => setGraphEdit(selItem.id)}><Pencil size={13} strokeWidth={1.8} />{tr('Edit graph')}</button>
                <GraphLookMenu look={selItem.look} onLook={(look) => {
                  // dragging one slider is one undo step; another setting starts a new one
                  const before = selItem.look ?? {}, after = look ?? {}
                  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k as keyof typeof before] !== after[k as keyof typeof after]).sort().join(',')
                  patchItem(selItem.id, { look } as Partial<CanvasItem>, 'glook:' + changed + ':')
                }} />
              </span>
            )}
            {inkOnly && (
              <span className="st-group" role="group" aria-label={tr('Ink')}>
                {INKS.map((c) => {
                  const on = [...selStrokes, ...selArrows].every((x) => (x.color ?? 'ink') === c)
                  return <button key={c} className={'ink-sw' + (on ? ' on' : '')} style={{ background: ink(c) }} aria-label={tr('Ink {c}', { c })} onClick={() => restyleInk({ color: c })} />
                })}
                <ColorPick className="ink-sw" value={[selStrokes[0]?.color, selArrows[0]?.color].find(isHex)} label={tr('Ink: your own colour')} onPick={(c) => restyleInk({ color: c }, 'ink-color')} />
              </span>
            )}
            {selStrokes.length > 0 && selStrokes.length === sel.length && <>
              <span className="st-sep" />
              <span className="st-group">
                <span className="st-anchor st-beside">
                  <button className={'icon-btn sm' + (pop === 'stroke' || INK_LOOK_KEYS.some((k) => selStrokes[0][k] !== undefined) ? ' on' : '')} title={tr('Line style')} aria-label={tr('Line style')}
                    aria-expanded={pop === 'stroke'} onClick={() => setPop((p) => (p === 'stroke' ? null : 'stroke'))}><Paintbrush size={14} strokeWidth={1.7} /></button>
                  {pop === 'stroke' && <span className="st-pop pop-img" role="dialog" aria-label={tr('Line style')}>
                    <InkStyle look={selStrokes[0]} shapes={selStrokes.some((x) => x.shape === 'rect' || x.shape === 'ellipse')} onLook={patchStrokes} />
                  </span>}
                </span>
              </span>
            </>}
            {selStrokes.length > 0 && inkOnly && <>
              <span className="st-sep" />
              <span className="st-group" role="group" aria-label={tr('Pen size')}>
                {SIZES.map((z) => (
                  <button key={z} className={'size-sw' + (selStrokes.every((s) => s.size === z) ? ' on' : '')} aria-label={tr('Pen size {s}', { s: z })} title={tr('Pen size {s}', { s: z })}
                    onClick={() => restyleInk({ size: z })}><i style={{ width: Math.min(14, z + 2), height: Math.min(14, z + 2) }} /></button>
                ))}
              </span>
            </>}
            {selArrows.length > 0 && selArrows.length === sel.length && <>
              <span className="st-sep" />
              <span className="st-group">
                <span className="st-anchor st-beside">
                  <button className={'icon-btn sm' + (pop === 'arrow' ? ' on' : '')} title={tr('Arrow style')} aria-label={tr('Arrow style')} aria-expanded={pop === 'arrow'}
                    onClick={() => setPop((p) => (p === 'arrow' ? null : 'arrow'))}><Paintbrush size={14} strokeWidth={1.7} /></button>
                  {pop === 'arrow' && <span className="st-pop pop-img" role="dialog" aria-label={tr('Arrow style')}>
                    <ArrowStyle look={selArrows[0]} onLook={patchArrows} fontName={fontName} groupName={groupName} />
                  </span>}
                </span>
              </span>
            </>}
            {selArrow && <>
              <span className="st-sep" />
              <span className="st-group">
                <button className="btn ghost sm" onClick={() => setLabelEdit(selArrow.id)}>{tr('Label')}</button>
                <button className="btn ghost sm" onClick={() => patchArrow(selArrow.id, { bend: (selArrow.bend ?? 0.12) ? 0 : 0.12 })}>{(selArrow.bend ?? 0.12) ? tr('Straight') : tr('Curved')}</button>
                <button className="icon-btn sm" title={tr('Reverse the arrow')} aria-label={tr('Reverse the arrow')} onClick={() => reverseArrows([selArrow.id])}><ArrowLeftRight size={14} strokeWidth={1.7} /></button>
              </span>
              {'item' in selArrow.from && 'item' in selArrow.to && <span className="st-hint">{tr('Tied to two cards: drag an end to move it')}</span>}
            </>}
            {placeable.length > 1 && <>
              {!inkOnly && <span className="st-sep st-lead" />}
              <span className="st-group" role="group" aria-label={tr('Align')}>
                {([['left', AlignStartVertical, tr('Align left edges')], ['hcenter', AlignCenterVertical, tr('Align centres across')], ['right', AlignEndVertical, tr('Align right edges')],
                  ['top', AlignStartHorizontal, tr('Align top edges')], ['vmiddle', AlignCenterHorizontal, tr('Align middles down')], ['bottom', AlignEndHorizontal, tr('Align bottom edges')]] as const).map(([how, Icon, label]) => (
                  <button key={how} className="icon-btn sm" title={label} aria-label={label} onClick={() => align(placeable, how)}><Icon size={14} strokeWidth={1.7} /></button>
                ))}
              </span>
            </>}
            <span className="st-sep" />
            <span className="st-group">
              {askable && (
                <button className="btn sm st-ask" title={tr('Ask the coach about what is selected')} onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); askAbout(sel, r.left, r.bottom + 8) }}>
                  <MessageSquareText size={14} strokeWidth={1.7} />{tr('Ask about this')}</button>
              )}
              {!(selArrows.length === sel.length) && (
                <button className="icon-btn sm" title={tr('Duplicate  Ctrl D')} aria-label={tr('Duplicate')} onClick={() => duplicate(sel)}><Copy size={14} strokeWidth={1.7} /></button>
              )}
              <button className="icon-btn sm" title={tr('Delete')} aria-label={tr('Delete')} onClick={() => remove(sel)}><Trash2 size={14} strokeWidth={1.7} /></button>
              <button className="icon-btn sm" title={tr('More')} aria-label={tr('More')} aria-haspopup="menu"
                onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4, at: { x: selBox.x, y: selBox.y + selBox.h + 24 } }) }}>
                <Ellipsis size={14} strokeWidth={1.7} /></button>
            </span>
          </div>
        )}
      </div>
      </div>

      {b.items.length === 0 && b.strokes.length === 0 && mode !== 'scratch' && (
        <div className="board-empty">
          {live === 'block' ? tr('Double-click for a text card · T text · G graph · A arrow · P pen') : <>{tr('Double-click anywhere to write.')}<br />{tr('T text · G graph · I image · A arrow · P pen. Maths goes in $…$.')}</>}
        </div>
      )}

      {toolbar && (
        <div className={'board-tools' + (dockTo ? ' moving' : '')} role="toolbar" aria-orientation={upright ? 'vertical' : 'horizontal'} aria-label={tr('Board tools')} onPointerDown={(e) => e.stopPropagation()}>
          {docked && (
            <button className={'tool grip' + (dockOpen ? ' on' : '')} onPointerDown={gripDown} aria-expanded={dockOpen} aria-label={tr('Move the toolbar')}
              title={tr('Move the toolbar: drag it to an edge or a corner, or click to pick a place')}>
              {upright ? <GripHorizontal size={16} strokeWidth={1.7} /> : <GripVertical size={16} strokeWidth={1.7} />}</button>
          )}
          {tools.map((x) => (
            <button key={x.t} className={'tool' + (tool === x.t ? ' on' : '')} title={`${x.label}  ${x.key}`} aria-label={x.label} aria-pressed={tool === x.t}
              onClick={() => (x.t === 'image' ? pickImage() : setTool(x.t))}>{x.icon}</button>
          ))}
          {tool === 'arrow' && (
            <span className="pen-opts">
              {INKS.map((c) => <button key={c} className={'ink-sw' + ((arrowLook.color ?? 'ink') === c ? ' on' : '')} style={{ background: ink(c) }} aria-label={tr('Ink {c}', { c })} onClick={() => setArrowLook({ color: c })} />)}
              <ColorPick className="ink-sw" value={isHex(arrowLook.color) ? arrowLook.color : undefined} label={tr('Ink: your own colour')} onPick={(c) => setArrowLook({ color: c })} />
              <button className={'tool' + (inkOpen ? ' on' : '')} aria-expanded={inkOpen} aria-label={tr('Arrow style')} title={tr('Arrow style: heads, width, by hand, line, label')}
                onClick={() => { setLookOpen(false); setInkOpen((o) => !o) }}><Paintbrush size={16} strokeWidth={1.7} /></button>
            </span>
          )}
          {(tool === 'pen' || tool === 'shape') && (
            <span className="pen-opts">
              {tool === 'shape' && <>
                {([['line', Slash, tr('Line')], ['rect', Square, tr('Box')], ['ellipse', Circle, tr('Ellipse')]] as const).map(([k, Icon, l]) => (
                  <button key={k} className={'tool shape-k' + (shapeKind === k ? ' on' : '')} aria-pressed={shapeKind === k} title={l} aria-label={l} onClick={() => setShapeKind(k)}><Icon size={15} strokeWidth={1.8} /></button>
                ))}
                <span className="tool-sep" />
              </>}
              {INKS.map((c) => <button key={c} className={'ink-sw' + (penColor === c ? ' on' : '')} style={{ background: ink(c) }} aria-label={tr('Ink {c}', { c })} onClick={() => setPenColor(c)} />)}
              <ColorPick className="ink-sw" value={isHex(penColor) ? penColor : undefined} label={tr('Ink: your own colour')} onPick={setPenColor} />
              {SIZES.map((s) => <button key={s} className={'size-sw' + (penSize === s ? ' on' : '')} aria-label={tr('Pen size {s}', { s })} onClick={() => setPenSize(s)}><i style={{ width: s + 2, height: s + 2 }} /></button>)}
              <button className={'tool' + (inkOpen || INK_LOOK_KEYS.some((k) => penLook[k] !== undefined) ? ' on' : '')} aria-expanded={inkOpen} aria-label={tr('Line style')}
                title={tr('Line style: dashed, dotted, glow, chalk, highlighter')} onClick={() => { setLookOpen(false); setInkOpen((o) => !o) }}><Paintbrush size={16} strokeWidth={1.7} /></button>
              {tool === 'pen' && <button className={'tool tidy' + (tidy ? ' on' : '')} onClick={toggleTidy} aria-pressed={tidy} aria-label={tr('Tidy handwriting')}
                title={tr('Tidy handwriting: each digit and sign is redrawn neatly as you lift the pen. Ctrl Z brings back what you wrote.')}>
                <WandSparkles size={16} strokeWidth={1.7} /></button>}
            </span>
          )}
          <span className="tool-sep" />
          {mode !== 'scratch' && (
            <button className={'tool' + (full ? ' on' : '')} aria-pressed={!!full} aria-label={full ? tr('Leave full screen') : tr('Full screen')}
              title={full ? tr('Leave full screen  Esc') : tr('Full screen  F')} onClick={toggleFull}>
              {full ? <Minimize2 size={17} strokeWidth={1.7} /> : <Maximize2 size={17} strokeWidth={1.7} />}</button>
          )}
          {split && (
            <button className={'tool' + (splitOpen ? ' on' : '')} aria-expanded={splitOpen} aria-label={tr('Split the page')} title={tr('Split the page: see one part of the board while you write in another')}
              onClick={() => { setLookOpen(false); setInkOpen(false); setExportOpen(false); setDockOpen(false); setSplitOpen((o) => !o) }}>
              <LayoutGrid size={17} strokeWidth={1.7} /></button>
          )}
          {mode !== 'scratch' && (
            <button className={'tool' + (exportOpen ? ' on' : '')} aria-expanded={exportOpen} aria-label={tr('Export as a picture')} title={tr('Export as a picture (PNG, SVG)  Ctrl Shift E')}
              onClick={() => { setLookOpen(false); setInkOpen(false); setExp((x) => ({ ...x, area: sel.length && x.area === 'all' ? 'selection' : x.area })); setExportOpen((o) => !o) }}>
              <ImageDown size={17} strokeWidth={1.7} /></button>
          )}
          {mode !== 'scratch' && (
            <button className={'tool' + (lookOpen ? ' on' : '')} aria-expanded={lookOpen} aria-label={tr('Board look')} title={tr('Board look: paper or blackboard, its colour and lines')}
              onClick={() => { setInkOpen(false); setExportOpen(false); setDockOpen(false); setLookOpen((o) => !o) }}>
              <Presentation size={17} strokeWidth={1.7} /></button>
          )}
          <button className="tool" onClick={undo} disabled={!hx.past.length} title={tr('Undo  Ctrl Z')} aria-label={tr('Undo')}><Undo2 size={17} strokeWidth={1.7} /></button>
          <button className="tool" onClick={redo} disabled={!hx.future.length} title={tr('Redo  Ctrl Shift Z')} aria-label={tr('Redo')}><Redo2 size={17} strokeWidth={1.7} /></button>
          {mode === 'scratch'
            ? <button className="tool danger" onClick={() => commit({ ...b, strokes: [] })} disabled={!b.strokes.length} title={tr('Clear the paper')} aria-label={tr('Clear the paper')}><Trash2 size={17} strokeWidth={1.7} /></button>
            : sel.length || (!b.items.length && !b.strokes.length && !b.arrows.length)
              ? <button className="tool" onClick={() => remove(sel)} disabled={!sel.length} title={tr('Remove the selection')} aria-label={tr('Remove the selection')}><Trash2 size={17} strokeWidth={1.7} /></button>
              : <button className="tool danger" onClick={clearAll} title={tr('Clear the page (Ctrl Z brings it back)')} aria-label={tr('Clear the page')}><Trash2 size={17} strokeWidth={1.7} /></button>}
          <button className="tool zoom mono" onClick={() => setCam((c) => ({ ...c, z: 1 }))} title={tr('Back to 100 %')}>{Math.round(cam.z * 100)}%</button>
          {turn !== 0 && (
            <button className="tool zoom mono turn-chip" onClick={() => setTurn(0)} title={tr('The view is turned {d}°: click to straighten it', { d: turn })} aria-label={tr('Straighten the view')}>
              <RotateCw size={12} strokeWidth={1.8} style={{ transform: `rotate(${turn}deg)` }} />{turn}°</button>
          )}
        </div>
      )}
      {toolbar && dockTo && <div className={'dock-ghost g-' + dockTo} aria-hidden />}
      {toolbar && docked && dockOpen && (
        <div className="board-look dock-pick" role="dialog" aria-label={tr('Toolbar place')} onPointerDown={(e) => e.stopPropagation()}>
          <div className="bl-h">{tr('Toolbar place')}</div>
          <div className="dp-grid">
            {(['top-left', 'top', 'top-right', 'left', null, 'right', 'bottom-left', 'bottom', 'bottom-right'] as (Dock | null)[]).map((d, i) => d ? (
              <button key={d} className={'dp-cell' + (dock === d ? ' on' : '')} aria-pressed={dock === d} aria-label={tr(DOCK_LABEL[d])} title={tr(DOCK_LABEL[d])}
                onClick={() => { setDock(d); setDockOpen(false) }}><i className={'dp-bar b-' + d} /></button>
            ) : <span key={i} className="dp-mid">{tr('or drag the grip')}</span>)}
          </div>
        </div>
      )}
      {toolbar && split && splitOpen && (
        <div className="board-look split-pick" role="dialog" aria-label={tr('Split the page')} onPointerDown={(e) => e.stopPropagation()}>
          <div className="bl-h">{tr('Split the page')}</div>
          <div className="sp-grid">
            {[1, 2, 3, 4].map((n) => (
              <button key={n} className={'dp-cell sp-cell' + (split.n === n ? ' on' : '')} aria-pressed={split.n === n}
                aria-label={n === 1 ? tr('One view') : tr('{n} views', { n })} title={n === 1 ? tr('One view') : tr('{n} views', { n })}
                onClick={() => { split.set(n); setSplitOpen(false) }}>
                <i className={'sp-mini n' + n}>{Array.from({ length: n }, (_, k) => <b key={k} />)}</i>
              </button>
            ))}
          </div>
          <p className="sp-note">{tr('Each view moves, zooms and turns on its own; what you write shows in all of them. Drag the line between views to resize them.')}</p>
        </div>
      )}
      {toolbar && exportOpen && mode !== 'scratch' && (
        <div className="board-look board-export" role="dialog" aria-label={tr('Export as a picture')} onPointerDown={(e) => e.stopPropagation()}>
          <div className="bl-h">{tr('Export as a picture')}</div>
          <span className="ink-style">
            <span className="il-line">
              <span>{tr('What')}</span>
              <span className="glook-seg">
                {([['all', tr('Everything')], ['view', tr('What is in view')], ['selection', tr('The selection')]] as const).map(([v, l]) => (
                  <button key={v} className={'btn ghost sm' + (exp.area === v ? ' on' : '')} aria-pressed={exp.area === v} aria-disabled={v === 'selection' && !sel.length}
                    onClick={() => setExp((x) => ({ ...x, area: v }))}>{l}</button>
                ))}
              </span>
            </span>
            <span className="il-line">
              <span>{tr('Format')}</span>
              <span className="glook-seg">
                {(['png', 'svg'] as const).map((v) => <button key={v} className={'btn ghost sm' + (exp.format === v ? ' on' : '')} aria-pressed={exp.format === v} onClick={() => setExp((x) => ({ ...x, format: v }))}>{v.toUpperCase()}</button>)}
              </span>
            </span>
            {exp.format === 'png' && <span className="il-line">
              <span>{tr('Size')}</span>
              <span className="glook-seg">
                {[1, 2, 3].map((v) => <button key={v} className={'btn ghost sm' + (exp.scale === v ? ' on' : '')} aria-pressed={exp.scale === v} onClick={() => setExp((x) => ({ ...x, scale: v }))}>{v}×</button>)}
              </span>
            </span>}
            <span className="il-line">
              <span>{tr('Background')}</span>
              <span className="glook-seg">
                <button className={'btn ghost sm' + (!exp.transparent ? ' on' : '')} aria-pressed={!exp.transparent} onClick={() => setExp((x) => ({ ...x, transparent: false }))}>{tr('The board')}</button>
                <button className={'btn ghost sm' + (exp.transparent ? ' on' : '')} aria-pressed={exp.transparent} onClick={() => setExp((x) => ({ ...x, transparent: true }))}>{tr('See-through')}</button>
              </span>
            </span>
            {exp.format === 'svg' && <span className="tpos-hint">{tr('The SVG holds the board as a web page: it opens in browsers, not every drawing program reads it')}</span>}
            <span className="bl-actions">
              <button className="btn primary sm" aria-busy={exporting} onClick={() => makePicture('file')}>{exporting ? tr('Making…') : tr('Save')}</button>
              <button className="btn ghost sm" onClick={() => makePicture('clipboard')}>{tr('Copy as a picture')}</button>
            </span>
          </span>
        </div>
      )}
      {toolbar && inkOpen && tool === 'arrow' && (
        <div className="board-look board-ink" role="dialog" aria-label={tr('Arrow style')} onPointerDown={(e) => e.stopPropagation()}>
          <div className="bl-h">{tr('Style for the arrows you draw next')}</div>
          <ArrowStyle look={arrowLook} onLook={(p) => setArrowLook(p)} fontName={fontName} groupName={groupName} />
        </div>
      )}
      {toolbar && inkOpen && (tool === 'pen' || tool === 'shape') && (
        <div className="board-look board-ink" role="dialog" aria-label={tr('Line style')} onPointerDown={(e) => e.stopPropagation()}>
          <div className="bl-h">{tr('Line style for what you draw next')}</div>
          <InkStyle look={penLook} shapes={tool === 'shape'} onLook={(p) => setPenLook(p)} />
        </div>
      )}
      {toolbar && lookOpen && mode !== 'scratch' && (
        <div className="board-look" role="dialog" aria-label={tr('Board look')} onPointerDown={(e) => e.stopPropagation()}>
          <div className="bl-h">{tr('Background')}</div>
          <div className="bl-row">
            {(['paper', ...CHALK_BGS] as const).map((c) => {
              const on = c === 'paper' ? tone === 'theme' : chalk && !isHex(b.bg) && (b.bg ?? 'black') === c
              return (
                <button key={c} className={'bl-bg bg-' + c + (on ? ' on' : '')} aria-pressed={on} title={bgName(c)} aria-label={bgName(c)}
                  onClick={() => setLook(c === 'paper' ? { look: undefined, bg: undefined } : { look: 'chalk', bg: c === 'black' ? undefined : c })}>
                  <span>{bgName(c)}</span></button>
              )
            })}
            <ColorPick className={'bl-bg bg-own' + (isHex(b.bg) && !isDark(b.bg) ? ' light' : '')} value={isHex(b.bg) ? b.bg : undefined} label={tr('Background: your own colour')}
              onPick={(c) => setLook({ bg: c, look: isDark(c) ? 'chalk' : undefined }, 'bg')}><span>{tr('Your own')}</span></ColorPick>
          </div>

          <div className="bl-h">{tr('Lines')}</div>
          <div className="bl-row">
            {GRIDS.map((g) => (
              <button key={g} className={'bl-grid g-' + g + (grid === g ? ' on' : '')} aria-pressed={grid === g} title={gridName(g)} aria-label={gridName(g)}
                onClick={() => setLook({ grid: g === (chalk ? 'major' : 'dots') ? undefined : g })}><i /></button>
            ))}
          </div>
          {grid !== 'none' && (
            <div className="bl-fine">
              <span className="bl-l">{tr('Line colour')}</span>
              <span className="bl-ctl">
                <button className={'btn ghost sm' + (!isHex(b.gridColor) ? ' on' : '')} aria-pressed={!isHex(b.gridColor)} onClick={() => setLook({ gridColor: undefined })}>{tr('Automatic')}</button>
                <ColorPick className="ink-sw" value={isHex(b.gridColor) ? b.gridColor : undefined} label={tr('Line colour: your own')} onPick={(c) => setLook({ gridColor: c }, 'grid-color')} />
              </span>
              <label className="bl-l" htmlFor={'bl-a-' + uidRef.current}>{tr('Line strength')}</label>
              <span className="bl-ctl">
                <input id={'bl-a-' + uidRef.current} type="range" min={1} max={40} step={1} value={Math.round((b.gridAlpha ?? defaultAlpha(tone)) * 100)}
                  onChange={(e) => setLook({ gridAlpha: Number(e.target.value) / 100 }, 'grid-alpha')} />
                <span className="mono bl-v">{Math.round((b.gridAlpha ?? defaultAlpha(tone)) * 100)}%</span>
              </span>
              <label className="bl-l" htmlFor={'bl-s-' + uidRef.current}>{tr('Square size')}</label>
              <span className="bl-ctl">
                <input id={'bl-s-' + uidRef.current} type="range" min={8} max={96} step={2} value={b.gridSize ?? GRID_SIZE}
                  onChange={(e) => setLook({ gridSize: Number(e.target.value) === GRID_SIZE ? undefined : Number(e.target.value) }, 'grid-size')} />
                <span className="mono bl-v">{b.gridSize ?? GRID_SIZE}px</span>
              </span>
            </div>
          )}

          <div className="bl-h">{tr('Text on this board')}</div>
          {FONT_GROUPS.map((g) => (
            <div key={g.group} className="bl-row bl-fonts">
              <span className="bl-fg">{groupName(g.group)}</span>
              {g.keys.map((k) => (
                <button key={k} className={'chip' + ((b.textFont ?? DEFAULT_FONT) === k ? ' on' : '')} aria-pressed={(b.textFont ?? DEFAULT_FONT) === k} style={{ fontFamily: FONT_STACK[k] }}
                  onClick={() => setLook({ textFont: k === DEFAULT_FONT ? undefined : k })}>{fontName(k)}</button>
              ))}
            </div>
          ))}
          <div className="bl-row bl-sub">
            <button className={'chip' + (b.mathFollows ? ' on' : '')} aria-pressed={!!b.mathFollows} title={tr('Cards write their formulas in their own font, not the classic LaTeX one')}
              onClick={() => setLook({ mathFollows: b.mathFollows ? undefined : true })}>{tr('Formulas in the same font')}</button>
          </div>
          <div className="bl-fine">
            <label className="bl-l" htmlFor={'bl-t-' + uidRef.current}>{tr('Text size')}</label>
            <span className="bl-ctl">
              <input id={'bl-t-' + uidRef.current} type="range" min={10} max={64} step={1} value={b.textSize ?? DEFAULT_SIZE}
                onChange={(e) => setLook({ textSize: Number(e.target.value) === DEFAULT_SIZE ? undefined : Number(e.target.value) }, 'text-size')} />
              <span className="mono bl-v">{b.textSize ?? DEFAULT_SIZE}px</span>
            </span>
          </div>

          <div className="bl-h">{tr('Decoration')}</div>
          <div className="bl-row">
            {([['patches', tr('Lines in patches'), tr('The ruling shows in cloudy patches and fades out between them, like a grid half wiped off')],
              ['dust', tr('Chalk dust'), tr('Faint smudges of wiped-off chalk')],
              ['vignette', tr('Dark edges'), tr('The edges of the board darken a little')]] as const).map(([k, label, hint]) => (
              <button key={k} className={'chip' + (b[k] ? ' on' : '')} aria-pressed={!!b[k]} title={hint} onClick={() => setLook({ [k]: b[k] ? undefined : true })}>{label}</button>
            ))}
          </div>
          <button className="btn ghost sm bl-reset" aria-disabled={!LOOK_KEYS.some((k) => b[k] !== undefined)}
            onClick={() => setLook(Object.fromEntries(LOOK_KEYS.map((k) => [k, undefined])))}>{tr('Back to plain paper')}</button>
        </div>
      )}
      {menu && createPortal(
        <BoardMenu x={menu.x} y={menu.y} onClose={() => { setMenu(null); box.current?.focus({ preventScroll: true }) }}>
          {(close) => {
            const go = (f: () => void) => () => { close(); f() }
            const item = (icon: ReactNode, label: string, f: () => void, kbd?: string, danger?: boolean) => (
              <button key={label} role="menuitem" className={danger ? 'danger' : undefined} onClick={go(f)}>{icon}<span className="bm-l">{label}</span>{kbd && <kbd className="bm-k">{kbd}</kbd>}</button>
            )
            const sep = (k: string) => <div key={k} className="bm-sep" role="separator" />
            const I = { size: 14, strokeWidth: 1.6 }
            if (!sel.length) return [
              boardClip && item(<ClipboardPaste {...I} />, tr('Paste here'), () => paste(menu.at), 'Ctrl V'),
              item(<Type {...I} />, tr('Text card here'), () => { const it: CanvasItem = { id: uid(), type: 'text', md: '', x: Math.round(menu.at.x), y: Math.round(menu.at.y), w: 260, h: 60, tone: cardTone }; commit({ ...b, items: [...b.items, it] }); setSel([it.id]); startEdit(it.id, true) }, 'T'),
              item(<ChartSpline {...I} />, tr('Graph here'), () => add({ id: uid(), type: 'graph', fns: STARTER, x: Math.round(menu.at.x), y: Math.round(menu.at.y), w: 640, h: 320 }), 'G'),
              item(<Rotate3d {...I} />, tr('3D scene here'), () => add({ id: uid(), type: 'scene', src: SCENE_STARTER, x: Math.round(menu.at.x), y: Math.round(menu.at.y), w: 520, h: 380 }), 'D'),
              item(<ImagePlus {...I} />, tr('Image here'), () => pickImage(menu.at), 'I'),
              sep('s1'),
              item(<SquareDashedMousePointer {...I} />, tr('Select all'), selectAll, 'Ctrl A'),
              item(<Presentation {...I} />, tr('Board look…'), () => setLookOpen(true)),
              (b.items.length > 0 || b.strokes.length > 0) && item(<Expand {...I} />, tr('Fit everything in view'), fitAll, 'Shift 1'),
              (b.items.length > 0 || b.strokes.length > 0) && item(<ImageDown {...I} />, tr('Export as a picture…'), () => { setExp((x) => ({ ...x, area: 'all' })); setExportOpen(true) }, 'Ctrl Shift E'),
              item(full ? <Minimize2 {...I} /> : <Maximize2 {...I} />, full ? tr('Leave full screen') : tr('Full screen'), toggleFull, 'F'),
              sep('s2'),
              item(<RotateCcw {...I} />, tr('Turn the view left'), () => setTurn(turn - 15), 'Shift R'),
              item(<RotateCw {...I} />, tr('Turn the view right'), () => setTurn(turn + 15), 'R'),
              turn !== 0 && item(<Compass {...I} />, tr('Straighten the view'), () => setTurn(0)),
              (b.items.length > 0 || b.strokes.length > 0 || b.arrows.length > 0) && sep('s3'),
              (b.items.length > 0 || b.strokes.length > 0 || b.arrows.length > 0) && item(<Trash2 {...I} />, tr('Clear the page'), clearAll, undefined, true),
            ]
            const text = selItem?.type === 'text' ? selItem : null
            return [
              text && item(<Pencil {...I} />, tr('Edit text'), () => startEdit(text.id), 'Enter'),
              text && item(<ClipboardCopy {...I} />, tr('Copy the text'), () => copyText([text.id])),
              text && item(<TextAlignStart {...I} />, tr('Text position in the card'), () => setPop('pos')),
              text && item(<Plus {...I} />, tr('Bigger text'), () => resizeText(true), 'Ctrl Shift .'),
              text && item(<Minus {...I} />, tr('Smaller text'), () => resizeText(false), 'Ctrl Shift ,'),
              text?.sized && item(<ChevronsDownUp {...I} />, tr('Fit to the text'), () => patchItem(text.id, { sized: undefined } as Partial<CanvasItem>)),
              selItem?.type === 'image' && item(<Crop {...I} />, tr('Crop'), () => startCrop(selItem.id)),
              selItem?.type === 'image' && selItem.crop && item(<Crop {...I} />, tr('Whole picture'), () => resetCrop(selItem.id)),
              selItem?.type === 'image' && item(<Palette {...I} />, tr('How the picture looks…'), () => setPop('img')),
              selItem?.type === 'image' && item(<Captions {...I} />, selItem.caption ? tr('Edit caption') : tr('Add caption'), () => setCapEdit(selItem.id)),
              selItem?.type === 'image' && item(<ImageUp {...I} />, tr('Replace the picture…'), () => replaceImage(selItem.id)),
              selItem?.type === 'graph' && item(<Pencil {...I} />, tr('Edit graph'), () => setGraphEdit(selItem.id)),
              selItem?.type === 'scene' && item(<Pencil {...I} />, tr('Edit scene'), () => setGraphEdit(selItem.id)),
              selArrow && item(<Type {...I} />, tr('Label'), () => setLabelEdit(selArrow.id)),
              selArrow && item(<MoveUpRight {...I} />, (selArrow.bend ?? 0.12) ? tr('Straight') : tr('Curved'), () => patchArrow(selArrow.id, { bend: (selArrow.bend ?? 0.12) ? 0 : 0.12 })),
              selArrows.length > 0 && item(<ArrowLeftRight {...I} />, tr('Reverse the arrow'), () => reverseArrows(selArrows.map((a) => a.id))),
              (text || selItem?.type === 'image' || selItem?.type === 'graph' || selItem?.type === 'scene' || selArrow) && sep('s0'),
              item(<Scissors {...I} />, tr('Cut'), () => copy(sel, true), 'Ctrl X'),
              item(<Copy {...I} />, tr('Copy'), () => copy(sel), 'Ctrl C'),
              boardClip && item(<ClipboardPaste {...I} />, tr('Paste'), () => paste(), 'Ctrl V'),
              !(selArrows.length === sel.length) && item(<Copy {...I} />, tr('Duplicate'), () => duplicate(sel), 'Ctrl D'),
              !(selArrows.length === sel.length) && sep('s1'),
              !(selArrows.length === sel.length) && item(<BringToFront {...I} />, tr('Bring to front'), () => restack(sel, true)),
              !(selArrows.length === sel.length) && item(<SendToBack {...I} />, tr('Send to back'), () => restack(sel, false)),
              placeable.length > 1 && item(<AlignStartVertical {...I} />, tr('Align left edges'), () => align(placeable, 'left')),
              placeable.length > 1 && item(<ArrowDownToLine {...I} />, tr('Align top edges'), () => align(placeable, 'top')),
              sep('s2'),
              item(<ImageDown {...I} />, tr('Export the selection as a picture…'), () => { setExp((x) => ({ ...x, area: 'selection' })); setExportOpen(true) }, 'Ctrl Shift E'),
              askable && item(<MessageSquareText {...I} />, tr('Ask the coach about this'), () => askAbout(sel, menu.x, menu.y)),
              item(<Trash2 {...I} />, tr('Delete'), () => remove(sel), 'Del', true),
            ]
          }}
        </BoardMenu>, overlayRoot())}
      {note && <div className={'board-note' + (noteAct ? ' has-act' : '')} role="status">{note}
        {noteAct && <button className="btn ghost sm" onPointerDown={(e) => e.stopPropagation()} onClick={noteAct.run}>{noteAct.label}</button>}</div>}
      {mode === 'block' && onHeight && !full && (
        <div className="block-resize" aria-hidden onPointerDown={(e) => {
          e.stopPropagation()
          const y0 = e.clientY, h0 = height ?? 420, k = zoomOf(box.current)
          const mv = (ev: PointerEvent) => { box.current!.style.height = Math.max(220, h0 + (ev.clientY - y0) / k) + 'px' }
          const upv = (ev: PointerEvent) => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', upv); onHeight(Math.max(220, Math.round(h0 + (ev.clientY - y0) / k))) }
          window.addEventListener('pointermove', mv); window.addEventListener('pointerup', upv)
        }}><GripHorizontal size={14} strokeWidth={1.7} /></div>
      )}
    </div>
  )
}

type GraphItem = Extract<CanvasItem, { type: 'graph' }>
type CardCbs = {
  onSize: (w: number, h: number) => void; onText: (md: string) => void; onEndEdit: () => void; setGraphEdit: (on: boolean) => void
  onFns: (f: GraphItem['fns']) => void; onView: (v: NonNullable<GraphItem['view']>) => void
  onScene: (p: { src?: string; cam?: SceneItem['cam'] }) => void
}
type SceneItem = Extract<CanvasItem, { type: 'scene' }>
const CORNER: ('e' | 's' | 'se')[] = ['se'], EDGES: ('e' | 's' | 'se')[] = ['e', 's', 'se'], SIDE: ('e' | 's' | 'se')[] = ['e']
/** a card as the coach reads it: its words, its formula and the names of its parts, its key, its picture's lines */
export function itemText(i: CanvasItem): string {
  switch (i.type) {
    case 'text': return i.md.trim().slice(0, 900)
    case 'math': return [i.head && `**${i.head}**`, `$$${i.tex}$$`, ...(i.parts ?? []).map((p) => `- $${p.of}$: ${p.label}`), i.note].filter(Boolean).join('\n')
    case 'legend': return [i.head && `**${i.head}**`, ...i.rows.map((r) => `- $${r.sym.replace(/^\$|\$$/g, '')}$: ${r.text}`)].filter(Boolean).join('\n')
    case 'figure': return `${i.caption ? i.caption + '\n' : ''}\`\`\`${i.kind}\n${i.src.slice(0, 1400)}\n\`\`\``
    case 'scene': return `\`\`\`scene\n${i.src.slice(0, 1400)}\n\`\`\``
    case 'graph': return i.fns.map((f) => f.expr).filter(Boolean).map((e) => `$${e}$`).join(', ')
    case 'image': return i.caption ?? ''
  }
}
/** cards whose height is what is written on them */
const GROWS = new Set<CanvasItem['type']>(['text', 'math', 'legend', 'figure'])
const STILL_PIC = { still: true, plain: true }, LIVE_PIC = { plain: true }
const capHtml = (s: string) => labelHtml(s, (x) => { try { return katex.renderToString(x, { throwOnError: false, strict: 'ignore' }) } catch { return x } })

const Item = memo(function Item({ it, on, solo, editing, onSize, onText, onEndEdit, onFns, onView, onScene, graphEdit, setGraphEdit, handles, font, size, cropping, mathFollows }: {
  it: CanvasItem; cropping: boolean; mathFollows: boolean; handles: ('e' | 's' | 'se')[]; font: FontKey; size: number; on: boolean; graphEdit: boolean; solo: boolean; editing: boolean
} & CardCbs) {
  const ref = useRef<HTMLDivElement>(null)
  // one observer for the card's life (not one per render: the board re-renders on every view change, and each new
  // observer reported the size again); it calls the latest onSize
  const sizeCb = useRef(onSize)
  sizeCb.current = onSize
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => sizeCb.current(el.offsetWidth, el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const cardFont: FontKey = it.type === 'text' ? it.font ?? font : font
  const math = it.type === 'text' ? it.math ?? (mathFollows ? 'same' : 'tex') : 'tex'
  const code = it.type === 'text' ? it.code : undefined
  const own = it.type === 'text' && isHex(it.tone) ? it.tone : null
  const cls = `item ${it.type}` + (on ? ' on' : '') + (editing ? ' editing' : '') + (it.type === 'text' ? ' tone-' + (own ? 'own' : it.tone ?? 'sheet') : '')
    + (it.type === 'text' && it.align ? ' ta-' + it.align : '') + (it.type === 'text' && it.valign ? ' va-' + it.valign : '')
    + (it.type === 'text' ? (it.ink ? ' has-ink' : '') + (it.caps ? ' caps' : '') + (it.chalky ? ' chalky' : '') : '')
    + (cropping ? ' cropping' : '') + (it.type === 'text' && math !== 'tex' ? ' own-math' : '') + (it.type === 'text' && code ? ' own-code' : '')
  // a text card's type: its own, else the board's
  const type = it.type === 'math' || it.type === 'legend' ? { '--card-font': FONT_STACK[font] } : it.type === 'text' ? { '--card-font': FONT_STACK[cardFont], '--card-fs': (it.size ?? size) + 'px', ...(it.ink ? { '--card-ink': ink(it.ink) } : {}),
    // a formula or code in a font of its own is sized against the card's text: as large as the words when it is their font
    ...(math !== 'tex' ? { '--math-font': FONT_STACK[math === 'same' ? cardFont : math], '--math-scale': FONT_SCALE[math === 'same' ? cardFont : math] / FONT_SCALE[cardFont] } : {}),
    ...(code ? { '--code-font': FONT_STACK[code === 'same' ? cardFont : code], '--code-scale': FONT_SCALE[code === 'same' ? cardFont : code] / FONT_SCALE[cardFont] } : {}) } : {}
  // a card of the person's own colour: its text dark or light, whichever reads on it, in any board and theme
  const ownText = own ? (isDark(own) ? 'oklch(0.96 0.006 90)' : 'oklch(0.22 0.02 258)') : null
  return (
    <div ref={ref} className={cls} data-item={it.id} lang={it.type === 'text' && looksTurkish(it.md) ? 'tr' : undefined}
      style={{ ...type, ...(it.rot && !cropping ? { transform: `rotate(${it.rot}deg)` } : {}),
        // a picture mixes with the board under it as a whole (its glow and caption included)
        ...(it.type === 'image' ? { mixBlendMode: it.blend, opacity: it.opacity } : {}), left: it.x, top: it.y, width: it.w, height: GROWS.has(it.type) ? undefined : it.h, minHeight: it.type === 'text' ? (it.sized ? it.h : 40) : undefined,
        ...(own && ownText ? { '--tone-own': own, '--t1': ownText, '--t2': ownText, '--t3': ownText, '--white': ownText } : {}) } as CSSProperties}>
      {it.type === 'text' && (editing
        ? <MdEditor value={it.md} onChange={onText} onDone={onEndEdit} compact />
        : it.md.trim() ? <NoteMd text={it.md} still /> : <span className="t3">{tr('Empty card')}</span>)}
      {it.type === 'graph' && (
        <GraphFigure panKey fns={it.fns} view={it.view} look={it.look} onFns={onFns} onView={onView} height={it.h} edit={graphEdit} setEdit={setGraphEdit} />
      )}
      {/* on the board a scene is a still picture, so a drag moves the card: it turns and zooms in its editor */}
      {it.type === 'scene' && (
        <SceneFigure still src={it.src} cam={it.cam} height={it.h} onSrc={(src) => onScene({ src })} onCam={(cam) => onScene({ cam })} edit={graphEdit} setEdit={setGraphEdit} />
      )}
      {it.type === 'math' && <MathCard src={it.tex} parts={it.parts} head={it.head} note={it.note} size={it.size} />}
      {it.type === 'legend' && <LegendCard rows={it.rows} head={it.head} />}
      {/* the coach's picture: still while the board is worked on; selected on its own it turns, plays and steps */}
      {it.type === 'figure' && (
        <PictureMode.Provider value={solo && !editing ? LIVE_PIC : STILL_PIC}>
          <div className={solo ? 'fig-live' : 'fig-still'}>
            {solo && <div className="fig-grip" title={tr('Drag to move')}><GripHorizontal size={14} strokeWidth={1.8} /></div>}
            <Picture kind={it.kind} src={it.src} height={it.h} />
          </div>
          {it.caption && <div className="fig-cap" dangerouslySetInnerHTML={{ __html: capHtml(it.caption) }} />}
        </PictureMode.Provider>
      )}
      {it.type === 'image' && (() => {
        const f = imgFilter(it), frame: CSSProperties = { borderRadius: it.radius ?? 12, ...(isHex(it.border) ? { boxShadow: `0 0 0 1.5px ${it.border}` } : {}) }
        return <>
          {/* glow: a blurred copy of the picture laid over it, adding its light */}
          {!!it.glow && <div className="img-glow" aria-hidden style={{ filter: `blur(${it.glow}px) brightness(1.25)` }}>
            <div className="img-frame" style={{ borderRadius: it.radius ?? 12 }}><img src={it.src} alt="" draggable={false} style={cropStyle(it, f)} /></div>
          </div>}
          <div className="img-frame" style={frame}><img src={it.src} alt={it.caption ?? ''} draggable={false} style={cropStyle(it, f)} /></div>
          {it.caption && <div className="item-cap">{it.caption}</div>}
        </>
      })()}
      {solo && !editing && !cropping && handles.map((d) => <span key={d} className={'rs-handle rs-' + d} data-dir={d} aria-hidden />)}
      {solo && !editing && !cropping && (it.type === 'text' || it.type === 'image') && <span className="rs-rot" title={tr('Drag to turn (Shift: 15° steps)')} aria-hidden />}
      {cropping && ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'].map((d) => <span key={d} className={'rs-crop c-' + d} data-dir={d} aria-hidden />)}
    </div>
  )
})



/** The stroke being drawn. It re-renders itself, at most once a frame, when the pen adds points; the board around
 *  it (every other stroke, card and arrow) stays as it is until the pen lifts. */
function LivePen({ pts, listeners, look, color }: {
  pts: { current: number[] }; listeners: { current: Set<() => void> }; look: Omit<Stroke, 'id' | 'pts'>; color: string
}) {
  const [, setN] = useState(0)
  useEffect(() => {
    let raf = 0
    const on = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; setN((n) => n + 1) }) }
    const set = listeners.current
    set.add(on)
    return () => { set.delete(on); if (raf) cancelAnimationFrame(raf) }
  }, [listeners])
  return <StrokeView s={{ id: '_', ...look, pts: pts.current.slice() }} color={color} />
}

/** The board's right-click menu (and the toolbar's "More"): over everything, closed by a click outside, Esc or a choice.
 *  It lives in <body> (a board inside a page is scaled), so its events are kept from reaching the board. */
function BoardMenu({ x, y, onClose, children }: { x: number; y: number; onClose: () => void; children: (close: () => void) => ReactNode[] }) {
  const stop = (e: React.SyntheticEvent) => e.stopPropagation()
  return (
    <div className="bm-root" onPointerDown={stop} onDoubleClick={stop} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose() }}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onClose() }}>
      <div className="menu-scrim" onPointerDown={onClose} />
      <CtxMenu x={x} y={y}>
        {children(onClose).filter(Boolean)}
        {!isTouch() && <div className="ctx-foot">{tr('Shift + right click for the browser menu')}</div>}
      </CtxMenu>
    </div>
  )
}

/** The size of the selected text in px: free to type in, set on Enter or on leaving it; Esc keeps the old size,
 *  ↑ / ↓ step through the sizes */
function SizeBox({ value, onSet }: { value: number | null; onSet: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const done = () => {
    if (draft === null) return
    const v = Math.round(Number(draft))
    if (v >= 6 && v <= 400 && v !== value) onSet(v)
    setDraft(null)
  }
  return (
    <input className="st-num mono" type="text" inputMode="numeric" aria-label={tr('Text size in pixels')} value={draft ?? (value === null ? '' : String(value))} placeholder="–"
      onFocus={(e) => e.target.select()} onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))} onBlur={done}
      onKeyDown={(e) => {
        e.stopPropagation()
        const el = e.target as HTMLInputElement
        if (e.key === 'Enter') { done(); el.blur() }
        else if (e.key === 'Escape') { setDraft(null); el.blur() }
        else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && value !== null) { e.preventDefault(); setDraft(null); onSet(stepSize(value, e.key === 'ArrowUp')) }
      }} />
  )
}

/** How a picture looks: how it mixes with the board, its colours, light and frame. Presets for the usual cases. */
function ImageLook({ it, onPatch }: { it: ImageItem; onPatch: (p: Partial<ImageItem>, merge?: string) => void }) {
  const clear = Object.fromEntries(IMAGE_LOOK_KEYS.map((k) => [k, undefined])) as Partial<ImageItem>
  const sliders: [keyof ImageItem, string, number, number, number, number, (v: number) => string][] = [
    ['bright', tr('Brightness'), 0, 200, 1, it.bright ?? 100, (v) => v + '%'],
    ['contrast', tr('Contrast'), 0, 200, 1, it.contrast ?? 100, (v) => v + '%'],
    ['sat', tr('Colour'), 0, 200, 1, it.sat ?? 100, (v) => v + '%'],
    ['opacity', tr('Opacity'), 10, 100, 1, Math.round((it.opacity ?? 1) * 100), (v) => v + '%'],
    ['glow', tr('Glow'), 0, 40, 1, it.glow ?? 0, (v) => v + ' px'],
    ['radius', tr('Corner radius'), 0, 60, 1, it.radius ?? 12, (v) => v + ' px'],
  ]
  const neutral: Partial<Record<keyof ImageItem, number>> = { bright: 100, contrast: 100, sat: 100, opacity: 100, glow: 0, radius: 12 }
  return (
    <span className="img-look">
      <span className="il-presets">
        <button className="btn ghost sm" title={tr('Its black drops away: a photo of the sky on a blackboard')} onClick={() => onPatch({ ...clear, blend: 'screen', radius: 0 })}>{tr('Blend into a blackboard')}</button>
        <button className="btn ghost sm" title={tr('A drawing on white paper becomes white lines on the board')} onClick={() => onPatch({ ...clear, blend: 'screen', invert: true, sat: 0, contrast: 140, radius: 0 })}>{tr('Drawing → chalk')}</button>
        <button className="btn ghost sm" title={tr('Its white drops away: a scan on paper')} onClick={() => onPatch({ ...clear, blend: 'multiply', radius: 0 })}>{tr('Blend into paper')}</button>
      </span>
      <span className="il-line">
        <span>{tr('Mix')}</span>
        <span className="glook-seg">
          {([[undefined, tr('Normal')], ['screen', tr('Drop black')], ['multiply', tr('Drop white')]] as const).map(([v, l]) => (
            <button key={l} className={'btn ghost sm' + (it.blend === v ? ' on' : '')} aria-pressed={it.blend === v} onClick={() => onPatch({ blend: v })}>{l}</button>
          ))}
        </span>
      </span>
      <span className="il-line">
        <span>{tr('Colours')}</span>
        <button className={'btn ghost sm' + (it.invert ? ' on' : '')} aria-pressed={!!it.invert} onClick={() => onPatch({ invert: it.invert ? undefined : true })}>{tr('Turn over')}</button>
      </span>
      {sliders.map(([k, label, min, max, step, value, show]) => (
        <span key={k} className="il-line glook-sl">
          <span>{label}</span>
          <Slider className="glook-slider" label={label} min={min} max={max} step={step} value={value} valueText={show(value)}
            onChange={(v) => onPatch({ [k]: v === neutral[k] ? undefined : k === 'opacity' ? v / 100 : v } as Partial<ImageItem>, 'img:' + k + ':')} />
          <span className="glook-v">{show(value)}</span>
        </span>
      ))}
      <span className="il-line">
        <span>{tr('Border')}</span>
        <span className="glook-seg">
          <button className={'btn ghost sm' + (!it.border ? ' on' : '')} aria-pressed={!it.border} onClick={() => onPatch({ border: undefined })}>{tr('None')}</button>
          <ColorPick className="ink-sw" value={isHex(it.border) ? it.border : undefined} label={tr('Border: your own colour')} onPick={(c) => onPatch({ border: c }, 'img:border:')} />
        </span>
      </span>
      <button className="btn ghost sm il-reset" aria-disabled={!IMAGE_LOOK_KEYS.some((k) => it[k] !== undefined)} onClick={() => onPatch(clear)}>{tr('As it was')}</button>
    </span>
  )
}
