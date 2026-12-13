import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, FileText, FileType2, Image as ImageIcon, Paperclip, Plus, RotateCw, Sparkles, TextCursorInput, X } from 'lucide-react'
import { api, ApiError, type DocKind, type GapReview, type LibDoc, type LibraryView } from './api'
import type { Ctx } from './App'
import { Select } from './controls'
import { Dialog, Menu, type Item } from './menus'
import { TextDialog } from './Projects'
import { getLang, t, type Key } from './i18n'

/* The user's library (backend app/library.py): notes, past exam papers, a CV, evidence of their work, a plan of their
   own. Each is read once into text (a photo or a scan by the model) and summarized; the coach sees the summaries and
   opens a document only when a question needs it. Here: adding them, filing each under a kind, and (outside setup)
   a practice test from the chosen ones and the review of what the material shows against the goal. */

const KIND_LABEL: Record<DocKind, Key> = {
  notes: 'Study notes', exam: 'Exam paper', cv: 'CV', evidence: 'Evidence of my work', plan: 'A plan of my own', other: 'Other',
}
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.gif,.txt,.md,.markdown,.csv,.json,.tex,.c,.h,.cpp,.hpp,.py,.js,.ts,.java,.go,.rs,.html,.sql,.yaml,.yml,text/*,application/pdf,image/*'

/** A first guess from the file name; the user changes it on the row. */
function guess(name: string): DocKind {
  const n = name.toLowerCase()
  if (/\b(cv|resume|résumé)\b|özgeçmiş|ozgecmis/.test(n)) return 'cv'
  if (/exam|midterm|final|quiz|sınav|sinav|vize|soru/.test(n)) return 'exam'
  if (/plan|syllabus|müfredat/.test(n)) return 'plan'
  if (/certificate|sertifika|transcript|transkript|portfolio/.test(n)) return 'evidence'
  return 'notes'
}

function sizeOf(d: LibDoc) {
  return d.chars >= 1000 ? t('{n}k characters', { n: Math.round(d.chars / 1000) }) : t('{n} characters', { n: d.chars })
}

export default function Library({ ctx, inSetup = false }: { ctx: Ctx; inSetup?: boolean }) {
  const [v, setV] = useState<LibraryView | null>(null)
  const [uploading, setUploading] = useState(0)
  const [addOpen, setAddOpen] = useState(false)
  const [pasting, setPasting] = useState(false)
  const [viewing, setViewing] = useState<{ name: string; text: string } | null>(null)
  const [picked, setPicked] = useState<number[]>([])
  const [count, setCount] = useState(8)
  const [busy, setBusy] = useState<'' | 'test' | 'review'>('')
  const addBtn = useRef<HTMLButtonElement>(null)
  const fileIn = useRef<HTMLInputElement>(null)
  const load = useCallback(() => { api.library().then(setV).catch(() => {}) }, [])
  useEffect(load, [load, ctx.version])

  const upload = async (files: FileList | null) => {
    if (!files?.length) return
    const list = [...files]
    setUploading((n) => n + list.length)
    for (const f of list) {
      try {
        setV(await api.libraryUpload(f, guess(f.name)))
      } catch (e) {
        ctx.notify(t('{name}: {why}', { name: f.name, why: e instanceof ApiError ? e.message : String(e) }), 'warn')
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }
  const edit = async (d: LibDoc, b: { kind?: DocKind; note?: string }) => { const r = await ctx.run(api.libraryEdit(d.id, b)); if (r) setV(r) }
  const view = async (d: LibDoc) => { const r = await ctx.run(api.libraryDoc(d.id)); if (r) setViewing({ name: r.name, text: r.text || t('No text yet.') }) }
  const makeTest = async () => {
    setBusy('test')
    const r = await ctx.run(api.libraryTest(picked, count))
    setBusy('')
    if (r) location.hash = `#/test/${r.id}`
  }
  const review = async () => {
    setBusy('review')
    const r = await ctx.run(api.libraryReview(getLang()))
    setBusy('')
    if (r) setV(r)
  }
  if (!v) return <div className="lib" aria-busy />
  const ready = v.docs.filter((d) => d.chars > 0)
  const addItems: Item[] = [
    { label: t('Upload from device'), hint: t('PDF, pictures or text files'), icon: <Paperclip size={15} strokeWidth={1.6} />, onSelect: () => fileIn.current?.click() },
    { label: t('Add text content'), icon: <TextCursorInput size={15} strokeWidth={1.6} />, onSelect: () => setPasting(true) },
  ]
  const kinds = v.kinds.map((k) => ({ value: k, label: t(KIND_LABEL[k]) }))

  return (
    <div className={'lib' + (inSetup ? ' in-setup' : '')}>
      <div className="lib-h">
        <span className="lib-count t3">{t('{n} of {m} documents', { n: v.docs.length, m: v.max_docs })}</span>
        <button ref={addBtn} className="btn sm" onClick={() => setAddOpen((o) => !o)} aria-haspopup="menu" aria-expanded={addOpen}>
          <Plus size={15} strokeWidth={1.6} /><span>{t('Add')}</span>
        </button>
        <Menu anchor={addBtn} open={addOpen} onClose={() => setAddOpen(false)} items={addItems} label={t('Add a document')} align="end" />
        <input ref={fileIn} type="file" multiple hidden accept={ACCEPT} onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
      </div>

      {v.docs.length === 0 && !uploading ? (
        <button className="prj-drop lib-drop" onClick={() => fileIn.current?.click()}
          onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('over') }}
          onDragLeave={(e) => e.currentTarget.classList.remove('over')}
          onDrop={(e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); upload(e.dataTransfer.files) }}>
          <span className="prj-drop-art" aria-hidden="true"><FileText size={20} strokeWidth={1.3} /><FileType2 size={24} strokeWidth={1.3} /><Plus size={16} strokeWidth={1.6} /></span>
          <span>{t('Drop your notes, past exam papers, CV or work here: PDFs, photos of pages, text files. Up to {n} MB each.', { n: v.max_mb })}</span>
        </button>
      ) : (
        <ul className="lib-list" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); upload(e.dataTransfer.files) }}>
          {v.docs.map((d) => (
            <li key={d.id} className={'lib-doc ' + d.status}>
              {!inSetup && (
                <input type="checkbox" className="lib-pick" disabled={!d.chars} checked={picked.includes(d.id)} aria-label={t('Use {name} for a test', { name: d.name })}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, d.id] : p.filter((x) => x !== d.id)))} />
              )}
              <div className="lib-main">
                <div className="lib-top">
                  <button className="lib-name" onClick={() => view(d)} title={t('Show the text')}>
                    {d.source === 'image' || d.source === 'scan' ? <ImageIcon size={14} strokeWidth={1.6} /> : <FileText size={14} strokeWidth={1.6} />}
                    <span>{d.name}</span>
                  </button>
                  <Select size="sm" value={d.kind} options={kinds} label={t('What is {name}?', { name: d.name })} onChange={(k) => edit(d, { kind: k })} />
                  <button className="mini" onClick={async () => { const r = await ctx.run(api.libraryDelete(d.id)); if (r) { setV(r); setPicked((p) => p.filter((x) => x !== d.id)) } }}
                    aria-label={t('Remove {name}', { name: d.name })} title={t('Remove')}><X size={13} strokeWidth={1.8} /></button>
                </div>
                {d.status === 'reading' ? (
                  <p className="lib-sum t3"><span className="busy-road" aria-hidden="true" />{d.chars ? t('Summarizing…') : t('The model is reading it…')}</p>
                ) : d.status === 'failed' ? (
                  <p className="lib-sum bad"><AlertTriangle size={13} strokeWidth={1.8} />{t("Couldn't be read: {e}", { e: d.error ?? '' })}{' '}
                    <button className="link" onClick={async () => { const r = await ctx.run(api.libraryRetry(d.id)); if (r) setV(r) }}><RotateCw size={12} strokeWidth={1.8} />{t('Try again')}</button></p>
                ) : (
                  <p className="lib-sum">{d.summary || <span className="t3">{t('Not summarized yet; the coach can still read it.')}</span>}
                    <span className="lib-meta t3"> · {sizeOf(d)}</span>
                    {d.error && <> <button className="link" onClick={async () => { const r = await ctx.run(api.libraryRetry(d.id)); if (r) setV(r) }}>{t('Summarize again')}</button></>}</p>
                )}
                <NoteField d={d} save={(note) => edit(d, { note })} />
              </div>
            </li>
          ))}
          {uploading > 0 && <li className="lib-doc reading"><div className="lib-main"><p className="lib-sum t3"><span className="busy-road" aria-hidden="true" />{t('Uploading…')}</p></div></li>}
        </ul>
      )}

      {!inSetup && ready.length > 0 && (
        <>
          <div className="lib-act">
            <div>
              <h3 className="lib-act-h">{t('A practice test from your documents')}</h3>
              <p className="t3">{picked.length ? t('{n} chosen. An exam paper among them sets the style of the questions.', { n: picked.length })
                : t('Tick the documents to ask about. An exam paper among them sets the style of the questions.')}</p>
            </div>
            <Select size="sm" value={count} label={t('Number of questions')} onChange={setCount}
              options={[5, 8, 10, 15].map((n) => ({ value: n, label: t('{n} questions', { n }) }))} />
            <button className="btn primary" disabled={!picked.length || !!busy} aria-busy={busy === 'test' || undefined} onClick={makeTest}>{t('Make the test')}</button>
          </div>
          <Review review={v.review} busy={busy === 'review'} run={review} stale={!!v.review && ready.some((d) => !v.review!.docs.includes(d.id))} />
        </>
      )}

      <TextDialog open={pasting} onClose={() => setPasting(false)}
        save={async (name, body) => { const r = await ctx.run(api.libraryText(name, body, guess(name))); if (r) { setV(r); setPasting(false) } }} />
      <Dialog open={!!viewing} onClose={() => setViewing(null)} title={viewing?.name ?? ''} wide>
        <pre className="prj-text">{viewing?.text}</pre>
      </Dialog>
    </div>
  )
}

/** The user's one-line note on a document ("the 2024 final", "my notes from week 3"); saved when it loses focus. */
function NoteField({ d, save }: { d: LibDoc; save: (note: string) => void }) {
  const [v, setV] = useState(d.note)
  useEffect(() => setV(d.note), [d.note])
  return (
    <input className="lib-note" value={v} maxLength={300} placeholder={t('A note for the coach (optional): which course, which year…')}
      aria-label={t('Note on {name}', { name: d.name })} onChange={(e) => setV(e.target.value)}
      onBlur={() => { if (v.trim() !== d.note) save(v.trim()) }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
  )
}

function Review({ review, busy, run, stale }: { review: GapReview | null; busy: boolean; run: () => void; stale: boolean }) {
  return (
    <section className="lib-review">
      <div className="lib-act">
        <div>
          <h3 className="lib-act-h">{t('What your material shows, and what is missing')}</h3>
          <p className="t3">{review ? (stale ? t('Documents were added since this review.') : t('Reviewed {d}.', { d: review.at.slice(0, 10) }))
            : t('The model reads your CV, evidence and notes against your goal and lists the gaps, most important first. One request, only when you ask.')}</p>
        </div>
        <button className="btn" disabled={busy} aria-busy={busy || undefined} onClick={run}><Sparkles size={15} strokeWidth={1.6} /><span>{review ? t('Review again') : t('Review my material')}</span></button>
      </div>
      {review && (
        <div className="lib-rv">
          <p>{review.summary}</p>
          {review.gaps.length > 0 && <>
            <h4>{t('Gaps')}</h4>
            <ol className="lib-gaps">
              {review.gaps.map((g, i) => (
                <li key={i}><b>{g.gap}</b> <span className="t3">· {g.from}</span><p>{g.why}</p><p className="lib-next">→ {g.next_step}</p></li>
              ))}
            </ol>
          </>}
          {review.strengths.length > 0 && <>
            <h4>{t('What you can already show')}</h4>
            <ul>{review.strengths.map((s, i) => <li key={i}>{s.point} <span className="t3">· {s.from}</span></li>)}</ul>
          </>}
          {review.missing_material && <p className="t3">{review.missing_material}</p>}
        </div>
      )}
    </section>
  )
}
