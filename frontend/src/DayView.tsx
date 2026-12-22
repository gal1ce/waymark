import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  BookMarked, BookOpen, Check, ChevronDown, ChevronLeft, ChevronRight, CircleDashed, ExternalLink, FileCode2, FolderOpen,
  GraduationCap, Hammer, ListFilter, Loader2, Lock, MessageSquareText, NotebookPen, Pause, Play, Plus, RotateCcw, X,
} from 'lucide-react'
import { addDays, api, blockTitle, fmtDate, fmtDur, fmtMin, toMin, weekday, weekNo, type Block, type CloseItem, type Day, type OutlineBlock, type Resource, type Stuck, type Task } from './api'
import type { Ctx } from './App'
import { beejPage } from './BeejPage'
import { dayName, getLang, t as tr, tx } from './i18n'
import { Select } from './controls'
import { clipTex, stuckDetail, stuckSummary } from './stuck'
import { bumpXp } from './prefs'
import { BLOCK_LABEL, KIND_LABEL, ScoreBar, SOURCE_LABEL } from './ui'
import { busyProps, useBusy, useShake } from './interact'
import { KhanTestLauncher, KhanUnitPanel } from './Khan'
import { Fold } from './Fold'
import { CoachMd } from './Coach'
import { MathText } from './mathtex'
import { useSaved } from './settingsui'
import { LessonWriting, useLessonLive } from './lessonlive'
import { carried, splitSource, stepCount, StepList, TaskRing, TaskTip } from './taskparts'
import { trackTone } from './tone'

export function useLive(day: Day | null, tick: number) {
  const fetched = useRef(0)
  useEffect(() => { fetched.current = Date.now() }, [day])
  void tick
  return (t: Task) => t.spent_sec_live + (t.status === 'doing' ? Math.max(0, Math.floor((Date.now() - fetched.current) / 1000)) : 0)
}

const nowMin = (day: Day) => { const n = day.now ? new Date(day.now) : new Date(); return n.getHours() * 60 + n.getMinutes() }

export function useDay(date: string, ctx: Ctx) {
  const isToday = date === ctx.todayDate
  const [other, setOther] = useState<Day | null>(null)
  useEffect(() => {
    if (isToday) return
    let off = false
    api.day(date).then((d) => { if (!off) setOther(d) }).catch(() => {})
    return () => { off = true }
  }, [date, isToday, ctx.version])
  return isToday ? ctx.today : other && other.date === date ? other : null
}

export default function DayView({ date, ctx }: { date: string; ctx: Ctx }) {
  const day = useDay(date, ctx)
  const live = useLive(day, ctx.tick)
  const [filterRaw, setFilter] = useDayFilter()
  const [pick, setPick] = useState({ id: 0, n: 0 })
  if (!day) return <div className="page" />

  const active = day.status === 'active'
  const preStart = !!ctx.ov && ctx.ov.today < ctx.ov.start_date
  const blocks = day.blocks ?? []
  const tasks = blocks.flatMap((b) => b.tasks)
  const current = tasks.find((t) => t.status === 'doing') ?? null
  const next = tasks.find((t) => t.status === 'todo') ?? null
  const spent = tasks.reduce((a, t) => a + live(t), 0)
  const ver = day.version === 'adapted' ? tr('adapted to your results') : day.version === 'reference' ? tr('planned ahead') : ''
  const verWhy = day.version === 'adapted' ? tr('The coach rewrote this day after looking at your recent tasks, tests and sticking points.')
    : tr('Written in advance from your plan. Until you start it, it can still change: after your results, or when you ask the coach to rewrite it.')
  const st = tx({ active: 'today', past: 'past', closed: 'closed', locked: 'locked', off: 'no study' }[day.status])
  const open = day.exists && day.status !== 'locked' && day.status !== 'off'
  const study = blocks.filter((b) => b.kind !== 'break')
  // a saved filter only uses the choices this day has (a 'Kintsugi' filter on a day without Kintsugi is ignored)
  const opts = { subjects: uniq(study.map((b) => b.kind)), kinds: uniq(study.flatMap((b) => b.tasks.map((t) => t.kind))),
    // a plan of the user's own names its blocks after its tracks: the block's title is the label
    names: Object.fromEntries(study.map((b) => [b.kind, BLOCK_LABEL[b.kind] ?? blockTitle(b.title)])) as Record<string, string> }
  const filter: Filter = {
    subjects: filterRaw.subjects.filter((x) => opts.subjects.includes(x)), status: filterRaw.status,
    kinds: filterRaw.kinds.filter((x) => opts.kinds.includes(x)),
  }
  const filtering = filter.subjects.length > 0 || filter.status !== 'all' || filter.kinds.length > 0
  const times = taskTimes(day)
  // one list in the order of the day, as a timeline; the running task (or the next) opens on its row
  const all = study.flatMap((b) => b.tasks.map((t) => ({ b, t })))
  const shown = all.filter(({ b, t }) => !filtering || matches(filter, b, t))
  const left = all.filter(({ t }) => t.status !== 'done')
  const details = (id: number) => setPick((p) => ({ id, n: p.n + 1 }))

  // the task the list opens on: the running one, else the next to start
  const lead = active ? (current ?? next) : null
  const order = ctx.meta?.plan?.tracks
  const trackOf = (b: Block, t?: Task | null) => {
    const key = typeof t?.meta.track === 'string' ? t.meta.track : b.kind
    return { label: BLOCK_LABEL[b.kind] ?? blockTitle(b.title), tone: trackTone(key, order) }
  }
  const blockOf = (id: number | null) => (id == null ? null : blocks.find((b) => b.tasks.some((t) => t.id === id)) ?? null)
  const eod = tasks.find((t) => t.kind === 'test') ?? null
  const openStuck = (day.stuck ?? []).filter((s) => !s.resolved).length

  return (
    <div className="page wide lv-page td">
      {day.planning && <PlanningPoll ctx={ctx} />}
      <DayTop day={day} ctx={ctx} st={st} ver={ver} verWhy={verWhy} brief={open ? dayBrief(day, spent) : null}
        ruler={open && all.length > 0 ? <Ruler items={all} live={live} active={active} onPick={details} trackOf={trackOf} /> : null} />
      {day.extra && <ExtraDayNote day={day} ctx={ctx} />}

      {day.status === 'off' && day.can_add?.length ? <AddStudy day={day} ctx={ctx} /> : !open ? (<>
        <div className="card banner">
          {day.planning ? <Loader2 size={18} strokeWidth={1.5} className="t3 day-spin" /> : <Lock size={18} strokeWidth={1.5} className="t3" />}
          {day.status === 'off' && !preStart ? <span><b>{tr('No study on {day}.', { day: weekday(day.date) })}</b> {tr('The plan puts nothing on this day')}</span>
            : preStart ? <span><b>{tr('The plan starts {day} {date}.', { day: weekday(ctx.ov!.start_date), date: fmtDate(ctx.ov!.start_date) })}</b> {tr("The day's content opens that morning")}</span>
              : day.outline?.length ? <span><b>{tr('This day is locked.')}</b> {tr('Below is what it will work on. Task details open that morning, and a retake or today\'s results can still change it')}</span>
                : day.exists ? <span><b>{tr('This day is locked.')}</b> {tr("Today's work comes first. It opens in the morning and is reshaped by today's results")}</span>
                  : day.planning ? <span><b>{tr('Planning this day…')}</b> {tr('The coach is writing its tasks. They show up here in a moment')}</span>
                    : <span>{tr('No plan for this day')}</span>}
          {preStart && day.date === ctx.ov?.today && <StartNow ctx={ctx} />}
        </div>
        {day.status === 'locked' && day.outline && day.outline.length > 0 && <Outline items={day.outline} />}
      </>) : (
        <>
          <div className="td-split">
            {/* the day's tasks in the order of the day; the running one (or the next) opens with its controls */}
            <section className="card pc td-list" aria-label={tr('Tasks')}>
              <header className="pc-h">
                <h2>{tr('Tasks, in order')}</h2>
                <span className="td-list-m">
                  <span className="meta">{filtering ? <>{tr('{a} of {b} tasks', { a: shown.length, b: all.length })} · <button type="button" className="linkish" onClick={() => setFilter(NO_FILTER)}>{tr('Clear')}</button></>
                    : left.length ? tr('{n} left · {t}', { n: left.length, t: fmtMin(left.reduce((a, { t }) => a + t.est_min, 0)) }) : tr('all done')}</span>
                  <FilterMenu opts={opts} filter={filter} setFilter={setFilter} shown={shown.length} active={filtering} />
                </span>
              </header>
              {active && !left.length && all.length > 0 && (
                <div className="td-alldone" role="status">
                  <Check size={16} strokeWidth={2} />
                  <span><b>{tr("Today's tasks are done.")}</b> {tr('Write a line in the day notes, then close the day.')}</span>
                </div>
              )}
              <ol className="tl">
                {shown.map(({ b, t }, i) => {
                  const x = times.get(t.id)
                  return (
                    <li key={t.id} className={'tl-i ' + t.status + (lead?.id === t.id ? ' is-lead' : '') + (i === 0 ? ' first' : '') + (i === shown.length - 1 ? ' last' : '')}>
                      <span className="tl-at">{x ? hm(x.s) : ''}</span>
                      <span className="tl-mark"><TaskRing t={t} sec={live(t)} /></span>
                      <TaskRow t={t} day={day} live={live} ctx={ctx} track={trackOf(b, t)} lead={lead?.id === t.id} pick={pick.id === t.id ? pick.n : 0} />
                    </li>
                  )
                })}
              </ol>
              {filtering && shown.length === 0 && <p className="lv-empty">{tr('No tasks on this day match the filters')}</p>}
            </section>
            <aside className="td-side">
              <section className="card pc td-stuck" aria-label={tr('Sticking points')}>
                <header className="pc-h"><h2>{tr('Sticking points')}</h2><span className="meta">{tr('{n} open', { n: openStuck })}</span></header>
                <StuckList items={day.stuck ?? []} canEdit={active} current={current} ctx={ctx}
                  trackOf={(s) => { const b = blockOf(s.task_id); return b ? trackOf(b, tasks.find((t) => t.id === s.task_id)) : null }} />
              </section>
              {(active || day.status === 'closed' || day.status === 'past') && <Tonight day={day} ctx={ctx} eod={eod} />}
            </aside>
          </div>
          {/* why the day holds what it holds */}
          <DayFoot day={day} />
        </>
      )}
    </div>
  )
}

/** Where each task falls in the day: its block's start plus the estimates before it, squeezed to fit the block. */
export function taskTimes(day: Day) {
  const m = new Map<number, { s: number; e: number }>()
  for (const b of day.blocks ?? []) {
    if (b.kind === 'break') continue
    const s0 = toMin(b.start), len = Math.max(0, toMin(b.end) - s0)
    const sum = b.tasks.reduce((a, t) => a + t.est_min, 0)
    const k = sum > len && len > 0 ? len / sum : 1
    let at = s0
    for (const t of b.tasks) { const d = t.est_min * k; m.set(t.id, { s: at, e: at + d }); at += d }
  }
  return m
}

export const hm = (min: number) => { const r = Math.round(min); return `${String(Math.floor(r / 60)).padStart(2, '0')}:${String(r % 60).padStart(2, '0')}` }

/** The day in a sentence: its courses, its size, how far it is. */
export function dayBrief(day: Day, spentSec: number) {
  const study = (day.blocks ?? []).filter((b) => b.kind !== 'break' && b.tasks.some((t) => t.kind !== 'test'))
  const names = uniq(study.map((b) => blockTitle(b.title)))
  if (!names.length) return null
  const courses = new Intl.ListFormat(getLang() === 'tr' ? 'tr' : 'en', { type: 'conjunction' }).format(names.slice(0, 4))
  const ts = (day.blocks ?? []).flatMap((b) => b.tasks)
  const n = ts.length, d = ts.filter((t) => t.status === 'done').length
  const plan = fmtMin(day.progress?.est_total_min ?? ts.reduce((a, t) => a + t.est_min, 0))
  const spent = fmtMin(Math.floor(spentSec / 60))
  if (day.status !== 'active') return tr('{courses}: {d} of {n} tasks done, {h} studied.', { courses, d, n, h: spent })
  if (n && d === n) return tr('{courses}: all {n} tasks done, {h} studied.', { courses, n, h: spent })
  return tr('{courses}: {h} over {n} tasks.', { courses, h: plan, n }) + (d ? ' ' + tr(d === 1 ? '1 is done.' : '{d} are done.', { d }) : '')
}

/** A thin bar for how much of something is used. */
export function Meter({ value, label }: { value: number; label?: string }) {
  const v = Math.max(0, Math.min(1, value || 0))
  return <span className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} aria-label={label}><i style={{ width: `${v * 100}%` }} /></span>
}

type TrackOf = (b: Block, t?: Task | null) => { label: string; tone: string }

/** The top of the day: which day it is, asking the coach about it, closing it, and the ruler of its tasks. */
function DayTop({ day, ctx, st, ver, verWhy, brief, ruler }: {
  day: Day; ctx: Ctx; st: string; ver: string; verWhy: string; brief: string | null; ruler: ReactNode
}) {
  const go = (d: string) => ctx.go({ kind: 'day', date: d })
  const isToday = day.date === ctx.todayDate
  const askBtn = useRef<HTMLButtonElement>(null)
  const ask = () => {
    const r = askBtn.current?.getBoundingClientRect()
    ctx.ask(`The day ${day.date} (${weekday(day.date)}, ${st})${brief ? `: ${brief}` : ''}`, r ? { x: Math.max(16, r.right - 440), y: r.bottom + 8 } : undefined)
  }
  return (
    <section className="card pc td-top" aria-label={tr('The day')}>
      <div className="td-top-r">
        <div className="td-when">
          <div className="td-nav">
            <button type="button" className="icon-btn" onClick={() => go(addDays(day.date, -1))} aria-label={tr('Previous day')}><ChevronLeft size={17} strokeWidth={1.6} /></button>
            <span className="td-date">{weekday(day.date)}, {fmtDate(day.date)} · {tr('Week {n}', { n: weekNo(day.week) })} · {st}{ver && <> · <span className="ver" title={verWhy}>{ver}</span></>}</span>
            <button type="button" className="icon-btn" onClick={() => go(addDays(day.date, 1))} aria-label={tr('Next day')}><ChevronRight size={17} strokeWidth={1.6} /></button>
          </div>
          <h1 className="td-h">{isToday ? tr('Today') : weekday(day.date)}</h1>
          {brief && <p className="td-brief">{brief}</p>}
        </div>
        <div className="td-acts">
          {!isToday && <button type="button" className="btn" onClick={() => go(ctx.todayDate)}><span>{tr('Back to today')}</span></button>}
          <button ref={askBtn} type="button" className="btn" onClick={ask}><MessageSquareText size={15} strokeWidth={1.6} />{tr('Ask {name}', { name: ctx.meta?.coach_name || tr('the coach') })}</button>
          {day.status === 'active' && <CloseDay day={day} ctx={ctx} primary />}
        </div>
      </div>
      {ruler}
    </section>
  )
}

/** The day's tasks as one ruler: each as long as its estimate, done ones filled, the running one half. A piece
    opens its task in the list. */
function Ruler({ items, live, active, onPick, trackOf }: {
  items: { b: Block; t: Task }[]; live: (t: Task) => number; active: boolean; onPick: (id: number) => void; trackOf: TrackOf
}) {
  const n = items.length, d = items.filter(({ t }) => t.status === 'done').length
  const spent = Math.floor(items.reduce((a, { t }) => a + live(t), 0) / 60)
  const left = Math.round(items.filter(({ t }) => t.status !== 'done').reduce((a, { t }) => a + Math.max(0, t.est_min - live(t) / 60), 0))
  return (
    <div className="td-ruler">
      <div className="td-ruler-h">
        <b>{tr(n === 1 ? '{d} of 1 task done' : '{d} of {n} tasks done', { d, n })}</b>
        <span>{tr('{t} tracked', { t: fmtMin(spent) })}{active && (left > 0 ? ` · ${tr('about {t} left', { t: fmtMin(left) })}` : d < n ? '' : ` · ${tr('all done')}`)}</span>
      </div>
      <div className="td-segs" role="list" aria-label={tr('Tasks')}>
        {items.map(({ b, t }) => {
          const label = `${trackOf(b, t).label} · ${t.title} · ${t.status === 'done' ? tr('done') : t.status === 'doing' ? tr('In progress') : fmtMin(t.est_min)}`
          return (
            <button key={t.id} type="button" role="listitem" className={'td-seg ' + t.status} title={label} aria-label={label}
              style={{ flexGrow: Math.max(5, t.est_min) } as CSSProperties} onClick={() => onPick(t.id)}><i /></button>
          )
        })}
      </div>
    </div>
  )
}

/** The day as one line of time: each task where it falls, the done ones green, the running one in the accent, and a
    mark at the current time. A task opens its row below. */
export function DayRail({ day, times, onPick }: { day: Day; times: Map<number, { s: number; e: number }>; onPick?: (t: Task) => void }) {
  const items = (day.blocks ?? []).filter((b) => b.kind !== 'break').flatMap((b) => b.tasks.map((t) => ({ t, b })))
  const v = items.map(({ t }) => times.get(t.id)).filter((x): x is { s: number; e: number } => !!x)
  if (!v.length) return null
  const a = Math.floor(Math.min(...v.map((x) => x.s)) / 60) * 60
  const z = Math.max(a + 60, Math.ceil(Math.max(...v.map((x) => x.e)) / 60) * 60)
  const len = z - a
  const pos = (m: number) => `${((m - a) / len) * 100}%`
  const step = len > 600 ? 120 : 60
  const hours: number[] = []
  for (let h = a; h <= z; h += step) hours.push(h)
  const n = nowMin(day)
  const showNow = day.status === 'active' && n >= a && n <= z
  return (
    <div className="drail">
      <div className="drail-track" role="list" aria-label={tr('The day')}>
        {items.map(({ t, b }) => {
          const x = times.get(t.id)!
          const label = `${hm(x.s)}–${hm(x.e)} · ${blockTitle(b.title)} · ${t.title}`
          return (
            <button key={t.id} type="button" role="listitem" className={'drail-seg ' + t.status} title={label} aria-label={label}
              style={{ left: pos(x.s), width: `calc(${((x.e - x.s) / len) * 100}% - 3px)` }} onClick={() => onPick?.(t)}>
              <span>{t.title}</span>
            </button>
          )
        })}
        {showNow && <span className="drail-now" style={{ left: pos(n) }} aria-hidden />}
      </div>
      <div className="drail-hours" aria-hidden>{hours.map((h) => <span key={h} style={{ left: pos(h) }}>{String(h / 60).padStart(2, '0')}</span>)}</div>
    </div>
  )
}

/** The links where a task's work happens (a drill on another site), as opposed to its reading. */
const doLinks = (t: Task) => t.resources.filter((r) => r.use === 'do' && r.kind === 'url')

/** Problem and review tasks: the app writes their problems and checks them (Practice set), so nothing has to be
    looked up in a book. Not one whose work happens on another site: its problems would be of another kind. */
const solvesInApp = (t: Task) => (t.kind === 'practice' || t.kind === 'review') && !doLinks(t).length

/** The task's kind as a word; a drill on another site is a drill whatever the planner called it. */
const kindLabel = (t: Task) => (doLinks(t).length ? tr('drill') : KIND_LABEL[t.kind] ?? t.kind)

/** What a task's reading sources are to it: the work itself on a study task, a look-up on the rest. */
const readingLabel = (t: Task) =>
  t.kind === 'read' || t.kind === 'khan_study' || t.kind === 'kintsugi_read' ? tr('What to read')
    : doLinks(t).length || t.kind === 'practice' || t.kind === 'review' ? tr('Optional reading') : tr('Links')

/** The first paragraph of a task's text, without the markdown. */
const gist = (md: string | null | undefined) => {
  const p = (md ?? '').trim().split(/\n\s*\n/)[0] ?? ''
  return p.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^#+\s*/gm, '').replace(/[*_`>]/g, '').replace(/\s+/g, ' ').trim()
}

/** Where a task's work happens, as a chip: in the app (a test, a practice set, the reader) or outside it (a site,
    a book, the editor). */
function whereOf(t: Task): { label: string; app: boolean } | null {
  const ext = doLinks(t)
  if (ext.length) return { label: tr('on {site}', { site: splitSource(ext[0].label).main }), app: false }
  if (t.kind === 'test' || t.kind === 'c_quiz' || t.kind === 'unit_quiz') return { label: tr('test in the app'), app: true }
  if (solvesInApp(t)) return { label: tr('practice set in the app'), app: true }
  if (t.kind === 'khan_study' || t.kind === 'khan_test') return { label: tr('on Khan Academy'), app: false }
  const read = t.resources.find((r) => r.use !== 'do')
  if (read) {
    if (read.kind === 'kintsugi' || (read.kind === 'url' && beejPage(read.href))) return { label: tr('reader in the app'), app: true }
    if (read.kind === 'url') return { label: tr('on {site}', { site: splitSource(read.label).main }), app: false }
    if (read.kind === 'ref') return { label: splitSource(read.label).main, app: false }
    return { label: tr('in your files'), app: false }
  }
  if (t.files.length) return { label: tr('in your editor'), app: false }
  return null
}

/** A plan of the user's own that starts on a later day: start it today instead. The first work comes today and the
    days after move up; a today the plan has off becomes a one-off study day. */
export function StartNow({ ctx }: { ctx: Ctx }) {
  const [busy, run] = useBusy()
  if (ctx.meta?.plan?.key !== 'custom' || !ctx.ov || ctx.ov.today >= ctx.ov.start_date) return null
  const go = async () => {
    const ok = await ctx.confirm({
      title: tr('Start the plan today?'), action: tr('Start today'),
      body: tr('The plan starts today instead of {date}. Its first work comes today and every planned day after it moves up. Your weekly study days stay the same.', { date: fmtDate(ctx.ov!.start_date) }),
    })
    if (ok) run(async () => { const r = await ctx.run(api.startNow()); if (r) { ctx.notify(tr('The plan starts today'), 'ok'); ctx.refresh() } })
  }
  return <button type="button" className="btn primary sm start-now" {...busyProps(busy)} onClick={go}><Play size={14} strokeWidth={1.8} /><span>{tr('Start the plan today')}</span></button>
}

/** A day off of a plan of the user's own: study on it anyway, for this date only. It copies the blocks of one of the
    plan's study days and takes the next work of each course, so the planned days after it move up. */
function AddStudy({ day, ctx }: { day: Day; ctx: Ctx }) {
  const opts = day.can_add ?? []
  const [like, setLike] = useState(opts[0])
  const [busy, run] = useBusy()
  const add = () => run(async () => {
    const r = await ctx.run(api.addExtraDay(day.date, like))
    if (r) {
      ctx.notify(tr('Study added on {day}', { day: weekday(day.date) }), 'ok',
        r.replanned.length ? tr('The days planned after it were planned again: their work moved up.') : undefined)
      ctx.refresh()
    }
  })
  return (
    <section className="card sec extra-add">
      <h2 className="sec-h">{tr('No study on {day}.', { day: weekday(day.date) })}<span className="meta">{tr('a day off')}</span></h2>
      <p className="sec-sub">{tr('Want to study anyway? Add study for this date only. It uses the blocks of one of your study days and goes on with the next work in your plan, so the days after it move up. Your weekly study days stay the same.')}</p>
      <div className="inline-form">
        <Select size="sm" value={like} onChange={setLike} label={tr('Which day\'s blocks to use')}
          options={opts.map((w) => ({ value: w, label: tr('The blocks of {day}', { day: dayName((w + 1) % 7) }) }))} />
        <button type="button" className="btn primary sm" {...busyProps(busy)} onClick={add}><Plus size={14} strokeWidth={1.8} /><span>{tr('Study on this day')}</span></button>
      </div>
    </section>
  )
}

/** A study day the user added on a day off: says so, and takes it back while nobody has worked on it. */
function ExtraDayNote({ day, ctx }: { day: Day; ctx: Ctx }) {
  const [busy, run] = useBusy()
  const x = day.extra!
  const remove = async () => {
    const ok = await ctx.confirm({
      title: tr('Take this study day back?'), action: tr('Take it back'),
      body: tr('{day} goes back to being a day off. Its work returns to the days after it.', { day: weekday(day.date) }),
    })
    if (ok) run(async () => { const r = await ctx.run(api.removeExtraDay(day.date)); if (r) { ctx.notify(tr('Study day taken back'), 'ok'); ctx.refresh() } })
  }
  return (
    <div className="card banner split extra-note">
      <span><b>{tr('A study day you added.')}</b> {tr('{day} is normally a day off; this date uses the blocks of {like}.', { day: weekday(day.date), like: dayName((x.like + 1) % 7) })}</span>
      {x.removable && <button type="button" className="btn ghost sm" {...busyProps(busy)} onClick={remove}><X size={14} strokeWidth={1.6} /><span>{tr('Take it back')}</span></button>}
    </div>
  )
}

/** A locked day's outline: each block's time, track and unit, and whether the unit check falls on it. */
function Outline({ items }: { items: OutlineBlock[] }) {
  return (
    <section className="card sec outline">
      <h2 className="sec-h">{tr('Preview')}<span className="meta">{tr('can still change')}</span></h2>
      <ul className="outline-list">
        {items.map((b, i) => (
          <li key={i}>
            <span className="mono t3">{b.start}–{b.end}</span>
            <b>{b.kind === 'test' ? tr('End-of-day test') : b.track}</b>
            <span>
              {b.unit ?? (b.review ? tr('review of earlier units') : '')}
              {b.sessions && b.sessions > 1 && <span className="t3 mono"> · {b.session}/{b.sessions}</span>}
            </span>
            {b.check && <span className="tag">{tr('unit check')}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}

type Filter = { subjects: string[]; status: 'all' | 'open' | 'done'; kinds: string[] }
const NO_FILTER: Filter = { subjects: [], status: 'all', kinds: [] }
const FILTER_KEY = 'ctu.dayFilter'
const uniq = (xs: string[]) => [...new Set(xs)]
const matches = (f: Filter, b: Block, t: Task) =>
  (!f.subjects.length || f.subjects.includes(b.kind)) && (!f.kinds.length || f.kinds.includes(t.kind))
  && (f.status === 'all' || (f.status === 'done') === (t.status === 'done'))

/** Which tasks the timeline shows. Remembered across days and reloads. */
function useDayFilter(): [Filter, (f: Filter) => void] {
  const [f, setF] = useState<Filter>(() => {
    try { return { ...NO_FILTER, ...JSON.parse(localStorage.getItem(FILTER_KEY) || '{}') } } catch { return NO_FILTER }
  })
  const set = (x: Filter) => {
    setF(x)
    try { localStorage.setItem(FILTER_KEY, JSON.stringify(x)) } catch { /* private mode */ }
  }
  return [f, set]
}

const STATUS_OPTS: [Filter['status'], 'All' | 'Not done' | 'Done'][] = [['all', 'All'], ['open', 'Not done'], ['done', 'Done']]

/** The Filter button and its popup: subject (the block), status and task type. */
function FilterMenu({ opts, filter, setFilter, shown, active }: {
  opts: { subjects: string[]; kinds: string[]; names: Record<string, string> }; filter: Filter; setFilter: (f: Filter) => void; shown: number; active: boolean
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btn.current?.focus() } }
    document.addEventListener('pointerdown', down)
    window.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('pointerdown', down); window.removeEventListener('keydown', key, true) }
  }, [open])
  const n = filter.subjects.length + filter.kinds.length + (filter.status !== 'all' ? 1 : 0)
  const flip = (list: string[], x: string) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x])
  const chips = (list: string[], all: string[], label: Record<string, string>, put: (l: string[]) => void) => (
    <div className="fp-chips">
      {all.map((x) => (
        <button key={x} type="button" className={'chip' + (list.includes(x) ? ' on' : '')} aria-pressed={list.includes(x)}
          onClick={() => put(flip(list, x))}>{label[x] ?? x}</button>
      ))}
    </div>
  )
  return (
    <div className="filter" ref={box}>
      <button ref={btn} type="button" className={'btn sm' + (active ? ' on' : ' ghost')} aria-expanded={open} aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}>
        <ListFilter size={14} strokeWidth={1.5} />{tr('Filter')}{n > 0 && <span className="fp-n">{n}</span>}
      </button>
      {open && (
        <div className="filter-pop" role="dialog" aria-label={tr('Filter tasks')}>
          {opts.subjects.length > 1 && (
            <div className="fp-group">
              <div className="fp-l">{tr('Subject')}</div>
              {chips(filter.subjects, opts.subjects, opts.names, (subjects) => setFilter({ ...filter, subjects }))}
            </div>
          )}
          <div className="fp-group">
            <div className="fp-l">{tr('Status')}</div>
            <div className="seg" role="radiogroup" aria-label={tr('Status')}>
              {STATUS_OPTS.map(([v, l]) => (
                <button key={v} type="button" role="radio" aria-checked={filter.status === v} className={filter.status === v ? 'on' : ''}
                  onClick={() => setFilter({ ...filter, status: v })}>{tr(l)}</button>
              ))}
            </div>
          </div>
          {opts.kinds.length > 1 && (
            <div className="fp-group">
              <div className="fp-l">{tr('Type')}</div>
              {chips(filter.kinds, opts.kinds, KIND_LABEL, (kinds) => setFilter({ ...filter, kinds }))}
            </div>
          )}
          <div className="fp-foot">
            <span className="t3">{tr(shown === 1 ? '{n} task' : '{n} tasks', { n: shown })}</span>
            <button type="button" className="btn ghost sm" disabled={!active} onClick={() => setFilter(NO_FILTER)}>{tr('Reset')}</button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Why the day holds what it holds, read from its tasks: where each track is in its units, retakes, carried-over work
 * and the open sticking points. Only for plans of one's own (their tasks carry a track and a unit). */
function whyLines(day: Day): { note?: string | null; lines: string[] } | null {
  const lines: string[] = []
  const unitName = (t: Task) => t.title.split(' · ')[0]
  for (const b of day.blocks ?? []) {
    const track = blockTitle(b.title)
    const seen = new Set<string>()
    for (const t of b.tasks) {
      const m = t.meta as { track?: string; unit?: number; session?: number; review_unit?: number; track_review?: number; carried_from?: string; moved_from?: string; moved_why?: string; exam?: string }
      if (m.moved_from && !seen.has('m')) {
        seen.add('m')
        lines.push(m.moved_why === 'over'
          ? tr('This block was {from}’s. Its exam is over, so it goes to {track}, the next exam{d}.', { from: m.moved_from, track, d: m.exam ? ` (${fmtDate(m.exam)})` : '' })
          : tr('This block was {from}’s. {track}’s exam is {d} and units are still left, so it takes the block; {from}’s exam is further away.', { from: m.moved_from, track, d: m.exam ? fmtDate(m.exam) : tr('close') }))
      }
      if (m.carried_from) { lines.push(tr('“{t}” was not finished on {d}, so it carried over.', { t: t.title, d: fmtDate(m.carried_from) })); continue }
      if (!m.track) continue
      const u = unitName(t)
      if (m.review_unit != null) { if (!seen.has('r' + u)) lines.push(tr('{track}: {u} again, because its unit check was below the pass mark. The track moves on once you pass the retake.', { track, u })); seen.add('r' + u); continue }
      if (m.track_review != null) { if (!seen.has('v')) lines.push(m.exam ? tr('{track}: no new units left, so it reviews earlier ones until its exam on {d}.', { track, d: fmtDate(m.exam) }) : tr('{track}: no new units left, so it reviews earlier ones.', { track })); seen.add('v'); continue }
      if (t.kind === 'unit_quiz') { if (!t.title.includes('(retake)')) lines.push(tr('{track}: last session of {u}, so its unit check is today. Pass it to move to the next unit.', { track, u })); continue }
      if (m.session != null && !seen.has('u' + u)) {
        const parts = /\((\d+)\/(\d+)\)/.exec(t.title)
        lines.push(parts ? tr('{track}: {u}, session {a} of {b}, next in your plan’s order.', { track, u, a: parts[1], b: parts[2] })
          : tr('{track}: {u}, next in your plan’s order.', { track, u }))
        seen.add('u' + u)
      }
    }
  }
  if (!lines.length && !day.adapt_note) return null
  const open = (day.stuck ?? []).filter((x) => !x.resolved).length
  if (open) lines.push(tr(open === 1 ? '1 sticking point from today is open: the end-of-day test asks about it again, and the coach sees open ones when it plans a new day.' : '{n} sticking points from today are open: the end-of-day test asks about them again, and the coach sees open ones when it plans a new day.', { n: open }))
  return { note: day.adapt_note, lines }
}

/** The foot of Today: why the day holds what it holds (one line, opens to the reasons). */
function DayFoot({ day }: { day: Day }) {
  const why = whyLines(day)
  const [open, setOpen] = useState(false)
  if (!why) return null
  return (
    <footer className="lv-foot">
      <div className="lv-foot-row">
        {why && <button type="button" className="lv-why" aria-expanded={open} onClick={() => setOpen(!open)}>
          {tr('Why this plan?')}{open ? <ChevronDown size={14} strokeWidth={1.6} /> : <ChevronRight size={14} strokeWidth={1.6} />}</button>}
        {why && !open && <span className="lv-why-gist">{why.note || why.lines[0]}</span>}
      </div>
      {open && why && (
        <div className="why-b">
          {why.note && <p>{why.note}</p>}
          {why.lines.length > 0 && <ul>{why.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
          <p className="t3 small">{tr('Each track goes through its units in order: study, problems, then a closed-book unit check. Below the pass mark the unit is studied again and the check retaken before the track moves on. Days are written a few days ahead; one you haven’t started can still change, for example when you ask the coach to rewrite it.')}</p>
        </div>
      )}
    </footer>
  )
}

function TaskRow({ t, day, live, ctx, track, lead, pick }: {
  t: Task; day: Day; live: (t: Task) => number; ctx: Ctx; track: { label: string; tone: string }; lead?: boolean; pick?: number
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  // "Details" on the focus card and a task on the rail open its row here
  useEffect(() => {
    if (!pick) return
    setOpen(true)
    requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
  }, [pick])
  const active = day.status === 'active'
  const sec = live(t)
  const compileFail = t.compile?.type === 'compile_fail'
  const skipped = t.status === 'done' && t.meta.skipped && typeof t.meta.skipped === 'object' ? t.meta.skipped as { percent?: number } : null
  const isTest = t.kind === 'test' || t.kind === 'c_quiz' || t.kind === 'unit_quiz'  // its main action is preparing the test
  const quietStart = isTest || t.kind === 'khan_test' || t.kind === 'khan_study' || solvesInApp(t)   // the unit test button / the unit's next step / the practice set is the main action there
  const [busy, run] = useBusy()
  const [which, setWhich] = useState('')
  const act = (a: 'start' | 'pause' | 'done' | 'reopen') => {
    setWhich(a)
    return run(async () => {
      const r = await ctx.run(api.task(t.id, a))
      r?.warnings?.forEach((w) => ctx.notify(w, 'warn'))
      if (r && (a === 'done' || a === 'reopen')) bumpXp()
      ctx.refresh()
    })
  }
  const bp = (a: string) => busyProps(busy && which === a)
  const lessonable = t.kind === 'read' && typeof t.meta.track === 'string'
  const hasLesson = typeof t.meta.lesson === 'string'
  const lessonLive = useLessonLive(t.id, open && lessonable && !hasLesson, busy && which === 'lesson')
  const writingLesson = !!lessonLive && (lessonLive.phase === 'preparing' || lessonLive.phase === 'writing')
  const { from: carriedFrom, detail } = carried(t)
  const steps = stepCount(t)
  const notes = typeof t.meta.track === 'string' ? <TopicNotes topic={t.title.split(' · ')[0]} ctx={ctx} /> : null
  const where = whereOf(t)
  return (
    <div ref={box} className={'task tl-card ' + t.status + (open ? ' open' : '') + (lead ? ' is-lead' : '')} data-ask={`${t.title}\n${t.detail ?? ''}`.slice(0, 500)}>
      <button className="task-row" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="tl-main">
          <span className="task-title">{t.title}</span>
          <span className="tl-chips">
            <span className="tl-chip trk" style={{ '--tone': track.tone } as CSSProperties}><i className="tone-dot" />{track.label}</span>
            {where && <span className={'tl-chip ' + (where.app ? 'app' : 'ext')}>{where.label}</span>}
          </span>
        </span>
        <span className="task-meta">
          {t.compile && <span title={t.compile.data.file} className={'cmp' + (compileFail ? ' fail' : '')}>
            <span className={'dot ' + (compileFail ? 'neg' : 'pos')} />{compileFail ? tr('error') : tr('compiled')}</span>}
          {t.score && <span>{t.score.value}{t.score.max === 100 ? '%' : `/${t.score.max}`}</span>}
          {skipped && <span className="skip-tag">{tr('not needed')}</span>}
          {steps.n > 0 && t.status !== 'done' && <span className="steps-n" title={tr('Steps: {d} of {n} done', steps)}>{steps.d}/{steps.n}</span>}
          <span className="kind tl-kind">{kindLabel(t)}</span>
          <span className="mins">{sec >= 60 ? `${fmtMin(Math.round(sec / 60))} / ` : ''}{fmtMin(t.est_min)}</span>
          {open ? <ChevronDown size={16} strokeWidth={1.5} /> : <ChevronRight size={16} strokeWidth={1.5} />}
        </span>
      </button>
      {lead && active && t.status !== 'done' && <LeadBar t={t} sec={sec} act={act} bp={bp} ctx={ctx} practice={() => { setWhich('practice'); run(async () => {
        if (t.status === 'todo') await ctx.run(api.task(t.id, 'start'))   // the set's time counts as the task's
        const r = await ctx.run(api.practiceSet(t.id))
        if (r) ctx.go({ kind: 'test', id: r.id })
      }) }} />}
      {open && (
        <div className="task-body">
          {skipped && <div className="skip-note"><Check size={14} strokeWidth={2} />{tr('Not needed today: you passed the unit test ({n}%). The lessons stay here if you want to review.', { n: skipped.percent ?? '' })}</div>}
          {/* a Khan unit is worked in its panel below; the how-to above it is reference once read, so it folds */}
          {carriedFrom && <span className="carried-tag">{tr('Carried over from {d}', { d: fmtDate(carriedFrom) })}</span>}
          {detail.trim() && (t.kind === 'khan_study'
            ? <Fold title={tr('How this task works')} remember="khan-study-how"><div className="md"><CoachMd text={detail} ctx={ctx} /></div></Fold>
            : <div className="md"><CoachMd text={detail} ctx={ctx} /></div>)}
          <StepList t={t} ctx={ctx} active={active} />
          {doLinks(t).length > 0 && <section className="task-sec" aria-label={tr('Where you do it')}>
            <h4 className="task-sec-h">{tr('Where you do it')}</h4>
            <Resources task={t} ctx={ctx} cards use="do" />
          </section>}
          {t.log && <ResultField t={t} active={active} ctx={ctx} />}
          <TaskTip t={t} />
          {hasLesson && (
            <details className="task-lesson" open>
              <summary className="tl-head">
                <GraduationCap size={16} strokeWidth={1.5} />
                <span className="tl-title">{tr('Lesson: {u}', { u: t.title.split(' · ')[0] })}</span>
                <ChevronDown size={16} strokeWidth={1.5} className="tl-chev" aria-hidden />
              </summary>
              <div className="md tl-body"><CoachMd text={t.meta.lesson as string} ctx={ctx} /></div>
              <p className="tl-foot">{tr('Written by the coach for this unit; the worked example is not one of your problems. Check yourself, then read on in the source.')}</p>
            </details>
          )}
          {!hasLesson && lessonLive && <LessonWriting lv={lessonLive} title={t.title.split(' · ')[0]} ctx={ctx} />}
          {t.resources.some((r) => r.use !== 'do') && <section className="task-sec" aria-label={readingLabel(t)}>
            <h4 className="task-sec-h">{readingLabel(t)}</h4>
            <Resources task={t} ctx={ctx} cards use="read" />
          </section>}
          {t.files.length > 0 && (
            <div className="files">
              {t.files.map((f) => (
                <span key={f} className="f">
                  {t.files_exist[f] ? <Check size={14} strokeWidth={1.5} /> : <CircleDashed size={14} strokeWidth={1.5} />}{f}
                  {!t.files_exist[f] && <span className="t3">{tr('not yet')}</span>}
                </span>
              ))}
            </div>
          )}
          {compileFail && <div className="errbox">{t.compile!.data.stderr || tr('compile error')}</div>}
          {t.kind === 'khan_study' && <KhanUnitPanel task={t} ctx={ctx} active={active} />}
          {(t.kind === 'khan_test' || t.meta.score_kind === 'khan_unit') && active && (
            <details className="manual-score">
              <summary>{tr('Took the test on khanacademy.org instead? Enter the score')}</summary>
              <ScoreInput t={t} active={active} ctx={ctx} />
            </details>
          )}
          {t.score && t.score.threshold != null && <ScoreBar value={t.score.value} max={t.score.max} threshold={t.score.threshold} label={t.kind === 'unit_quiz' ? tr('Unit check') : tr('Unit test')} />}
          {(notes || active) && <div className="task-foot">
          {notes}
          {active && (
            <div className="task-acts">
              {/* the lead row has these above, on its bar */}
              {t.status === 'todo' && !lead && <button className="btn ghost" {...bp('done')} onClick={() => act('done')}><Check size={14} strokeWidth={1.5} />{tr('Done')}</button>}
              {t.status === 'todo' && !lead && <button className={'btn' + (quietStart ? '' : ' primary')} {...bp('start')} onClick={() => act('start')}><Play size={14} strokeWidth={1.5} />{tr('Start')}</button>}
              {t.status === 'doing' && !lead && <button className="btn" {...bp('pause')} onClick={() => act('pause')}><Pause size={14} strokeWidth={1.5} />{tr('Pause')}</button>}
              {t.status === 'doing' && !lead && <button className={'btn' + (quietStart ? '' : ' primary')} {...bp('done')} onClick={() => act('done')}><Check size={14} strokeWidth={1.5} />{tr('Done')}</button>}
              {t.status === 'done' && <button className="btn ghost" {...bp('reopen')} onClick={() => act('reopen')}><RotateCcw size={14} strokeWidth={1.5} />{tr('Undo')}</button>}
              {isTest && <TestLauncher t={t} day={day} ctx={ctx} />}
              {lessonable && !hasLesson && <button className="btn" {...busyProps(writingLesson || (busy && which === 'lesson'))}
                title={tr('A short lesson in the app: the idea, the definitions, a worked example of a different problem, common mistakes and what to read next')}
                onClick={() => { setWhich('lesson'); run(async () => { if (await ctx.run(api.lesson(t.id))) ctx.refresh() }) }}><GraduationCap size={14} strokeWidth={1.5} />{writingLesson ? tr('Writing the lesson…') : lessonLive?.phase === 'failed' ? tr('Try the lesson again') : tr('Lesson')}</button>}
              {solvesInApp(t) && !lead && <button className="btn primary" {...bp('practice')} title={tr('Original problems of the same kind, checked in the app; the ones you miss become sticking points')}
                onClick={() => { setWhich('practice'); run(async () => {
                  if (t.status === 'todo') await ctx.run(api.task(t.id, 'start'))   // the set's time counts as the task's
                  const r = await ctx.run(api.practiceSet(t.id))
                  if (r) ctx.go({ kind: 'test', id: r.id })
                }) }}><BookOpen size={14} strokeWidth={1.5} />{tr('Practice set')}</button>}
              {(t.kind === 'khan_test' || t.meta.score_kind === 'khan_unit') && <KhanTestLauncher t={t} ctx={ctx} />}
              {t.files.some((f) => f.endsWith('.c') && t.files_exist[f]) && (
                <button className="btn ghost" {...bp('compile')} title={tr("Compile the task's .c files now with -Wall -Wextra -Werror")}
                  onClick={() => { setWhich('compile'); run(async () => {
                    const r = await ctx.run(api.compile(t.id))
                    if (r) ctx.notify(r.results.every((x) => x.ok) ? tr('Compiled cleanly') : tr('Compile errors, see the task'), r.results.every((x) => x.ok) ? undefined : 'warn')
                    ctx.refresh()
                  }) }}><Hammer size={14} strokeWidth={1.5} />{tr('Compile now')}</button>
              )}
            </div>
          )}
          </div>}
        </div>
      )}
    </div>
  )
}

/** The user's notebook pages about this task's unit, and a way to start one. */
/** The running task's bar (or the next one's): its time against the estimate and what to do now. */
function LeadBar({ t, sec, act, bp, ctx, practice }: {
  t: Task; sec: number; ctx: Ctx; act: (a: 'start' | 'pause' | 'done') => unknown; bp: (a: string) => ReturnType<typeof busyProps>; practice: () => void
}) {
  const doing = t.status === 'doing'
  const hintIn = Math.max(0, 30 - Math.floor(sec / 60))
  const text = gist(t.detail)
  const startBtn = useRef<HTMLButtonElement>(null)
  // the next task's Start takes the keyboard's focus as the old focus card's did, without scrolling the page to it
  useEffect(() => { if (!doing) startBtn.current?.focus({ preventScroll: true }) }, [doing, t.id])
  return (
    <div className="tl-now" aria-label={doing ? tr('In progress') : tr('Up next')} role="group">
      {text && <p className="tl-gist clamp2">{text}</p>}
      <div className="tl-now-m">
        <Meter value={doing ? sec / 60 / Math.max(1, t.est_min) : 0} label={tr('Time on this task')} />
        <span className="tl-now-t">
          {doing ? <><b>{fmtDur(sec)}</b> {tr('of {t}', { t: fmtMin(t.est_min) })}</> : <>{tr('Up next')} · {fmtMin(t.est_min)} {tr('estimated')}</>}
          {doing && <> · {t.learning ? (hintIn ? tr('coach hint in {n} min', { n: hintIn }) : tr('coach hint available')) : tr('not a learning task')}</>}
        </span>
      </div>
      <div className="tl-acts">
        {doing ? <>
          <button className="btn primary" {...bp('done')} onClick={() => act('done')}><Check size={15} strokeWidth={1.8} />{tr('Done')}</button>
          <button className="btn" {...bp('pause')} onClick={() => act('pause')}><Pause size={15} strokeWidth={1.6} />{tr('Pause')}</button>
        </> : (
          <button ref={startBtn} className="btn primary" {...bp('start')} onClick={() => act('start')}><Play size={15} strokeWidth={1.6} />{tr('Start')}</button>
        )}
        {solvesInApp(t) && (
          <button className="btn" {...bp('practice')} title={tr('Original problems of the same kind, checked in the app; the ones you miss become sticking points')}
            onClick={practice}><BookOpen size={15} strokeWidth={1.6} />{tr('Practice set')}</button>
        )}
        {doLinks(t).map((r, i) => <a key={i} className="btn link-btn" href={r.href} target="_blank" rel="noreferrer">
          <ExternalLink size={15} strokeWidth={1.6} />{tr('Open {name}', { name: splitSource(r.label).main })}</a>)}
        {!doLinks(t).length && <span className="lead-res"><Resources task={t} ctx={ctx} inline use="read" /></span>}
      </div>
    </div>
  )
}

function TopicNotes({ topic, ctx }: { topic: string; ctx: Ctx }) {
  const [pages, setPages] = useState<{ id: number; title: string }[] | null>(null)
  useEffect(() => { api.notesAbout(topic).then((r) => setPages(r.pages)).catch(() => setPages([])) }, [topic])
  const [busy, run] = useBusy()
  if (!pages) return null
  return (
    <div className="res topic-notes">
      <span className="t3 small" title={tr('Your notes on {t}:', { t: topic })}>{tr('Notes')}</span>
      {pages.map((p) => <button key={p.id} onClick={() => ctx.go({ kind: 'notes', id: p.id })}><NotebookPen size={13} strokeWidth={1.5} />{p.title}</button>)}
      <button {...busyProps(busy)} onClick={() => run(async () => {
        const p = await ctx.run(api.notesNew(topic, 'doc'))
        if (p && await ctx.run(api.notesSave(p.id, { topic }))) ctx.go({ kind: 'notes', id: p.id })
      })}><Plus size={13} strokeWidth={1.5} />{pages.length ? tr('New page') : tr('Start a page on it')}</button>
    </div>
  )
}

function Resources({ task, ctx, inline, cards, use }: { task: Task; ctx: Ctx; inline?: boolean; cards?: boolean; use?: 'do' | 'read' }) {
  const list: Resource[] = use ? task.resources.filter((r) => (r.use === 'do') === (use === 'do')) : task.resources
  if (!list.length) return null
  // as cards: the source's name on top and the part to read under it
  const label = (l: string) => {
    if (!cards) return l
    const { main, sub } = splitSource(l)
    return <span className="res-tx" title={l}><span className="res-m">{main}</span>{sub && <span className="res-s">{sub}</span>}</span>
  }
  return (
    <div className={'res' + (inline ? ' inline' : '') + (cards ? ' cards' : '')}>
      {list.map((r0, i) => {
        const r = { ...r0, label: label(r0.label) as string }
        const bj = r.kind === 'url' ? beejPage(r.href) : null
        if (bj) return <button key={i} onClick={() => ctx.go({ kind: 'beej', ...bj })}><BookOpen size={13} strokeWidth={1.5} />{r.label}</button>
        if (r.kind === 'url') return <a key={i} href={r.href} target="_blank" rel="noreferrer"><ExternalLink size={13} strokeWidth={1.5} />{r.label}</a>
        if (r.kind === 'kintsugi') return <button key={i} onClick={() => ctx.openReader(r.path!)}><FileCode2 size={13} strokeWidth={1.5} />{r.label}</button>
        if (r.kind === 'ref') return <span key={i} className="res-ref"><BookMarked size={13} strokeWidth={1.5} />{r.label}</span>
        return <button key={i} onClick={() => ctx.run(api.open(r.path!)).then((x) => x && !x.exists && ctx.notify(tr("{path} doesn't exist yet, opened the parent folder", { path: r.path! })))}>
          <FolderOpen size={13} strokeWidth={1.5} />{r.label}</button>
      })}
    </div>
  )
}

/** The number a task keeps (a drill's score): typed in once done, corrected by typing it again; the earlier ones
    under the same name sit beside it, so the trend is in view. */
function ResultField({ t, active, ctx }: { t: Task; active: boolean; ctx: Ctx }) {
  const [v, setV] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, run] = useBusy()
  const [shaking, shake] = useShake()
  const mine = t.results?.find((r) => r.mine)
  const typing = active && (!mine || editing)
  const earlier = (t.results ?? []).filter((r) => !r.mine).slice(0, 5)
  const bad = v !== '' && Number.isNaN(Number(v.replace(',', '.')))
  if (!active && !mine && !earlier.length) return null
  return (
    <section className="task-sec task-result" aria-label={t.log}>
      <h4 className="task-sec-h">{tr('Your result')}</h4>
      <form className="inline-form" onSubmit={(e) => {
        e.preventDefault()
        const n = Number(v.replace(',', '.'))
        if (!v.trim() || Number.isNaN(n)) { shake(); return }
        run(async () => {
          if (await ctx.run(api.result(t.id, n))) { ctx.notify(tr('Saved: {v}', { v: n })); setV(''); setEditing(false); ctx.refresh() }
        })
      }}>
        <label className="form-l" htmlFor={'result-' + t.id}>{t.log}</label>
        {mine && !typing && <span className="result-now mono">{mine.value}</span>}
        {mine && !typing && active && <button type="button" className="btn ghost sm" onClick={() => { setV(String(mine.value)); setEditing(true) }}>{tr('Change')}</button>}
        {typing && <>
          <input id={'result-' + t.id} className={'input w80 mono' + (shaking ? ' shake' : '')} inputMode="decimal" autoFocus={editing}
            aria-invalid={bad || undefined} value={v} onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape' && editing) { setEditing(false); setV('') } }} />
          <button className="btn" type="submit" {...busyProps(busy)}><span>{tr('Save')}</span></button>
          {editing && <button type="button" className="btn ghost" onClick={() => { setEditing(false); setV('') }}>{tr('Cancel')}</button>}
        </>}
        {earlier.length > 0 && <span className="form-n">{tr('Earlier: {list}', { list: earlier.map((r) => `${r.value} (${fmtDate(r.date)})`).join(' · ') })}</span>}
      </form>
    </section>
  )
}

function ScoreInput({ t, active, ctx }: { t: Task; active: boolean; ctx: Ctx }) {
  const [v, setV] = useState('')
  const [busy, run] = useBusy()
  const [shaking, shake] = useShake()
  const bad = v !== '' && (Number.isNaN(Number(v)) || Number(v) < 0 || Number(v) > 100)
  if (!active) return null
  return (
    <form className="inline-form" onSubmit={(e) => {
      e.preventDefault()
      const n = Number(v)
      if (!v || Number.isNaN(n)) { shake(); return }
      run(async () => {
        const r = await ctx.run(api.score(t.id, n))
        if (r) { ctx.notify(r.message, r.passed ? undefined : 'warn'); setV(''); ctx.refresh() }
      })
    }}>
      <label className="form-l" htmlFor={'score-' + t.id}>{tr('Unit test score')}</label>
      <input id={'score-' + t.id} className={'input w80 mono' + (shaking ? ' shake' : '')} inputMode="decimal" placeholder="%"
        aria-invalid={bad || undefined} value={v} onChange={(e) => setV(e.target.value)} />
      <button className="btn" type="submit" {...busyProps(busy)}><span>{tr('Save')}</span></button>
      <span className="form-n">{tr('threshold {n}%', { n: 90 })}</span>
    </form>
  )
}

function TestLauncher({ t, day, ctx }: { t: Task; day: Day; ctx: Ctx }) {
  const kind = t.kind === 'c_quiz' || t.kind === 'unit_quiz' ? t.kind : 'eod'
  const existing = kind === 'eod' ? day.test : null
  const [busy, run] = useBusy()
  return (
    <>
      {existing?.status === 'submitted' && <span className="form-l mono">{existing.score}/{existing.max}</span>}
      <button className="btn primary" {...busyProps(busy)} onClick={() => run(async () => {
        const r = await ctx.run(api.genTest(kind, t.id))
        if (r) ctx.go({ kind: 'test', id: r.id })
      })}><BookOpen size={14} strokeWidth={1.5} />{existing ? tr('Go to test') : kind === 'c_quiz' ? tr('Prepare quiz') : kind === 'unit_quiz' ? (t.score ? tr('Open check') : tr('Prepare check')) : tr('Prepare test')}</button>
    </>
  )
}


export function StuckList({ items, canEdit, current, ctx, showDate, trackOf }: {
  items: (Stuck & { date?: string })[]; canEdit: boolean; current: Task | null; ctx: Ctx; showDate?: boolean
  /** the track a point's task belongs to, shown above it */
  trackOf?: (s: Stuck) => { label: string; tone: string } | null
}) {
  const [text, setText] = useState('')
  const [busy, run] = useBusy()
  const [shaking, shake] = useShake()
  // open ones first, newest first within each; past a handful the rest wait behind a button, so the list never
  // outgrows the tasks it sits beside
  const [all, setAll] = useState(false)
  const sorted = [...items].sort((a, b) => a.resolved - b.resolved || (b.date ?? '').localeCompare(a.date ?? '') || b.ts.localeCompare(a.ts))
  const shown = all ? sorted : sorted.slice(0, STUCK_SHOWN)
  const more = sorted.length - shown.length
  return (
    <>
      {canEdit && current && (
        <form className="inline-form stuck-form" onSubmit={(e) => {
          e.preventDefault(); if (!text.trim()) { shake(); return }
          run(async () => { await ctx.run(api.stuck(text, current?.id)); setText(''); ctx.refresh() })
        }}>
          <input className={'input' + (shaking ? ' shake' : '')} aria-label={tr('Sticking point')} placeholder={current ? tr('Where are you stuck') : tr('Start a task first')} value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn" type="submit" {...busyProps(busy)}><span>{tr('Add')}</span></button>
        </form>
      )}
      {items.length === 0 && <div className="empty">{tr('None for now. Long idle stretches, repeated compile errors, overtime and wrong test answers land here on their own')}</div>}
      <div className="stuck-list">
        {shown.map((s) => {
          const trk = trackOf?.(s)
          return (
          <div key={s.id} className={'stuck-item res-' + s.resolved} data-ask={`Sticking point: ${s.summary}${s.detail ? `\n${s.detail}` : ''}`}>
            <div>
              {trk && <div className="stuck-trk" style={{ '--tone': trk.tone } as CSSProperties}><i className="tone-dot" />{trk.label}</div>}
              <div className="stuck-sum"><MathText text={stuckSummary(s)} /></div>
              <div className="src">{SOURCE_LABEL[s.source] ?? s.source} · {showDate && s.date ? `${fmtDate(s.date)} ` : ''}{s.ts.slice(11, 16)}{s.detail && <> · <MathText text={clipTex(stuckDetail(s.detail), 120)} /></>}</div>
            </div>
            {!s.resolved && canEdit && (
              <ResolveBtn onClick={() => ctx.run(api.resolve(s.id)).then(ctx.refresh)}><Check size={14} strokeWidth={1.5} />{tr('Resolve')}</ResolveBtn>
            )}
          </div>
          )
        })}
      </div>
      {(more > 0 || all) && sorted.length > STUCK_SHOWN && (
        <button className="stuck-more" onClick={() => setAll((x) => !x)} aria-expanded={all}>
          {all ? tr('Show fewer') : tr('Show {n} more', { n: more })}
          {all ? <ChevronDown size={14} strokeWidth={1.5} style={{ transform: 'rotate(180deg)' }} /> : <ChevronDown size={14} strokeWidth={1.5} />}
        </button>
      )}
    </>
  )
}
const STUCK_SHOWN = 5

function CloseDay({ day, ctx, primary }: { day: Day; ctx: Ctx; primary?: boolean }) {
  const [sure, setSure] = useState(false)
  const [items, setItems] = useState<CloseItem[] | null>(null)
  const [busy, run] = useBusy()
  const ask = () => run(async () => { const r = await ctx.run(api.closeCheck(day.date)); if (r) { setItems(r.checklist); setSure(true) } })
  const missing = (items ?? []).filter((c) => !c.ok && !c.optional)
  const what = ctx.meta?.plan?.key === 'ctu'
    ? tr("The day's log is written to PROGRESS.md, unfinished work moves to the next suitable day, and tomorrow is rebuilt from today's results. It also closes on its own at midnight")
    : tr("Unfinished work moves to the next suitable day and tomorrow is rebuilt from today's results. It also closes on its own at midnight")
  return (
    <>
      <span className="lv-close">
        {!sure
          ? <button className={primary ? 'btn primary' : 'btn sm'} title={what} {...busyProps(busy)} onClick={ask}><span>{tr('Close the day')}</span></button>
          : <>
              <button className={primary ? 'btn ghost' : 'btn ghost sm'} onClick={() => setSure(false)}>{tr('Cancel')}</button>
              <button className={primary ? 'btn primary' : 'btn primary sm'} {...busyProps(busy)} onClick={() => run(async () => {
                const ok = await ctx.run(api.close(day.date, missing.length > 0))
                setSure(false)
                if (ok) { ctx.notify(tr('Closing the day, rebuilding tomorrow')); ctx.refresh() }
              })}><span>{missing.length ? tr('Close anyway') : tr('Yes, close')}</span></button>
            </>}
      </span>
      {sure && items && (
        <div className="lv-close-b">
          <p>{what}</p>
          <ul className="checklist" aria-label={tr('Before closing')}>
            {items.map((c) => (
              <li key={c.key} className={c.ok ? 'ok' : c.optional ? '' : 'no'}>
                {c.ok ? <Check size={14} strokeWidth={2} /> : <X size={14} strokeWidth={2} />}<span>{tx(c.label)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

/** What happened today in the user's words; written into the day's PROGRESS.md section (also after closing). */
function DayNotes({ day, ctx }: { day: Day; ctx: Ctx }) {
  const [draft, setDraft] = useState<string | null>(null)   // null: not edited, show what is saved
  const [saved, markSaved] = useSaved()
  const box = useRef<HTMLTextAreaElement>(null)
  const value = draft ?? day.summary ?? ''
  // the box grows with what is written in it (and the card around it lets it fill the rail)
  useLayoutEffect(() => { const el = box.current; if (!el) return; el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px` }, [value])
  const save = async () => {
    if (draft === null || draft === (day.summary ?? '')) { setDraft(null); return }
    const r = await ctx.run(api.notes(day.date, draft))
    if (r) { setDraft(null); markSaved(); ctx.refresh() }
  }
  return (
    <div className="td-notes">
      <div className="td-notes-h">
        <label htmlFor={'day-notes-' + day.date}>{tr('Day notes')}</label>
        <span className="meta">{saved ? <span className="sg-saved" role="status"><Check size={13} strokeWidth={2.2} />{tr('Saved')}</span> : tr('saved when you leave the box')}</span>
      </div>
      <textarea ref={box} id={'day-notes-' + day.date} className="input notes-box" value={value} placeholder={tr("What went well, what didn't, what to look at tomorrow")}
        title={ctx.meta?.plan?.key !== 'ctu' ? tr('Saved with the day when you leave the box.') : tr('Saved into PROGRESS.md when you leave the box.')}
        onChange={(e) => setDraft(e.target.value)} onBlur={save} />
    </div>
  )
}

/** The evening: the end-of-day test and the day's notes. */
function Tonight({ day, ctx, eod }: { day: Day; ctx: Ctx; eod: Task | null }) {
  const active = day.status === 'active'
  const test = day.test
  return (
    <section className="card pc td-night" aria-label={tr('Tonight')}>
      <header className="pc-h"><h2>{tr('Tonight')}</h2></header>
      {eod && (
        <div className="td-eod">
          <div className="td-eod-l">
            <div className="td-eod-t">{tr('End-of-day test')}</div>
            <div className="td-eod-n">
              {test?.status === 'submitted' && test.max ? tr('{a} of {b} right', { a: test.score ?? 0, b: test.max })
                : test ? tr('written, not handed in yet')
                  : tr('about {t}, after the tasks', { t: fmtMin(eod.est_min) })}
            </div>
          </div>
          {active && <span className="td-eod-b"><TestLauncher t={eod} day={day} ctx={ctx} /></span>}
          {!active && test && <button type="button" className="btn" onClick={() => ctx.go({ kind: 'test', id: test.id })}><span>{tr('Open')}</span></button>}
        </div>
      )}
      <DayNotes day={day} ctx={ctx} />
    </section>
  )
}

function ResolveBtn({ onClick, children }: { onClick: () => Promise<unknown>; children: ReactNode }) {
  const [busy, run] = useBusy()
  return <button className="btn ghost sm" {...busyProps(busy)} onClick={() => run(onClick)}>{children}</button>
}

/** while the planner writes this day: look again every few seconds (its own message refreshes sooner; a failed run sends none) */
function PlanningPoll({ ctx }: { ctx: Ctx }) {
  const refresh = useRef(ctx.refresh)
  useEffect(() => { refresh.current = ctx.refresh })
  useEffect(() => { const t = window.setInterval(() => refresh.current(), 3000); return () => window.clearInterval(t) }, [])
  return null
}
