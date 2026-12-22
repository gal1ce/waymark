import { useState, type CSSProperties } from 'react'
import { dayShort, t as tr, tx } from './i18n'
import { Check, ChevronLeft, ChevronRight, Flag, GraduationCap, Lock } from 'lucide-react'
import { api, canPeek, fmtDate, fmtHours, MONTHS, weekday, weekNo, type CalDay, type Calendar, type Profile } from './api'
import type { Ctx } from './App'
import { useLoad } from './ui'
import { phaseName, trackTone } from './tone'

const HEAD = [1, 2, 3, 4, 5, 6, 0]   // Monday first; weekday numbers with Sunday 0
const shift = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number)
  const d = new Date(y, mo - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
// read through tx() when shown, so they follow the interface language
const STATUS: Record<CalDay['status'], string> = {
  active: 'Today', closed: 'Closed day', past: 'Past day, not closed', locked: 'Locked day', off: 'Day off', before: 'Before the plan',
}
/** how many task labels a cell shows before "+n more" */
const CELL_ITEMS = 3
/** how many of the picked day's tasks its panel lists; the rest are a line, and the day a click away */
const PANEL_ITEMS = 6

const dayGap = (from: string, to: string) => Math.round((new Date(to + 'T12:00:00').getTime() - new Date(from + 'T12:00:00').getTime()) / 864e5)
const inDays = (n: number) => n === 0 ? tr('today') : n === 1 ? tr('tomorrow') : n > 0 ? tr('in {n} days', { n }) : n === -1 ? tr('yesterday') : tr('{n} days ago', { n: -n })

export default function CalendarView({ month, ctx }: { month?: string; ctx: Ctx }) {
  const today = ctx.todayDate || new Date().toISOString().slice(0, 10)
  const m = month ?? today.slice(0, 7)
  const cal = useLoad(() => api.calendar(m), [m, ctx.version])
  const prof = useLoad(() => api.profile(), [ctx.version])
  const [y, mo] = m.split('-').map(Number)
  const startMonth = ctx.ov?.start_date.slice(0, 7)
  // the day the panel shows: picked in this month, else today when it is in this month, else the month's first day
  const [picked, setPicked] = useState<string | null>(null)
  const sel = picked && picked.startsWith(m) ? picked : today.startsWith(m) ? today : `${m}-01`
  const order = ctx.meta?.plan?.tracks
  const tone = (k: string) => trackTone(k, order)

  const ready = cal && cal.month === m ? cal : null
  const lead = ready ? (new Date(ready.days[0].date + 'T12:00:00').getDay() + 6) % 7 : 0
  // the plan's days off, from the month itself (whatever weekdays this plan rests on)
  const offDays = [...new Set((ready?.days ?? []).filter((d) => d.status === 'off').map((d) => new Date(d.date + 'T12:00:00').getDay()))]
    .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
  const s = ready?.days.reduce((a, d) => ({ min: a.min + d.minutes, closed: a.closed + (d.status === 'closed' ? 1 : 0), study: a.study + (d.exists ? 1 : 0) }), { min: 0, closed: 0, study: 0 })
  const selDay = ready?.days.find((d) => d.date === sel) ?? null
  const goMonth = (to: string) => ctx.go({ kind: 'calendar', month: to })

  return (
    <div className="page wide cc">
      <div className="cc-row">
        <section className="card cc-cal" aria-label={`${MONTHS[mo - 1]} ${y}`}>
          <header className="cc-head">
            <div className="cc-head-l">
              <h1>{MONTHS[mo - 1]} {y}</h1>
              {s && <span className="meta">{tr('{n} study days', { n: s.study })} · {tr('{n} closed', { n: s.closed })} · {fmtHours(s.min)}</span>}
            </div>
            <div className="cc-nav">
              <button type="button" className="icon-btn" disabled={!!startMonth && m <= startMonth} onClick={() => goMonth(shift(m, -1))} aria-label={tr('Previous month')}><ChevronLeft size={17} strokeWidth={1.6} /></button>
              <button type="button" className="btn" onClick={() => { setPicked(today); if (!today.startsWith(m)) ctx.go({ kind: 'calendar' }) }}><span>{tr('Today')}</span></button>
              <button type="button" className="icon-btn" onClick={() => goMonth(shift(m, 1))} aria-label={tr('Next month')}><ChevronRight size={17} strokeWidth={1.6} /></button>
            </div>
            <Legend cal={ready} offDays={offDays} tone={tone} />
          </header>
          <div className="cc-grid" role="grid" aria-label={tr('Days')}>
            <div className="cc-wd" role="row">
              {HEAD.map((h) => <span key={h} role="columnheader" className={offDays.includes(h) ? 'off' : ''}>{dayShort(h)}</span>)}
            </div>
            <div className="cc-days">
              {Array.from({ length: lead }, (_, i) => <span key={'x' + i} className="cc-cell blank" aria-hidden />)}
              {ready?.days.map((d) => <Cell key={d.date} d={d} cal={ready} on={d.date === sel} tone={tone} pick={() => setPicked(d.date)} />)}
              {ready && Array.from({ length: (7 - ((lead + ready.days.length) % 7)) % 7 }, (_, i) => <span key={'y' + i} className="cc-cell blank" aria-hidden />)}
            </div>
          </div>
        </section>
        <aside className="cc-side">
          <DayPanel d={selDay} date={sel} ctx={ctx} tone={tone} />
          <Milestones cal={ready} prof={prof} today={today} />
        </aside>
      </div>
      {prof && <PhaseCard prof={prof} today={today} start={ready?.start ?? ''} tone={tone} />}
    </div>
  )
}

function Legend({ cal, offDays, tone }: { cal: Calendar | null; offDays: number[]; tone: (k: string) => string }) {
  if (!cal) return null
  const exams = Object.keys(cal.exams ?? {}).some((d) => d.startsWith(cal.month))
  const dl = cal.deadline?.startsWith(cal.month)
  const end = cal.end?.startsWith(cal.month)
  return (
    <div className="cc-legend">
      {cal.tracks.map((t) => (
        <span key={t.key} style={{ '--tone': tone(t.key) } as CSSProperties}>
          <i className={'tone-dot' + (t.key === 'test' ? ' sq' : '')} />{t.key === 'test' ? tr('Test') : t.label}
        </span>
      ))}
      {exams && <span><GraduationCap size={13} strokeWidth={1.8} className="cc-warn" />{tr('exam')}</span>}
      {dl && <span><Flag size={13} strokeWidth={1.8} className="cc-warn" />{tr('deadline')}</span>}
      {end && <span><Flag size={13} strokeWidth={1.6} />{tr('last unit (projected)')}</span>}
      {offDays.length > 0 && <span><i className="cc-sw-off" />{tr('days off: {days}', { days: offDays.map(dayShort).join(', ') })}</span>}
    </div>
  )
}

function Cell({ d, cal, on, tone, pick }: { d: CalDay; cal: Calendar; on: boolean; tone: (k: string) => string; pick: () => void }) {
  const exam = cal.exams?.[d.date]
  const items = d.tasks ?? []
  const shown = items.slice(0, items.length > CELL_ITEMS ? CELL_ITEMS - 1 : CELL_ITEMS)
  const more = items.length - shown.length
  const n = Number(d.date.slice(8))
  const label = `${weekday(d.date)}, ${fmtDate(d.date)} · ${tx(STATUS[d.status])}` + (d.total ? ` · ${tr('{a} of {b} tasks done', { a: d.done, b: d.total })}` : '')
    + (exam ? ` · ${tr('{c} exam', { c: exam })}` : '') + (cal.deadline === d.date ? ` · ${tr('deadline')}` : '')
  return (
    <button type="button" className={`cc-cell ${d.status}` + (on ? ' sel' : '') + (items.length ? ' has' : '')} aria-pressed={on} aria-label={label} title={label} onClick={pick}>
      <span className="cc-top">
        <span className="cc-n">{n}</span>
        {d.status === 'locked' && <Lock size={12} strokeWidth={1.6} className="cc-lock" aria-hidden />}
        {d.week != null && new Date(d.date + 'T12:00:00').getDay() === 1 && <span className="cc-w">{tr('W{n}', { n: weekNo(d.week) })}</span>}
      </span>
      {exam && <span className="cc-mark warn"><GraduationCap size={12} strokeWidth={1.8} />{tr('{c} exam', { c: exam })}</span>}
      {cal.deadline === d.date && !exam && <span className="cc-mark warn"><Flag size={12} strokeWidth={1.8} />{tr('deadline')}</span>}
      {cal.end === d.date && <span className="cc-mark"><Flag size={12} strokeWidth={1.6} />{tr('last unit')}</span>}
      {shown.map((t, i) => (
        <span key={i} className={'cc-it ' + t.status} style={{ '--tone': tone(t.track) } as CSSProperties}>
          {t.status === 'done' && <Check size={11} strokeWidth={2.2} aria-hidden />}{t.title}
        </span>
      ))}
      {more > 0 && <span className="cc-more">{tr('+{n} more', { n: more })}</span>}
      {d.test && <span className="cc-score">{tr('test')} <b>{d.test.score}/{d.test.max}</b></span>}
    </button>
  )
}

/** The picked day: how it went (or what it holds) and the way into it. */
function DayPanel({ d, date, ctx, tone }: { d: CalDay | null; date: string; ctx: Ctx; tone: (k: string) => string }) {
  if (!d) return <section className="card pc cc-day" aria-busy />
  const plan = ctx.meta?.plan?.key
  // a day off from today on opens too (a plan of the user's own): study can be added on it there
  const addable = d.status === 'off' && plan === 'custom' && d.date >= ctx.todayDate && (!ctx.ov || d.date >= ctx.ov.start_date)
  const peek = d.status === 'locked' && canPeek(plan, ctx.todayDate, d.date)
  const can = addable || d.status === 'active' || d.status === 'closed' || d.status === 'past' || peek
  const over = d.status === 'closed' || d.status === 'past'
  const tasks = d.tasks ?? []
  const state = (s: string) => s === 'done' ? tr('done') : s === 'doing' ? tr('in progress') : over ? tr('not done') : ''
  const wd = weekday(d.date)
  return (
    <section className="card pc cc-day" aria-label={tr('The day')} aria-live="polite">
      <header className="cc-day-h">
        <span className="cc-day-st">{tx(STATUS[d.status])}{peek ? ` · ${tr('written ahead')}` : ''}</span>
        <h2>{wd}, {fmtDate(date)}</h2>
      </header>
      <div className="cc-tiles">
        <div><span>{tr('Tasks')}</span><b>{d.total ? `${d.done} / ${d.total}` : '—'}</b></div>
        <div><span>{tr('Studied')}</span><b>{d.minutes ? fmtHours(d.minutes) : '—'}</b></div>
        <div><span>{tr('Test')}</span><b>{d.test ? `${d.test.score}/${d.test.max}` : '—'}</b></div>
      </div>
      {tasks.length > 0 ? (
        <ul className="cc-list">
          {tasks.slice(0, PANEL_ITEMS).map((t, i) => (
            <li key={i} className={t.status} style={{ '--tone': tone(t.track) } as CSSProperties}>
              <i className={'tone-dot' + (t.track === 'test' ? ' sq' : '')} />
              <span className="cc-list-t">{t.title}</span>
              {state(t.status) && <span className="cc-list-s">{state(t.status)}</span>}
            </li>
          ))}
          {tasks.length > PANEL_ITEMS && <li className="cc-list-more">{tr('{n} more on the day', { n: tasks.length - PANEL_ITEMS })}</li>}
        </ul>
      ) : (
        <div className="cc-none">
          {d.status === 'off' ? tr('A day off: nothing planned for this day') : d.status === 'before' ? tr('Before the plan started') : tr('Nothing planned for this day')}
        </div>
      )}
      {d.stuck > 0 && <p className="cc-day-n">{tr(d.stuck === 1 ? '1 sticking point that day' : '{n} sticking points that day', { n: d.stuck })}</p>}
      {can
        ? <button type="button" className="btn primary cc-open" onClick={() => ctx.go({ kind: 'day', date: d.date })}>
            <span>{addable ? tr('Add study on {day}', { day: wd }) : d.status === 'active' ? tr('Open today') : tr('Open {day}', { day: wd })}</span>
          </button>
        : d.status === 'locked' && <p className="cc-day-n">{tr('It opens on the morning of {day}.', { day: fmtDate(d.date) })}</p>}
    </section>
  )
}

/** Dates ahead: exams, the plan's deadline, the projected end of the last unit. */
function Milestones({ cal, prof, today }: { cal: Calendar | null; prof: Profile | null; today: string }) {
  if (!cal) return null
  const rows: { date: string; title: string; warn?: boolean }[] = []
  for (const [d, c] of Object.entries(cal.exams ?? {})) if (d >= today) rows.push({ date: d, title: tr('{c} exam', { c }), warn: true })
  if (cal.deadline && cal.deadline >= today) rows.push({ date: cal.deadline, title: tr('Plan deadline'), warn: true })
  if (cal.end && cal.end >= today) rows.push({ date: cal.end, title: tr('Last unit, projected') })
  const phase = prof?.roadmap.find((r) => r.start <= today && today <= r.end)
  const nextPhase = prof?.roadmap.find((r) => r.start > today)
  if (phase && nextPhase) rows.push({ date: nextPhase.start, title: tr('Next phase: {name}', { name: phaseName(nextPhase) }) })
  rows.sort((a, b) => a.date.localeCompare(b.date))
  return (
    <section className="card pc cc-miles" aria-label={tr('Milestones')}>
      <header className="pc-h"><h2>{tr('Milestones')}</h2></header>
      {rows.length ? (
        <ul className="cc-mlist">
          {rows.slice(0, 5).map((r, i) => (
            <li key={i}>
              <span className={'cc-mdate' + (r.warn ? ' warn' : '')}><small>{MONTHS[Number(r.date.slice(5, 7)) - 1].slice(0, 3)}</small><b>{Number(r.date.slice(8))}</b></span>
              <span className="cc-mtx"><span className="cc-mt">{r.title}</span><span className="cc-mn">{inDays(dayGap(today, r.date))}{r.date.slice(0, 4) !== today.slice(0, 4) ? ` · ${r.date.slice(0, 4)}` : ''}</span></span>
            </li>
          ))}
        </ul>
      ) : <p className="pc-empty">{tr('No dates ahead. A deadline or an exam date set in Settings → Plan shows here.')}</p>}
    </section>
  )
}

/** The phase the plan is in, how far through it the calendar is, and where each track stands. */
function PhaseCard({ prof, today, start, tone }: { prof: Profile; today: string; start: string; tone: (k: string) => string }) {
  const i = prof.roadmap.findIndex((r) => r.start <= today && today <= r.end)
  const found = i >= 0 ? prof.roadmap[i] : null
  // a phase is named by its months; the plan's first one begins on the day the plan does, not on the 1st
  const phase = found && start && found.start < start && start <= found.end ? { ...found, start } : found
  if (!phase && !prof.tracks.length) return null
  const len = phase ? dayGap(phase.start, phase.end) + 1 : 0
  const at = phase ? dayGap(phase.start, today) + 1 : 0
  const left = phase ? dayGap(today, phase.end) : 0
  return (
    <section className="card pc cc-phase" aria-label={tr('Phase')}>
      <div className="cc-phase-l">
        <h2>{phase ? tr('Phase {a} of {b} · {name}', { a: i + 1, b: prof.roadmap.length, name: phaseName(phase) }) : tr('Tracks')}</h2>
        {phase && <>
          <span className="meta">{fmtDate(phase.start)} – {fmtDate(phase.end)} · {left === 0 ? tr('ends today') : tr('ends in {n} days', { n: left })}</span>
          <span className="cc-pbar" role="meter" aria-valuemin={0} aria-valuemax={len} aria-valuenow={at} aria-label={tr('Day {a} of {b} of the phase', { a: at, b: len })}>
            <i style={{ width: `${Math.min(100, (at / len) * 100)}%` }} />
          </span>
          <span className="meta">{tr('Day {a} of {b} of the phase', { a: at, b: len })}</span>
          {phase.items.length > 0 && <p className="cc-phase-i clamp2">{phase.items.join(' · ')}</p>}
        </>}
      </div>
      {prof.tracks.length > 0 && (
        <div className="cc-trk">
          {prof.tracks.map((t) => (
            <div key={t.key} className="cc-trk-i" style={{ '--tone': tone(t.key) } as CSSProperties}>
              <span className="cc-trk-n"><i className="tone-dot" />{t.label}</span>
              <span className="cc-trk-v">{t.total ? tr('{a} of {b} units passed', { a: t.passed, b: t.total }) : tr('no units yet')}</span>
              {t.current && <span className="cc-trk-c clamp2">{tr('Now: {u}', { u: t.current })}</span>}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
