/* A board the coach writes (make_board, backend/app/boards.py) laid out the way a teacher fills a blackboard: the
   title across the top with a line under it, then the blocks in reading order in three columns, a picture taking two
   (or all three), each block put where its columns are least full. The first layout guesses each card's height; once
   the cards are on the board their real heights are measured and the same order is laid out again (settle), so
   nothing overlaps and the columns stay tight. After that it is an ordinary board: everything moves and changes. */

import type { Arrow, Board, CanvasItem, Stroke, TeachBlock, TeachPlan } from './api'

export const COL_W = 480
export const GAP = 48
export const MARGIN = 64
const ROW_GAP = 44
/** a board of n columns, margins included */
export const planWidth = (n: number) => MARGIN * 2 + n * COL_W + (n - 1) * GAP
/** As many columns (1 to 3) as the board's window shows at a size that reads (about two thirds): a board first opened
 *  in the pane beside the chat gets two, full screen three. */
export function colsFor(viewW: number): number {
  for (const n of [3, 2]) if (planWidth(n) * 0.66 <= viewW - 48) return n
  return 1
}

const uid = () => Math.random().toString(36).slice(2, 10)

/** how many columns a block takes */
function spanOf(b: TeachBlock): number {
  const s = b.size
  if (s === 'full') return 3
  if (s === 'wide') return 2
  if (s === 'small' || s === 'half') return 1
  if (b.kind === 'tikz' && b.natural) return b.natural <= COL_W + 40 ? 1 : b.natural <= COL_W * 2 + GAP + 40 ? 2 : 3
  if (b.kind === 'scene' || b.kind === 'graph' || b.kind === 'tikz') return 2
  if (b.kind === 'formula') return (b.tex.length > 52 || (b.parts?.length ?? 0) > 3) ? 2 : 1
  if (b.kind === 'note' && b.text.length > 520) return 2
  return 1
}
export const widthOf = (span: number) => span * COL_W + (span - 1) * GAP

/** the height of a picture's drawing at a width: a scene stands taller than a graph */
function drawHeight(b: TeachBlock, w: number): number {
  // a book figure is drawn at about its own size, never blown up past it (its writing would outgrow the board's)
  if (b.kind === 'tikz') return Math.round(Math.max(120, Math.min(900, Math.min(w, (b.natural ?? w) * 1.15) * (b.ratio && b.ratio > 0 ? b.ratio : 0.62))))
  if (b.kind !== 'scene' && b.kind !== 'graph' && b.kind !== 'diagram') return 0
  if (b.height && b.height >= 160 && b.height <= 900) return Math.round(b.height)
  const k = b.kind === 'scene' ? 0.64 : b.kind === 'graph' ? 0.58 : 0.56
  return Math.round(Math.max(240, Math.min(b.kind === 'scene' ? 620 : 520, w * k)))
}

/** a first guess at a card's height, before it is measured */
function guess(b: TeachBlock, w: number): number {
  const lines = (s: string, per: number) => Math.max(1, Math.ceil(s.length / per))
  switch (b.kind) {
    case 'scene': case 'graph': case 'diagram': case 'tikz': return drawHeight(b, w) + 52 + (b.caption ? 34 : 0)
    case 'formula': return 150 + (b.heading ? 42 : 0) + (b.note ? 36 : 0) + Math.min(2, b.parts?.length ?? 0) * 56
    case 'symbols': return 80 + b.rows.length * 48
    case 'note': return 60 + lines(b.text, w / 10.5) * 31 + (b.heading ? 40 : 0)
    case 'steps': return 60 + b.items.reduce((n, s) => n + lines(s, w / 10.5) * 31 + 10, 0)
  }
}

const TONE: Record<string, string> = { key: 'blue', warn: 'amber', example: 'green', plain: 'clear' }

/** the card a block becomes (at 0, 0: placed afterwards) */
function cardOf(b: TeachBlock, id: string, w: number): CanvasItem {
  const base = { id, x: 0, y: 0, w, h: guess(b, w) }
  const head = (h?: string) => (h ? `### ${h}\n\n` : '')
  switch (b.kind) {
    case 'scene': case 'graph': case 'diagram': case 'tikz':
      return { ...base, type: 'figure', kind: b.kind, src: b.src, ...(b.caption ? { caption: b.caption } : {}), h: drawHeight(b, w) }
    case 'formula':
      return { ...base, type: 'math', tex: b.tex, ...(b.parts?.length ? { parts: b.parts } : {}), ...(b.heading ? { head: b.heading } : {}), ...(b.note ? { note: b.note } : {}) }
    case 'symbols':
      return { ...base, type: 'legend', rows: b.rows, ...(b.heading ? { head: b.heading } : {}) }
    case 'note':
      return { ...base, type: 'text', md: head(b.heading) + b.text, tone: TONE[b.tone ?? 'plain'] ?? 'clear' }
    case 'steps':
      return { ...base, type: 'text', md: head(b.heading) + b.items.map((s, i) => `${i + 1}. ${s}`).join('\n'), tone: 'clear' }
  }
}

/** where each laid-out card goes: its column and how many it takes; the title's is -1 */
export type Slot = { id: string; col: number; span: number; title?: boolean; sub?: boolean }
export type Laid = { board: Board; slots: Slot[]; top: number; rule?: string; cols: number
  /** the plan's links: drawn only between cards that aren't already next to each other in reading order */
  links?: { id: string; from: string; to: string; arrow: Arrow }[] }

/** The cards of a plan, at guessed heights, under `top` (a page that already has something on it: under that).
 *  The look of the board comes with them unless the plan goes onto a board that has its own. */
export function planBoard(plan: TeachPlan, base?: Board, cols = 3): Laid {
  const chalk = plan.style === 'chalk'
  const items: CanvasItem[] = [], slots: Slot[] = [], arrows: Arrow[] = [], strokes: Stroke[] = []
  const top = base && (base.items.length || base.strokes.length) ? bottomOf(base) + 140 : MARGIN
  const full = widthOf(cols)
  // the title: large, with what it is about under it in a quieter hand, and a chalk line under both
  const tid = uid()
  items.push({ id: tid, type: 'text', x: MARGIN, y: top, w: full, h: 80, md: `# ${plan.title}`, tone: 'clear', size: chalk ? 34 : 32,
    font: chalk ? 'notebook' : 'serif' } as CanvasItem)
  slots.push({ id: tid, col: 0, span: cols, title: true })
  if (plan.subtitle) {
    const sid = uid()
    items.push({ id: sid, type: 'text', x: MARGIN, y: top + 80, w: full, h: 40, md: plan.subtitle, tone: 'clear', size: 22, ink: '#a9b1bd' } as CanvasItem)
    slots.push({ id: sid, col: 0, span: cols, sub: true })
  }
  const rule = uid()
  strokes.push({ id: rule, pts: [MARGIN, top + 120, MARGIN + Math.min(full, 640), top + 120], color: 'ink', size: 2.2, shape: 'line', chalk: true, alpha: 0.55 })
  const ids = new Map<string, string>()
  const links: NonNullable<Laid['links']> = []
  plan.blocks.forEach((b) => {
    const span = Math.min(cols, spanOf(b)), w = widthOf(span), id = uid()
    if (b.id) ids.set(b.id, id)
    items.push(cardOf(b, id, w))
    slots.push({ id, col: 0, span })
  })
  for (const l of plan.links ?? []) {
    const a = ids.get(l.from), c = ids.get(l.to)
    if (!a || !c || a === c) continue
    links.push({ id: uid(), from: a, to: c, arrow: { id: '', from: { item: a }, to: { item: c }, ...(l.label ? { label: l.label, plain: true } : {}), bend: 0.22, width: 1.8, rough: true, tip: 'open', color: 'ink', alpha: 0.75 } })
  }
  const look: Partial<Board> = base && (base.items.length || base.strokes.length || base.look)
    ? {}
    // the user's chosen look for a board the coach writes: black, a faint ruling of 24 px squares, serif at 20 px, no
    // decoration (a chalk-style plan keeps its handwriting)
    : { look: 'chalk', bg: 'black', grid: 'squares', gridAlpha: 0.01, gridSize: 24, dust: false, patches: false, vignette: false,
        textFont: chalk ? 'notebook' : 'serif', textSize: 20 }
  const board: Board = {
    ...(base ?? { items: [], arrows: [], strokes: [] }), ...look,
    items: [...(base?.items ?? []), ...items], arrows: [...(base?.arrows ?? []), ...arrows], strokes: [...(base?.strokes ?? []), ...strokes],
  }
  delete board.plan
  const laid = { board, slots, top, rule, cols, links }
  return place(laid, (id) => items.find((i) => i.id === id)!.h)
}

/** the lowest point of what is on a board */
export function bottomOf(b: Board): number {
  let y = -Infinity
  for (const i of b.items) y = Math.max(y, i.y + i.h)
  for (const s of b.strokes) for (let k = 1; k < s.pts.length; k += 2) y = Math.max(y, s.pts[k])
  return Number.isFinite(y) ? y : 0
}

/** Puts the cards of a laid-out plan in their columns, given each card's height. Order is kept: each card goes in
 *  the run of columns where it can sit highest (the leftmost when two are level). */
export function place(l: Laid, height: (id: string) => number): Laid {
  const pos = new Map<string, { x: number; y: number }>()
  let y = l.top
  const head = l.slots.filter((s) => s.title || s.sub)
  for (const s of head) { pos.set(s.id, { x: MARGIN, y }); y += height(s.id) + (s.title ? 6 : 4) }
  const ruleY = y + 14
  y = ruleY + 36
  const cols = l.cols
  const colY = Array(cols).fill(y) as number[]
  const put = (s: Slot, col: number, y: number) => {
    s.col = col
    pos.set(s.id, { x: MARGIN + col * (COL_W + GAP), y })
    for (let c = col; c < col + s.span; c++) colY[c] = y + height(s.id) + ROW_GAP
  }
  const queue = l.slots.filter((s) => !s.title && !s.sub)
  while (queue.length) {
    const s = queue.shift()!
    let best = 0, bestY = Infinity
    for (let c = 0; c + s.span <= cols; c++) {
      const at = Math.max(...colY.slice(c, c + s.span))
      if (at < bestY - 0.5) { bestY = at; best = c }
    }
    // a wide card leaves a hole above it in its shorter columns: one of the next few narrow cards goes there first
    // when it fits (a key or an example beside the picture rather than an empty patch of board)
    if (s.span > 1) {
      for (let c = best; c < best + s.span; c++) {
        for (let k = 0; k < Math.min(3, queue.length); k++) {
          const n = queue[k]
          if (n.span !== 1 || colY[c] + height(n.id) > bestY + 24) continue
          queue.splice(k, 1)
          put(n, c, colY[c])
          k = -1   // the column may hold another
        }
      }
      bestY = Math.max(...colY.slice(best, best + s.span))
    }
    put(s, best, bestY)
  }
  const items = l.board.items.map((i) => (pos.has(i.id) ? { ...i, ...pos.get(i.id)! } : i))
  const strokes = l.board.strokes.map((s) => (s.id === l.rule ? { ...s, pts: [s.pts[0], ruleY, s.pts[2], ruleY] } : s))
  // a link is drawn only where it reads as one: between cards side by side with room for it, crossing nothing
  const box = (id: string) => { const p = pos.get(id), sl = l.slots.find((x) => x.id === id); return p && sl ? { x: p.x, y: p.y, w: widthOf(sl.span), h: height(id) } : null }
  const near = (a: string, c: string) => {
    const A = box(a), C = box(c)
    if (!A || !C) return true
    const overlapX = Math.min(A.x + A.w, C.x + C.w) - Math.max(A.x, C.x) > 40
    const overlapY = Math.min(A.y + A.h, C.y + C.h) - Math.max(A.y, C.y) > 40
    const gapX = A.x > C.x ? A.x - (C.x + C.w) : C.x - (A.x + A.w)
    // one above the other in a column: reading down already goes from one to the other, and an arrow there would
    // run along the column through the writing between them
    if (overlapX) return true
    if (overlapY && gapX < GAP + 20) return true
    // an arrow that would cross another card (through its writing) is left out too
    const ax = A.x + A.w / 2, ay = A.y + A.h / 2, cx = C.x + C.w / 2, cy = C.y + C.h / 2
    for (const sl of l.slots) {
      if (sl.id === a || sl.id === c) continue
      const B = box(sl.id)
      if (B && crosses(ax, ay, cx, cy, B.x + 8, B.y + 8, B.x + B.w - 8, B.y + B.h - 8)) return true
    }
    return false
  }
  const linkIds = new Set((l.links ?? []).map((k) => k.id))
  const arrows = [...l.board.arrows.filter((a) => !linkIds.has(a.id)), ...(l.links ?? []).filter((k) => !near(k.from, k.to)).map((k) => ({ ...k.arrow, id: k.id }))]
  return { ...l, board: { ...l.board, items, strokes, arrows } }
}

/** whether the segment from (x0, y0) to (x1, y1) passes through the rectangle [l, r] × [t, b] */
function crosses(x0: number, y0: number, x1: number, y1: number, l: number, t: number, r: number, b: number): boolean {
  let lo = 0, hi = 1
  const dx = x1 - x0, dy = y1 - y0
  for (const [p, q] of [[-dx, x0 - l], [dx, r - x0], [-dy, y0 - t], [dy, b - y0]] as const) {
    if (p === 0) { if (q < 0) return false; continue }
    const u = q / p
    if (p < 0) { if (u > hi) return false; if (u > lo) lo = u } else { if (u < lo) return false; if (u < hi) hi = u }
  }
  return lo <= hi
}
