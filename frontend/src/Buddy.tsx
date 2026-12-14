import { useCallback, useEffect, useRef, useState, type MouseEvent as RMouseEvent, type PointerEvent as RPointerEvent } from 'react'
import { api } from './api'
import { t } from './i18n'
import { WayChan, type Pose } from './WayChan'

/* Waymark-chan outside the coach's page: she stands in a corner of the page you are on and follows the day. The server
   says what happens (App.tsx passes its stream on as the window event "ctu:server"): a task started, done or skipped,
   a commit, a stuck moment, a test written and handed in; she reacts with a pose and a short line in a bubble for a few
   seconds, then stands at ease again. On the notes she reads along; left alone for a while she dozes off. She is
   dragged to whichever corner suits (remembered on this computer) and turned off in the coach's settings. */

export type Corner = 'br' | 'bl' | 'tr' | 'tl'
const ON = 'ctu.buddy', CORNER = 'ctu.buddy.corner'
// her width on the page: smaller on a narrow one (a tablet upright, a phone), where she would cover more of it
const width = (page: number) => (page < 700 ? 124 : 156)
const EDGE = 14                                          // from the page's edges
const SLEEP_MS = 5 * 60_000                              // no input this long: she dozes off
const LATE_EVERY = 40 * 60_000                           // after midnight, now and then a word about sleep

const read = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v) } catch { return d } }
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* private mode */ } }

/** Whether she shows on every page (Settings → Coach). */
export function useBuddyOn(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => read(ON, true))
  useEffect(() => {
    const f = () => setOn(read(ON, true))
    window.addEventListener('ctu:buddy', f)
    return () => window.removeEventListener('ctu:buddy', f)
  }, [])
  return [on, useCallback((v: boolean) => { write(ON, v); setOn(v); window.dispatchEvent(new Event('ctu:buddy')) }, [])]
}

type Reaction = { pose: Pose; line?: string; ms?: number; coach?: boolean }

/** What a message from the server makes her do, if anything. */
function reactTo(kind: string, data: Record<string, unknown> | undefined): Reaction | Promise<Reaction | null> | null {
  if (kind === 'event') {
    switch (data?.type) {
      case 'start': return { pose: 'go', line: t("Let's go!") }
      case 'done': return { pose: 'clap', line: t('Done! What\'s next?') }
      case 'skip': return { pose: 'meh', line: t('Hmph. Later, then.') }
      case 'commit': return { pose: 'thumbs', line: t('Nice commit.') }
      case 'compile_ok': return { pose: 'thumbs', line: t('It compiles!') }
      case 'khan_mastered': return { pose: 'clap', line: t('Unit mastered!') }
      case 'day_closed': return { pose: 'clap', line: t('That\'s the day. Well done.'), ms: 4500 }
    }
    return null
  }
  if (kind === 'stuck') return { pose: 'worried', line: t('Stuck? Let\'s ask the coach.'), ms: 7000, coach: true }
  if (kind === 'stuck_resolved') return { pose: 'thumbs', line: t('Sorted!') }
  if (kind === 'test') {
    if (data?.status === 'generating') return { pose: 'think', line: t('Writing your test…'), ms: 4000 }
    if (data?.status === 'ready') return { pose: 'go', line: t('Your test is ready.') }
    if (data?.status === 'submitted' && typeof data.id === 'number') {
      return api.test(data.id).then((x): Reaction | null => {
        if (x.score == null || !x.max) return null
        return x.score / x.max >= 0.7 ? { pose: 'clap', line: t('Great score!') } : { pose: 'comfort', line: t('That\'s alright. Let\'s go over it.'), ms: 5000 }
      }).catch(() => null)
    }
  }
  return null
}

// the same thing again soon after (a test is "generating" several times, compiles come in bursts) isn't news
const QUIET_MS: Record<string, number> = { compile_ok: 180_000, commit: 60_000, generating: 30_000 }

export function Buddy({ base, openCoach }: {
  /** the page's own pose while nothing happens (reading on the notes) */
  base?: Pose | null
  openCoach: () => void
}) {
  const [corner, setCorner] = useState<Corner>(() => read(CORNER, 'br'))
  const [box, setBox] = useState<DOMRect | null>(null)
  const [now, setNow] = useState<(Reaction & { n: number }) | null>(null)
  const [asleep, setAsleep] = useState(false)
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  const last = useRef<Record<string, number>>({})
  const n = useRef(0)

  const say = useCallback((r: Reaction | null, key?: string) => {
    if (!r) return
    if (key) {
      const quiet = QUIET_MS[key] ?? 0
      if (Date.now() - (last.current[key] ?? 0) < quiet) return
      last.current[key] = Date.now()
    }
    setAsleep(false)
    setNow({ ...r, n: ++n.current })
  }, [])

  // the reaction ends
  useEffect(() => {
    if (!now) return
    const t = window.setTimeout(() => setNow(null), now.ms ?? 3200)
    return () => window.clearTimeout(t)
  }, [now])

  // what the server says happened
  useEffect(() => {
    const on = (e: Event) => {
      const msg = (e as CustomEvent).detail as { kind: string; data?: Record<string, unknown> }
      const key = msg.kind === 'event' ? String(msg.data?.type) : msg.kind === 'test' ? String(msg.data?.status) : msg.kind
      const r = reactTo(msg.kind, msg.data)
      if (r instanceof Promise) r.then((x) => say(x, key))
      else say(r, key)
    }
    window.addEventListener('ctu:server', on)
    return () => window.removeEventListener('ctu:server', on)
  }, [say])

  // left alone she dozes off; anything wakes her
  useEffect(() => {
    let t = window.setTimeout(() => setAsleep(true), SLEEP_MS)
    const wake = () => { setAsleep(false); window.clearTimeout(t); t = window.setTimeout(() => setAsleep(true), SLEEP_MS) }
    const evs = ['keydown', 'pointerdown', 'pointermove', 'wheel'] as const
    evs.forEach((ev) => window.addEventListener(ev, wake, { passive: true }))
    return () => { window.clearTimeout(t); evs.forEach((ev) => window.removeEventListener(ev, wake)) }
  }, [])

  // after midnight, now and then: sleep is part of the plan too
  useEffect(() => {
    const check = () => { const h = new Date().getHours(); if (h < 5) say({ pose: 'sleep', line: t('It\'s late. Sleep is part of the plan.'), ms: 5000 }) }
    const first = window.setTimeout(check, 8000)
    const i = window.setInterval(check, LATE_EVERY)
    return () => { window.clearTimeout(first); window.clearInterval(i) }
  }, [say])

  // she stands in a corner of the page itself (not over the sidebar or the coach), so she follows its size
  useEffect(() => {
    const main = document.querySelector('.main')
    if (!main) return
    // the page's own area: without the tab bar a tablet keeps under it (.main's bottom padding) and the scrollbar
    const upd = () => {
      const r = main.getBoundingClientRect()
      const pb = parseFloat(getComputedStyle(main).paddingBottom) || 0
      const sb = Math.max(0, (main as HTMLElement).offsetWidth - main.clientWidth)
      setBox(new DOMRect(r.x, r.y, r.width - sb, r.height - pb))
    }
    upd()
    const ro = new ResizeObserver(upd)
    ro.observe(main)
    window.addEventListener('resize', upd)
    return () => { ro.disconnect(); window.removeEventListener('resize', upd) }
  }, [])

  // a page's end can always be scrolled above her: the page keeps her height free at its bottom when she stands there
  const reserve = box && box.width >= 360 && corner[0] === 'b' ? Math.round(width(box.width) * 520 / 500) + EDGE : 0
  useEffect(() => {
    document.documentElement.style.setProperty('--buddy-room', reserve + 'px')
    return () => { document.documentElement.style.removeProperty('--buddy-room') }
  }, [reserve])

  // dragged to another corner: she lands in the nearest one; a short press is still a click on her
  const start = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const r = e.currentTarget.getBoundingClientRect()
    start.current = { x: e.clientX, y: e.clientY, ox: e.clientX - r.left, oy: e.clientY - r.top, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: RPointerEvent<HTMLDivElement>) => {
    const s = start.current
    if (!s) return
    if (!s.moved && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 6) return
    s.moved = true
    setDrag({ x: e.clientX - s.ox, y: e.clientY - s.oy })
  }
  const up = (e: RPointerEvent<HTMLDivElement>) => {
    const s = start.current
    start.current = null
    if (!s?.moved || !box) { setDrag(null); return }
    const W = width(box.width)
    const cx = e.clientX - s.ox + W / 2, cy = e.clientY - s.oy + W / 2
    const c = ((cy < box.top + box.height / 2 ? 't' : 'b') + (cx < box.left + box.width / 2 ? 'l' : 'r')) as Corner
    setCorner(c); write(CORNER, c); setDrag(null)
  }
  // the click that ends a drag isn't a poke
  const click = (e: RMouseEvent) => { if (dragged.current) { e.stopPropagation(); dragged.current = false } }
  useEffect(() => { if (drag) dragged.current = true }, [drag])

  if (!box || box.width < 360) return null
  const top = corner[0] === 't', left = corner[1] === 'l'
  const W = width(box.width)
  const H = Math.round(W * 520 / 500)
  const pos = drag ?? {
    x: left ? box.left + EDGE : box.right - EDGE - W,
    y: top ? box.top + EDGE : box.bottom - EDGE - H,
  }
  const pose: Pose | null = now?.pose ?? (asleep ? 'sleep' : base ?? null)
  const line = now?.line
  return (
    <div className={'buddy' + (top ? ' top' : ' bottom') + (left ? ' left' : ' right') + (drag ? ' dragging' : '')}
      style={{ left: pos.x, top: pos.y, width: W }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { start.current = null; setDrag(null) }}
      onClickCapture={click} title={t('Waymark-chan. Drag her to another corner; turn her off in Settings → Coach')}>
      {line && !drag && (
        now?.coach
          ? <button key={now.n} type="button" className="buddy-say act" onPointerDown={(e) => e.stopPropagation()} onClick={() => { setNow(null); openCoach() }}>{line}</button>
          : <div key={now?.n} className="buddy-say" role="status">{line}</div>
      )}
      {asleep && !now && <span className="buddy-z" aria-hidden="true">z</span>}
      <WayChan view="corner" act={pose} onPoke={(r) => say(r === 'meh' ? { pose: 'meh', line: t('Stop poking me!'), ms: 2500 } : { pose: 'cheer', line: t('Hi!'), ms: 1600 })} />
    </div>
  )
}
