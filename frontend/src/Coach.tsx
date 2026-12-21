import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { questionText } from './Sheet'
import { flushSync } from 'react-dom'
import { useDrag } from './drag'
import Markdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkMath from 'remark-math'
import remarkGfm from 'remark-gfm'
import {
  ArrowUp, Brain, CalendarClock, CalendarDays, Check, ChevronDown, ChevronRight, CircleAlert, ClipboardList, Copy, FileText, Flag, FolderClosed, FolderOpen, Globe, History,
  ImageUp, Lock, NotebookPen, PanelRightOpen, PenLine, PictureInPicture2, Pencil, Pin, Plus, RotateCcw, Settings2, ShieldCheck, Square, StickyNote, Trash2, ThumbsDown, ThumbsUp, Volume2, Wrench, X,
  type LucideIcon,
} from 'lucide-react'
import { api, ApiError, fmtDate, streamChat, type AiModel, type ChatBody, type ChatFile, type ChatMsg, type ChatResult, type ChatStep, type CoachSettings, type Convo, type Mascot, type Effort, type ReplyLanguage, type GenLive, type StreamEv, type Task } from './api'
import type { Ctx } from './App'
import { fixMathInMd, rehypeGluePunct } from './mathtex'
import { GenLog } from './genlog'
import { CODE_WITH_PICTURES, PicturesFor } from './coachviz'
import { PictureMode } from './figure'
import { AttTray, MsgFiles, onlyFiles, PlusMenu, useChatFiles } from './chatfiles'
import { squareAvatar } from './picture'
import { t as tr, tx } from './i18n'
import { isTouch } from './interact'
import { Scrollbar } from './Scrollbar'
import { reducedMotion } from './motion'
import { Menu, type Item } from './menus'
import { toModel } from './ModelPicker'
import { Slider, Switch } from './controls'
import { useBuddyOn } from './Buddy'
import { useSaved } from './settingsui'
import { NixFly, Topo } from './Scenery'
import { WayChan } from './WayChan'
import { RenameChat } from './SideChats'
import { Ghost } from './Ghost'

// ------------------------------------------------------------------ active conversation (per day, per browser)
const CONVO_KEY = 'ctu.convo'
const CONVO_EV = 'ctu:convo'
function storedConvo(today: string | undefined): number | null {
  try {
    const [d, id] = (localStorage.getItem(CONVO_KEY) ?? '').split(':')
    return d && d === today && Number(id) > 0 ? Number(id) : null
  } catch { return null }
}
function storeConvo(today: string | undefined, id: number | null) {
  try { if (id && today) localStorage.setItem(CONVO_KEY, `${today}:${id}`); else localStorage.removeItem(CONVO_KEY) } catch { /* private mode */ }
}
const NEW_EV = 'ctu:newchat'
export const LIST_EV = 'ctu:convos'
/** The sidebar's "New chat": the Nix page starts a fresh conversation. */
export function startNewChat() { requestAnimationFrame(() => window.dispatchEvent(new Event(NEW_EV))) }

/** A chat started from a project's page: the Nix page opens a new conversation inside the project and sends the first
 *  message, so the reply streams where the conversation lives. */
type Queued = { project: { id: number; name: string }; text: string }
let queued: Queued | null = null
const QUEUE_EV = 'ctu:projectchat'
export function startProjectChat(project: Queued['project'], text: string, ctx: Ctx) {
  queued = { project, text }
  ctx.go({ kind: 'nix' })
  requestAnimationFrame(() => window.dispatchEvent(new Event(QUEUE_EV)))
}

/** Tell an open panel to switch to this conversation (used by the right-click popup). */
export function showConvo(today: string | undefined, id: number) {
  storeConvo(today, id)
  window.dispatchEvent(new CustomEvent(CONVO_EV, { detail: id }))
}

// ------------------------------------------------------------------ markdown with direct links
/** App links (#/day/…, #/test/3, #/read/<file>) navigate inside the app; anything else opens in a new tab. */
/** On the Nix page, links to the app's own pages open beside the chat: the handler says whether it took the link. */
export const AppLinkCtx = createContext<((href: string) => boolean) | null>(null)

export function CoachMd({ text, ctx, onNav, fade }: { text: string; ctx: Ctx; onNav?: () => void; fade?: FadePlugin }) {
  const take = useContext(AppLinkCtx)
  // the latest handlers, read when a link is clicked: the components stay the same across renders, so React keeps
  // what they drew (a new component each render would remount every picture and table, which flickers)
  const nav = useRef({ ctx, take, onNav })
  nav.current = { ctx, take, onNav }
  const components = useMemo(() => ({
    ...CODE_WITH_PICTURES,
    table: ({ children }: { children?: ReactNode }) => <div className="md-table"><table>{children}</table></div>,
    a: ({ href = '', children }: { href?: string; children?: ReactNode }) => {
      if (href.startsWith('#/')) {
        return <a href={href} className="app-link" onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return
          e.preventDefault()
          const { ctx, take, onNav } = nav.current
          if (href.startsWith('#/read/')) ctx.openReader(decodeURIComponent(href.slice(7)))
          else if (!take?.(href)) location.hash = href
          onNav?.()
        }}>{children}</a>
      }
      if (!/^https?:\/\//i.test(href)) return <>{children}</>
      return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    },
  }), [])
  return (
    <PicturesFor text={text}>
      <Markdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={fade ? [rehypeKatex, rehypeGluePunct, fade] : [rehypeKatex, rehypeGluePunct]}
        components={components}>{fixMathInMd(text)}</Markdown>
    </PicturesFor>
  )
}

// ------------------------------------------------------------------ thinking indicator
const FRAMES = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢']
const VERBS = [
  'Thinking', 'Pondering', 'Bending the universe', 'Consulting the syllabus', 'Untangling pointers', 'Sharpening pencils',
  'Reading the fine print', 'Checking the thresholds', 'Brewing an answer', 'Asking the rubber duck', 'Herding semicolons',
  'Compiling thoughts', 'Warming up neurons', 'Counting to 4/5', 'Dereferencing ideas', 'Balancing the B+tree',
  'Factoring the question', 'Flipping through Beej', 'Choosing words carefully', 'Squinting at the problem',
]

function useReducedMotion() {
  const q = '(prefers-reduced-motion: reduce)'
  const [r, setR] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(q).matches)
  useEffect(() => {
    const m = window.matchMedia?.(q)
    if (!m) return
    const f = () => setR(m.matches)
    m.addEventListener('change', f)
    return () => m.removeEventListener('change', f)
  }, [])
  return r
}

export type Draft = { text: string; phase: 'thinking' | 'tool' | 'running' | 'writing'; label?: string; since: number; tests?: { id: number; live: GenLive | null }[]; steps?: ChatStep[]; done?: boolean }

export function Thinking({ phase, label, name }: { phase: Draft['phase']; label?: string; since: number; name: string }) {
  const reduce = useReducedMotion()
  const [f, setF] = useState(0)
  const [v, setV] = useState(() => Math.floor(Math.random() * VERBS.length))
  useEffect(() => {
    if (reduce) return
    const i = setInterval(() => setF((x) => (x + 1) % FRAMES.length), 120)
    return () => clearInterval(i)
  }, [reduce])
  useEffect(() => {
    if (reduce || phase !== 'thinking') return
    const i = setInterval(() => setV((x) => (x + 1 + Math.floor(Math.random() * (VERBS.length - 1))) % VERBS.length), 2600)
    return () => clearInterval(i)
  }, [reduce, phase])
  const text = phase === 'thinking' || phase === 'writing' ? (reduce ? tx('Thinking') : tx(VERBS[v])) : (label ? tx(label) : tx('Working'))
  const real = phase === 'tool' || phase === 'running'
  return (
    <div className={'thinking' + (real ? ' real' : '')} role="status">
      <span className="sr-only">{name} is {real ? label : 'thinking'}</span>
      <span className="spin" aria-hidden="true">{reduce ? '✻' : FRAMES[f]}</span>
      <span key={text} className="thinking-l" aria-hidden="true">{text}…</span>
    </div>
  )
}

// A turn lives outside the components, so closing and reopening the panel mid-reply keeps the stream.
type Turn = { draft: Draft | null; pending: ChatMsg | null; userId: number | null; convo?: number }
const NONE: Turn = { draft: null, pending: null, userId: null }
const turns = new Map<string, Turn>()
const ctls = new Map<string, AbortController>()
const subs = new Set<() => void>()
const getTurn = (k: string) => turns.get(k) ?? NONE
const patchTurn = (k: string, f: (t: Turn) => Turn) => { turns.set(k, f(getTurn(k))); subs.forEach((s) => s()) }
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }
/** A reply streaming into this conversation from somewhere else (the right-click popup), so the panel can show it. */
const otherKey = (key: string, convo: number | null): string | null => {
  if (convo == null) return null
  for (const [k, t] of turns) if (k !== key && t.draft && t.convo === convo) return k
  return null
}

/** A reply finished in the right-click popup, for a panel that showed it streaming in the same conversation: the
 *  panel shows this until its stored thread has the reply, so it doesn't vanish for the time a reload takes. */
type Finished = ChatMsg & { tests?: Draft['tests'] }
const finishedIn = new Map<number, Finished>()

/** Runs one streamed turn. The caller calls end() once it has put the result on screen. */
function useTurn(ctx: Ctx, key: string) {
  const t = useSyncExternalStore(subscribe, () => getTurn(key))
  const notify = useRef(ctx.notify); notify.current = ctx.notify
  const run = useCallback(async (body: ChatBody, pending: ChatMsg | null, onStart?: (convo: number, userId: number) => void): Promise<ChatResult | null> => {
    const ac = new AbortController(); ctls.set(key, ac)
    patchTurn(key, () => ({ draft: { text: '', phase: 'thinking', since: Date.now() }, pending, userId: null }))
    const setDraft = (f: (d: Draft) => Draft) => patchTurn(key, (x) => ({ ...x, draft: x.draft && f(x.draft) }))
    const on = (ev: StreamEv) => {
      if (ev.type === 'start') { patchTurn(key, (x) => ({ ...x, userId: ev.user_id, convo: ev.convo_id })); onStart?.(ev.convo_id, ev.user_id) }
      else if (ev.type === 'status') setDraft((d) => ({ ...d, phase: ev.phase, label: ev.label }))
      else if (ev.type === 'step') setDraft((d) => {
        const steps = [...(d.steps ?? [])]
        steps[ev.i] = { tool: ev.tool, label: ev.label, at: ev.at, state: ev.state }
        return { ...d, steps }
      })
      else if (ev.type === 'test') setDraft((d) => ({ ...d, tests: [...(d.tests ?? []).filter((x) => x.id !== ev.id), { id: ev.id, live: ev.live }] }))
      else if (ev.type === 'delta') setDraft((d) => ({ ...d, text: d.text + ev.text, phase: 'writing' }))
      else if (ev.type === 'replace') setDraft((d) => ({ ...d, text: ev.text, phase: 'writing' }))
      else if (ev.type === 'done') setDraft((d) => ({ ...d, text: ev.reply, phase: 'writing', done: true }))
    }
    try {
      return await streamChat(body, on, ac.signal)
    } catch (e) {
      if ((e as Error).name !== 'AbortError') notify.current(e instanceof ApiError ? e.message : String(e), 'warn')
      return null
    } finally {
      ctls.delete(key)
    }
  }, [key])
  const end = useCallback(() => { turns.delete(key); subs.forEach((s) => s()) }, [key])
  const stop = useCallback(() => ctls.get(key)?.abort(), [key])
  return { draft: t.draft, pending: t.pending, userId: t.userId, run, stop, end }
}

const MASCOT_AVATAR: Record<Mascot, string> = { waymark: '/girl/avatar.webp', nix: '/nix/avatar.webp' }

/** The coach's face: the picture set in its settings, or the chosen mascot (Waymark-chan on a light disc, Nix the
    firefly on a night-blue one). */
export function CoachAvatar({ ctx, size, busy, mascot }: { ctx: Ctx; size?: 'xs' | 'sm' | 'nav' | 'big' | 'hero'; busy?: boolean; mascot?: Mascot }) {
  const src = mascot ? null : ctx.meta?.coach_avatar
  const m = mascot ?? ctx.meta?.coach_mascot ?? 'waymark'
  const [broken, setBroken] = useState<string | null>(null)
  const pic = src && broken !== src
  return (
    <span className={'coach-av' + (size ? ' ' + size : '') + (busy ? ' busy' : '') + (pic ? ' pic' : ' mascot mascot-' + m)} aria-hidden>
      {pic ? <img src={src} alt="" draggable={false} onError={() => setBroken(src)} /> : <img src={MASCOT_AVATAR[m]} alt="" draggable={false} />}
    </span>
  )
}

/** While a reply streams, an unfinished link or formula is held back so the raw `[text](http…` or `$x^` never shows. */
function settle(text: string): string {
  let t = text.replace(/\[([^\]\n]*)\]\([^)\s]*\s*$/, '$1').replace(/\[([^\]\n]*)$/, '$1')
  const dollars = (t.match(/(?<!\\)\$/g) ?? []).length
  if (dollars % 2) t = t.slice(0, t.lastIndexOf('$')).replace(/\$$/, '')
  return t
}

// ------------------------------------------------------------------ what the coach did on the way
const STEP_ICON: Record<string, LucideIcon> = {
  web_search: Globe, get_day: CalendarDays, get_history: History, read_file: FileText, list_files: FolderOpen,
  add_stuck_point: Flag, resolve_stuck_point: Check, add_day_note: StickyNote, append_coach_log: NotebookPen,
  update_future_day: CalendarClock, remember: Brain, create_practice_test: ClipboardList,
}

/** A step's label in the interface language: the server's fixed labels from the dictionary, the ones with a date,
 *  a count or a file name by their pattern. */
function stepLabel(s: string): string {
  const k = tx(s)
  if (k !== s) return k
  let m: RegExpExecArray | null
  if ((m = /^Looking at (\d{4}-\d\d-\d\d)$/.exec(s))) return tr('Looking at {d}', { d: fmtDate(m[1]) })
  if ((m = /^Re-planning (\d{4}-\d\d-\d\d)$/.exec(s))) return tr('Re-planning {d}', { d: fmtDate(m[1]) })
  if ((m = /^Reading the last (\d+) days$/.exec(s))) return tr('Reading the last {n} days', { n: m[1] })
  if ((m = /^Writing practice test (.+)$/.exec(s))) return tr('Writing practice test {n}', { n: m[1] })
  if ((m = /^Reading (.+)$/.exec(s))) return tr('Reading {f}', { f: m[1] })
  if ((m = /^Browsing (.+)$/.exec(s))) return tr('Browsing {f}', { f: m[1] })
  return s
}

/** A run of steps between two paragraphs: each one a line with its icon, a spinner while it runs and a tick when it
 *  is done. Once the reply is finished a run of more than two folds to one line, opened with a click. */
function Steps({ list, live, unfold }: { list: ChatStep[]; live?: boolean; unfold?: boolean }) {
  const [open, setOpen] = useState(false)
  // many steps fold into one line, except on a reply just written here: folding them as it finishes moves its text
  const fold = !live && !unfold && list.length > 2
  const rows = (
    <ol className="csteps-l">
      {list.map((x, i) => {
        const Icon = STEP_ICON[x.tool] ?? Wrench
        return (
          <li key={i} className={'cstep ' + x.state}>
            <span className="cstep-ic" aria-hidden="true"><Icon size={13} strokeWidth={1.7} /></span>
            <span className="cstep-t">{stepLabel(x.label)}</span>
            <span className="cstep-s" aria-hidden="true">
              {x.state === 'run' ? <span className="cstep-spin" /> : x.state === 'err' ? <CircleAlert size={13} strokeWidth={1.8} /> : <Check size={13} strokeWidth={2} />}
            </span>
            <span className="sr-only">{x.state === 'run' ? tr('running') : x.state === 'err' ? tr('failed') : tr('done')}</span>
          </li>
        )
      })}
    </ol>
  )
  if (!fold) return <div className="csteps">{rows}</div>
  return (
    <div className={'csteps fold' + (open ? ' open' : '')}>
      <button type="button" className="csteps-h" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="csteps-ics" aria-hidden="true">
          {[...new Set(list.map((x) => x.tool))].slice(0, 4).map((t) => { const Icon = STEP_ICON[t] ?? Wrench; return <Icon key={t} size={12} strokeWidth={1.7} /> })}
        </span>
        <span className="cstep-t">{tr('{n} steps', { n: list.length })}{list.some((x) => x.state === 'err') ? ' · ' + tr('one failed') : ''}</span>
        <ChevronRight size={13} strokeWidth={1.8} className="csteps-chev" />
      </button>
      {open && rows}
    </div>
  )
}

type Part = { kind: 'text'; text: string } | { kind: 'steps'; list: ChatStep[] }
/** The reply cut where each step happened: the text written before it, the step, the text after. */
function parts(text: string, steps: ChatStep[] | undefined): Part[] {
  const out: Part[] = []
  let pos = 0
  for (const x of steps ?? []) {
    const at = Math.max(pos, Math.min(x.at, text.length))
    const chunk = text.slice(pos, at)
    if (chunk.trim()) out.push({ kind: 'text', text: chunk })
    const last = out[out.length - 1]
    if (last?.kind === 'steps') last.list.push(x)
    else out.push({ kind: 'steps', list: [x] })
    pos = at
  }
  const rest = text.slice(pos)
  if (rest.trim()) out.push({ kind: 'text', text: rest })
  return out
}

function Reply({ text, steps, ctx, live, unfold, onNav, fade }: { text: string; steps?: ChatStep[]; ctx: Ctx; live?: boolean; unfold?: boolean; onNav?: () => void; fade?: (part: number) => FadePlugin | undefined }) {
  if (!steps?.length) return text ? <div className="md"><CoachMd text={text} ctx={ctx} onNav={onNav} fade={fade?.(0)} /></div> : null
  let k = 0
  return <>{parts(text, steps).map((p, i) => p.kind === 'text'
    ? <div key={i} className="md"><CoachMd text={p.text} ctx={ctx} onNav={onNav} fade={fade?.(k++)} /></div>
    : <Steps key={i} list={p.list} live={live} unfold={unfold} />)}</>
}

/** Your message as you wrote it; past a dozen lines it folds, so pasted code doesn't fill the screen. */
function UserText({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.split('\n').length > 12 || text.length > 900
  if (!long) return <>{text}</>
  return (
    <span className={'msg-long' + (open ? ' open' : '')}>
      <span className="msg-long-t">{text}</span>
      <button type="button" className="msg-long-b" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? tr('Show less') : tr('Show all')}</button>
    </span>
  )
}

// ------------------------------------------------------------------ a reply as it streams
/** The reply as shown while it streams. Text comes off the network in bursts of uneven size and timing; shown as it
 *  lands it jumps and stalls, and chasing each burst makes the pace swing. So it is played back like a buffered
 *  video instead:
 *  - it first holds a little back: until ~140 letters have come, or 0.45 s has passed, or the reply is complete (a
 *    short reply then plays in one smooth run; a long one starts almost at once and is never held up);
 *  - then it moves at a reading pace: the rate text is arriving, held between 45 and 170 letters a second, and
 *    faster (up to 2.5×) only while more than ~1.2 s of text is waiting; the speed glides (0.5 s) instead of jumping,
 *    so a lump from the provider never shows as a rush;
 *  - once the reply is complete, the rest plays out at an even pace that ends within 2.5 s (a short rest sooner), and
 *    the caller waits for that (flowDone) before the finished reply takes its place, so the end is never stamped in.
 *  It shows whole words only: the half-word a burst ends on waits for the rest. Opened mid-reply, it starts where the
 *  reply is instead of replaying it. `caught` is true when everything that came is on screen. */
// letters: held back at the start; ms: the longest it holds back; letters per second: slowest and usual pace;
// seconds: how much waiting text is normal (more makes it speed up); seconds: the longest the rest takes at the end
const FLOW_START = 140, FLOW_HOLD = 450, FLOW_MIN = 45, FLOW_BASE = 170, FLOW_LAG = 1.2, FLOW_END = 2.5
function useFlow(target: string, complete = false): { text: string; caught: boolean } {
  const [n, setN] = useState(target.length)
  const pos = useRef(target.length)
  const shown = useRef(target)
  const want = useRef(target)
  const fin = useRef(complete)
  const raf = useRef(0)
  const vel = useRef(0)                       // letters per second now
  const started = useRef(target.length > 0)   // opened mid-reply: already playing
  const firstAt = useRef(0)
  const lastIn = useRef(0)
  const arrivals = useRef<{ t: number; n: number }[]>([])
  want.current = target
  fin.current = complete
  useEffect(() => {
    const now = performance.now()
    lastIn.current = now
    if (!firstAt.current && target.length) firstAt.current = now
    // the time before the first word (thinking, a tool) is not part of the rate
    const log = arrivals.current
    if (target.length) log.push({ t: now, n: target.length })
    while (log.length > 2 && now - log[0].t > 2500) log.shift()
    // the text was rewritten (a "replace" event), not added to: go back to where the two still agree
    const prev = shown.current
    if (!target.startsWith(prev)) {
      arrivals.current = target.length ? [{ t: now, n: target.length }] : []
      let i = 0
      while (i < prev.length && i < target.length && prev[i] === target[i]) i++
      pos.current = i
      setN(i)
    }
    if (reducedMotion()) { pos.current = target.length; setN(target.length); return }
    if (raf.current || pos.current >= target.length) return
    let last = now
    const tick = (t0: number) => {
      const t = want.current
      const dt = Math.min(64, t0 - last) / 1000
      last = t0
      const done = fin.current
      if (!started.current) {
        if (!(done || t.length >= FLOW_START || t0 - firstAt.current >= FLOW_HOLD)) { raf.current = requestAnimationFrame(tick); return }
        started.current = true
      }
      // a trailing half-word (up to 24 letters) waits for its end, unless the reply is complete or nothing more has
      // come for a while
      const half = done ? -1 : t.search(/(?<=\s)\S{1,24}$/)
      const end = half > 0 && performance.now() - lastIn.current < 700 ? half : t.length
      const backlog = end - pos.current
      if (backlog <= 0) {
        // keep checking while a held-back half-word waits; else stop until more comes
        if (end < t.length) { vel.current *= 0.5; raf.current = requestAnimationFrame(tick); return }
        raf.current = 0
        return
      }
      // the pace: how fast text is coming in (letters per second over the last couple of seconds), held to a
      // reading pace; faster only to work off a long wait, so a lump from the provider never shows as a rush
      const lg = arrivals.current
      const span = lg.length > 1 ? Math.max(0.4, (performance.now() - lg[0].t) / 1000) : 0
      const rate = span ? (lg[lg.length - 1].n - lg[0].n) / span : FLOW_BASE
      const base = Math.max(FLOW_MIN, Math.min(FLOW_BASE, rate))
      let goal: number
      if (done) {
        // complete: the rest at an even pace, ending within FLOW_END seconds (sooner when little is left)
        goal = Math.max(base, backlog / Math.min(FLOW_END, Math.max(0.6, backlog / FLOW_BASE)))
      } else {
        const lag = base * FLOW_LAG                                   // what may stay waiting, in letters
        goal = base * Math.max(0.5, Math.min(2.5, backlog <= lag ? 0.5 + 0.5 * backlog / lag : backlog / lag))
      }
      vel.current += (goal - vel.current) * Math.min(1, dt / 0.5)
      pos.current = Math.min(end, pos.current + Math.max(12, vel.current) * dt)
      // to the end of the word the pace has reached, so a word never shows half-written (the pace itself goes on
      // from where it is, so long words don't make it lurch)
      let cut = Math.floor(pos.current)
      if (cut < end) {
        const sp = t.slice(cut, end).search(/\s/)
        cut = sp < 0 ? end : cut + sp
      }
      setN((x) => (x === cut ? x : cut))
      raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
  }, [target, complete])
  useEffect(() => () => { cancelAnimationFrame(raf.current); raf.current = 0 }, [])
  const text = target.slice(0, n)
  shown.current = text
  return { text, caught: (started.current || complete) && n >= target.length }
}

/** A finished turn waits for its DraftView to play the reply out before the stored message takes its place.
 *  `flowing` is set while a DraftView for that turn still has text to show; with none on screen nothing waits. */
const flowing = new Map<string, boolean>()
const flowWait = new Map<string, () => void>()
function flowDone(key: string, max = 6000): Promise<void> {
  return new Promise((res) => {
    if (!flowing.get(key)) { res(); return }
    const t = window.setTimeout(fin, max)
    function fin() { window.clearTimeout(t); flowWait.delete(key); res() }
    flowWait.set(key, fin)
  })
}

/** Each word of a streaming reply comes in on its own: from clear and a little soft to sharp, so new words wash in
 *  one after another behind the caret instead of being stamped on. A rehype step (the last one, after KaTeX) wraps
 *  the words that are still coming in a span with the fade; a word that is in wraps nothing, so the finished reply
 *  is plain text again. Formulas and code come in as one piece.
 *
 *  Markdown is drawn afresh on every update, and a closing ** or a list taking shape redraws a stretch of it. So each
 *  word remembers when it first showed (by its place in the drawn text), and a redrawn word picks its fade up where
 *  it was (a negative animation-delay) instead of starting over. */
const FADE_MS = 650
type HNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HNode[] }
export type FadePlugin = () => (tree: HNode) => void
type FadeState = { total: number; batches: { from: number; t: number }[] }

function fadeStep(st: FadeState): FadePlugin {
  return () => (tree) => {
    const now = performance.now()
    const prev = st.total
    st.batches = st.batches.filter((b) => now - b.t < FADE_MS)
    const age = (i: number) => {
      if (i >= prev) return 0
      for (let j = st.batches.length - 1; j >= 0; j--) if (i >= st.batches[j].from) return now - st.batches[j].t
      return Infinity
    }
    let i = 0
    const len = (n: HNode): number => n.type === 'text' ? (n.value ?? '').length : (n.children ?? []).reduce((a, c) => a + len(c), 0)
    const mark = (n: HNode, a: number) => {
      const p = (n.properties ??= {})
      const c = p.className
      p.className = Array.isArray(c) ? [...c, 'fw'] : c ? [String(c), 'fw'] : ['fw']
      p.style = `--fw:${-Math.round(a)}ms`
    }
    const walk = (n: HNode) => {
      if (!n.children) return
      const out: HNode[] = []
      let plain = ''
      const flush = () => { if (plain) { out.push({ type: 'text', value: plain }); plain = '' } }
      for (const c of n.children) {
        if (c.type === 'text') {
          for (const w of (c.value ?? '').split(/(\s+)/)) {
            if (!w) continue
            const a = /^\s/.test(w) ? Infinity : age(i)
            i += w.length
            if (a < FADE_MS) { flush(); const sp: HNode = { type: 'element', tagName: 'span', properties: {}, children: [{ type: 'text', value: w }] }; mark(sp, a); out.push(sp) }
            else plain += w
          }
          continue
        }
        flush()
        const cls = c.properties?.className
        const unit = c.type === 'element' && (c.tagName === 'pre' || c.tagName === 'code' || (Array.isArray(cls) && (cls.includes('katex') || cls.includes('katex-display'))))
        if (unit) {
          const a = age(i)
          i += Math.max(1, len(c))
          if (a < FADE_MS) mark(c, a)
        } else walk(c)
        out.push(c)
      }
      flush()
      n.children = out
    }
    walk(tree)
    if (i > prev) st.batches.push({ from: prev, t: now })
    else if (i < prev) st.batches = st.batches.filter((b) => b.from < i)
    st.total = i
  }
}

/** The fade for each text part of a streaming reply (the parts between its steps count apart). */
function useFade(): ((part: number) => FadePlugin | undefined) | undefined {
  const states = useRef(new Map<number, FadeState>())
  return useMemo(() => {
    if (reducedMotion()) return undefined
    return (part: number) => {
      let st = states.current.get(part)
      if (!st) { st = { total: 0, batches: [] }; states.current.set(part, st) }
      return fadeStep(st)
    }
  }, [])
}

/** Keeps a reply in view as it grows, but only while the reader is at the bottom: scrolled up to read, they stay put.
 *  Finds the box that scrolls (the panel's thread, the popup's body or the page) and remembers per box whether it was
 *  at the bottom when last scrolled. */
const pinned = new WeakMap<HTMLElement, boolean>()
function scroller(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p
  }
  return null
}
function followBottom(el: HTMLElement) {
  const box = scroller(el)
  if (!box) return
  if (!pinned.has(box)) {
    pinned.set(box, true)
    box.addEventListener('scroll', () => pinned.set(box, box.scrollHeight - box.scrollTop - box.clientHeight < 64), { passive: true })
  }
  if (pinned.get(box)) box.scrollTop = box.scrollHeight
}

function DraftView({ draft, name, ctx, turn }: { draft: Draft; name: string; ctx: Ctx; turn: string }) {
  const flow = useFlow(draft.text, !!draft.done)
  useEffect(() => () => { flowing.delete(turn); flowWait.get(turn)?.() }, [turn])
  const fade = useFade()
  // the finished turn waits (flowDone) until the reply has played out here, and the last words have finished washing
  // in: the stored reply that takes its place has no fade, so swapping earlier would snap them to full at once
  const playing = !(draft.done && flow.caught)
  useEffect(() => {
    flowing.set(turn, true)
    if (playing) return
    const t = window.setTimeout(() => { flowing.set(turn, false); flowWait.get(turn)?.() }, fade ? FADE_MS : 0)
    return () => window.clearTimeout(t)
  }, [turn, playing, fade])
  const shown = settle(flow.text)
  const running = draft.steps?.some((x) => x.state === 'run')
  const lastIsStep = !!draft.steps?.length && draft.steps[draft.steps.length - 1].at >= shown.trimEnd().length
  const writing = !running && draft.phase === 'writing' && !!shown && !lastIsStep
  const body = useRef<HTMLDivElement>(null)
  // no caret: the words washing in show where the reply is going on
  useLayoutEffect(() => { if (body.current) followBottom(body.current) })
  return (
    <div className="msg assistant streaming">
      <CoachAvatar ctx={ctx} size="sm" busy />
      <div className="msg-b" ref={body}>
        {draft.tests?.map((t) => <GenLog key={t.id} id={t.id} init={t.live} compact />)}
        <Reply text={shown} steps={draft.steps} ctx={ctx} live fade={fade} />
        {/* a running step is its own indicator; between steps and before the first word the thinking line shows */}
        {writing || running ? null : <Thinking phase={draft.phase} label={draft.label} since={draft.since} name={name} />}
      </div>
    </div>
  )
}

function RuleLine({ current, locked, short, ctx }: { current: Task | null; locked?: boolean; short?: boolean; ctx?: Ctx }) {
  const [asking, setAsking] = useState(false)
  const mins = current ? Math.floor(current.spent_sec_live / 60) : 0
  const early = current?.meta?.explain_early != null
  const hintLeft = current && current.learning && !early ? Math.max(0, 30 - mins) : 0
  const why = tr('While a learning task runs, the coach spends its first 30 minutes on guiding questions and points you to the right part of the source, so you try it yourself first; then it also explains the concept. "Explain now" opens explanations early. With no task running it explains directly. It never writes the solution to your own exercise; example code that teaches an idea is fine.')
  const explainNow = () => {
    if (!current || !ctx) return
    setAsking(true)
    ctx.run(api.explainNow(current.id)).then((r) => { if (r) { ctx.notify(tr('Explanations are open for this task')); ctx.refresh() } }).finally(() => setAsking(false))
  }
  if (short) return (
    <div className="rule short" title={why}>
      <ShieldCheck size={13} strokeWidth={1.5} />
      <span>{!current
        ? tr('No task running: the coach explains directly · never your exercise solutions')
        : hintLeft ? tr('Task running: guiding questions · explanations in {n} min · never the solution', { n: hintLeft })
        : early ? tr('Task running: explanations open (you asked early) · never the solution')
        : tr('Task running: guiding questions and explanations · never the solution')}</span>
      {hintLeft > 0 && ctx && <button className="mini rule-act" disabled={asking} onClick={explainNow}
        title={tr('Open concept explanations now instead of in {n} min. Trying first helps you remember, so use it when you are really stuck.', { n: hintLeft })}>{tr('Explain now')}</button>}
    </div>
  )
  return (
    <div className="rule">
      <ShieldCheck size={14} strokeWidth={1.5} />
      <span>
        {locked ? <>{tr('Test in progress: closed book. Ask from the test for a rule or formula')}</> : <>
          {tr("The coach doesn't write your exercise solutions; it can show example code.")}{' '}
          {current
            ? hintLeft ? tr('Right now it asks guiding questions and points you to the source; concept explanations open in {n} min.', { n: hintLeft }) : tr('Concept explanations are open for this task')
            : tr('With no task running it explains directly; during a task, explanations open 30 min in.')}
        </>}
      </span>
    </div>
  )
}

/** The coach's mode as a chip in the composer's toolbar (the long rule is its tooltip), with "Explain now" beside it
    while explanations are still closed. Takes the place of the rule line under the box. */
function ModeChip({ current, locked, ctx }: { current: Task | null; locked: boolean; ctx: Ctx }) {
  const [asking, setAsking] = useState(false)
  const mins = current ? Math.floor(current.spent_sec_live / 60) : 0
  const early = current?.meta?.explain_early != null
  const hintLeft = current && current.learning && !early ? Math.max(0, 30 - mins) : 0
  const why = tr('While a learning task runs, the coach spends its first 30 minutes on guiding questions and points you to the right part of the source, so you try it yourself first; then it also explains the concept. "Explain now" opens explanations early. With no task running it explains directly. It never writes the solution to your own exercise; example code that teaches an idea is fine.')
  const label = locked ? tr('Closed book')
    : !current ? tr('Explains')
    : hintLeft ? tr('Guiding · {n} min', { n: hintLeft })
    : tr('Explains · task on')
  const explainNow = () => {
    if (!current) return
    setAsking(true)
    ctx.run(api.explainNow(current.id)).then((r) => { if (r) { ctx.notify(tr('Explanations are open for this task')); ctx.refresh() } }).finally(() => setAsking(false))
  }
  return <>
    <span className="cbar-chip" title={why} tabIndex={0}><ShieldCheck size={14} strokeWidth={1.6} /><span>{label}</span></span>
    {hintLeft > 0 && !locked && <button type="button" className="cbar-chip act" disabled={asking} onClick={explainNow}
      title={tr('Open concept explanations now instead of in {n} min. Trying first helps you remember, so use it when you are really stuck.', { n: hintLeft })}>{tr('Explain now')}</button>}
  </>
}

/** The model the coach answers with, how hard it thinks and how long it answers: one button in the composer
 *  ("gemini-3.5-flash-lite · Fast") that opens a menu like a chat app's. The models on top are the ones that make sense
 *  for this provider (its fast chat model and its stronger one); "More models" lists everything it offers, with a
 *  search. Changes are the same settings as Settings → AI providers and Coach settings, saved at once. */
function ModelMenu({ ctx }: { ctx: Ctx }) {
  const [s, setS] = useState<CoachSettings | null>(null)
  const [open, setOpen] = useState(false)
  const [catalog, setCatalog] = useState<AiModel[] | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  useEffect(() => { api.coach().then(setS).catch(() => {}) }, [ctx.version])
  const pid = s?.provider_id ?? ''
  useEffect(() => {
    if (!open || !pid || catalog) return
    api.aiModels(pid).then((r) => setCatalog(r.models.map(toModel).filter((m) => m.chat))).catch(() => setCatalog([]))
  }, [open, pid, catalog])
  useEffect(() => { setCatalog(null) }, [pid])
  if (!s) return null
  const short = (id: string) => id.replace(/^(anthropic|openai|google|meta-llama|models)\//, '').replace(/^claude-/, '').replace(/-\d{8}$/, '')
  const active = s.model_active
  const effName = (e: Effort) => tx(s.effort_labels[e]?.split(':')[0] ?? e)
  // the part after "Fast:" as the line's hint, starting with a capital
  const after = (v: string | undefined) => { const x = (v ?? '').split(':').slice(1).join(':').trim(); return x ? x[0].toUpperCase() + x.slice(1) : '' }
  const takesEffort = s.effort_levels.length > 0
  const reload = () => api.coach().then(setS).catch(() => {})
  const saveCoach = (b: Partial<Pick<CoachSettings, 'effort' | 'verbosity'>>) => {
    const next = { ...s, ...b }
    setS(next)
    ctx.run(api.saveCoach({ name: next.name, personality: next.personality, verbosity: next.verbosity, effort: next.effort, model: next.model, language: next.language }))
      .then((r) => { if (r) setS(r) })
  }
  const pickModel = async (id: string) => {
    if (!pid || id === active) return
    setS({ ...s, model_active: id })
    if (await ctx.run(api.aiPut({ models: { [pid]: { chat: id } } }))) { reload(); ctx.refresh() }
  }
  const pickProvider = async (id: string) => {
    if (id === pid) return
    const order = [id, ...s.ready.map((r) => r.id).filter((x) => x !== id)]
    if (await ctx.run(api.aiPut({ order }))) { reload(); ctx.refresh() }
  }
  const k = s.models_known
  const known = k ? [
    { id: k.default_chat || k.chat, hint: tr('Fastest, for quick answers') },
    { id: k.main || k.default_main, hint: tr('Stronger, for harder questions') },
  ] : []
  if (active && !known.some((m) => m.id === active)) known.unshift({ id: active, hint: tr('Chosen in Settings') })
  const top = known.filter((m, i) => m.id && known.findIndex((x) => x.id === m.id) === i)
  const items: Item[] = [
    ...top.map((m) => ({ label: short(m.id), text: m.id, hint: m.hint, checked: m.id === active, onSelect: () => pickModel(m.id) })),
    { sep: true },
    { label: tr('Thinking'), value: takesEffort ? effName(s.effort) : tr('Model decides'), disabled: !takesEffort,
      sub: s.effort_levels.map((e) => ({ label: effName(e), hint: after(tx(s.effort_labels[e])), checked: s.effort === e, onSelect: () => saveCoach({ effort: e }) })) },
    { label: tr('Answer length'), value: tx(s.verbosity_labels[String(s.verbosity)] ?? '').split(':')[0].replace(/ \((default|varsayılan)\)/, ''),
      sub: [1, 2, 3, 4, 5].map((v) => {
        const full = tx(s.verbosity_labels[String(v)] ?? '')
        return { label: full.split(':')[0].replace(/ \((default|varsayılan)\)/, ''), hint: after(full), checked: s.verbosity === v, onSelect: () => saveCoach({ verbosity: v }) }
      }) },
    { label: tr('More models'), value: catalog ? String(catalog.length) : undefined,
      sub: catalog === null ? [{ label: tr('Loading the list…'), disabled: true }]
        : catalog.length === 0 ? [{ label: tr('This provider gave no list'), disabled: true }]
        : catalog.map((m) => ({ label: m.name && m.name !== m.id ? m.name : short(m.id), text: m.id + ' ' + m.name, hint: m.name && m.name !== m.id ? m.id : undefined,
            value: m.free ? tr('free') : undefined, checked: m.id === active, onSelect: () => pickModel(m.id) })) },
    ...(s.ready.length > 1 ? [{ label: tr('Provider'), value: s.provider,
      sub: s.ready.map((r) => ({ label: r.label, checked: r.id === pid, onSelect: () => pickProvider(r.id) })) } as Item] : []),
  ]
  return (
    <>
      <button ref={btn} type="button" className={'cbar-model' + (open ? ' open' : '')} onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu" aria-expanded={open} title={tr('Model, thinking and answer length')}>
        {active && <span className="cbar-name">{short(active)}</span>}
        {takesEffort && <span className="cbar-eff">{effName(s.effort)}</span>}
        <ChevronDown size={13} strokeWidth={1.8} className="cbar-chev" />
      </button>
      <Menu anchor={btn} open={open} onClose={() => setOpen(false)} items={items} label={tr('Model and thinking')} className="model-menu" align="end"
        foot={<>{s.provider && <span>{tr('Answering with {provider}.', { provider: s.provider })} </span>}
          <a href="#/settings/ai" onClick={() => setOpen(false)}>{tr('All AI settings')}</a></>} />
    </>
  )
}

// ------------------------------------------------------------------ small pieces
function Confirm({ onYes, label, icon }: { onYes: () => void; label: string; icon?: React.ReactNode }) {
  const [ask, setAsk] = useState(false)
  useEffect(() => { if (!ask) return; const t = setTimeout(() => setAsk(false), 3000); return () => clearTimeout(t) }, [ask])
  return ask
    ? <button className="mini danger" onClick={() => { setAsk(false); onYes() }}>{tr('Delete?')}</button>
    : <button className="mini" onClick={() => setAsk(true)} title={label} aria-label={label}>{icon ?? <Trash2 size={13} strokeWidth={1.5} />}</button>
}

/** Reads a reply aloud with the browser's own voices, in Turkish when it is written in Turkish. One at a time: starting
 *  another stops this one. The text is read without Markdown marks, code and formulas. */
let speaking: { stop: () => void } | null = null
function speakable(md: string): string {
  return md.replace(/```[\s\S]*?```/g, ' ').replace(/\$\$[\s\S]*?\$\$/g, ' ').replace(/\$[^$\n]+\$/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*\|?[-:| ]+\|?\s*$/gm, ' ').replace(/[*_`#>|~]/g, ' ')
    .replace(/\s+/g, ' ').trim()
}
function SpeakBtn({ text }: { text: string }) {
  const [on, setOn] = useState(false)
  useEffect(() => () => { if (on) speechSynthesis.cancel() }, [on])
  if (typeof speechSynthesis === 'undefined') return null
  const toggle = () => {
    if (on) { speechSynthesis.cancel(); return }
    speaking?.stop()
    const u = new SpeechSynthesisUtterance(speakable(text))
    u.lang = /[çğıöşüÇĞİÖŞÜ]/.test(text) ? 'tr-TR' : 'en-US'
    const v = speechSynthesis.getVoices().find((x) => x.lang.toLowerCase().startsWith(u.lang.slice(0, 2)))
    if (v) u.voice = v
    u.onend = u.onerror = () => { setOn(false); if (speaking?.stop === stop) speaking = null }
    const stop = () => { speechSynthesis.cancel(); setOn(false) }
    speaking = { stop }
    setOn(true)
    speechSynthesis.speak(u)
  }
  return (
    <button className={'mini' + (on ? ' on' : '')} onClick={toggle} aria-pressed={on}
      title={on ? tr('Stop reading') : tr('Read aloud')} aria-label={on ? tr('Stop reading') : tr('Read aloud')}>
      {on ? <Square size={12} strokeWidth={1.8} /> : <Volume2 size={14} strokeWidth={1.5} />}
    </button>
  )
}

/** Thumbs up or down on a reply; pressing the lit one takes it back. A reply marked down is named to the coach in the
 *  next turn, so it tries another way. */
function RateBtns({ m, onRated, ctx }: { m: ChatMsg; onRated: (r: number) => void; ctx: Ctx }) {
  const set = (r: number) => {
    const next = m.rating === r ? 0 : r
    onRated(next)
    ctx.run(api.rateMsg(m.id, next)).then((ok) => { if (ok === undefined) onRated(m.rating ?? 0) })
  }
  return <>
    <button className={'mini' + (m.rating === 1 ? ' on' : '')} onClick={() => set(1)} aria-pressed={m.rating === 1}
      title={tr('Good reply')} aria-label={tr('Good reply')}><ThumbsUp size={13} strokeWidth={1.5} /></button>
    <button className={'mini' + (m.rating === -1 ? ' on' : '')} onClick={() => set(-1)} aria-pressed={m.rating === -1}
      title={tr('Not helpful')} aria-label={tr('Not helpful')}><ThumbsDown size={13} strokeWidth={1.5} /></button>
  </>
}

function CopyBtn({ text }: { text: string }) {
  const [ok, setOk] = useState(false)
  return (
    <button className="mini" title={tr('Copy')} aria-label={tr('Copy')} onClick={() => {
      navigator.clipboard?.writeText(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1200) }).catch(() => {})
    }}>{ok ? <Check size={13} strokeWidth={1.75} /> : <Copy size={13} strokeWidth={1.5} />}</button>
  )
}

const dayLabel = (ds: string, today: string) => {
  if (ds === today) return tr('Today')
  const y = new Date(today + 'T12:00:00'); y.setDate(y.getDate() - 1)
  if (Number.isNaN(y.getTime())) return fmtDate(ds)   // today not loaded yet
  if (ds === y.toISOString().slice(0, 10)) return tr('Yesterday')
  return fmtDate(ds)
}

// ------------------------------------------------------------------ conversation list
/** The sidebar's recent conversations: grouped by day, rename and delete on hover; opening one goes to the Nix page. */
export function Recents({ ctx, active, onOpen }: { ctx: Ctx; active: number | null; onOpen: (id: number) => void }) {
  const [list, setList] = useState<Convo[]>([])
  const load = useCallback(() => { api.convos().then((x) => setList(x.convos)).catch(() => {}) }, [])
  useEffect(() => { load() }, [load, ctx.version])
  useEffect(() => { window.addEventListener(LIST_EV, load); return () => window.removeEventListener(LIST_EV, load) }, [load])
  if (!list.length) return null
  return (
    <div className="side-recents" aria-label={tr('Recent conversations')}>
      <div className="side-recents-h">{tr('Recents')}</div>
      <ConvoList list={list} today={ctx.meta?.today ?? ''} active={active} ctx={ctx} reload={() => { load(); window.dispatchEvent(new Event(LIST_EV)) }} onOpen={onOpen} onNew={() => {}} hideNew />
    </div>
  )
}

function ConvoList({ list, today, active, onOpen, onNew, ctx, reload, hideNew }: {
  list: Convo[]; today: string; active: number | null; onOpen: (id: number) => void; onNew: () => void; ctx: Ctx; reload: () => void; hideNew?: boolean
}) {
  const [edit, setEdit] = useState<{ id: number; title: string } | null>(null)
  const groups = useMemo(() => {
    const m = new Map<string, Convo[]>()
    for (const c of list) m.set(c.date, [...(m.get(c.date) ?? []), c])
    return [...m.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))
  }, [list])
  const rename = async (title: string) => {
    if (!edit) return
    const t = title.trim(), id = edit.id
    setEdit(null)
    if (t && t !== edit.title) { await ctx.run(api.renameConvo(id, t)); reload() }
  }
  return (
    <div className="convos">
      <RenameChat open={edit != null} title={edit?.title ?? ''} onClose={() => setEdit(null)} onSave={rename} />
      {!hideNew && <button className="btn sm convo-new" onClick={onNew}><Plus size={14} strokeWidth={1.5} />{tr('New chat for today')}</button>}
      {groups.length === 0 && <div className="empty">{tr('No conversations yet')}</div>}
      {groups.map(([d, cs]) => (
        <div key={d} className="convo-group">
          <div className="convo-day">{dayLabel(d, today)}</div>
          {cs.map((c) => (
            <div key={c.id} className={'convo-row' + (c.id === active ? ' on' : '')}>
              <button className="convo-open" onClick={() => onOpen(c.id)}>
                <span className="convo-title">{c.title || tr('Untitled')}</span>
                <span className="convo-meta mono">{c.count} · {c.updated_at.slice(11, 16)}</span>
              </button>
              <div className="convo-act">
                <button className="mini" title={tr('Rename')} aria-label={tr('Rename')} onClick={() => setEdit({ id: c.id, title: c.title })}><Pencil size={13} strokeWidth={1.5} /></button>
                <Confirm label={tr('Delete conversation')} onYes={async () => { await ctx.run(api.delConvo(c.id)); if (storedConvo(ctx.meta?.today) === c.id) storeConvo(ctx.meta?.today, null); reload() }} />
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------ settings

const MASCOTS: { id: Mascot; name: string; line: string }[] = [
  { id: 'waymark', name: 'Waymark-chan', line: 'Hand-drawn; changes pose with what you do' },
  { id: 'nix', name: 'Nix', line: 'The firefly that lights the trail' },
]

/** Who stands on the coach's page: a card per mascot with its picture. */
function MascotTiles({ ctx }: { ctx: Ctx }) {
  const cur = ctx.meta?.coach_mascot ?? 'waymark'
  const pick = async (m: Mascot) => { if (m !== cur && await ctx.run(api.coachMascot(m))) ctx.refresh() }
  return (
    <div className="cs-mascots" role="radiogroup" aria-label={tr('Mascot')}>
      {MASCOTS.map((m) => (
        <button key={m.id} type="button" role="radio" aria-checked={cur === m.id} className={'cs-mascot' + (cur === m.id ? ' on' : '')} onClick={() => pick(m.id)}>
          <CoachAvatar ctx={ctx} size="big" mascot={m.id} />
          <span className="cs-mascot-b"><b>{m.name}</b><span>{tx(m.line)}</span></span>
          {cur === m.id && <Check className="cs-mascot-ok" size={14} strokeWidth={2.2} />}
        </button>
      ))}
    </div>
  )
}

/** A picture of one's own, used instead of the mascot's next to the coach's replies. */
/** Whether Waymark-chan also stands in a corner of the other pages (Buddy.tsx). */
function BuddyRow() {
  const [on, setOn] = useBuddyOn()
  return (
    <div className="cs-row cs-buddy">
      <div className="cs-rl">
        <span className="cs-t">{tr('On every page')}</span>
        <div className="cs-h">{tr('She stands in a corner and reacts to your day: a task started or done, a commit, a test, a stuck moment. Drag her to another corner')}</div>
      </div>
      <Switch checked={on} onChange={setOn} label={tr('On every page')} />
    </div>
  )
}

function PictureRow({ ctx }: { ctx: Ctx }) {
  const has = !!ctx.meta?.coach_avatar
  const [busy, setBusy] = useState(false)
  const choose = () => {
    const inp = document.createElement('input')
    inp.type = 'file'; inp.accept = 'image/png,image/jpeg,image/webp,image/gif'
    inp.onchange = async () => {
      const f = inp.files?.[0]
      if (!f) return
      setBusy(true)
      try { await api.coachAvatar(await squareAvatar(f)); ctx.refresh() }
      catch (e) { ctx.notify(tr('The picture wasn\'t saved: {e}', { e: (e as Error).message }), 'err') }
      finally { setBusy(false) }
    }
    inp.click()
  }
  return (
    <div className="cs-row cs-pic">
      <div className="cs-rl">
        <span className="cs-t">{tr('Your own picture')}</span>
        <div className="cs-h">{tr('Optional. Shown next to the replies instead of the mascot; any image, cut to a circle')}</div>
      </div>
      <span className="cs-pic-a">
        {has && <CoachAvatar ctx={ctx} size="sm" busy={busy} />}
        <button type="button" className="btn sm" onClick={choose} disabled={busy}><ImageUp size={14} strokeWidth={1.6} />{has ? tr('Change') : tr('Upload')}</button>
        {has && <button type="button" className="btn ghost sm" disabled={busy} onClick={async () => { if (await ctx.run(api.coachAvatarDelete())) ctx.refresh() }}>{tr('Remove')}</button>}
      </span>
    </div>
  )
}

/** The coach's settings, saved the moment they change (a text when you leave the box, the reply length when the
    slider stops). Shown in Settings → Coach and in the coach panel's own settings. */
export function CoachSettingsView({ ctx, split }: { ctx: Ctx; split?: boolean }) {
  type Form = { name: string; personality: string; verbosity: number; effort: Effort; language: ReplyLanguage }
  const [s, setS] = useState<CoachSettings | null>(null)
  const [form, setForm] = useState<Form>({ name: '', personality: '', verbosity: 2, effort: 'low', language: 'auto' })
  const [note, setNote] = useState('')
  const [edit, setEdit] = useState<{ id: number; text: string } | null>(null)
  const [saved, markSaved] = useSaved()
  const timer = useRef<number>(0)
  const ids = useId()
  const load = useCallback((x: CoachSettings) => { setS(x); setForm({ name: x.name, personality: x.personality, verbosity: x.verbosity, effort: x.effort, language: x.language }) }, [])
  useEffect(() => { api.coach().then(load).catch(() => {}) }, [load])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  if (!s) return <div className="settings" />
  const commit = async (patch: Partial<Form>) => {
    const next = { ...form, ...patch }
    setForm(next)
    if (!next.name.trim()) return
    const x = await ctx.run(api.saveCoach({ ...next, model: '' }))
    if (x) { load(x); markSaved(); ctx.refresh() }
  }
  const later = (patch: Partial<Form>) => {   // the slider: saved once it stops moving
    setForm((f) => ({ ...f, ...patch }))
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => commit(patch), 450)
  }
  const memo = async (p: Promise<CoachSettings>) => { const x = await ctx.run(p); if (x) setS(x); return x }
  const length = ['', 'terse', 'short', 'moderate', 'detailed', 'thorough']
  const model = s.provider ? `${s.provider} · ${s.model_active || tr('no model chosen')}` : tr('No AI provider is set up')
  // Settings → Coach and the coach panel's own settings: the same cards, one under the other
  return (
    <div className={'cs' + (split ? ' wide' : '')}>
      <section className="cs-card cs-hero" aria-label={tr('Name and picture')}>
        <div className="cs-id">
          <CoachAvatar ctx={ctx} size="hero" />
          <div className="cs-id-b">
            <input className="cs-name" value={form.name} maxLength={32} aria-label={tr('Name')} spellCheck={false}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              onBlur={() => { if (!form.name.trim()) setForm({ ...form, name: s.name }); else if (form.name !== s.name) commit({}) }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
            <div className="cs-model">
              <span className="mono" title={tr('Each provider has its own coach model; choose it under AI providers.')}>{model}</span>
              <button type="button" className="cs-link" onClick={() => ctx.go({ kind: 'settings', section: 'ai' })}>{tr('Change')}</button>
            </div>
          </div>
          {saved && <span className="sg-saved cs-saved" role="status"><Check size={13} strokeWidth={2.2} />{tr('Saved')}</span>}
        </div>
        <div className="cs-sec">
          <span className="cs-t">{tr('Mascot')}</span>
          <MascotTiles ctx={ctx} />
        </div>
        {(ctx.meta?.coach_mascot ?? 'waymark') === 'waymark' && <BuddyRow />}
        <PictureRow ctx={ctx} />
      </section>

      <section className="cs-card" aria-label={tr('How it replies')}>
        <h2 className="cs-ct">{tr('How it replies')}</h2>
        <div className="cs-row stack">
          <div className="cs-rl"><span className="cs-t">{tr('Reply length')}</span><span className="cs-v">{tx(length[form.verbosity])}</span></div>
          <Slider label={tr('Reply length')} min={1} max={5} value={form.verbosity} valueText={length[form.verbosity]} onChange={(v) => later({ verbosity: v })} />
          <div className="range-ends t3"><span>{tr('Terse')}</span><span>{tr('Detailed')}</span></div>
          <div className="cs-h">{s.verbosity_labels[String(form.verbosity)]}</div>
        </div>
        <div className="cs-row">
          <div className="cs-rl"><span className="cs-t">{tr('Reply language')}</span><div className="cs-h">{tx(s.language_labels[form.language] ?? '')}</div></div>
          <div className="seg" role="radiogroup" aria-label={tr('Reply language')}>
            {(['auto', 'tr', 'en'] as ReplyLanguage[]).map((l) => (
              <button key={l} type="button" role="radio" aria-checked={form.language === l} className={form.language === l ? 'on' : ''}
                onClick={() => commit({ language: l })}>{{ auto: tr('Auto'), tr: 'Türkçe', en: 'English' }[l]}</button>
            ))}
          </div>
        </div>
        <div className="cs-row stack">
          <div className="cs-rl"><span className="cs-t">{tr('Thinking')}</span></div>
          <div className="seg" role="radiogroup" aria-label={tr('Thinking effort')}>
            {(['low', 'medium', 'high', 'xhigh', 'max'] as Effort[]).map((e) => (
              <button key={e} type="button" role="radio" aria-checked={form.effort === e} className={form.effort === e ? 'on' : ''}
                onClick={() => commit({ effort: e })}>{{ low: tr('Fast'), medium: tr('Balanced'), high: tr('Deep'), xhigh: tr('Deeper'), max: tr('Max') }[e]}</button>
            ))}
          </div>
          <div className="cs-h">{tx(s.effort_labels[form.effort] ?? '')}</div>
        </div>
      </section>

      <section className="cs-card" aria-label={tr('Personality')}>
        <h2 className="cs-ct"><label htmlFor={ids + 'p'}>{tr('Personality')}</label><span className="cs-n mono">{form.personality.length}/1200</span></h2>
        <p className="cs-h cs-lead">{tr('Tone only. The core rules always win: no code or solutions, the 30-minute hint rule, thresholds')}</p>
        <textarea id={ids + 'p'} className="input cs-text" rows={4} maxLength={1200} value={form.personality}
          placeholder={tr('e.g. Dry humour, calls me out when I procrastinate, uses football analogies')}
          onChange={(e) => setForm({ ...form, personality: e.target.value })} onBlur={() => { if (form.personality !== s.personality) commit({}) }} />
      </section>

      <section className="cs-card" aria-label={tr('Memory')}>
        <h2 className="cs-ct">{tr('Memory')}<span className="cs-n mono">{s.memory.length}/50</span></h2>
        <p className="cs-h cs-lead">{tr('Facts and preferences the coach keeps in mind in every conversation. You can also say "remember that…" in chat')}</p>
        {s.memory.length > 0 && (
          <div className="notes">
            {s.memory.map((n) => (
              <div key={n.id} className="note-row">
                {edit?.id === n.id ? (
                  <form className="note-edit" onSubmit={async (e) => { e.preventDefault(); if (await memo(api.editNote(n.id, edit.text))) setEdit(null) }}>
                    <textarea className="input" rows={2} autoFocus maxLength={400} value={edit.text} aria-label={tr('Edit note')}
                      onChange={(e) => setEdit({ ...edit, text: e.target.value })}
                      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEdit(null) } }} />
                    <div className="inline-form">
                      <button type="button" className="btn ghost sm" onClick={() => setEdit(null)}>{tr('Cancel')}</button>
                      <button className="btn sm" disabled={!edit.text.trim()}>{tr('Save')}</button>
                    </div>
                  </form>
                ) : (
                  <>
                    <span className="note-t">{n.text}</span>
                    <div className="convo-act">
                      <button className="mini" title={tr('Edit')} aria-label={tr('Edit note')} onClick={() => setEdit({ id: n.id, text: n.text })}><Pencil size={13} strokeWidth={1.5} /></button>
                      <Confirm label={tr('Delete note')} onYes={() => memo(api.delNote(n.id))} />
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
        <form className="inline-form cs-add" onSubmit={async (e) => { e.preventDefault(); if (note.trim() && await memo(api.addNote(note))) setNote('') }}>
          <input className="input" value={note} maxLength={400} placeholder={tr('Add a note, e.g. I learn faster with diagrams')} aria-label={tr('New memory note')} onChange={(e) => setNote(e.target.value)} />
          <button className="btn sm" disabled={!note.trim()}><Plus size={14} strokeWidth={1.5} />{tr('Add')}</button>
        </form>
      </section>
    </div>
  )
}

// ------------------------------------------------------------------ suggestions
type Sugg = { label: string; send?: string; fill?: string }

/** What to ask, from what's going on: the running task, open sticking points, the time of day. One click sends it;
 *  the ones that need a word from you fill the box instead. */
function suggestions(ctx: Ctx, current: Task | null): Sugg[] {
  const out: Sugg[] = []
  const day = ctx.today
  const tasks = (day?.blocks ?? []).flatMap((b) => b.tasks)
  const next = tasks.find((t) => t.status === 'todo')
  const stuck = (day?.stuck ?? []).filter((x) => !x.resolved)
  if (current) {
    out.push({ label: tr('What does “{t}” ask of me?', { t: current.title }), send: `I'm on "${current.title}". In plain words, what does this task ask me to do, and how should I start?` })
    out.push({ label: tr('I\'m stuck on this task'), fill: `I'm stuck on "${current.title}". Here's where: ` })
    out.push({ label: tr('Quiz me on it'), send: `Ask me 3 short questions, one at a time, to check I understood the topic of "${current.title}". Wait for my answer before the next.` })
  } else if (next) {
    out.push({ label: tr('Get me ready for “{t}”', { t: next.title }), send: `Next I'm starting "${next.title}". Before the formal version: what is the idea in plain words, with a concrete picture or numbers, and what do I need from earlier courses? Check that with one quick question. Keep it short.` })
  }
  if (stuck[0]) out.push({ label: tr('Work through: {t}', { t: stuck[0].summary }), send: `Help me understand my sticking point "${stuck[0].summary}". Don't give me the answer; ask me questions until I get it.` })
  out.push({ label: tr('What should I do now?'), send: 'Looking at my day so far, what should I do now, and why?' })
  out.push({ label: tr('How is my week going?'), send: 'How is my week going against the plan? Be honest, and name one thing to change.' })
  out.push({ label: tr('Explain a term'), fill: 'Explain this term simply, with one example: ' })
  return out.slice(0, 5)
}

const hello = () => { const h = new Date().getHours(); return tr(h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening') }

// ------------------------------------------------------------------ panel
/** Toggleable right panel: conversations, the streamed thread and the coach's settings. */
/** The empty box shows what you could ask: one example is typed out, held, then erased for the next, like someone
 *  thinking aloud. The first line is the plain prompt; with reduced motion it simply stays. */
function useTyping(lines: string[], on: boolean): { text: string; line: number } {
  const [st, setSt] = useState({ text: lines[0] ?? '', line: 0 })
  const key = lines.join('\n')
  useEffect(() => {
    setSt({ text: lines[0] ?? '', line: 0 })
    if (!on || lines.length < 2) return
    let i = 0, n = lines[0].length, dir = -1, t = 0
    const step = () => {
      if (dir < 0) {
        if (n > 0) { n--; setSt({ text: lines[i].slice(0, n), line: i }); t = window.setTimeout(step, 26) }
        else { i = (i + 1) % lines.length; dir = 1; t = window.setTimeout(step, 900) }
      } else if (n < lines[i].length) {
        n++; setSt({ text: lines[i].slice(0, n), line: i }); t = window.setTimeout(step, 55 + Math.random() * 70)
      } else { dir = -1; t = window.setTimeout(step, i === 0 ? 6000 : 4800) }
    }
    t = window.setTimeout(step, 5000)
    return () => window.clearTimeout(t)
  }, [key, on])  // eslint-disable-line react-hooks/exhaustive-deps
  return st
}

/** The typed-out example, in a component of its own: its many small updates must not re-render the panel, or React
 *  writes the box's value back on every frame and eats a character still being composed (ç, ş, dead keys, an IME).
 *  The example on show (not the plain first line) goes into `take`, so Tab can put it in the box. */
function TypeHint({ lines, on, take }: { lines: string[]; on: boolean; take: React.MutableRefObject<string> }) {
  const { text, line } = useTyping(lines, on)
  const real = line > 0 && text.length > 0
  useEffect(() => { take.current = real ? lines[line] : '' }, [real, line, lines, take])
  useEffect(() => () => { take.current = '' }, [take])
  return (
    <div className="type-hint" aria-hidden="true">
      {text}<span className="type-caret" />
      {real && text === lines[line] && <kbd className="type-tab">Tab</kbd>}
    </div>
  )
}

function examples(name: string, current: Task | null): string[] {
  const out = [tr('Ask {name} anything…', { name })]
  if (current) out.push(tr('Get me ready for “{t}”', { t: current.title.split(' · ')[0] }))
  out.push(tr('Make me a practice test mixing equations and C pointers'), tr('Explain where my last unit test went wrong'),
    tr('Give me one hard problem on today’s topic, no hints'), tr('Move tomorrow’s C block to Friday'), tr('Sum up what I learned this week in five lines'))
  return out
}

type PanelProps = {
  ctx: Ctx; current: Task | null; hasKey: boolean; locked: boolean; onClose: () => void
  /** the side panel's own window over the page, and the switch between the two */
  floating?: boolean; onFloat?: () => void; onHeadDown?: (e: React.PointerEvent) => void
  /** docked: the head was dragged off the side; the pointer is still down at (x, y), (dx, dy) into the window */
  onTearOff?: (g: Grab) => void
}

/** A drag that goes on in another element: where the pointer is and where it holds the window */
export type Grab = { x: number; y: number; dx: number; dy: number; pointerId?: number }

const FLOAT_SIZE = 'ctu.coach.float.size'
const FLOAT_POS = 'ctu.coach.float.pos'
const SNAP = 24   // px from the window's side where letting go docks the coach there

/** The coach in a window of its own over the page: everything the side panel does (conversations, settings, the
    chat), moved by its head and sized from its corner, both remembered. It stays open over full-screen tests too. */
export function CoachWindow({ grab, onDock, ...props }: Omit<PanelProps, 'floating' | 'onHeadDown' | 'onTearOff'> & {
  /** a drag already going on: the window was just torn off the docked panel and follows the pointer */
  grab?: Grab | null
  /** let go at a side of the window: dock there */
  onDock: (side: 'left' | 'right') => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(() => {
    if (grab) return { x: grab.x - grab.dx, y: grab.y - grab.dy }
    try { return JSON.parse(localStorage.getItem(FLOAT_POS) ?? 'null') } catch { return null }
  })
  const [snap, setSnap] = useState<'left' | 'right' | null>(null)
  const [size] = useState<{ w: number; h: number }>(() => {
    try { return JSON.parse(localStorage.getItem(FLOAT_SIZE) ?? '') } catch { return { w: 420, h: 600 } }
  })
  const [, redraw] = useState(0)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      try { localStorage.setItem(FLOAT_SIZE, JSON.stringify({ w: el.offsetWidth, h: el.offsetHeight })) } catch { /* only a preference */ }
    })
    ro.observe(el)
    const onWin = () => redraw((n) => n + 1)   // a smaller window keeps the head on screen
    window.addEventListener('resize', onWin)
    return () => { ro.disconnect(); window.removeEventListener('resize', onWin) }
  }, [])
  const dockRef = useRef(onDock)
  useEffect(() => { dockRef.current = onDock }, [onDock])
  // the window follows the pointer that grabbed it until that pointer is let go (or the browser takes it over: a
  // cancelled touch must end the drag too, or the window would jump to every later touch); at a side of the screen it
  // shows where it would dock
  const stopFollow = useRef<(() => void) | null>(null)
  const follow = useCallback((dx: number, dy: number, pointerId?: number) => {
    stopFollow.current?.()
    let last: { x: number; y: number } | null = null
    let edge: 'left' | 'right' | null = null
    const mine = (ev: PointerEvent) => pointerId == null || ev.pointerId === pointerId
    const move = (ev: PointerEvent) => {
      if (!mine(ev)) return
      if (ev.pointerType === 'mouse' && !(ev.buttons & 1)) { end(ev); return }   // the button came up outside the page
      last = { x: ev.clientX - dx, y: Math.max(8, Math.min(window.innerHeight - 56, ev.clientY - dy)) }
      edge = ev.clientX <= SNAP ? 'left' : ev.clientX >= window.innerWidth - SNAP ? 'right' : null
      setPos(last)
      setSnap(edge)
    }
    const off = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end)
      stopFollow.current = null
    }
    const end = (ev: PointerEvent) => {
      if (!mine(ev)) return
      off()
      setSnap(null)
      // only a real let-go at a side docks; a cancelled touch leaves the window where it is
      if (edge && ev.type !== 'pointercancel') { dockRef.current(edge); return }
      if (last) try { localStorage.setItem(FLOAT_POS, JSON.stringify(last)) } catch { /* only a preference */ }
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end)
    stopFollow.current = off
  }, [])
  useEffect(() => () => stopFollow.current?.(), [])   // docked or closed mid-drag: nothing keeps listening
  const grabbed = useRef(false)
  useEffect(() => { if (grab && !grabbed.current) { grabbed.current = true; follow(grab.dx, grab.dy, grab.pointerId) } }, [grab, follow])
  const start = (e: React.PointerEvent) => {
    if (!box.current || e.button !== 0 || (e.target as HTMLElement).closest('button, a, input, textarea, select')) return
    e.preventDefault()
    const r = box.current.getBoundingClientRect()
    follow(e.clientX - r.left, e.clientY - r.top, e.pointerId)
  }
  const place: React.CSSProperties = pos
    ? { left: Math.max(8 - size.w + 160, Math.min(pos.x, window.innerWidth - 160)), top: Math.max(8, Math.min(pos.y, window.innerHeight - 56)) }
    : { right: 24, bottom: 24 }
  return <>
    {snap && <div className={'coach-dock-hint ' + snap} aria-hidden="true" />}
    <div ref={box} className={'coach-float' + (snap ? ' snapping' : '')} style={{ width: size.w, height: size.h, ...place }}>
      <CoachPanel {...props} floating onHeadDown={start} />
    </div>
  </>
}

/** A stored thread, keeping the finished reply put on screen before it was stored (a negative id) when the stored
 *  thread doesn't have it yet. */
function withLocalReply(prev: ChatMsg[], stored: ChatMsg[]): ChatMsg[] {
  const local = prev.filter((m) => m.id < 0 && m.role === 'assistant')
  if (!local.length) return stored
  const lastAsked = Math.max(0, ...stored.filter((m) => m.role === 'user').map((m) => m.id))
  return stored.some((m) => m.role === 'assistant' && m.id > lastAsked) ? stored : [...stored, ...local]
}

export function CoachPanel({ ctx, current, hasKey, locked, onClose, page = false, onPreview, openId, floating, onFloat, onHeadDown, onTearOff }: PanelProps & {
  /** the Nix page: conversations on the left, the chat in the middle, what the coach made opens on the right */
  page?: boolean; onPreview?: (href: string) => void; openId?: number
}) {
  const today = ctx.meta?.today
  const name = ctx.meta?.coach_name || 'Coach'
  const [view, setView] = useState<'chat' | 'list'>('chat')
  // the Nix page opens on a new chat, like a fresh chat app; the side panel picks up where you left off
  const [cid, setCid] = useState<number | null>(() => (page ? null : storedConvo(today)))
  const [fresh, setFresh] = useState(page)
  const [list, setList] = useState<Convo[]>([])
  const [msgs, setMsgs] = useState<ChatMsg[]>([])
  const [text, setText] = useState('')
  const own = useTurn(ctx, 'panel')
  const { pending, userId, run, end: endTurn } = own
  // a question asked in the popup and continued here: show its reply as it streams
  const otherK = useSyncExternalStore(subscribe, () => otherKey('panel', fresh ? null : cid))
  const other = useSyncExternalStore(subscribe, () => (otherK ? getTurn(otherK) : NONE))
  const draft = own.draft ?? other.draft
  const stop = () => { own.stop(); if (otherK) ctls.get(otherK)?.abort() }
  const end = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const busy = draft != null
  const savedId = useRef<number | null>(null) // server id of the message being sent, once stored
  // A message shown before it was stored (a negative id) keeps that id as its React key once the stored copy takes
  // its place, so the swap changes nothing on screen (no second entrance, no redrawn suggestions). And a reply just
  // written here keeps what it showed while written: its steps unfolded and the cards of the tests it made.
  const alias = useRef(new Map<number, number>())
  const justDone = useRef(new Map<number, { tests?: Draft['tests'] }>())
  const keyOf = (m: ChatMsg) => alias.current.get(m.id) ?? m.id

  // a new conversation about to start inside a project (startProjectChat)
  const [freshProject, setFreshProject] = useState<Queued['project'] | null>(null)
  // a temporary chat: not listed, not kept, no memory notes; deleted on the server as soon as it is left (another
  // chat opened, a new one started, the panel or the tab closed)
  const [temp, setTemp] = useState(false)
  const tempId = useRef<number | null>(null)
  const dropTemp = useCallback(() => {
    const id = tempId.current
    tempId.current = null
    if (id != null) { ctls.get('panel')?.abort(); api.delConvo(id).catch(() => {}) }
  }, [])
  const open = useCallback((id: number | null) => {
    dropTemp(); setTemp(false)
    setCid(id); setFresh(id == null); setFreshProject(null); storeConvo(today, id); setView('chat')
  }, [today, dropTemp])
  const toggleTemp = () => {
    const on = !temp
    open(null)
    setTemp(on)
    setMsgs([])
    if (page) ctx.go({ kind: 'nix' })
  }
  useEffect(() => {
    const bye = () => { if (tempId.current != null) { api.dropConvo(tempId.current); tempId.current = null } }
    window.addEventListener('pagehide', bye)
    return () => { window.removeEventListener('pagehide', bye); dropTemp() }
  }, [dropTemp])

  const reload = useCallback(() => {
    api.convos().then((x) => {
      setList(x.convos)
      window.dispatchEvent(new Event(LIST_EV))
      setCid((c) => {
        if (c != null && (x.convos.some((k) => k.id === c) || c === tempId.current)) return c
        return fresh ? null : x.default
      })
    }).catch(() => {})
  }, [fresh])

  useEffect(() => { reload() }, [ctx.version, reload])
  // the same conversation reloaded (the app refreshes on the server's events): a reload that left before the reply
  // was saved must not take away the finished reply shown meanwhile
  const loadedFor = useRef<number | null>(null)
  useEffect(() => {
    if (cid == null) { setMsgs([]); loadedFor.current = null; return }
    let off = false
    const same = loadedFor.current === cid
    api.convo(cid).then((c) => {
      if (off) return
      loadedFor.current = cid
      setMsgs((prev) => (same ? withLocalReply(prev, c.messages) : c.messages))
    }).catch(() => { if (!off) setMsgs([]) })
    return () => { off = true }
  }, [cid, ctx.version])
  useEffect(() => {
    const f = (e: Event) => open((e as CustomEvent<number>).detail)
    window.addEventListener(CONVO_EV, f)
    return () => window.removeEventListener(CONVO_EV, f)
  }, [open])
  const wasBusy = useRef(busy)
  useEffect(() => {
    if (wasBusy.current && !busy && tempId.current == null) {
      const id = storedConvo(today)
      reload()
      if (id != null) { setCid(id); api.convo(id).then((c) => setMsgs(c.messages)).catch(() => {}) }
    }
    wasBusy.current = busy
  }, [busy, today, reload])
  // a new message (yours, or the reply starting or ending) brings the thread to its end; while the reply streams,
  // DraftView keeps it there unless you scrolled up to read
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [msgs.length, pending, !!draft, view, msgs[msgs.length - 1]?.followups?.length])

  const sendText = async (t: string, projectId?: number, files: ChatFile[] = []) => {
    if ((!t && !files.length) || busy || locked) return
    const d = new Date(), ts = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
    const display = t || '📎 ' + files.map((f) => f.name).join(', ')
    const mine: ChatMsg = { id: -d.getTime(), ts, role: 'user', display, files: files.length ? files : undefined }
    savedId.current = null
    let got: number | null = fresh ? null : cid
    const isTemp = temp
    const r = await run({ text: t, convo_id: fresh ? null : cid, new: fresh, project_id: fresh && !isTemp ? projectId ?? freshProject?.id ?? null : null, temporary: fresh && isTemp, files: files.map((f) => f.id) }, mine,
      (id, uid) => {
        got = id; savedId.current = uid; alias.current.set(uid, mine.id); setFresh(false); setCid(id)
        if (isTemp) tempId.current = id; else storeConvo(today, id)
      })
    if (r) await flowDone('panel')
    const localId = -d.getTime() - 1
    if (r) {
      if (r.id) alias.current.set(r.id, localId)
      justDone.current.set(localId, { tests: getTurn('panel').draft?.tests })
    }
    // the finished reply takes the place of the one playing in one and the same paint: done in two, a frame shows
    // either both or neither (which looks like the reply flashing). It stays until the stored thread arrives.
    flushSync(() => {
      // the stored thread may have been reloaded while the reply played out (the server says when it's saved), and
      // then the stored reply is already in it: the local copy goes in only when it isn't, or the reply shows twice
      if (r) setMsgs((m) => {
        const asked = savedId.current
        const stored = asked != null && m.some((x) => x.role === 'assistant' && x.id > asked)
        if (stored) return m.filter((x) => x.id !== mine.id)
        return [...m.filter((x) => x.id !== mine.id), ...(m.some((x) => x.id === asked) ? [] : [mine]), { id: localId, ts, role: 'assistant', display: r.reply, steps: r.steps, followups: r.followups }]
      })
      endTurn()
    })
    if (r) { got = r.convo_id; setCid(r.convo_id) }
    reload()
    if (got != null) api.convo(got).then((c) => setMsgs(c.messages)).catch(() => {})
  }
  const send = () => {
    const t = text.trim()
    if ((!t && !att.ready.length) || att.busy) return
    setText(''); sendText(t, undefined, att.ready); att.clear()
  }
  const sendRef = useRef(sendText)
  sendRef.current = sendText
  useEffect(() => {
    if (!page) return
    const take = () => {
      const q = queued
      if (!q) return
      queued = null
      open(null)
      setFreshProject(q.project)
      requestAnimationFrame(() => sendRef.current(q.text, q.project.id))
    }
    take()
    window.addEventListener(QUEUE_EV, take)
    return () => window.removeEventListener(QUEUE_EV, take)
  }, [page, open])

  const lastUser = [...msgs].reverse().find((m) => m.role === 'user')
  const lastAsst = msgs.length && msgs[msgs.length - 1].role === 'assistant' ? msgs[msgs.length - 1] : null
  const retry = async () => {
    if (!lastUser || busy || locked) return
    await ctx.run(api.delMsg(lastUser.id))
    setMsgs((m) => m.filter((x) => x.id < lastUser.id))
    sendText(onlyFiles(lastUser) ? '' : lastUser.display, undefined, lastUser.files)
  }
  const del = async (m: ChatMsg) => { if (await ctx.run(api.delMsg(m.id)) !== undefined) { reload(); if (cid) api.convo(cid).then((c) => setMsgs(c.messages)).catch(() => {}) } }

  // docked: pulling the head more than a few pixels lifts the panel off the side into a floating window
  const tearOff = (e: React.PointerEvent) => {
    if (!onTearOff || e.button !== 0 || (e.target as HTMLElement).closest('button, a, input, textarea, select')) return
    const head = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const x0 = e.clientX, y0 = e.clientY, id = e.pointerId
    // only this pointer, and only until it is let go or cancelled: a listener left behind by a touch the browser took
    // over (pointercancel, no pointerup) tore the panel off at the next finger moving anywhere on the screen
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      if (ev.pointerType === 'mouse' && !(ev.buttons & 1)) { done(ev); return }
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8) return
      done(ev)
      let w = 420
      try { w = JSON.parse(localStorage.getItem(FLOAT_SIZE) ?? '').w || w } catch { /* default size */ }
      onTearOff({ x: ev.clientX, y: ev.clientY, dx: Math.min(x0 - head.left, w - 120), dy: y0 - head.top, pointerId: id })
    }
    const done = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', done); window.removeEventListener('pointercancel', done)
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', done); window.addEventListener('pointercancel', done)
  }

  const off = !hasKey || locked
  const att = useChatFiles(off)
  const pickFiles = useRef<(() => void) | null>(null)
  const [dropping, setDropping] = useState(false)
  const conv = list.find((c) => c.id === cid)
  // While a reply is on its way, the thread ends at the question: the app reloads the stored thread when the server
  // says the reply is saved (the stream's end), and that copy must not show in full above the reply still playing out.
  const inflight = draft ? (own.draft ? userId : other.userId) : null
  const stored0 = inflight != null ? msgs.filter((m) => m.id <= inflight) : msgs
  // a reply the popup just finished in this conversation, until the stored thread has it
  const handed = !draft && cid != null ? finishedIn.get(cid) : undefined
  // what a reply just written here (or in the popup) showed besides its text
  const extra = (m: ChatMsg) => (handed && m.id === handed.id ? { tests: handed.tests } : justDone.current.get(keyOf(m)))
  const stored = handed && !msgs.some((m) => m.id === handed.id) ? [...stored0, handed] : stored0
  useEffect(() => {
    if (!handed || cid == null || !msgs.some((m) => m.id === handed.id)) return
    justDone.current.set(handed.id, { tests: handed.tests })   // it keeps looking the same once stored
    finishedIn.delete(cid)
  }, [handed, msgs, cid])
  // once the stored copy of the message has loaded, stop showing the local one
  const shown = pending && !stored.some((m) => m.id === userId) ? [...stored, pending] : stored

  // a practice test the coach starts opens beside the chat as it is written
  const seenTests = useRef(new Set<number>())
  useEffect(() => {
    if (!page || !onPreview) return
    for (const x of draft?.tests ?? []) if (!seenTests.current.has(x.id)) { seenTests.current.add(x.id); onPreview(`#/test/${x.id}`) }
  }, [draft?.tests, page, onPreview])
  // and so does an explanation page it writes, once its link is in the reply
  const seenExplain = useRef(new Set<string>())
  const draftText = draft?.text ?? ''
  useEffect(() => {
    if (!page || !onPreview) return
    // a board it draws, too (make_board: a canvas page in the notes)
    for (const m of draftText.matchAll(/\(#\/(explain|notes)\/(\d+)\)/g)) {
      const href = `#/${m[1]}/${m[2]}`
      if (!seenExplain.current.has(href)) { seenExplain.current.add(href); onPreview(href) }
    }
  }, [draftText, page, onPreview])
  useEffect(() => { if (page && openId != null && openId !== cid) open(openId) }, [page, openId])  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!page) return
    const f = () => { open(null); requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.nix .composer textarea')?.focus()) }
    window.addEventListener(NEW_EV, f)
    return () => window.removeEventListener(NEW_EV, f)
  }, [page, open])
  useEffect(() => { if (page && !fresh && !temp && cid != null && cid !== openId) ctx.go({ kind: 'nix', id: cid }) }, [page, fresh, temp, cid])  // eslint-disable-line react-hooks/exhaustive-deps
  const [me, setMe] = useState('')
  useEffect(() => { if (page) api.profile().then((p) => setMe((p.me.name || p.me.system_name || '').trim().split(/\s+/)[0] ?? '')).catch(() => {}) }, [page])
  // a Khan unit test is a full-screen sheet of its own; everything else opens beside the chat
  const take = useCallback((href: string) => { if (!onPreview || href.startsWith('#/khan-test/')) return false; onPreview(href); return true }, [onPreview])

  const reduce = useReducedMotion()
  const hints = useMemo(() => examples(name, current), [name, current?.title])  // eslint-disable-line react-hooks/exhaustive-deps
  const hintNow = useRef('')
  const empty = shown.length === 0 && !draft
  // the replies the coach suggested after its last answer (none while it writes, or if it gave none)
  const followups = lastAsst && !busy && !off ? lastAsst.followups ?? [] : []
  const fillBox = (t: string) => {
    setText(t)
    requestAnimationFrame(() => {
      const ta = document.querySelector<HTMLTextAreaElement>(page ? '.nix .composer textarea' : '.coach .composer textarea')
      ta?.focus(); ta?.setSelectionRange(t.length, t.length)
    })
  }
  const pictureMode = useMemo(() => ({ onFix: fillBox }), [page])  // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (x: Sugg) => {
    if (x.send) sendText(x.send)
    else fillBox(x.fill ?? '')
  }
  const composer = (
    <form className={'composer' + (page ? ' big' : '') + (dropping ? ' dropping' : '')} onSubmit={(e) => { e.preventDefault(); if (busy) stop(); else send() }}
      onDragOver={(e) => { if (!off && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false) }}
      onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); setDropping(false); att.add(e.dataTransfer.files) }}>
      <div className="cbox" onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.querySelector('textarea')?.focus() }}>
      {page && empty && !text && !off && <TypeHint lines={hints} on={!reduce} take={hintNow} />}
      <textarea rows={page ? 2 : 1} value={text} autoFocus={page} aria-label={tr('Ask {name}', { name })}
        placeholder={!hasKey ? tr('Agent is off') : locked ? tr('Test in progress') : page && empty ? '' : tr('Ask {name} anything…', { name })} disabled={off}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => { const f = e.clipboardData.files; if (f.length) { e.preventDefault(); att.add(f) } }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
          else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'u' && pickFiles.current) { e.preventDefault(); pickFiles.current() }
          // Tab with an empty box takes what is suggested: the example being typed out, or the coach's first suggestion
          else if (e.key === 'Tab' && !e.shiftKey && !text && !e.nativeEvent.isComposing) {
            const take = (page && empty ? hintNow.current : '') || followups[0]
            if (take) { e.preventDefault(); fillBox(take) }
          }
        }} />
      <AttTray atts={att.atts} remove={att.remove} />
      <div className="cbar">
        <PlusMenu add={att.add} disabled={off || att.full || busy} pickRef={pickFiles} ctx={ctx} />
        <ModeChip current={current} locked={locked} ctx={ctx} />
        <span className="cbar-gap" />
        {hasKey && <ModelMenu ctx={ctx} />}
        {busy
          ? <button className="send stop" type="submit" aria-label={tr('Stop')} title={tr('Stop')}><Square size={12} strokeWidth={2.4} fill="currentColor" /></button>
          : <button className={'send' + ((text.trim() || att.ready.length) && !off && !att.busy ? ' on' : '')} type="submit" disabled={off || att.busy || (!text.trim() && !att.ready.length)} aria-label={tr('Send')} title={att.busy ? tr('Adding the files…') : tr('Send  Enter')}><ArrowUp size={16} strokeWidth={2} /></button>}
      </div>
      </div>
    </form>
  )
  // the coach's settings live in Settings → Coach (one place for them, laid out for a full page)
  const settingsBtn = (
    <button className="icon-btn" onClick={() => ctx.go({ kind: 'settings', section: 'coach' })} aria-label={tr('Coach settings')} title={tr('Coach settings')}><Settings2 size={16} strokeWidth={1.5} /></button>
  )
  const tempBtn = (
    <button className={'icon-btn temp-btn' + (temp ? ' on' : '')} onClick={toggleTemp} disabled={busy} aria-pressed={temp}
      aria-label={temp ? tr('Leave the temporary chat') : tr('Temporary chat')}
      title={temp ? tr('Leave the temporary chat (it is deleted)') : tr('Temporary chat: not saved, not in the list, no memory notes')}>
      <Ghost size={17} on={temp} />
    </button>
  )
  const tempNote = (
    <div className="temp-note" role="note">
      <Ghost size={15} />
      <span>{tr('Not saved and not listed; deleted as soon as you leave it. Memory notes are off.')}</span>
    </div>
  )
  const proj = !fresh && conv?.project_id ? { id: conv.project_id, name: conv.project ?? '' } : fresh ? freshProject : null
  // keyed by the reply, so a new set comes in with its own entrance instead of swapping words in place
  const follow = followups.length > 0 && (
    <div key={lastAsst ? keyOf(lastAsst) : 0} className="follow" role="group" aria-label={tr('Suggested replies')}>
      {followups.map((f, i) => (
        <button key={f} className="follow-b" style={{ '--i': i } as React.CSSProperties} onClick={() => sendText(f)}
          title={f + '\n' + (i === 0 && !text ? tr('Click to send · Tab puts it in the box') : tr('Click to send'))}>
          <span>{f}</span>{i === 0 && !text && <kbd className="follow-k" aria-hidden="true">Tab</kbd>}
        </button>
      ))}
    </div>
  )

  const thread = <>
    {temp && !empty && tempNote}
    {proj && <a className="convo-proj" href={`#/projects/${proj.id}`} title={tr('This chat is in the project {name}: its instructions, documents and memory apply', { name: proj.name })}>
      <FolderClosed size={13} strokeWidth={1.7} /><span>{proj.name}</span></a>}
    {conv && conv.date !== today && !fresh && <div className="convo-old t3">{tr('From {date}. Messages you send now use today\'s status', { date: fmtDate(conv.date) })}</div>}
    {shown.map((m) => (
      <div key={keyOf(m)} className={'msg ' + m.role}>
        {m.role === 'assistant' && <CoachAvatar ctx={ctx} size="sm" />}
        {/* a reply sits in the same box as while it was written, so it doesn't move when the two swap */}
        {m.role === 'assistant' ? <div className="msg-b">
          {extra(m)?.tests?.map((t) => <GenLog key={t.id} id={t.id} init={t.live} compact />)}
          <Reply text={m.display} steps={m.steps} ctx={ctx} unfold={!!extra(m)} />
        </div> : <div className="msg-u">{m.files?.length ? <MsgFiles files={m.files} /> : null}{!onlyFiles(m) && <UserText text={m.display} />}</div>}
        <div className="msg-foot">
          <time className="ts" dateTime={m.ts} title={`${fmtDate(m.ts.slice(0, 10))} ${m.ts.slice(11, 16)}`}>{m.ts.slice(11, 16)}</time>
          {/* while a reply is written the actions are hidden, not taken out: the line keeps its height, so nothing
              above the reply moves when they come back */}
          {m.id > 0 && (
            <span className={'msg-act' + (busy ? ' off' : '')} inert={busy || undefined}>
              <CopyBtn text={m.display} />
              {m.role === 'assistant' && <>
                <SpeakBtn text={m.display} />
                <RateBtns m={m} onRated={(r) => setMsgs((ms) => ms.map((x) => x.id === m.id ? { ...x, rating: r || undefined } : x))} ctx={ctx} />
              </>}
              {m === lastAsst && !locked && hasKey && <button className="mini" title={tr('Regenerate reply')} aria-label={tr('Regenerate reply')} onClick={retry}><RotateCcw size={13} strokeWidth={1.5} /></button>}
              <Confirm label={m.role === 'user' ? tr('Delete message and its reply') : tr('Delete reply')} onYes={() => del(m)} />
            </span>
          )}
        </div>
      </div>
    ))}
    {draft && <DraftView draft={draft} name={name} ctx={ctx} turn={own.draft ? 'panel' : otherK ?? 'panel'} />}
    <div ref={end} />
  </>
  if (page) {
    return (
      <PictureMode.Provider value={pictureMode}>
      <AppLinkCtx.Provider value={take}>
        <div className="nix">
          <section className={'nix-main' + (empty && view === 'chat' ? ' is-empty' : '') + (temp ? ' is-temp' : '')}>
            <Topo calm={!(empty && view === 'chat')} />
            <div className="nix-top">
              <span className="nix-top-gap" />
              <span className="nix-title">{temp ? tr('Temporary chat') : !empty && conv && !fresh ? (conv.title || tr('Untitled')) : ''}</span>
              {tempBtn}
              {settingsBtn}
            </div>
            {empty ? (
                <div className="nix-hello">
                  {ctx.meta?.coach_mascot === 'nix' ? <NixFly mood={busy ? 'think' : text ? 'look' : 'idle'} /> : <WayChan mood={busy ? 'think' : text ? 'look' : 'idle'} />}
                  {temp
                    ? <h1 className="nix-hi">{tr('Temporary chat')}<span className="nix-hi-q">{tr('Ask quickly. Nothing here is kept.')}</span></h1>
                    : <h1 className="nix-hi">{me ? tr('{hello}, {name}', { hello: hello(), name: me }) : hello()}<span className="nix-hi-q">{tr('What are we working on?')}</span></h1>}
                  {composer}
                  {temp && tempNote}
                  {hasKey && !locked
                    ? <div className="nix-sugg">{suggestions(ctx, current).map((x) => (
                        <button key={x.label} className="chip" onClick={() => pick(x)}>{x.label}</button>
                      ))}</div>
                    : <p className="ch-n">{locked ? tr('A test is in progress: the panel is off until you submit. Ask from the test with the Ask button: rules, formulas and words, not answers.') : tr('The agent is off. Add an AI provider in Settings.')}</p>}
                </div>
              ) : <>
                <div className="msgs nix-scroll" ref={scroller}><div className="nix-col">{thread}</div></div>
                <div className="nix-col nix-foot">{follow}{composer}</div>
              </>}
            <Scrollbar key={view + String(cid)} target={scroller} />
          </section>
        </div>
      </AppLinkCtx.Provider>
      </PictureMode.Provider>
    )
  }

  return (
    <PictureMode.Provider value={pictureMode}>
    <aside className={'coach' + (floating ? ' floating' : '') + (temp ? ' is-temp' : '')} aria-label={tr('Coach')}>
      <div className="coach-head" onPointerDown={floating ? onHeadDown : (e) => tearOff(e)}
        title={floating ? tr('Drag to move · resize from the corner') : onTearOff ? tr('Drag out to float') : undefined}>
        <CoachAvatar ctx={ctx} busy={busy} />
        <span className="coach-id">
          <span className="coach-name">{name}</span>
          <span className="coach-conv" title={conv?.title}>
            {view === 'list' ? tr('Conversations') : busy ? tr('thinking…') : temp ? tr('Temporary chat') : fresh || !conv ? tr('New chat') : (conv.title || tr('Untitled'))}
          </span>
        </span>
        {view === 'chat' && tempBtn}
        <button className={'icon-btn' + (view === 'list' ? ' on' : '')} onClick={() => setView((v) => (v === 'list' ? 'chat' : 'list'))} aria-label={tr('Conversations')} title={tr('Conversations')}><History size={16} strokeWidth={1.5} /></button>
        <button className="icon-btn" onClick={() => open(null)} aria-label={tr('New chat')} title={tr('New chat')} disabled={busy}><Plus size={16} strokeWidth={1.5} /></button>
        {settingsBtn}
        {onFloat && (floating
          ? <button className="icon-btn" onClick={onFloat} aria-label={tr('Dock to the side')} title={tr('Dock to the side')}><PanelRightOpen size={16} strokeWidth={1.5} /></button>
          : <button className="icon-btn" onClick={onFloat} aria-label={tr('Pop out into a floating window')} title={tr('Pop out into a floating window')}><PictureInPicture2 size={16} strokeWidth={1.5} /></button>)}
        <button className="icon-btn" onClick={onClose} aria-label={tr('Close coach panel')} title={tr('Close  ]')}><X size={16} strokeWidth={1.5} /></button>
      </div>

      {view === 'list' && <div className="msgs" ref={scroller}><ConvoList list={list} today={today ?? ''} active={fresh ? null : cid} ctx={ctx} reload={reload} onOpen={open} onNew={() => open(null)} /></div>}

      {view === 'chat' && <>
        <div className="msgs" ref={scroller}>
          {empty && (
            <div className="coach-hello">
              <CoachAvatar ctx={ctx} size="big" />
              <h3 className="ch-t">{temp ? tr('Temporary chat') : tr('{hello}. What are we working on?', { hello: hello() })}</h3>
              {temp && tempNote}
              {hasKey && !locked ? <>
                <p className="ch-n">{isTouch()
                  ? tr('{name} sees your plan, scores, repo files and sticking points. Pick one, or press and hold anything on the page and choose “Ask {name}”.', { name })
                  : tr('{name} sees your plan, scores, repo files and sticking points. Pick one, or right click anything on the page and choose “Ask {name}”.', { name })}</p>
                <div className="sugg">
                  {suggestions(ctx, current).map((x) => (
                    <button key={x.label} className="sugg-b" title={x.fill ? tr('Puts the start in the box for you to finish') : tr('Sends it now')} onClick={() => pick(x)}>
                      <span className="sugg-t">{x.label}</span>{x.fill ? <PenLine size={14} strokeWidth={1.7} className="sugg-go" /> : <ArrowUp size={14} strokeWidth={1.8} className="sugg-go" />}
                    </button>
                  ))}
                </div>
              </> : <p className="ch-n">{locked ? tr('A test is in progress: the panel is off until you submit. Ask from the test with the Ask button: rules, formulas and words, not answers.') : tr('The agent is off. Add ANTHROPIC_API_KEY to ctu-app/.env and restart the server.')}</p>}
            </div>
          )}
          {thread}
        </div>
        {follow}
        {composer}
      </>}
      <Scrollbar key={view + String(cid)} target={scroller} />
    </aside>
    </PictureMode.Provider>
  )
}

/** Small floating chat opened from the right-click menu, quoting what was clicked. Follow-ups stay in the same
 *  conversation; "Open in panel" continues it with the full history. */
/** "Pin to the board": the answer as a card beside what was asked about; once pinned it says so */
function PinButton({ onPin }: { onPin: () => void }) {
  const [done, setDone] = useState(false)
  return (
    <button className="btn ghost sm ask-pin" disabled={done} onClick={() => { onPin(); setDone(true) }}>
      {done ? <Check size={14} strokeWidth={2} /> : <Pin size={14} strokeWidth={1.8} />}{done ? tr('Pinned to the board') : tr('Pin to the board')}
    </button>
  )
}

/** How a thread sits inside a page (an explanation's step) instead of floating over it: no head to drag, the quote
 *  left out (it is right above), its own conversation, and for a check question the user's answer to it */
export type InlineAsk = {
  /** the conversation the thread belongs to (the explanation's own); else the day's */
  convo?: number | null
  /** the box takes the user's answer to this question, sent to be checked */
  answer?: boolean
  /** the words in the empty box */
  placeholder?: string
  /** part of the page for good: no close button */
  fixed?: boolean
}

export function AskPopup({ at, ctx, page, current, hasKey, exam = false, leaving, onClose, onOpenPanel, inline }: {
  /** preset: a question picked in the right-click menu (AskMenu), sent as soon as the popup opens */
  at: { x: number; y: number; context: string; preset?: { label: string; prompt: string }
    /** where the question came from can keep an answer: a board pins it beside the part asked about */
    pin?: (q: string, md: string) => void
    /** what the quote is part of (a board's title): told to the coach, not shown */
    where?: string }; ctx: Ctx; page: string; current: Task | null; hasKey: boolean
  /** a graded test is open: closed book, in a conversation of its own that the panel doesn't open */
  exam?: boolean
  /** closed, on its way out (motion.ts) */
  leaving?: boolean
  onClose: () => void; onOpenPanel: () => void
  /** set: a thread written into the page (see InlineAsk) */
  inline?: InlineAsk
}) {
  const name = ctx.meta?.coach_name || 'Coach'
  const [q, setQ] = useState('')
  const [ex, setEx] = useState<{ q: string; a: string | null; steps?: ChatStep[]; tests?: Draft['tests'] }[]>([])
  const [convo, setConvo] = useState<number | null>(null)
  const popupKey = 'popup' + useId()
  const { draft, run, stop, end: endTurn } = useTurn(ctx, popupKey)
  const box = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: at.x, top: at.y })
  const drag = useDrag()        // moved by its head, out of the way of the question; stays where it was put
  const ax = drag.pos?.x ?? at.x, ay = drag.pos?.y ?? at.y
  const input = useRef<HTMLTextAreaElement>(null)
  const busy = draft != null
  const context = at.context.trim()
  const first = ex.length === 0

  // keep the whole popup on screen as it grows. offsetWidth/Height, not getBoundingClientRect: the pop-in animation
  // scales the box, and a rect measured mid-animation is too small, which pushed the popup past the bottom edge
  useLayoutEffect(() => {
    const el = box.current
    if (!el || inline) return
    const place = () => {
      const w = el.offsetWidth || 420, h = el.offsetHeight || 240
      const left = Math.max(16, Math.min(ax, window.innerWidth - w - 16)), top = Math.max(16, Math.min(ay, window.innerHeight - h - 16))
      setPos((p) => (p.left === left && p.top === top ? p : { left, top }))
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    window.addEventListener('resize', place)
    return () => { ro.disconnect(); window.removeEventListener('resize', place) }
  }, [ax, ay])
  useEffect(() => { if (!inline) body.current?.scrollTo({ top: body.current.scrollHeight }) }, [ex.length, !!draft]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!busy) input.current?.focus({ preventScroll: !!inline }) }, [busy]) // eslint-disable-line react-hooks/exhaustive-deps
  // a question picked in the menu goes at once (once: StrictMode runs effects twice)
  const sentPreset = useRef(false)
  useEffect(() => { if (at.preset && !sentPreset.current) { sentPreset.current = true; send(at.preset) } }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // closing the popup doesn't cancel: the reply still lands in the conversation

  const send = async (preset?: { label: string; prompt: string }) => {
    if (busy || !hasKey) return
    const typed = preset ? '' : q.trim()
    const blank = !typed && first && !!context && !exam && !inline?.answer  // empty question about a quote: "explain this" (not in a test)
    if (!typed && !blank) return
    const question = preset?.label || typed || tr('Explain this')
    const quote = first && context ? context.slice(0, 600).split('\n').map((l) => `> ${l}`).join('\n') + '\n\n' : ''
    // the app's own lines are in [brackets] so the server's language detection ignores them
    // in a test the question on screen goes with every message: the user may have picked only a word of it, or moved on
    const onScreen = exam ? questionText() : ''
    const shown = onScreen && !(first && context === onScreen)
      ? `[the test question on screen]\n${onScreen.split('\n').map((l) => `> ${l}`).join('\n')}\n\n` : ''
    const said = inline?.answer && typed ? `[my answer to the check question quoted above: tell me what is right, what is wrong or missing and why; don't give the full solution unless my answer is right or I ask]\n${typed}` : typed
    const text = (first ? `[from the ${page} page${at.where ? `, the board “${at.where.replace(/[\]\n]/g, ' ')}”` : ''}]\n` : '') + shown + quote + (preset ? preset.prompt : blank ? '[no question typed: explain the quoted part]' : said)
    setEx((x) => [...x, { q: question, a: null }]); setQ('')
    const keep = (id: number) => { setConvo(id); if (!exam && !inline?.convo) storeConvo(ctx.meta?.today, id) }
    const r = await run(exam ? { text, convo_id: convo, new: convo == null, exam } : { text, convo_id: convo ?? inline?.convo ?? storedConvo(ctx.meta?.today) }, null, keep)
    if (r) await flowDone(popupKey)
    // in one paint with the reply that played out, as in the panel
    const tests = getTurn(popupKey).draft?.tests
    flushSync(() => {
      // a panel showing this conversation keeps the reply until its stored thread has it
      if (r?.id && !exam) {
        const now = new Date(), ts = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
        finishedIn.set(r.convo_id, { id: r.id, ts, role: 'assistant', display: r.reply, steps: r.steps, tests })
        window.setTimeout(() => { if (finishedIn.get(r.convo_id)?.id === r.id) finishedIn.delete(r.convo_id) }, 30000)
      }
      endTurn()
      if (r) setEx((x) => x.map((e, i) => (i === x.length - 1 ? { ...e, a: r.reply, steps: r.steps, tests } : e)))
      else { setEx((x) => x.slice(0, -1)); setQ(typed) }  // failed or stopped before a reply: give the question back
    })
    if (r) keep(r.convo_id)
    ctx.refresh()
  }
  const toPanel = () => { if (convo) showConvo(ctx.meta?.today, convo); onOpenPanel() }
  const placeholder = !hasKey ? tr('The coach is off: it needs an API key (Settings)')
    : inline?.placeholder && first ? inline.placeholder
    : !first ? tr('Ask a follow-up')
    : exam ? tr('Which rule, formula or word do you need?')
    : context ? tr('Ask, or press Enter to explain this') : tr('What do you want to ask {name}?', { name })
  const closedWhy = tr('Graded test: rules, formulas and words, never the answer to this question')

  return (
    <div className={'ask' + (exam ? ' closed' : '') + (leaving ? ' leaving' : '') + (inline ? ' inline' : '')} ref={box} role={inline ? 'region' : 'dialog'} aria-label={`Ask ${name}`}
      style={inline ? undefined : { ...pos, transformOrigin: `${at.x - pos.left}px ${at.y - pos.top}px` }}>
      {/* the head is the handle: who answers, from where, and in a test that it's closed book */}
      <div className="ask-head" onPointerDown={inline ? undefined : (e) => drag.start(e, box.current)}>
        <CoachAvatar ctx={ctx} size="sm" busy={busy} />
        <div className="ask-id">
          <span className="ask-title">{name}</span>
          {page && <span className="ask-page">{page}</span>}
        </div>
        {exam && <span className="ask-badge" title={closedWhy}><Lock size={11} strokeWidth={2} />{tr('Closed book')}</span>}
        <span className="ask-acts">
          {!exam && <button className="icon-btn sm" onClick={toPanel} aria-label={tr('Open in panel')} title={tr('Continue this in the coach panel')}><PanelRightOpen size={15} strokeWidth={1.5} /></button>}
          {!inline?.fixed && <button className="icon-btn sm" onClick={onClose} aria-label={tr('Close')} title={`${tr('Close')}  Esc`}><X size={15} strokeWidth={1.5} /></button>}
        </span>
      </div>
      <div className="ask-body" ref={body}>
        {context && !inline && (
          <div className="ask-quote" title={context.length > 280 ? context.slice(0, 600) : undefined}>
            <Markdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>{fixMathInMd(context)}</Markdown>
          </div>
        )}
        {exam && first && !draft && <p className="ask-note">{tr('Ask for a rule, a formula, a definition or what a word means. {name} won’t solve this question or check your answer.', { name })}</p>}
        {ex.map((e, i) => (
          <div key={i} className="ask-ex">
            <div className="msg user">{e.q}</div>
            {/* as it was while written: its steps unfolded and the cards of the tests it made */}
            {e.a != null && <div className="msg assistant"><div className="msg-b">
              {e.tests?.map((t) => <GenLog key={t.id} id={t.id} init={t.live} compact />)}
              <Reply text={e.a} steps={e.steps} ctx={ctx} onNav={onClose} unfold />
              {at.pin && <PinButton onPin={() => at.pin!(e.q, e.a!)} />}
            </div></div>}
          </div>
        ))}
        {draft && <DraftView draft={draft} name={name} ctx={ctx} turn={popupKey} />}
      </div>
      <form className="ask-compose" onSubmit={(e) => { e.preventDefault(); if (busy) stop(); else send() }}>
        <textarea ref={input} rows={1} className="ask-input" value={q} disabled={!hasKey || busy} placeholder={placeholder} aria-label={tr('Question for {name}', { name })}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
        {busy
          ? <button className="btn send" type="submit" aria-label={tr('Stop')} title={tr('Stop')}><Square size={12} strokeWidth={2.2} /></button>
          : <button className="btn primary send" type="submit" disabled={!hasKey || (!q.trim() && !(first && context && !exam && !inline?.answer))} aria-label={tr('Ask')}><ArrowUp size={15} strokeWidth={2} /></button>}
      </form>
      {!exam && !inline && <RuleLine current={current} short ctx={ctx} />}
    </div>
  )
}
