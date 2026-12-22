import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { CalcTool } from './Calc'
import { Ban, Check, ChevronLeft, ChevronRight, ClipboardCheck, ClipboardList, Eye, EyeOff, Flag, RefreshCw, Send, Timer, Trash2, X } from 'lucide-react'
import { api, fmtDate, fmtDur, fmtMin, weekday, type QTrace, type Test, type TestRow } from './api'
import { trackTone } from './tone'
import type { Ctx } from './App'
import { Empty } from './ui'
import { busyProps, useBusy, useQuestionFocus } from './interact'
import { highlightCode } from './codefmt'
import { MathText, TexBlock } from './mathtex'
import { TikzPicture } from './figure'
import { GenLog } from './genlog'
import { bumpXp } from './prefs'
import { AskTool, Scratch, ScratchIcon, ScoreRing, SheetFrame, SheetTool } from './Sheet'
import { t as tr, type Key } from './i18n'

const KIND: Record<string, Key> = { eod: 'End-of-day test', c_quiz: 'C quiz', unit_quiz: 'Unit check', practice: 'Practice test' }
const kindName = (k: string) => (KIND[k] ? tr(KIND[k]) : k)
const STATUS: Record<string, Key> = { generating: 'preparing', ready: 'ready', in_progress: 'in progress', failed: 'error' }

type Row = TestRow
const pct = (r: Row) => (r.status === 'submitted' && !r.cancelled && r.max ? r.score! / r.max : null)
const avgOf = (rs: Row[]) => { const v = rs.map(pct).filter((x): x is number => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null }
/** a topic's name as shown: the end-of-day test's in the interface language */
const topicName = (t: { key: string; label: string }) => (t.key === 'eod' ? tr('End-of-day test') : t.label)
const pctText = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`)
type Mode = 'day' | 'topic'
const MODE_KEY = 'ctu.testsBy'

/** Tests, grouped by the day they were for or by what they were about; each can be hidden from the list or deleted. */
export function TestsList({ ctx, version }: { ctx: Ctx; version: number }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  useEffect(() => { api.tests().then(setRows).catch(() => setRows([])) }, [version])
  const [mode, setModeRaw] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) === 'topic' ? 'topic' : 'day'))
  const setMode = (m: Mode) => { setModeRaw(m); try { localStorage.setItem(MODE_KEY, m) } catch { /* private mode */ } }
  const [showHidden, setShowHidden] = useState(false)
  const order = ctx.meta?.plan?.tracks
  const del = async (r: Row) => {
    const ok = await ctx.confirm({
      title: tr('Delete test #{id}?', { id: r.id }),
      body: tr('Its questions, answers and score go, with the sticking points its wrong answers made; it leaves Progress and XP too. This can\'t be undone.'),
      action: tr('Delete'), danger: true,
    })
    if (!ok) return
    if (await ctx.run(api.deleteTest(r.id))) setRows((rs) => (rs ?? []).filter((x) => x.id !== r.id))
  }
  const hide = async (r: Row) => {
    if (!(await ctx.run(api.hideTest(r.id, !r.hidden)))) return
    setRows((rs) => (rs ?? []).map((x) => (x.id === r.id ? { ...x, hidden: !r.hidden } : x)))
    ctx.notify(r.hidden ? tr('Test #{id} is back in the list', { id: r.id }) : tr('Test #{id} hidden. “Show hidden” brings it back', { id: r.id }))
  }
  if (!rows) return <div className="page" />
  const nHidden = rows.filter((r) => r.hidden).length
  const shown = rows.filter((r) => showHidden || !r.hidden)
  const head = (
    <section className="card pc ts-top">
      <div className="ts-top-r">
        <div className="ts-top-l">
          <h1>{tr('Tests')}</h1>
          <p className="meta">{tr("End-of-day tests and closed-book quizzes. Wrong answers become sticking points and go into the next day's plan")}</p>
        </div>
        {rows.length > 0 && (
          <div className="ts-ctl">
            <div className="ts-seg" role="group" aria-label={tr('Group tests')}>
              <button type="button" aria-pressed={mode === 'day'} onClick={() => setMode('day')}>{tr('By day')}</button>
              <button type="button" aria-pressed={mode === 'topic'} onClick={() => setMode('topic')}>{tr('By topic')}</button>
            </div>
            {nHidden > 0 && (
              <button type="button" className={'btn ts-hid' + (showHidden ? ' on' : '')} aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>
                {showHidden ? <Check size={15} strokeWidth={2} /> : <Eye size={15} strokeWidth={1.6} />}
                <span>{tr('Show hidden ({n})', { n: nHidden })}</span>
              </button>
            )}
          </div>
        )}
      </div>
      {rows.length > 0 && <Summary rows={rows} order={order} />}
    </section>
  )
  if (!rows.length) {
    return (
      <div className="page wide ts">
        {head}
        <Empty icon={<ClipboardList size={20} strokeWidth={1.6} />} title={tr('No tests yet')}
          action={<button className="btn sm" onClick={() => ctx.go({ kind: 'day', date: ctx.todayDate })}>{tr('Open today')}<ChevronRight size={14} strokeWidth={1.6} /></button>}>
          {tr("The end-of-day test is prepared from the test task at the end of the day")}
        </Empty>
      </div>
    )
  }
  // groups: a day (newest first), or a topic (the one tested last first); a test with nothing to go on is "No topic"
  const groups = new Map<string, { key: string; label: string; tone: string | null; rows: Row[] }>()
  for (const r of shown) {
    const k = mode === 'day' ? r.date : r.topic?.key ?? '-'
    if (!groups.has(k)) {
      groups.set(k, mode === 'day'
        ? { key: k, label: `${weekday(r.date)}, ${fmtDate(r.date)}${r.date.slice(0, 4) !== (ctx.todayDate || r.date).slice(0, 4) ? ` ${r.date.slice(0, 4)}` : ''}`, tone: null, rows: [] }
        : { key: k, label: r.topic ? topicName(r.topic) : tr('No topic'), tone: r.topic ? trackTone(r.topic.key, order) : null, rows: [] })
    }
    groups.get(k)!.rows.push(r)
  }
  const list = [...groups.values()].sort((a, b) => (mode === 'day' ? b.key.localeCompare(a.key) : b.rows[0].id - a.rows[0].id))
  return (
    <div className="page wide ts">
      {head}
      {!shown.length && (
        <div className="card pc ts-allhid">
          <p className="pc-empty">{tr('Every test is hidden.')}</p>
          <button type="button" className="btn" onClick={() => setShowHidden(true)}><Eye size={15} strokeWidth={1.6} /><span>{tr('Show hidden ({n})', { n: nHidden })}</span></button>
        </div>
      )}
      {list.map((g) => {
        const done = g.rows.filter((r) => r.status === 'submitted').length
        const avg = avgOf(g.rows)
        return (
          <section key={g.key} className="card pc ts-group" aria-label={g.label}>
            <header className="pc-h">
              <h2>{g.tone && <i className="tone-dot" style={{ '--tone': g.tone } as CSSProperties} />}{g.label}</h2>
              <span className="meta">
                {tr(g.rows.length === 1 ? '1 test' : '{n} tests', { n: g.rows.length })}
                {done < g.rows.length && ` · ${tr('{n} handed in', { n: done })}`}
                {avg != null && ` · ${tr('average {p}', { p: pctText(avg) })}`}
              </span>
            </header>
            <ul className="ts-rows">
              {g.rows.map((r) => <TestRowLi key={r.id} r={r} mode={mode} ctx={ctx} order={order} onHide={() => hide(r)} onDelete={() => del(r)} />)}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

/** Average score, how many were handed in, and the topic scoring lowest: over every test, hidden ones too. */
function Summary({ rows, order }: { rows: Row[]; order?: string[] }) {
  const graded = rows.filter((r) => pct(r) != null)
  const avg = avgOf(rows)
  const taken = rows.filter((r) => r.status === 'submitted').length
  const topics = new Map<string, { label: string; rows: Row[] }>()
  for (const r of graded) if (r.topic) { const t = topics.get(r.topic.key) ?? { label: topicName(r.topic), rows: [] }; t.rows.push(r); topics.set(r.topic.key, t) }
  const weakest = [...topics.entries()].map(([k, t]) => ({ k, label: t.label, n: t.rows.length, avg: avgOf(t.rows)! }))
    .sort((a, b) => a.avg - b.avg || b.n - a.n)[0]
  return (
    <div className="ts-sum">
      <div className="ts-tile">
        <span className="ts-tl">{tr('Average score')}</span>
        <b>{pctText(avg)}</b>
        <span className="ts-tn">{graded.length ? tr(graded.length === 1 ? 'over 1 graded test' : 'over {n} graded tests', { n: graded.length }) : tr('no graded tests yet')}</span>
      </div>
      <div className="ts-tile">
        <span className="ts-tl">{tr('Handed in')}</span>
        <b>{taken}<small> / {rows.length}</small></b>
        <span className="ts-tn">{taken < rows.length ? tr('{n} not handed in', { n: rows.length - taken }) : tr('all of them')}</span>
      </div>
      <div className="ts-tile">
        <span className="ts-tl">{tr('Weakest topic')}</span>
        {weakest ? <>
          <b className="ts-weak"><i className="tone-dot" style={{ '--tone': trackTone(weakest.k, order) } as CSSProperties} /><span>{weakest.label}</span></b>
          <span className="ts-tn">{tr('average {p} over {n}', { p: pctText(weakest.avg), n: weakest.n })}</span>
        </> : <>
          <b>—</b>
          <span className="ts-tn">{tr('no graded test with a topic yet')}</span>
        </>}
      </div>
    </div>
  )
}

function TestRowLi({ r, mode, ctx, order, onHide, onDelete }: {
  r: Row; mode: Mode; ctx: Ctx; order?: string[]; onHide: () => void; onDelete: () => void
}) {
  const p = pct(r)
  const status = r.status === 'submitted' ? (r.cancelled ? tr('cancelled') : '') : r.status === 'ready' && r.used_sec ? tr('paused') : STATUS[r.status] ? tr(STATUS[r.status]) : r.status
  const title = r.title || kindName(r.kind)
  const topic = mode === 'day' && r.topic && r.topic.key !== 'eod' && topicName(r.topic) !== title ? topicName(r.topic) : null
  const sub = [kindName(r.kind) !== title ? kindName(r.kind) : null, topic, mode === 'topic' ? fmtDate(r.date) : null, `#${r.id}`].filter(Boolean).join(' · ')
  const writing = r.status === 'generating'
  return (
    <li className={'ts-row' + (r.hidden ? ' is-hidden' : '')}>
      <button type="button" className="ts-open" onClick={() => ctx.go({ kind: 'test', id: r.id })}>
        {mode === 'day' && <i className="tone-dot" style={{ '--tone': r.topic ? trackTone(r.topic.key, order) : 'var(--t3)' } as CSSProperties} />}
        <span className="ts-tx">
          <span className="ts-t">{title}</span>
          <span className="ts-s">{sub}{r.hidden && <span className="chip-s past">{tr('hidden')}</span>}</span>
        </span>
        <span className="ts-score">
          {p != null ? <>
            <span className="ts-bar" aria-hidden><i style={{ width: `${Math.max(2, p * 100)}%` }} className={p < 0.5 ? 'low' : p < 0.8 ? 'mid' : 'hi'} /></span>
            <span className="ts-v">{r.score}/{r.max}{status && <small> · {status}</small>}</span>
          </> : <span className="ts-st">{status || '—'}</span>}
        </span>
      </button>
      <button type="button" className="icon-btn ts-act" onClick={onHide} aria-label={r.hidden ? tr('Show test #{id} in the list', { id: r.id }) : tr('Hide test #{id}', { id: r.id })}
        title={r.hidden ? tr('Show in the list') : tr('Hide from the list (its score stays)')}>
        {r.hidden ? <Eye size={17} strokeWidth={1.6} /> : <EyeOff size={17} strokeWidth={1.6} />}
      </button>
      <button type="button" className="icon-btn ts-act danger" onClick={onDelete} disabled={writing}
        aria-label={tr('Delete test #{id}', { id: r.id })} title={writing ? tr('It is being written; it can be deleted once it is ready') : tr('Delete test')}>
        <Trash2 size={17} strokeWidth={1.6} />
      </button>
    </li>
  )
}

/** Right answers and questions per topic, the weakest first. */
const byTopic = (qs: { id: string; topic: string }[], results: Record<string, { correct: boolean; void?: boolean }>) => {
  const m = new Map<string, [number, number]>()
  for (const q of qs) { if (results[q.id]?.void) continue; const [ok, all] = m.get(q.topic) ?? [0, 0]; m.set(q.topic, [ok + (results[q.id]?.correct ? 1 : 0), all + 1]) }
  return [...m].map(([k, [ok, all]]) => [k, ok, all] as const).sort((a, b) => a[1] / a[2] - b[1] / b[2])
}

/** How each question goes while the test runs: seconds on it (only while the tab is in view), visits, and answers
    changed. It goes to the server with the answers, so the coach can see where time went and what was second-guessed. */
function useTrace(t: Test | null, cur: number, all: boolean, ans: Record<string, string>) {
  const trace = useRef<QTrace>({})
  const seeded = useRef(false)
  // a resumed test carries on from what the server kept
  useEffect(() => { if (t && !seeded.current) { trace.current = { ...(t.trace ?? {}), ...trace.current }; seeded.current = true } }, [t])
  const ansRef = useRef(ans)
  useEffect(() => { ansRef.current = ans }, [ans])
  const running = t?.status === 'in_progress' && !all
  const qid = running && t ? t.questions[Math.min(cur, t.questions.length - 1)]?.id : undefined
  const mcq = running && t ? t.questions.find((q) => q.id === qid)?.type === 'mcq' : false
  useEffect(() => {
    if (!qid) return
    const at = () => (trace.current[qid] ??= { sec: 0, visits: 0, changes: 0 })
    at().visits += 1
    const before = ansRef.current[qid] ?? ''
    const tick = setInterval(() => { if (document.visibilityState === 'visible') at().sec += 1 }, 1000)
    return () => {
      clearInterval(tick)
      const after = ansRef.current[qid] ?? ''
      if (!mcq && before.trim() && after.trim() !== before.trim()) at().changes += 1
    }
  }, [qid, mcq])
  return trace
}

export default function TestPage({ id, ctx, version }: { id: number; ctx: Ctx; version: number }) {
  const [t, setT] = useState<Test | null>(null)
  const [ans, setAns] = useState<Record<string, string>>({})
  const [left, setLeft] = useState<number | null>(null)
  const [cur, setCur] = useState(0)
  const [all, setAll] = useState(false)
  const [scratch, setScratch] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [voiding, setVoiding] = useState<string | null>(null) // the question being marked broken
  const [why, setWhy] = useState('')
  const loaded = useRef(false)
  const [busy, run] = useBusy()
  const [graded, setGraded] = useState(false) // true for a moment after submitting: wrong verdicts shake once

  useEffect(() => {
    api.test(id).then((x) => {
      setT(x)
      if (!loaded.current && x.answers) { setAns(x.answers); loaded.current = true }
      if (x.remaining_sec != null) setLeft(x.remaining_sec)
    }).catch(() => {})
  }, [id, version])

  const exam = t?.status === 'in_progress'
  const trace = useTrace(t, cur, all, ans)
  useEffect(() => { ctx.setExam(exam); return () => ctx.setExam(false) }, [exam]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (t?.status !== 'in_progress') return
    const i = setInterval(() => setLeft((l) => (l == null ? l : Math.max(0, l - 1))), 1000)
    return () => clearInterval(i)
  }, [t?.status])

  useEffect(() => {
    if (t?.status !== 'in_progress') return
    const h = setTimeout(() => api.saveAnswers(id, ans, trace.current).catch(() => {}), 600)
    return () => clearTimeout(h)
  }, [ans, id, t?.status, trace])

  // time's up: hand in what is there (the server does the same if the tab is closed)
  const autoSent = useRef(false)
  useEffect(() => {
    if (t?.status !== 'in_progress' || left !== 0 || autoSent.current) return
    autoSent.current = true
    api.submit(id, ans, trace.current).then((x) => { setT(x); ctx.notify(tr("Time's up: the test was submitted with your answers"), 'warn'); ctx.refresh() })
      .catch((e) => ctx.notify(e instanceof Error ? e.message : String(e), 'err'))
  }, [left, t?.status, id]) // eslint-disable-line react-hooks/exhaustive-deps

  const n = t?.questions.length ?? 0
  const live = t?.status === 'in_progress' || t?.status === 'submitted'
  useEffect(() => {
    if (!live || all) return
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.scratch-sheet')) return
      if (e.key === 'ArrowRight') { e.preventDefault(); setCur((c) => Math.min(n - 1, c + 1)) }
      if (e.key === 'ArrowLeft') { e.preventDefault(); setCur((c) => Math.max(0, c - 1)) }
      if (e.key.toLowerCase() === 'd' && t?.status === 'in_progress' && !document.querySelector('.scratch-sheet')) { e.preventDefault(); setScratch(true) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [live, all, n])
  const root = useRef<HTMLDivElement>(null)
  useQuestionFocus(root, Math.min(cur, Math.max(n - 1, 0)), t?.status === 'in_progress' && !all)

  if (!t) return <div className="page" />
  const set = (q: string, v: string) => setAns((a) => {
    // a choice switched to another counts as a changed answer (typed answers count when you come back and change them)
    const mcq = t.questions.find((x) => x.id === q)?.type === 'mcq'
    if (mcq && a[q] && a[q] !== v) (trace.current[q] ??= { sec: 0, visits: 1, changes: 0 }).changes += 1
    return { ...a, [q]: v }
  })
  const results = Object.fromEntries((t.results ?? []).map((r) => [r.id, r]))
  const submitted = t.status === 'submitted'
  const markBroken = (qid: string) => run(async () => {
    const x = await ctx.run(api.voidQuestion(t.id, qid, why))
    if (x) { setT(x); setVoiding(null); ctx.notify(tr('Taken out of the score')); ctx.refresh() }
  })
  // leaving pauses the test: answers and the time used stay, nothing is graded
  const exitTest = () => run(async () => {
    const x = await ctx.run(api.exitTest(t.id, ans, trace.current))
    if (x) { setT(x); setConfirm(false); setLeft(x.remaining_sec ?? null); ctx.notify(tr('Test paused. Your answers and the time left are kept')); ctx.refresh() }
  })
  const paused = t.status === 'ready' && (t.used_sec ?? 0) > 0
  const answeredN = Object.values(ans).filter((v) => v.trim()).length
  const startTest = () => run(async () => { const x = await ctx.run(api.startTest(t.id)); if (x) { setT(x); setLeft(x.remaining_sec ?? null) } })
  // new questions for a test not yet submitted: the old ones, the answers and the time used are thrown away
  const rewrite = async () => {
    const ok = await ctx.confirm({
      title: tr('Write new questions?'),
      body: answeredN
        ? tr('These {n} questions and your {a} answers are thrown away, and the clock starts over. The new version avoids the old questions.', { n: t.questions.length, a: answeredN })
        : tr('These {n} questions are thrown away and the coach writes new ones, avoiding the old questions.', { n: t.questions.length }),
      action: tr('Write new questions'), danger: answeredN > 0,
    })
    if (!ok) return
    await run(async () => {
      if (!(await ctx.run(api.rewriteTest(t.id)))) return
      setAns({}); loaded.current = false; setCur(0); setLeft(null)
      const x = await api.test(t.id).catch(() => null)
      if (x) setT(x)
      ctx.refresh()
    })
  }

  const close = () => ctx.go({ kind: 'day', date: t.date })
  const title = `${kindName(t.kind)} · ${fmtDate(t.date)}`

  if (t.status === 'in_progress' || submitted) {
    const answered = (q: { id: string }) => !!(ans[q.id] ?? '').trim()
    const done = t.questions.filter(answered).length
    const ci = Math.min(cur, n - 1)
    const submit = async () => {
      if (done < n && !confirm) { setConfirm(true); return }
      setConfirm(false)
      await run(async () => {
        const x = await ctx.run(api.submit(t.id, ans, trace.current))
        if (x) { setT(x); setAll(false); setGraded(true); window.setTimeout(() => setGraded(false), 600); ctx.refresh(); bumpXp() }
      })
    }
    const question = (q: Test['questions'][number], i: number) => {
      const r = results[q.id]
      const last = i === n - 1
      return (
        <div key={q.id} className={'q sheet-qa' + (all ? '' : ' solo')}>
          {all && <div className="qa-n">{tr('Question {n}', { n: i + 1 })}<span className="t3"> · {q.topic}</span></div>}
          <div className="sheet-q">
            <div className="perseus"><MathText text={q.prompt} /></div>
            {q.figure && <div className="q-fig"><TikzPicture src={q.figure} /></div>}
            {q.math && <TexBlock src={q.math} className="q-math" />}
            {q.code && <pre className="code"><code>{highlightCode(q.code, q.lang ?? '')}</code></pre>}
            {q.type === 'mcq' ? (
              <div className="pw-radio">
                {q.choices?.map((c) => (
                  <button key={c} disabled={submitted} className={'choice' + (ans[q.id] === c ? ' on' : '') + (r && ans[q.id] === c ? (r.correct ? ' right' : ' wrong') : '')}
                    onClick={() => { set(q.id, c); setConfirm(false) }}>
                    <span className="o" /><span className="pw-choice-t"><MathText text={c} big /></span>
                  </button>
                ))}
              </div>
            ) : (
              <div className={'pw-field pw-expr' + (r ? (r.correct ? ' ok' : ' bad') : '')}>
                <input className="input mono" disabled={submitted} value={ans[q.id] ?? ''} autoComplete="off" spellCheck={false}
                  onChange={(e) => { set(q.id, e.target.value); setConfirm(false) }}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!last) setCur(i + 1); else submit() } }}
                  placeholder={q.answer_format || (q.type === 'output' ? tr('The exact output') : tr('Your answer'))} />
              </div>
            )}
          </div>
          {r && (r.void ? (
            <div className="verdict void">
              <Ban size={14} strokeWidth={2} />
              <span>{tr('Marked broken: not counted in the score')}{r.void_why && <span className="t2"> · {r.void_why}</span>}
                <span className="t2"> · {tr('Correct answer:')} <MathText text={r.answer} /></span>{r.explanation && <span className="t2"> · <MathText text={r.explanation} /></span>}</span>
            </div>
          ) : (
            <div className={'verdict ' + (r.correct ? 'ok' : 'no') + (graded && !r.correct ? ' shake' : '')}>
              {r.correct ? <Check size={14} strokeWidth={2} /> : <X size={14} strokeWidth={2} />}
              <span>{r.correct ? tr('Correct') : <>{tr('Correct answer:')} <MathText text={r.answer} /></>}{r.explanation && <span className="t2"> · <MathText text={r.explanation} /></span>}</span>
            </div>
          ))}
          {r && !r.void && !r.correct && submitted && !t.cancelled && (voiding === q.id ? (
            <form className="void-form" onSubmit={(e) => { e.preventDefault(); markBroken(q.id) }}>
              <span className="t2 small">{tr("Couldn't be answered from what was shown (information missing, wrong answer key)? It leaves the score and its sticking point is closed.")}</span>
              <input className="input" autoFocus value={why} maxLength={300} placeholder={tr('What was wrong? (optional)')} onChange={(e) => setWhy(e.target.value)} />
              <div className="row">
                <button className="btn sm" type="submit" disabled={busy}>{tr('Not counted')}</button>
                <button className="btn sm ghost" type="button" onClick={() => setVoiding(null)}>{tr('Cancel')}</button>
              </div>
            </form>
          ) : (
            <button className="btn ghost sm void-btn" onClick={() => { setVoiding(q.id); setWhy('') }}><Flag size={13} strokeWidth={1.8} />{tr('This question is broken')}</button>
          ))}
        </div>
      )
    }

    if (submitted && !all) {
      const max = t.max ?? n, sc = t.score ?? 0
      const pct = max ? (sc / max) * 100 : 0
      const thr = t.kind === 'c_quiz' || t.kind === 'unit_quiz' ? 80 : undefined
      const wrong = t.questions.filter((q) => results[q.id] && !results[q.id].correct && !results[q.id].void)
      const head = tr(t.cancelled ? 'Cancelled' : thr != null ? (pct >= thr ? 'Quiz passed' : 'Not yet') : pct >= 80 ? 'Strong day' : pct >= 50 ? 'Day closed' : 'A hard one')
      return (
        <SheetFrame title={title} step={tr('Result')} progress={1} onClose={close} closeLabel={tr('Back to the day')}>
          <div className="sheet-col result">
            <ScoreRing value={pct} threshold={thr} label={`${sc} / ${max}`} />
            <h1 className="sheet-h big">{head}</h1>
            <p className="result-n">
              {t.cancelled ? (t.kind === 'practice' ? tr('Every question counts as unanswered.') : tr('Every question counts as unanswered and went into sticking points.'))
                : wrong.length ? (t.kind === 'practice'
                  ? (t.practice?.from_task
                    ? tr(wrong.length === 1 ? '1 wrong answer becomes a sticking point.' : '{n} wrong answers become sticking points.', { n: wrong.length })
                    : tr('Practice only: wrong answers here are not saved as sticking points.'))
                  : tr(wrong.length === 1 ? "1 wrong answer becomes a sticking point for tomorrow's plan." : "{n} wrong answers become sticking points for tomorrow's plan.", { n: wrong.length }))
                : tr('Every answer right. Nothing carries over to tomorrow.')}
            </p>
            {wrong.length > 0 && (
              <div className="result-miss">
                <span className="t3 small">{tr('By topic')}</span>
                <div className="result-chips">{byTopic(t.questions, results).map(([topic, ok, all]) => (
                  <span key={topic} className={'chip' + (ok < all ? ' miss' : '')}>{topic} <b className="mono">{ok}/{all}</b></span>
                ))}</div>
                {!t.cancelled && <span className="t3 small">{tr('A sticking point stays open until you mark it understood on the day page or work it through with the coach; open ones come back in the next end-of-day tests.')}</span>}
              </div>
            )}
            <div className="sheet-acts mid">
              <button className="btn lg" onClick={() => setAll(true)}>{tr('Review answers')}</button>
              <button className="btn primary lg" autoFocus onClick={close}>{tr('Back to the day')}<kbd>↵</kbd></button>
            </div>
          </div>
        </SheetFrame>
      )
    }
    if (submitted) {
      return (
        <SheetFrame title={title} step={`${t.score}/${t.max} · ${tr('review')}`} progress={1} onClose={() => setAll(false)} closeLabel={tr('Back to the result')} right={<AskTool ctx={ctx} />}>
          <div className="sheet-col review" ref={root}>{t.questions.map(question)}</div>
        </SheetFrame>
      )
    }
    const q = t.questions[ci]
    const last = ci === n - 1
    return (
      <SheetFrame title={title} step={tr('Question {a} of {b}', { a: ci + 1, b: n })} progress={done / n} onClose={exitTest} closeLabel={tr('Pause and leave (answers and time are kept)')}
        right={<>
          <SheetTool onClick={() => setScratch(true)} label={tr('Scratch paper')} kbd="D"><ScratchIcon /></SheetTool>
          <CalcTool as={(p) => <SheetTool {...p} />} />
          <AskTool ctx={ctx} />
          {left != null && <span className={'sheet-timer mono' + (left < 300 ? ' urgent' : '')} role="timer"><Timer size={14} strokeWidth={1.8} />{fmtDur(left)}</span>}
        </>}>
        <div className="sheet-col" ref={root}>
          <div className="q-chips mid" role="tablist" aria-label={tr('Questions')}>
            {t.questions.map((x, i) => (
              <button key={x.id} role="tab" aria-selected={i === ci} className={'q-chip' + (i === ci ? ' cur' : '') + (answered(x) ? ' done' : '')}
                title={answered(x) ? tr('Answered') : tr('Not answered')} onClick={() => setCur(i)}>{i + 1}</button>
            ))}
          </div>
          <div className="statline"><span>{q.topic}</span><span>{tr('Closed book')}</span><span>{tr('Saved as you go')}</span></div>
          {question(q, ci)}
          <div className="sheet-acts">
            <button className="btn ghost" disabled={ci === 0} onClick={() => setCur(ci - 1)}><ChevronLeft size={15} strokeWidth={1.6} />{tr('Previous')}</button>
            {confirm
              ? <><span className="q-count warn" role="status">{tr('{n} unanswered: they count as wrong.', { n: n - done })}</span>
                  <button className="btn ghost" onClick={() => setConfirm(false)}>{tr('Keep going')}</button>
                  <button className="btn primary lg" {...busyProps(busy)} onClick={submit}>{tr('Submit anyway')}</button></>
              : last
                ? <button className="btn primary lg" {...busyProps(busy)} onClick={submit}><Send size={15} strokeWidth={1.6} />{tr('Submit test')}</button>
                : <button className="btn primary lg" onClick={() => setCur(ci + 1)}>{answered(q) ? tr('Next') : tr('Skip')}<kbd>↵</kbd></button>}
          </div>
          {!last && !confirm && <button className="link sheet-submit-early" onClick={submit}>{tr('Submit now ({a}/{b} answered)', { a: done, b: n })}</button>}
        </div>
        {scratch && <Scratch id={`eod-${t.id}-${q.id}`} onClose={() => setScratch(false)} question={<>
          {/* everything the question shows: its formula, code and choices too, not only the sentence */}
          <div className="perseus"><MathText text={q.prompt} /></div>
          {q.figure && <div className="q-fig"><TikzPicture src={q.figure} /></div>}
          {q.math && <TexBlock src={q.math} className="q-math" />}
          {q.code && <pre className="code"><code>{highlightCode(q.code, q.lang ?? '')}</code></pre>}
          {q.type === 'mcq' && !!q.choices?.length && <ol className="scratch-q-choices">{q.choices.map((c) => <li key={c}><MathText text={c} /></li>)}</ol>}
        </>} />}
      </SheetFrame>
    )
  }

  return (
    <div className="page narrow" ref={root}>
      <div className="head">
        <div>
          <h1 className="title">{title}</h1>
          <div className="sub">{tr('{n} questions', { n: t.questions.length })} · {fmtMin(t.time_limit_min)}{t.practice?.level ? ` · ${tr('{l} level', { l: t.practice.level })}` : ''} · {tr('closed book')}{t.source === 'fallback' ? ` · ${tr('stock question set (agent off)')}` : ''}</div>
          <div className="note">{t.threshold}</div>
        </div>
      </div>

      {t.status === 'generating' && (t.live
        ? <GenLog key={t.status} id={t.id} init={t.live} />
        : <div className="card banner"><span className="busy-road" aria-hidden />{tr('The coach is writing the questions. This can take 30–60 seconds')}</div>)}
      {t.status === 'failed' && (
        <div className="card banner split" role="alert">
          <span>{tr("Couldn't prepare the test: {e}", { e: t.error ?? '' })}</span>
          <button className="btn" {...busyProps(busy)} onClick={() => run(() => ctx.run(api.retryTest(t.id)).then(ctx.refresh))}><RefreshCw size={14} strokeWidth={1.5} />{tr('Try again')}</button>
        </div>
      )}
      {t.status === 'failed' && t.live && <GenLog key={t.status} id={t.id} init={t.live} />}
      {t.status === 'ready' && (
        <div className="ready-card card">
          <div className="ready-ic"><ClipboardCheck size={26} strokeWidth={1.5} /></div>
          <div className="ready-b">
            <div className="ready-t">{paused ? tr('Paused') : tr('Ready when you are')}</div>
            <div className="ready-n">{paused
              ? tr('{t} left · {a}/{b} answered. Nothing is graded until you submit; the clock runs again when you resume.', { t: fmtDur(t.remaining_sec ?? 0), a: answeredN, b: t.questions.length })
              : tr('{n} questions, {m} minutes. The clock runs once you start. No books, notes or AI.', { n: t.questions.length, m: t.time_limit_min })}</div>
          </div>
          <div className="ready-acts">
            <button className="btn primary lg" autoFocus {...busyProps(busy)} onClick={startTest}>{paused ? tr('Resume') : tr('Start')}<kbd>↵</kbd></button>
            <button className="btn ghost sm" disabled={busy || undefined} onClick={rewrite}
              title={tr('Throw these questions away and have the coach write new ones')}><RefreshCw size={13} strokeWidth={1.5} />{tr('New questions')}</button>
          </div>
        </div>
      )}
      {t.status === 'ready' && t.live && (
        <details className="gen-how">
          <summary>{tr('How this test was made')}</summary>
          <GenLog key={t.status} id={t.id} init={t.live} />
        </details>
      )}
    </div>
  )
}
