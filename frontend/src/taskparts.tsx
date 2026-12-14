import { useEffect, useState } from 'react'
import { Check, CircleAlert } from 'lucide-react'
import { api, type Task } from './api'
import type { Ctx } from './App'
import { t as tr } from './i18n'

/* The parts of a task row: the ring that shows how far the task is, its steps as a numbered checklist, its tip, and
   where its "carried over" note comes from. */

const stepsOf = (t: Task): string[] => Array.isArray(t.meta.steps) ? (t.meta.steps as unknown[]).filter((x): x is string => typeof x === 'string') : []
const doneOf = (t: Task): number[] => Array.isArray(t.meta.steps_done) ? (t.meta.steps_done as unknown[]).filter((x): x is number => typeof x === 'number') : []

/** A task's text without the "**Carried over from …**" line older days put at its top, and the date it names (or the
 *  one in its meta), shown as a tag instead. */
export function carried(t: Task): { from: string | null; detail: string } {
  const m = /^\*\*Carried over from ([\d-]+)\.\*\*\s*/.exec(t.detail ?? '')
  const from = typeof t.meta.carried_from === 'string' ? t.meta.carried_from : m?.[1] ?? null
  return { from, detail: m ? (t.detail ?? '').slice(m[0].length) : t.detail ?? '' }
}

/** How far a task is, 0–1: its steps when it has them, else its time against the estimate once started. */
export function progressOf(t: Task, sec: number): number {
  const steps = stepsOf(t)
  if (steps.length) return doneOf(t).length / steps.length
  return t.status === 'todo' && sec < 60 ? 0 : Math.min(1, sec / Math.max(60, t.est_min * 60))
}

/** The task's control in its row: a ring that fills as it goes, a filled disc with a tick once done. */
export function TaskRing({ t, sec }: { t: Task; sec: number }) {
  // the tick is drawn in the ring's own 22px box and centred optically: its heavy lower-left corner sits a little up and right
  if (t.status === 'done') return (
    <svg className="tring done" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      <circle cx="11" cy="11" r="11" className="tr-disc" />
      <polyline points="7.2,10.8 10.1,13.6 15.6,7.8" className="tr-tick" />
    </svg>
  )
  const p = progressOf(t, sec), c = 2 * Math.PI * 9
  return (
    <svg className={'tring ' + t.status} width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      <circle cx="11" cy="11" r="9" className="tr-bg" />
      {p > 0 && <circle cx="11" cy="11" r="9" className="tr-fg" strokeDasharray={`${Math.max(1.5, p * c)} ${c}`} transform="rotate(-90 11 11)" />}
      {t.status === 'doing' && <circle cx="11" cy="11" r="3" className="tr-dot" />}
    </svg>
  )
}

/** The steps as a numbered list: a number turns into a tick when done; the first one left is lit. Ticking is the
 *  user's own progress inside the task (the task is finished with Done); on a closed day the list only shows. */
export function StepList({ t, ctx, active }: { t: Task; ctx: Ctx; active: boolean }) {
  const steps = stepsOf(t)
  const [done, setDone] = useState<number[]>(() => doneOf(t))
  const saved = JSON.stringify(doneOf(t))
  useEffect(() => { setDone(JSON.parse(saved)) }, [saved])
  if (!steps.length) return null
  const next = steps.findIndex((_, i) => !done.includes(i))
  const toggle = (i: number) => {
    const before = done
    const after = done.includes(i) ? done.filter((x) => x !== i) : [...done, i].sort((a, b) => a - b)
    setDone(after)
    ctx.run(api.taskSteps(t.id, after)).then((r) => { if (!r) setDone(before) })
  }
  return (
    <ol className="tsteps" aria-label={tr('Steps: {d} of {n} done', { d: done.length, n: steps.length })}>
      {steps.map((s, i) => {
        const ok = done.includes(i)
        return (
          <li key={i} className={(ok ? 'ok' : '') + (i === next && t.status !== 'done' ? ' now' : '')}>
            <label>
              <input type="checkbox" className="sr-only" checked={ok} disabled={!active} onChange={() => toggle(i)} />
              <span className="tstep-n" aria-hidden="true">{ok ? <Check size={12} strokeWidth={3} /> : i + 1}</span>
              <span className="tstep-t">{s}</span>
            </label>
          </li>
        )
      })}
    </ol>
  )
}

export function TaskTip({ t }: { t: Task }) {
  const tip = typeof t.meta.tip === 'string' ? t.meta.tip.trim() : ''
  if (!tip) return null
  return <p className="ttip"><CircleAlert size={15} strokeWidth={1.8} aria-hidden="true" />{tip}</p>
}

/** "Hammack, Book of Proof (3rd ed., free PDF from the author), ch. 1" as its name and the part to read. */
export function splitSource(label: string): { main: string; sub: string } {
  const m = /,?\s*((?:ch(?:apter)?\.?|§|section|sec\.|pp?\.|part|unit)\s*[\w.–-]+.*)$/i.exec(label)
  let main = m && m.index > 0 ? label.slice(0, m.index) : label
  let sub = m && m.index > 0 ? m[1] : ''
  const paren = /\s*\(([^)]*)\)/.exec(main)
  if (paren) {
    main = main.slice(0, paren.index) + main.slice(paren.index + paren[0].length)
    sub = [sub, paren[1]].filter(Boolean).join(' · ')
  }
  return { main: main.replace(/[\s,:;]+$/, '').trim() || label, sub }
}

export const stepCount = (t: Task) => ({ n: stepsOf(t).length, d: doneOf(t).length })
