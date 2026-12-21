import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, BookPlus, Check, ChevronDown, CircleHelp, FilePlus, LayoutDashboard, MessageCircleQuestion, NotebookPen, PenLine, Search } from 'lucide-react'
import { api, type Board, type DocBlock, type Explainer, type NotePage, type TeachBlock, type TeachPlan } from './api'
import type { Ctx } from './App'
import { AskPopup, CoachMd } from './Coach'
import { t } from './i18n'
import { Popover } from './controls'

/* An explanation the coach wrote with create_explainer, read one step at a time beside the chat. At its head what it
   is and how far along one is (a bar of its steps, each a segment one can jump to); then the step; at its foot Back
   and Next, always in reach. A step one doesn't follow is asked about right under it, in the explanation's own
   conversation, and the check question is answered in a box under it: the coach checks the answer there. The
   whole explanation goes to the notes where one chooses: a new page, a new board, or the end of a page one has. */

const uid = () => Math.random().toString(36).slice(2, 10)
const PIC = /```(graph|diagram|scene|tikz)\s*\n([\s\S]*?)```/g

export default function ExplainerPage({ id, ctx }: { id: number; ctx: Ctx }) {
  const [e, setE] = useState<Explainer | null>(null)
  const [err, setErr] = useState('')
  const [at, setAt] = useState(0)
  // a thread opened under a step (by its index; the check question is n) stays open when one moves on and back
  const [threads, setThreads] = useState<Record<number, 'stuck' | 'ask'>>({})
  const top = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // (a different explanation is a new page: App keys it by id)
    api.explainer(id).then(setE).catch((x) => setErr((x as Error).message))
  }, [id])
  const n = e?.steps.length ?? 0
  const last = e?.check ? n : n - 1   // the check question is a page of its own after the steps
  const go = (k: number) => { setAt(k); top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }) }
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
  const context = step ? `${step.heading ? `**${step.heading}**\n\n` : ''}${step.text}` : e.check
  const where = t('the explanation “{t}”, step {k} of {n}', { t: e.title, k: Math.min(at + 1, n), n })
  const thread = threads[at]
  const open = (k: 'stuck' | 'ask') => setThreads((x) => ({ ...x, [at]: k }))
  const close = () => setThreads((x) => { const y = { ...x }; delete y[at]; return y })
  const meta = ctx.meta
  const progress = Math.round(((at + 1) / Math.max(1, n + (e.check ? 1 : 0))) * 100)

  return (
    <div className="page narrow explainer" ref={top}>
      <header className="ex-head">
        <div className="ex-eyebrow">
          <span>{t('Explanation')}</span><span aria-hidden>·</span><span>{t('{n} steps', { n })}</span>
          <span className="grow" />
          <SaveTo e={e} ctx={ctx} />
        </div>
        <h1 className="ex-title">{e.title}</h1>
        <ol className="ex-bar" aria-label={t('Steps')} style={{ '--n': n + (e.check ? 1 : 0) } as React.CSSProperties}>
          {e.steps.map((s, i) => (
            <li key={i}>
              <button className={'ex-seg' + (i === at ? ' on' : i < at ? ' done' : '')} onClick={() => go(i)} aria-current={i === at ? 'step' : undefined}
                aria-label={t('Step {k}: {h}', { k: i + 1, h: s.heading })} title={`${i + 1}. ${s.heading}`}><span /></button>
            </li>
          ))}
          {e.check && <li><button className={'ex-seg chk' + (at === n ? ' on' : '')} onClick={() => go(n)} aria-current={at === n ? 'step' : undefined}
            aria-label={t('Check question')} title={t('Check question')}><span /></button></li>}
        </ol>
        <div className="ex-where" aria-live="polite">
          {step ? <><b>{t('Step {k} of {n}', { k: at + 1, n })}</b><span className="t3">{progress}%</span></>
            : <><b><CircleHelp size={14} strokeWidth={2} />{t('Check question')}</b><span className="t3">{t('Last page')}</span></>}
        </div>
      </header>

      <section className={'ex-step' + (step ? '' : ' is-check')} key={at}>
        {step?.heading && <h2>{step.heading}</h2>}
        <CoachMd text={step ? step.text : e.check} ctx={ctx} />
      </section>

      {/* the thread about this page, right under it: its question goes in the explanation's conversation */}
      {!step && !thread && (
        <AskPopup key={'check' + at} at={{ x: 0, y: 0, context, where }} ctx={ctx} page={t('Explanation')} current={null} hasKey={!!meta?.has_api_key}
          onClose={() => {}} onOpenPanel={() => {}} inline={{ convo: e.convo_id, answer: true, fixed: true, placeholder: t('Write your answer: the coach checks it here') }} />
      )}
      {thread && (
        <div className="ex-thread">
          <AskPopup key={thread + at} at={{ x: 0, y: 0, context, where, ...(thread === 'stuck' ? { preset: {
            label: t('I don’t get this step'),
            prompt: '[I don\'t follow this step of the explanation quoted above. Explain it again another way: smaller steps, a concrete case with numbers, a picture if it helps. Keep it short and end with one quick question that checks it.]',
          } } : {}) }} ctx={ctx} page={t('Explanation')} current={null} hasKey={!!meta?.has_api_key}
            onClose={close} onOpenPanel={() => {}} inline={{ convo: e.convo_id, answer: !step, placeholder: step ? t('Ask about this step') : t('Write your answer: the coach checks it here') }} />
        </div>
      )}
      {step && !thread && (
        <div className="ex-help">
          <button className="btn ghost sm" onClick={() => open('stuck')}><MessageCircleQuestion size={15} strokeWidth={1.8} />{t('I don’t get this step')}</button>
          <button className="btn ghost sm" onClick={() => open('ask')}><PenLine size={14} strokeWidth={1.8} />{t('Ask about this step')}</button>
        </div>
      )}

      <nav className="ex-nav" aria-label={t('Steps')}>
        <button className="btn ghost" disabled={at === 0} onClick={() => go(at - 1)}><ArrowLeft size={15} strokeWidth={1.8} />{t('Back')}</button>
        <span className="ex-next-h t3">{at < n - 1 ? e.steps[at + 1].heading : at === n - 1 && e.check ? t('Check question') : ''}</span>
        {at < last
          ? <button className="btn primary" onClick={() => go(at + 1)}>{at === n - 1 ? t('Check question') : t('Next')}<ArrowRight size={15} strokeWidth={1.8} /></button>
          : <SaveTo e={e} ctx={ctx} big />}
      </nav>
    </div>
  )
}

/** The explanation as notes: each step a heading and its text, its pictures kept */
function docBlocks(e: Explainer): DocBlock[] {
  const blocks: DocBlock[] = [{ id: uid(), type: 'text', md: `# ${e.title}` }]
  e.steps.forEach((s, i) => blocks.push({ id: uid(), type: 'text', md: `## ${i + 1}. ${s.heading}\n\n${s.text}` }))
  if (e.check) blocks.push({ id: uid(), type: 'text', md: `**${t('Check question')}:** ${e.check}`, tone: 'accent' })
  return blocks
}
/** The explanation as a board: each step's words a card, its picture beside them, the check question last */
function boardPlan(e: Explainer, append: boolean): TeachPlan {
  const blocks: TeachBlock[] = []
  e.steps.forEach((s, i) => {
    const pics = [...s.text.matchAll(PIC)]
    const words = s.text.replace(PIC, '').replace(/\n{3,}/g, '\n\n').trim()
    if (words) blocks.push({ kind: 'note', heading: `${i + 1}. ${s.heading}`, text: words })
    for (const m of pics) {
      // (a picture's own title is drawn in it: no caption under it to say it twice)
      blocks.push({ kind: m[1] as 'graph' | 'diagram' | 'scene' | 'tikz', src: m[2].trim() })
    }
  })
  if (e.check) blocks.push({ kind: 'note', tone: 'key', heading: t('Check question'), text: e.check })
  return { title: e.title, style: 'ink', blocks, ...(append ? { append: true } : {}) }
}

/** "Save to notes": where the explanation goes, chosen: a new page, a new board, or the end of a page one has */
function SaveTo({ e, ctx, big }: { e: Explainer; ctx: Ctx; big?: boolean }) {
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [pages, setPages] = useState<NotePage[] | null>(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ id: number; title: string } | null>(null)
  useEffect(() => { if (open) api.notesList().then((r) => setPages(r.pages)).catch(() => setPages([])) }, [open])
  const shown = useMemo(() => {
    const k = q.trim().toLocaleLowerCase()
    return (pages ?? []).filter((p) => !k || p.title.toLocaleLowerCase().includes(k)).slice(0, 40)
  }, [pages, q])
  const title = e.title.replace(/\$/g, '')
  const put = async (to: NotePage | 'doc' | 'canvas') => {
    setBusy(true)
    try {
      let page: { id: number; title: string }
      if (to === 'doc') {
        const p = await api.notesNew(title, 'doc')
        await api.notesSave(p.id, { body: { blocks: docBlocks(e) } })
        page = p
      } else if (to === 'canvas') {
        const p = await api.notesNew(title, 'canvas')
        await api.notesSave(p.id, { body: { canvas: { items: [], arrows: [], strokes: [], plan: boardPlan(e, false) } } })
        page = p
      } else {
        const full = await api.notesGet(to.id)
        if ('canvas' in full.body) {
          // a board takes it under what it has: laid out there the next time it is opened
          const c: Board = full.body.canvas
          await api.notesSave(to.id, { body: { canvas: { ...c, plan: boardPlan(e, true) } } })
        } else {
          const body = full.body
          const blank = body.blocks.every((b) => b.type === 'text' && !b.md.trim())
          await api.notesSave(to.id, { body: { ...body, blocks: [...(blank ? [] : body.blocks), ...docBlocks(e)] } })
        }
        page = to
      }
      setDone(page); setOpen(false)
      ctx.notify(t('Saved to “{t}”', { t: page.title || t('Untitled') }))
    } catch (x) {
      ctx.notify(t('Could not add it to your notes: {e}', { e: (x as Error).message }), 'err')
    } finally { setBusy(false) }
  }
  const openPage = () => { if (done) ctx.go({ kind: 'notes', id: done.id }) }
  return (
    <>
      {done && !big
        ? <button className="btn ghost sm ex-saved" onClick={openPage} title={t('Open the page')}><Check size={14} strokeWidth={2} />{t('In “{t}”', { t: done.title })}</button>
        : (
          <button ref={btn} className={big ? 'btn' : 'btn ghost sm'} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog">
            <BookPlus size={15} strokeWidth={1.8} />{t('Save to notes')}<ChevronDown size={13} strokeWidth={1.8} />
          </button>
        )}
      <Popover anchor={btn} open={open} onClose={() => setOpen(false)} label={t('Save to notes')} className="ex-save">
        <div className="ex-save-h">{t('Where should it go?')}</div>
        <button className="ex-save-i new" disabled={busy} onClick={() => put('doc')}><FilePlus size={15} strokeWidth={1.7} />{t('A new page')}</button>
        <button className="ex-save-i new" disabled={busy} onClick={() => put('canvas')}><LayoutDashboard size={15} strokeWidth={1.7} />{t('A new board')}</button>
        <div className="ex-save-sep">{t('At the end of a page you have')}</div>
        {(pages?.length ?? 0) > 6 && (
          <label className="ex-save-q"><Search size={14} strokeWidth={1.8} /><input value={q} onChange={(ev) => setQ(ev.target.value)} placeholder={t('Find a page')} aria-label={t('Find a page')} /></label>
        )}
        {pages === null && <div className="ex-save-i t3">{t('Loading…')}</div>}
        <div className="ex-save-list">
          {shown.map((p) => (
            <button key={p.id} className="ex-save-i" disabled={busy} onClick={() => put(p)}>
              {p.kind === 'canvas' ? <LayoutDashboard size={14} strokeWidth={1.7} /> : <NotebookPen size={14} strokeWidth={1.7} />}
              <span className="ex-save-t">{p.title || t('Untitled')}</span>
            </button>
          ))}
          {pages && !shown.length && <div className="ex-save-i t3">{q ? t('No page matches') : t('No pages yet')}</div>}
        </div>
      </Popover>
    </>
  )
}
