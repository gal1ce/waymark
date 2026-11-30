import { useEffect, useState } from 'react'
import { ChevronDown, GraduationCap } from 'lucide-react'
import { api, type LessonLive } from './api'
import type { Ctx } from './App'
import { CoachMd } from './Coach'
import { t as tr } from './i18n'

const PHASE = {
  preparing: 'Preparing the lesson', writing: 'Writing the lesson', ready: 'Lesson ready', failed: 'The lesson failed',
} as const satisfies Record<LessonLive['phase'], string>

/** The lesson being written for a task, from `ctu:lesson-progress` events; `start` shows it at once on a click,
 *  before the server's first word. A row opened mid-way asks the server where the writing is. */
export function useLessonLive(taskId: number, watch: boolean, start: boolean): LessonLive | null {
  const [lv, setLv] = useState<LessonLive | null>(null)
  useEffect(() => {
    if (!watch) return
    let off = false
    api.lessonLive(taskId).then((r) => { if (!off && r.live) setLv((cur) => cur ?? r.live) }).catch(() => {})
    const on = (e: Event) => {
      const d = (e as CustomEvent<LessonLive>).detail
      if (d?.task_id === taskId) setLv(d)
    }
    window.addEventListener('ctu:lesson-progress', on)
    return () => { off = true; window.removeEventListener('ctu:lesson-progress', on) }
  }, [taskId, watch])
  useEffect(() => {
    if (start) setLv((cur) => cur && (cur.phase === 'preparing' || cur.phase === 'writing') ? cur
      : { task_id: taskId, phase: 'preparing', model: null, text: '', log: [] })
  }, [start, taskId])
  return lv
}

/** The lesson box while it's written: what the app is doing (model, time, the section under way), then the text
 *  so far, laid out like the finished lesson. Only whole lines are shown, so half-written math isn't drawn. */
export function LessonWriting({ lv, title, ctx }: { lv: LessonLive; title: string; ctx: Ctx }) {
  const live = lv.phase === 'preparing' || lv.phase === 'writing'
  const [at, setAt] = useState(() => performance.now())
  const [clock, setClock] = useState(() => performance.now())
  useEffect(() => { setAt(performance.now()) }, [lv])
  useEffect(() => {
    if (!live) return
    const i = window.setInterval(() => setClock(performance.now()), 100)
    return () => window.clearInterval(i)
  }, [live])
  const elapsed = (lv.elapsed ?? 0) + (live ? Math.max(0, clock - at) / 1000 : 0)
  const steps = lv.log.filter((l) => l.kind !== 'q')
  const sections = lv.log.filter((l) => l.kind === 'q').map((l) => l.text)
  const shown = live ? lv.text.slice(0, lv.text.lastIndexOf('\n') + 1) : lv.text
  return (
    <section className={'task-lesson writing' + (lv.phase === 'failed' ? ' failed' : '')} aria-live="polite" aria-busy={live}>
      <div className="tl-head">
        <GraduationCap size={16} strokeWidth={1.5} />
        <span className="tl-title">{tr('Lesson: {u}', { u: title })}</span>
        <ChevronDown size={16} strokeWidth={1.5} className="tl-chev" aria-hidden />
      </div>
      <div className="gen-head tl-status">
        {live ? <span className="busy-road" aria-hidden /> : <span className={'dot ' + (lv.phase === 'failed' ? 'neg' : 'pos')} aria-hidden />}
        <b>{tr(PHASE[lv.phase])}</b>
        {lv.model && <span className="gen-model">{lv.model}</span>}
        <span className="gen-meter">{elapsed.toFixed(1)} s</span>
      </div>
      {sections.length > 0 && (
        <ol className="tl-sections">
          {sections.map((s, i) => <li key={i} className={live && i === sections.length - 1 ? 'now' : 'done'}>{s}</li>)}
        </ol>
      )}
      {(!shown || lv.phase === 'failed') && steps.length > 0 && (
        <ol className="gen-log tl-steps">
          {steps.slice(-4).map((l, i) => <li key={i} className={'k-' + l.kind}><span className="gen-t">{l.t.toFixed(1)}</span><span>{l.text}</span></li>)}
        </ol>
      )}
      {shown && <div className="md tl-body"><CoachMd text={shown} ctx={ctx} />{live && <span className="caret" />}</div>}
    </section>
  )
}
