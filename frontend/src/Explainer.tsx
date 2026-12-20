import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, BookPlus, CircleHelp, MessageCircleQuestion } from 'lucide-react'
import { api, type DocBlock, type Explainer } from './api'
import type { Ctx } from './App'
import { CoachMd } from './Coach'
import { t } from './i18n'

/* An explanation the coach wrote with create_explainer, read one step at a time: each step is a few sentences and
   usually a picture; Back/Next (or the arrow keys) move between them, a step the user doesn't follow goes to the
   coach with that step as context, the check question comes last, and the whole explanation can be copied to a
   notes page. */

const uid = () => Math.random().toString(36).slice(2, 10)

export default function ExplainerPage({ id, ctx }: { id: number; ctx: Ctx }) {
  const [e, setE] = useState<Explainer | null>(null)
  const [err, setErr] = useState('')
  const [at, setAt] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    // (a different explanation is a new page: App keys it by id)
    api.explainer(id).then(setE).catch((x) => setErr((x as Error).message))
  }, [id])
  const n = e?.steps.length ?? 0
  const last = e?.check ? n : n - 1   // the check question is a page of its own after the steps
  useEffect(() => {
    const f = (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement)?.closest('input, textarea, [contenteditable], .scene')) return
      if (ev.key === 'ArrowRight') setAt((a) => Math.min(last, a + 1))
      else if (ev.key === 'ArrowLeft') setAt((a) => Math.max(0, a - 1))
    }
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [last])

  if (err) return <div className="page narrow"><p className="t3">{err}</p></div>
  if (!e) return <div className="page narrow" />
  const step = at < n ? e.steps[at] : null
  const about = step
    ? t('In the explanation “{t}”, step {k} of {n} (“{h}”) is not clear to me:', { t: e.title, k: at + 1, n, h: step.heading }) + '\n\n' + step.text
    : t('My answer to the check question of the explanation “{t}”:', { t: e.title }) + '\n\n' + e.check
  const copy = async () => {
    setBusy(true)
    try {
      const p = await api.notesNew(e.title.replace(/\$/g, ''), 'doc')
      const blocks: DocBlock[] = e.steps.map((s, i) => ({ id: uid(), type: 'text', md: `## ${i + 1}. ${s.heading}\n\n${s.text}` }))
      if (e.check) blocks.push({ id: uid(), type: 'text', md: `**${t('Check question')}:** ${e.check}` })
      await api.notesSave(p.id, { body: { blocks } })
      ctx.notify(t('Copied to the notes page “{t}”', { t: p.title }))
    } catch (x) {
      ctx.notify(t('Could not add it to your notes: {e}', { e: (x as Error).message }), 'err')
    } finally { setBusy(false) }
  }

  return (
    <div className="page narrow explainer">
      <h1 className="ex-title">{e.title}</h1>
      <ol className="ex-dots" aria-label={t('Steps')}>
        {e.steps.map((s, i) => (
          <li key={i}><button className={'ex-dot' + (i === at ? ' on' : i < at ? ' done' : '')} onClick={() => setAt(i)}
            aria-current={i === at ? 'step' : undefined} title={s.heading} aria-label={t('Step {k}: {h}', { k: i + 1, h: s.heading })}>{i + 1}</button></li>
        ))}
        {e.check && <li><button className={'ex-dot ex-q' + (at === n ? ' on' : '')} onClick={() => setAt(n)} aria-current={at === n ? 'step' : undefined}
          title={t('Check question')} aria-label={t('Check question')}><CircleHelp size={14} strokeWidth={1.8} /></button></li>}
      </ol>
      <section className="ex-step" key={at} aria-live="polite">
        <div className="ex-k t3">{step ? t('Step {k} of {n}', { k: at + 1, n }) : t('Check question')}</div>
        {step && step.heading && <h2>{step.heading}</h2>}
        <CoachMd text={step ? step.text : e.check} ctx={ctx} />
      </section>
      <div className="ex-nav">
        <button className="btn ghost" disabled={at === 0} onClick={() => setAt(at - 1)}><ArrowLeft size={15} strokeWidth={1.8} />{t('Back')}</button>
        <button className="btn ghost ex-ask" onClick={() => ctx.ask(about)}>
          <MessageCircleQuestion size={15} strokeWidth={1.8} />{step ? t('I don’t get this step') : t('Answer in the chat')}
        </button>
        {at < last
          ? <button className="btn primary" onClick={() => setAt(at + 1)}>{at === n - 1 ? t('Check question') : t('Next')}<ArrowRight size={15} strokeWidth={1.8} /></button>
          : <button className="btn" disabled={busy} onClick={copy}><BookPlus size={15} strokeWidth={1.8} />{t('Copy to notes')}</button>}
      </div>
      {at < last && <button className="ex-copy t3" disabled={busy} onClick={copy}><BookPlus size={13} strokeWidth={1.8} />{t('Copy to notes')}</button>}
    </div>
  )
}
