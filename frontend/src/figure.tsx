/* A picture the coach drew (a graph, a diagram or a 3D scene), as the chat shows it: the drawing at a height that
   follows its width, and under it what the block asks for (figmeta.ts): its steps (‹ 1/3 ›), ▶ for its animation,
   a slider for each number, its title. The bar offers Enlarge (the picture in a window over the page, with its lines
   to change) and Add to notes (onto a document page, a new one or one you have). A line that can't be drawn is
   listed with its reason, and the coach can be asked to send the picture again fixed. */

import katex from 'katex'
import { createContext, lazy, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { BookPlus, ChevronLeft, ChevronRight, CircleAlert, FilePlus, MapPin, Maximize2, Pause, Play, RotateCcw, WandSparkles } from 'lucide-react'
import { api, type DocBlock, type GraphFn, type GraphView, type NotePage } from './api'
import { CodeBlock } from './CodeBlock'
import { GraphEditor, GraphPlot } from './Graph'
import { DiagramEditor, DiagramSvg } from './Diagram'
import { CAM_3D, CAM_FLAT, readDiagram, type Cam } from './diagramcore'
import { labelHtml, readAll } from './graphcore'
import { linesFor, readMeta, type FigMeta } from './figmeta'
import { readScene } from './scenecore'
import { Popover, Slider } from './controls'
import { overlayRoot } from './page'
import { t } from './i18n'
import type { SceneCam } from './Scene'

const SceneView = lazy(() => import('./Scene'))
export type PicKind = 'graph' | 'diagram' | 'scene' | 'tikz'

/** How pictures are shown where they are rendered: 'still' on a board card or a page being read (no bar, no turning);
 *  `onFix` puts a request into the chat's message box. */
export const PictureMode = createContext<{ still?: boolean; onFix?: (text: string) => void
  /** a picture on a teacher's board: a scene's notes stay callouts by the shape (the board is around it already) */
  plain?: boolean }>({})

const katexHtml = (src: string) => { try { return katex.renderToString(src, { throwOnError: false, strict: 'ignore' }) } catch { return src } }
const MathText = ({ text, className }: { text: string; className?: string }) => {
  const html = useMemo(() => labelHtml(text, katexHtml), [text])
  return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />
}
const stop = (e: SyntheticEvent) => e.stopPropagation()
/** a slider's value, short: 3 significant digits (2, 0.05, 1.17, 314) */
const fmtVal = (v: number) => (Math.abs(v) >= 1000 ? String(Math.round(v)) : String(+v.toPrecision(3)))
const uid = () => Math.random().toString(36).slice(2, 10)

const VIEW = /^\s*view\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*$/i
export function readGraphBlock(src: string): { fns: GraphFn[]; view?: GraphView } {
  let view: GraphView | undefined
  const fns: GraphFn[] = []
  for (const line of src.split('\n')) {
    const m = VIEW.exec(line)
    if (m) {
      const [x0, x1, y0, y1] = m.slice(1).map(Number)
      if (x1 > x0 && y1 > y0) view = { x0, x1, y0, y1 }
    } else if (line.trim() && !line.trim().startsWith('#')) fns.push({ expr: line.trim() })
  }
  return { fns, view }
}

function useWidth(min: number) {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(360)
  // measured before the first paint, so the picture is never shown at a guessed width and then redrawn
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    setW(Math.max(min, el.clientWidth))
    const ro = new ResizeObserver(() => setW(Math.max(min, el.clientWidth)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [min])
  return [box, w] as const
}
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

/** The lines that couldn't be drawn, with their line number in the block as written */
type Bad = { n: number; line: string; why: string }
function problems(kind: Exclude<PicKind, 'tikz'>, meta: FigMeta): Bad[] {
  const out: Bad[] = meta.errors.map((why) => ({ n: 0, line: '', why }))
  const all = linesFor(meta, 1e9, {})
  const where = (k: number) => ({ n: all[k].n + 1, line: meta.lines.find((l) => l.n === all[k].n)?.text.trim() ?? all[k].text })
  if (kind === 'graph') {
    const kept = all.map((l, k) => ({ l, k })).filter(({ l }) => l.text.trim() && !l.text.trim().startsWith('#') && !VIEW.test(l.text))
    readAll(kept.map(({ l }) => ({ expr: l.text.trim() }))).forEach((r, j) => { if (r.kind === 'error') out.push({ ...where(kept[j].k), why: r.message }) })
  } else {
    const text = all.map((l) => l.text).join('\n')
    const lines = kind === 'diagram' ? readDiagram(text) : readScene(text).lines
    lines.forEach((l, k) => { if (l.error && all[k]) out.push({ ...where(k), why: l.error }) })
  }
  return out
}

/** The picture of a fenced block in a reply. Its state (step, sliders, a turned camera, edits made in the large
 *  view) is its own: the reply itself never changes. */
export function Picture(p: { kind: PicKind; src: string
  /** the drawing's own height (a picture on a board, sized there); unset, it follows the width */
  height?: number }) {
  return p.kind === 'tikz' ? <TikzPicture src={p.src} height={p.height} /> : <Drawn {...p} kind={p.kind} />
}

function Drawn({ kind, src, height }: { kind: Exclude<PicKind, 'tikz'>; src: string; height?: number }) {
  const mode = useContext(PictureMode)
  const meta = useMemo(() => readMeta(src), [src])
  const [step, setStep] = useState(0)
  const [vals, setVals] = useState<Record<string, number>>(() => Object.fromEntries(meta.params.map((p) => [p.name, p.value])))
  const [playing, setPlaying] = useState(false)
  const [ran, setRan] = useState(false)          // it has played (paused or at its end): ↺ plays it from the start
  const [big, setBig] = useState(false)
  const [own, setOwn] = useState<string | null>(null)        // the lines as changed in the large view
  const [gOwn, setGOwn] = useState<{ fns: GraphFn[]; view?: GraphView } | null>(null)
  const [cam, setCam] = useState<Cam | undefined>(undefined)
  const [scam, setScam] = useState<SceneCam | undefined>(undefined)
  const [box, w] = useWidth(160)
  const still = !!mode.still, plain = !!mode.plain
  const steps = still ? 0 : meta.steps.length
  const atStep = steps ? step : Math.max(0, meta.steps.length - 1)

  // the animation: every animated number moves together, from its start, in its own time
  const t0 = useRef(0)
  useEffect(() => {
    if (!playing || !meta.anims.length) return
    let raf = 0
    const from = t0.current
    const begin = performance.now() - from
    const tick = (now: number) => {
      const el = (now - begin) / 1000
      let more = false
      const next: Record<string, number> = {}
      for (const a of meta.anims) {
        let k = el / a.secs
        if (a.loop) k = k % 2 > 1 ? 2 - (k % 2) : k % 2       // there and back
        else if (k < 1) more = true
        k = Math.min(1, k)
        next[a.name] = a.from + (a.to - a.from) * (0.5 - Math.cos(Math.PI * k) / 2)
      }
      setVals((v) => ({ ...v, ...next }))
      t0.current = now - begin
      if (more || meta.anims.some((a) => a.loop)) raf = requestAnimationFrame(tick)
      else { setPlaying(false); t0.current = 0 }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, meta])

  const shownText = useMemo(() => {
    if (own != null) return own
    return linesFor(meta, atStep, vals).filter((l) => !l.later).map((l) => l.text).join('\n')
  }, [own, meta, atStep, vals])
  const graph = useMemo(() => (kind === 'graph' ? gOwn ?? readGraphBlock(shownText) : null), [kind, gOwn, shownText])
  const bad = useMemo(() => problems(kind, meta), [kind, meta])
  const drawable = useMemo(() => {
    const all = linesFor(meta, 1e9, {}).map((l) => l.text).join('\n')
    if (kind === 'graph') return readAll(readGraphBlock(all).fns).some((x) => x.kind !== 'error')
    return (kind === 'diagram' ? readDiagram(all) : readScene(all).lines).some((l) => l.prims.length)
  }, [kind, meta])
  const flat = kind === 'diagram' && !/\([^()]*,[^()]*,[^()]*\)/.test(shownText)
  const h = height ? Math.round(height) : kind === 'diagram' && flat ? clamp(Math.round(w * 0.5), 180, 360) : clamp(Math.round(w * 0.62), 220, kind === 'scene' ? 640 : 480)

  if (!drawable) {
    return (
      <div className="chat-fig-broken" onClick={stop}>
        <CodeBlock code={src} lang={kind} />
        <Problems bad={bad} kind={kind} src={src} />
      </div>
    )
  }

  const picture = () => {
    if (kind === 'graph') return <GraphPlot fns={graph!.fns} view={graph!.view} height={h} still={still} />
    if (kind === 'diagram') return <DiagramSvg src={shownText} cam={cam ?? (flat ? CAM_FLAT : CAM_3D)} width={w} height={h} onCam={flat || still ? undefined : setCam} />
    return (
      <Suspense fallback={<div className="scene scene-wait" style={{ height: h }} />}>
        <SceneView src={shownText} height={h} cam={scam} onCam={setScam} still={still} title={meta.title} plain={plain} />
      </Suspense>
    )
  }
  const replay = () => { t0.current = 0; setVals(Object.fromEntries(meta.params.map((p) => [p.name, p.value]))); setPlaying(true); setRan(true) }
  const sliders = !still && own == null && meta.params.length > 0
  return (
    // its clicks stay its own (React passes a click in its popovers and windows up through it too): in a document's
    // text block a click would otherwise open the text for editing
    <figure className={'chat-fig pic ' + kind + (still ? ' still' : '')} ref={box} onClick={still ? undefined : stop} aria-label={kind === 'graph' ? t('Graph') : kind === 'diagram' ? t('Diagram') : t('3D scene')}>
      <div className="pic-draw">{picture()}</div>
      {!still && (
        <div className="pic-bar">
          {steps > 0 && own == null && (
            <div className="pic-steps">
              <button className="icon-btn sm" disabled={step === 0} onClick={() => setStep(step - 1)} aria-label={t('Previous step')} title={t('Previous step')}><ChevronLeft size={16} strokeWidth={1.8} /></button>
              <span className="pic-n">{step + 1}/{steps}</span>
              <button className="icon-btn sm" disabled={step >= steps - 1} onClick={() => setStep(step + 1)} aria-label={t('Next step')} title={t('Next step')}><ChevronRight size={16} strokeWidth={1.8} /></button>
              <MathText className="pic-step" text={meta.steps[step]} />
            </div>
          )}
          <span className="pic-gap" />
          {meta.anims.length > 0 && own == null && (
            playing
              ? <button className="icon-btn sm" onClick={() => setPlaying(false)} aria-label={t('Pause')} title={t('Pause')}><Pause size={15} strokeWidth={1.8} /></button>
              : <button className="icon-btn sm" onClick={() => (t0.current ? setPlaying(true) : replay())} aria-label={t('Play')} title={t('Play')}><Play size={15} strokeWidth={1.8} /></button>
          )}
          {meta.anims.length > 0 && own == null && ran && !playing && (
            <button className="icon-btn sm" onClick={replay} aria-label={t('Play again')} title={t('Play again')}><RotateCcw size={14} strokeWidth={1.8} /></button>
          )}
          <button className="icon-btn sm" onClick={() => setBig(true)} aria-label={t('Enlarge')} title={t('Enlarge, and change its lines')}><Maximize2 size={15} strokeWidth={1.8} /></button>
          <AddToNotes block={() => blockOf(kind, graph, shownText, cam, scam)} title={meta.title} />
        </div>
      )}
      {sliders && (
        <div className="pic-sliders">
          {meta.params.map((p) => (
            <label key={p.name} className="pic-slider">
              <MathText className="pic-sname" text={`$${p.name}$`} />
              <Slider label={t('{x} slider', { x: p.name })} min={p.min} max={p.max} step={(p.max - p.min) / 200} value={vals[p.name] ?? p.value}
                valueText={fmtVal(vals[p.name] ?? p.value)} onChange={(v) => { setPlaying(false); setRan(false); t0.current = 0; setVals((x) => ({ ...x, [p.name]: v })) }} />
              <span className="mono pic-sval">{fmtVal(vals[p.name] ?? p.value)}</span>
            </label>
          ))}
        </div>
      )}
      {meta.title && <figcaption className="pic-title"><MathText text={meta.title} /></figcaption>}
      {kind !== 'graph' && !flat && !still && !meta.title && bad.length === 0 && <figcaption className="chat-fig-note">{t('Drag to turn it')}</figcaption>}
      {bad.length > 0 && !still && <Problems bad={bad} kind={kind} src={src} />}
      {big && kind === 'graph' && (
        <GraphEditor fns={graph!.fns} view={graph!.view} onFns={(fns) => setGOwn((g) => ({ view: g?.view ?? graph!.view, fns }))}
          onView={(view) => setGOwn((g) => ({ fns: g?.fns ?? graph!.fns, view }))} onClose={() => setBig(false)} />
      )}
      {big && kind === 'diagram' && (
        <DiagramEditor src={shownText} cam={cam} onSrc={setOwn} onCam={(c) => setCam(c)} onClose={() => setBig(false)} />
      )}
      {big && kind === 'scene' && <SceneEditor src={shownText} cam={scam} onSrc={setOwn} onCam={setScam} onClose={() => setBig(false)} />}
    </figure>
  )
}

function blockOf(kind: Exclude<PicKind, 'tikz'>, graph: { fns: GraphFn[]; view?: GraphView } | null, text: string, cam?: Cam, scam?: SceneCam): DocBlock {
  if (kind === 'graph') return { id: uid(), type: 'graph', fns: graph!.fns, ...(graph!.view ? { view: graph!.view } : {}) }
  if (kind === 'diagram') return { id: uid(), type: 'diagram', src: text, ...(cam ? { cam } : {}) }
  return { id: uid(), type: 'scene', src: text, ...(scam ? { cam: scam } : {}) }
}

/** The lines that couldn't be drawn, folded; the coach can be asked to send the picture again */
function Problems({ bad, kind, src }: { bad: Bad[]; kind: Exclude<PicKind, 'tikz'>; src: string }) {
  const { onFix } = useContext(PictureMode)
  if (!bad.length) return null
  const ask = () => onFix?.(t('The {kind} you drew has lines that could not be drawn:', { kind: kind === 'graph' ? t('graph') : kind === 'diagram' ? t('diagram') : t('3D scene') }) + '\n'
    + bad.map((b) => (b.n ? `- line ${b.n} \`${b.line}\`: ${b.why}` : `- ${b.why}`)).join('\n')
    + '\n' + t('Please send the picture again with these lines fixed.') + '\n\n```' + kind + '\n' + src + '\n```')
  return (
    <details className="pic-bad">
      <summary><CircleAlert size={13} strokeWidth={1.8} />{bad.length === 1 ? t('1 line could not be drawn') : t('{n} lines could not be drawn', { n: bad.length })}</summary>
      <ul>
        {bad.map((b, i) => <li key={i}>{b.n > 0 && <><span className="t3">{t('Line {n}', { n: b.n })}</span> <code>{b.line}</code> </>}{b.why}</li>)}
      </ul>
      {onFix && <button className="btn ghost sm" onClick={ask}><WandSparkles size={14} strokeWidth={1.7} />{t('Ask the coach to fix it')}</button>}
    </details>
  )
}

/** "Add to notes": a document page to put the picture on, or a new one */
function AddToNotes({ block, title }: { block: () => DocBlock; title?: string }) {
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [pages, setPages] = useState<NotePage[] | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    api.notesList().then((r) => setPages(r.pages.filter((p) => p.kind === 'doc'))).catch(() => setPages([]))
  }, [open])
  const notify = (text: string, tone?: 'bad') => window.dispatchEvent(new CustomEvent('ctu:notify', { detail: { text, tone } }))
  const put = async (page: NotePage | null) => {
    setBusy(true)
    try {
      const p = page ?? await api.notesNew(title?.replace(/\$/g, '') || t('Pictures from the chat'), 'doc')
      const full = await api.notesGet(p.id)
      const body = full.body && 'blocks' in full.body ? full.body : { blocks: [] as DocBlock[] }
      // a page that is only its empty first line (a new one) takes the picture in that line's place
      if (body.blocks.every((b) => b.type === 'text' && !b.md.trim())) body.blocks = []
      const add: DocBlock[] = [block()]
      if (title) add.push({ id: uid(), type: 'text', md: `*${title}*`, tone: 'muted' })
      await api.notesSave(p.id, { body: { ...body, blocks: [...body.blocks, ...add] } })
      notify(t('Added to “{t}”', { t: p.title || t('Untitled') }))
      setOpen(false)
    } catch (e) {
      notify(t('Could not add it to your notes: {e}', { e: (e as Error).message }), 'bad')
    } finally { setBusy(false) }
  }
  return (
    <>
      <button ref={btn} className="icon-btn sm" onClick={() => setOpen((o) => !o)} aria-label={t('Add to notes')} title={t('Add to notes')} aria-expanded={open}><BookPlus size={15} strokeWidth={1.8} /></button>
      <Popover anchor={btn} open={open} onClose={() => setOpen(false)} label={t('Add to notes')} className="pic-add">
        <div className="pic-add-h">{t('Add the picture to a page')}</div>
        <button className="pic-add-i new" disabled={busy} onClick={() => put(null)}><FilePlus size={15} strokeWidth={1.7} />{t('A new page')}</button>
        {pages === null && <div className="pic-add-i t3">{t('Loading…')}</div>}
        <div className="pic-add-list">
          {pages?.map((p) => <button key={p.id} className="pic-add-i" disabled={busy} onClick={() => put(p)}>{p.title || t('Untitled')}</button>)}
        </div>
      </Popover>
    </>
  )
}

/** A scene in a window over the page: large, its lines beside it to change, the wheel zooms */
export function SceneEditor({ src, cam, onSrc, onCam, onClose }: { src: string; cam?: SceneCam; onSrc: (s: string) => void; onCam: (c: SceneCam | undefined) => void; onClose: () => void }) {
  const narrow = typeof window !== 'undefined' && window.innerWidth < 760
  const [text, setText] = useState(src)
  const [box, w] = useWidth(200)
  // notes put on the shape by hand: in note mode a click on it asks for the words, then adds a note line there
  const [noting, setNoting] = useState(false)
  const [spot, setSpot] = useState<{ p: [number, number, number]; side: string } | null>(null)
  const [words, setWords] = useState('')
  const addNote = () => {
    if (!spot) return
    const [x, y, z] = spot.p, w0 = words.trim().replace(/"/g, '”')
    const line = w0 ? `note (${x}, ${y}, ${z}) "${w0}" ${spot.side}` : `point (${x}, ${y}, ${z})`
    setText((tx) => tx.replace(/\s*$/, '') + '\n' + line)
    setSpot(null); setWords('')
  }
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault(); e.stopPropagation()
      if (spot) setSpot(null); else if (noting) setNoting(false); else onClose()
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose, spot, noting])
  // the drawing follows the typing a moment later, so a half-typed line isn't drawn on every key
  const [shown, setShown] = useState(src)
  useEffect(() => { const id = window.setTimeout(() => { setShown(text); onSrc(text) }, 350); return () => window.clearTimeout(id) }, [text]) // eslint-disable-line react-hooks/exhaustive-deps
  const errors = useMemo(() => readScene(shown).lines.map((l, i) => ({ i, e: l.error })).filter((x) => x.e), [shown])
  void w
  return createPortal(
    <div className="modal-wrap gx-wrap" onPointerDown={(e) => { stop(e); if (e.target === e.currentTarget) onClose() }}
      onPointerMove={stop} onPointerUp={stop} onKeyDown={stop} onKeyUp={stop} onDoubleClick={stop} onPaste={stop} onClick={stop} onWheel={stop}>
      <div className="modal gx-modal dg-modal" role="dialog" aria-modal="true" aria-labelledby="sc-t">
        <div className="gx-modal-h">
          <h2 id="sc-t">{t('3D scene')}</h2>
          <span className="t3 gx-modal-n">{t('Drag to turn it, pinch or scroll to zoom. One shape per line.')}</span>
          <button className="btn primary sm" onClick={onClose}>{t('Done')}</button>
        </div>
        <div className={'dg-body' + (narrow ? ' stack' : '')}>
          <div className="dg-code">
            <textarea value={text} spellCheck={false} aria-label={t('Scene lines')} onChange={(e) => setText(e.target.value)} rows={narrow ? 8 : 16} />
            {errors.length > 0 && (
              <ul className="dg-errs">{errors.map((x) => <li key={x.i}><CircleAlert size={13} strokeWidth={1.8} />{t('Line {n}', { n: x.i + 1 })}: {x.e}</li>)}</ul>
            )}
            <details className="gx-more">
              <summary>{t('What can be drawn')}</summary>
              <ul className="sc-help">
                <li><code>{'box (0,0,0) (2,2,2)'}</code> · <code>{'sphere (0,0,0) 1.5'}</code> · <code>{'cylinder (0,0,0) (0,0,2) 1'}</code> · <code>{'cone (0,0,0) (0,0,2) 1'}</code> · <code>{'torus (0,0,0) 2 0.5'}</code></li>
                <li><code>{'surface z = sin(x) cos(y) {-3 < x < 3, -3 < y < 3}'}</code></li>
                <li><code>{'surface (cos u, sin u, v) {0 < u < 2pi, 0 < v < 1} wire'}</code></li>
                <li><code>{'curve (cos t, sin t, t/4) {0 < t < 12} red'}</code></li>
                <li><code>{'point (0,0,1) "A" ne'}</code> · <code>{'arrow (0,0,0) (1,0,1) "$F$"'}</code> · <code>{'note (1,0,1) "here" e'}</code></li>
                <li><code>axes 3</code> · <code>look chalk</code> · <code>look space</code> · <code>spin 8</code> · <code>view 30 20</code> · <code>polytope tesseract</code> · <code>rotate4 xw 0.5</code></li>
                <li><code>text "**Alan** $A = 4\pi r^2$"</code> · <code>blackhole (0, 0, 0) 1 10</code> · <code>wormhole 1 2.5 blue</code> · <code>glow (0, 0, 2) 0.8 blue</code> · <code>beam (0, 0, 2) (0, 0, 5) 1.5 blue</code></li>
                <li>{t('Words after a shape: a colour, glass, wire, solid, heat (coloured by height), dashed, thick, res 80, lines 24 (grid lines), flow 1 (moving grid lines)')}</li>
              </ul>
            </details>
          </div>
          <div className="dg-preview sc-preview" ref={box}>
            <div className="sc-tools">
              <button className={'btn sm' + (noting ? ' primary' : ' ghost')} aria-pressed={noting} onClick={() => { setNoting(!noting); setSpot(null) }}>
                <MapPin size={14} strokeWidth={1.8} />{t('Add a note')}
              </button>
              {noting && !spot && <span className="t3 sc-tip">{t('Click the place on the shape the note is about')}</span>}
              {spot && (
                <form className="sc-note" onSubmit={(e) => { e.preventDefault(); addNote() }}>
                  <input autoFocus value={words} onChange={(e) => setWords(e.target.value)} placeholder={t('The note ($maths$ works; empty: a dot)')} aria-label={t('The note')} />
                  <button className="btn primary sm" type="submit">{t('Add')}</button>
                  <button className="btn ghost sm" type="button" onClick={() => setSpot(null)}>{t('Cancel')}</button>
                </form>
              )}
            </div>
            <Suspense fallback={<div className="scene scene-wait" style={{ height: narrow ? 300 : 460 }} />}>
              <SceneView src={shown} height={narrow ? 300 : 460} cam={cam} onCam={onCam} big onPick={noting ? (p, side) => { setSpot({ p, side }); setWords('') } : undefined} />
            </Suspense>
          </div>
        </div>
      </div>
    </div>,
    overlayRoot(),
  )
}

/** A scene on a page of notes: only the drawing (turnable unless still); Edit opens it large */
export function SceneFigure({ src, cam, height, still, onSrc, onCam, edit, setEdit }: {
  src: string; cam?: SceneCam; height: number; still?: boolean; onSrc: (s: string) => void; onCam: (c: SceneCam | undefined) => void; edit: boolean; setEdit: (on: boolean) => void
}): ReactNode {
  return (
    <div className="gfig scfig" style={{ height }} onDoubleClick={(e) => { e.stopPropagation(); setEdit(true) }}>
      <Suspense fallback={<div className="scene scene-wait" style={{ height }} />}>
        <SceneView src={src} height={height} cam={cam} onCam={onCam} still={still} />
      </Suspense>
      {edit && <SceneEditor src={src} cam={cam} onSrc={onSrc} onCam={onCam} onClose={() => setEdit(false)} />}
    </div>
  )
}

/* ----------------------------------------------------------------- a TikZ figure */

type Drawing = { svg?: string; error?: string }
const drawings = new Map<string, Promise<Drawing>>()
/** a figure's drawing, asked of the server once per source (a failed request is asked again next time) */
function drawingOf(src: string): Promise<Drawing> {
  let p = drawings.get(src)
  if (!p) {
    p = api.tikz(src).catch((e: Error) => { drawings.delete(src); return { error: e.message || String(e) } })
    drawings.set(src, p)
  }
  return p
}
/** the size an SVG says it is, in CSS px */
function svgSize(svg: string): { w: number; h: number } | null {
  const m = /<svg[^>]*?\swidth="([\d.]+)(pt|px)?"[^>]*?\sheight="([\d.]+)(pt|px)?"/.exec(svg)
  if (!m) return null
  const k = m[2] === 'px' ? 1 : 96 / 72
  return { w: +m[1] * k, h: +m[3] * k }
}
/** a CSS colour's lightness, 0–1 (any form a computed style gives: rgb, oklch, …), read off a 1-pixel canvas */
/** a CSS colour (any syntax the browser reads: oklch, hex, var() already resolved) as 0–255 RGB and its alpha */
function rgbaOf(css: string): [number, number, number, number] {
  let v = rgbaCache.get(css)
  if (!v) {
    const c = document.createElement('canvas')
    c.width = c.height = 1
    const x = c.getContext('2d')
    if (!x) return [0, 0, 0, 0]
    x.fillStyle = css
    x.fillRect(0, 0, 1, 1)
    const d = x.getImageData(0, 0, 1, 1).data
    v = [d[0], d[1], d[2], d[3] / 255]
    rgbaCache.set(css, v)
  }
  return v
}
const rgbaCache = new Map<string, [number, number, number, number]>()
function lightness(css: string): number {
  const [r, g, b] = rgbaOf(css)
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}
/** The colour of the ground a figure stands on: the first thing under it that is painted (a page, a card, the board),
 *  else the page's own. The writing's colour is no guide: a quiet grey caption beside a figure is as dark as ink. */
function groundOf(el: HTMLElement): string {
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    const bg = getComputedStyle(n).backgroundColor
    if (bg && rgbaOf(bg)[3] >= 0.5) return bg
  }
  return getComputedStyle(document.body).backgroundColor || '#fff'
}
/** The figure's writing goes on top of everything drawn and gets a thin rim of the ground's colour behind it, as a
 *  book knocks the lines out under a label: a label crossed by a curve or by a box pgfplots draws after it still
 *  reads. Cairo writes every letter as a <use> of a glyph in a group of its own at the top of the SVG, so those
 *  groups are moved to the end (drawn last) in their order. */
function withHalo(svg: string, ground: string): string {
  const [r, g, b] = rgbaOf(ground)
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const root = doc.documentElement
  if (root.nodeName !== 'svg' || doc.querySelector('parsererror')) return svg
  const glyph = (c: Element) => c.localName === 'use' && (c.getAttribute('xlink:href') ?? c.getAttribute('href') ?? '').startsWith('#glyph')
  const words = [...root.children].filter((c) => c.localName === 'g' && c.children.length > 0 && [...c.children].every(glyph))
  for (const w of words) root.appendChild(w)
  const css = doc.createElementNS('http://www.w3.org/2000/svg', 'style')
  css.textContent = `use{stroke:rgb(${r},${g},${b});stroke-width:3.2;stroke-linejoin:round;paint-order:stroke}`
  root.insertBefore(css, root.firstChild)
  return new XMLSerializer().serializeToString(doc)
}
/* the figure for a dark ground: its vector colours changed as a person redraws a book figure on a blackboard. Black
   ink and greys turn light, white and pale fills turn dark (keeping their tint), strong colours keep their hue and are
   only lifted enough to read on black; a picture inside (a shaded surface) is left as it is */
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const gam = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
function toLab(r: number, g: number, b: number): [number, number, number] {
  const [R, G, B] = [lin(r), lin(g), lin(b)]
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B)
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B)
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
}
function fromLab(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const c = (v: number) => Math.min(1, Math.max(0, gam(v)))
  return [c(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), c(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    c(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)]
}
function darkColour(r: number, g: number, b: number): [number, number, number] {
  const [L, A, B] = toLab(r, g, b)
  const C = Math.hypot(A, B)
  if (C < 0.07) return fromLab(0.95 - 0.8 * L, A, B)               // ink, greys, white, pale washes
  return fromLab(Math.max(L, 0.74), A, B)                         // a colour: lifted to read on black
}
function forDark(svg: string): string {
  return svg.replace(/rgb\(\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)/g, (_, r, g, b) => {
    const [R, G, B] = darkColour(+r / 100, +g / 100, +b / 100)
    return `rgb(${(R * 100).toFixed(1)}%, ${(G * 100).toFixed(1)}%, ${(B * 100).toFixed(1)}%)`
  })
}

/** figures are drawn a little larger than LaTeX's own size, so their writing reads like the text around them */
const TIKZ_SCALE = 1.3

/** A figure the coach wrote in TikZ / pgfplots, drawn by LaTeX on this computer (backend tikz.py) as an SVG picture.
 *  On a dark ground (a blackboard, the dark theme) its ink is turned light and its colours kept. A figure LaTeX
 *  can't draw shows its source and the reason, and the coach can be asked to send it again fixed. */
export function TikzPicture({ src, height }: { src: string; height?: number }) {
  const { still, onFix } = useContext(PictureMode)
  const [res, setRes] = useState<Drawing | null>(null)
  const [ground, setGround] = useState<string | null>(null)
  const dark = ground != null && lightness(ground) < 0.45
  const [big, setBig] = useState(false)
  const box = useRef<HTMLElement>(null)
  useEffect(() => {
    let on = true
    setRes(null)
    drawingOf(src).then((r) => { if (on) setRes(r) })
    return () => { on = false }
  }, [src])
  const url = useMemo(() => (res?.svg && ground
    ? URL.createObjectURL(new Blob([withHalo(dark ? forDark(res.svg) : res.svg, ground)], { type: 'image/svg+xml' })) : null), [res, ground, dark])
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  const size = useMemo(() => (res?.svg ? svgSize(res.svg) : null), [res])
  // the ground under it decides how it is inked (looked at again on every render: the theme or the board can change)
  useLayoutEffect(() => {
    const el = box.current
    if (el) { const g = groundOf(el); if (g !== ground) setGround(g) }
  })

  if (res?.error) {
    const ask = () => onFix?.(t('The figure you drew could not be drawn: {why}', { why: res.error! }) + '\n'
      + t('Please send it again fixed.') + '\n\n```tikz\n' + src + '\n```')
    return (
      <div className="chat-fig-broken" onClick={stop}>
        <div className="tikz-err"><CircleAlert size={15} strokeWidth={1.8} /> <span>{t('The figure could not be drawn:')} {res.error}</span></div>
        <CodeBlock code={src} lang="latex" />
        {onFix && !still && <button className="btn sm" onClick={ask}><WandSparkles size={14} strokeWidth={1.8} /> {t('Ask the coach to fix it')}</button>}
      </div>
    )
  }
  const natural = size ? Math.round(size.w * TIKZ_SCALE) : undefined
  const img = url && (
    <img className="tikz-img" src={url} alt={t('Figure')} draggable={false}
      style={height ? { width: '100%', height: '100%', objectFit: 'contain' } : { width: natural ? `min(100%, ${natural}px)` : '100%' }} />
  )
  return (
    <figure className={'chat-fig pic tikz' + (still ? ' still' : '')} ref={box} onClick={still ? undefined : stop} aria-label={t('Figure')}
      style={height ? { height } : undefined}>
      <div className="pic-draw tikz-draw" style={height ? { height: '100%' } : size ? { aspectRatio: undefined } : { minHeight: 160 }}>
        {img || <div className="tikz-wait">{t('Drawing the figure…')}</div>}
      </div>
      {!still && url && (
        <div className="pic-bar">
          <span className="pic-gap" />
          <button className="icon-btn sm" onClick={() => setBig(true)} aria-label={t('Enlarge')} title={t('Enlarge')}><Maximize2 size={15} strokeWidth={1.8} /></button>
          <AddToNotes block={() => ({ id: uid(), type: 'text', md: '```tikz\n' + src + '\n```' })} />
        </div>
      )}
      {big && url && createPortal(
        <div className="tikz-big" role="dialog" aria-label={t('Figure')} onClick={() => setBig(false)}>
          <img className="tikz-img" src={url} alt={t('Figure')} />
        </div>, overlayRoot())}
    </figure>
  )
}
