import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ExternalLink, ImageUp, Pencil, Plus, X } from 'lucide-react'
import { addDays, api, fmtDate, fmtHours, MONTHS, weekday, weekNo, type Activity, type Goal, type Me, type Profile } from './api'
import type { Ctx } from './App'
import { ActivityFeed } from './Activity'
import { Heatmap, useFold, useLoad } from './ui'
import { phaseName, splitDur, trackTone } from './tone'
import { busyProps, useBusy } from './interact'
import { squareAvatar } from './picture'
import { t } from './i18n'

/** Profile: full-width rows, each row either cards of one shape (the stats, the goals) or a card that sizes to its
    content beside one that stretches (the roadmap beside the chart). Nothing is stretched to look equal and empty. */
export default function ProfileView({ ctx }: { ctx: Ctx }) {
  const p = useLoad(() => api.profile(), [ctx.version])
  const act = useLoad(() => api.activity(), [ctx.version])
  if (!p) return <div className="page" />
  const order = ctx.meta?.plan?.tracks
  return (
    <div className="page wide pf">
      <Hero p={p} ctx={ctx} />
      <Stats p={p} ctx={ctx} />
      <Goals goals={p.goals} exams={p.exams} ctx={ctx} />
      <div className="pf-pair">
        <Roadmap p={p} ctx={ctx} order={order} />
        <RecentDays p={p} ctx={ctx} />
      </div>
      <YearCard act={act} ctx={ctx} />
      <RecentActivity ctx={ctx} />
    </div>
  )
}

/** A card's header that can hide the card's body: the title and the chevron both toggle it, remembered per card. */
function FoldHead({ id, title, open, toggle, meta, actions }: {
  id: string; title: string; open: boolean; toggle: () => void; meta?: ReactNode; actions?: ReactNode
}) {
  return (
    <header className="pf-h">
      <h2 id={id}><button type="button" className="pf-fold-t" onClick={toggle} aria-expanded={open}>{title}</button></h2>
      {open && meta}
      <span className="pf-h-r">
        {open && actions}
        <button type="button" className={'icon-btn sm pf-fold' + (open ? '' : ' shut')} onClick={toggle} aria-expanded={open}
          aria-label={open ? t('Hide') : t('Show')} title={open ? t('Hide') : t('Show')}>
          <ChevronDown size={16} strokeWidth={1.6} />
        </button>
      </span>
    </header>
  )
}

/** The feed, kept short: a few events (not days: one day can hold dozens of commits), and the card can be hidden. */
function RecentActivity({ ctx }: { ctx: Ctx }) {
  const [open, toggle] = useFold('pf-activity')
  return (
    <section className={'card pf-card pf-act' + (open ? '' : ' shut')} aria-labelledby="pf-act-h">
      <FoldHead id="pf-act-h" title={t('Recent activity')} open={open} toggle={() => toggle()} />
      {open && <ActivityFeed ctx={ctx} initial={6} step={10} perItem />}
    </section>
  )
}

const daysLeft = (n: number) => (n === 0 ? t('today') : n === 1 ? t('tomorrow') : t('{n} days', { n }))

/** Who you are, where the plan is, and the next date work is due by. */
function Hero({ p, ctx }: { p: Profile; ctx: Ctx }) {
  const g = p.me.github === 'on' ? p.github : null
  const phase = p.roadmap.find((r) => r.current)
  const nextPhase = !phase ? p.roadmap.find((r) => r.start > p.today) : undefined
  const since = g ? `${MONTHS[Number(g.created_at.slice(5, 7)) - 1]} ${g.created_at.slice(0, 4)}` : ''
  const dl = p.deadline
  return (
    <section className="card pf-hero">
      <div className="pf-hero-l">
        {g ? <img className="pf-av" src={g.avatar_url} alt="" width={84} height={84} /> : <LocalPicture me={p.me} ctx={ctx} />}
        <div className="pf-who">
          {g ? <>
            <h1 className="pf-name">{g.name ?? g.login}</h1>
            <div className="pf-sub"><span className="mono">{g.login}</span> · {t('On GitHub since {date}', { date: since })} · {t('{n} public repos', { n: g.public_repos })}</div>
          </> : <LocalName me={p.me} ctx={ctx} />}
          <div className="pf-chips">
            <span className="chip-s acc">{t('Week {n}', { n: weekNo(p.week) })} · {t('started {date}', { date: fmtDate(p.start) })}</span>
            {phase && <span className="chip-s">{t('Phase {name}', { name: phaseName(phase) })}</span>}
            {nextPhase && <span className="chip-s">{t('Next phase {date}', { date: fmtDate(nextPhase.start) })}</span>}
          </div>
          {p.me.github === 'on' && !p.github && <p className="pf-note">{t('Your GitHub profile couldn\'t be loaded. The gh command needs to be logged in on this computer:')} <span className="mono">gh auth status</span></p>}
          {p.github_offer && p.me.github === null && <GithubOffer login={p.github_offer.login} ctx={ctx} />}
        </div>
        <div className="pf-acts">
          {g && <a className="btn" href={g.html_url} target="_blank" rel="noreferrer">GitHub<ExternalLink size={14} strokeWidth={1.6} /></a>}
          {g && <button type="button" className="btn ghost" onClick={async () => { if (await ctx.run(api.meGithub('off'))) ctx.refresh() }}>{t('Local profile')}</button>}
          {!g && p.github_offer && p.me.github === 'off' && (
            <button type="button" className="btn ghost" onClick={async () => { if (await ctx.run(api.meGithub('on'))) ctx.refresh() }}>{t('GitHub profile ({login})', { login: p.github_offer.login })}</button>
          )}
        </div>
      </div>
      <div className="pf-due" aria-label={t('Next deadline')}>
        <span className="pf-due-l">{t('Next deadline')}</span>
        {dl ? <>
          <span className="pf-due-v">{dl.days === 0 ? t('today') : <>{dl.days}<small>{t(dl.days === 1 ? 'day' : 'days')}</small></>}</span>
          <span className="pf-due-n">{dl.label ?? t('Plan deadline')} · {fmtDate(dl.date)}</span>
        </> : <>
          <span className="pf-due-v none">{t('No date')}</span>
          <span className="pf-due-n">{ctx.meta?.plan?.key === 'custom' ? t('Exam dates are set in Settings → Plan') : t('This plan names no exam date')}</span>
          {ctx.meta?.plan?.key === 'custom' && <button type="button" className="btn ghost sm pf-due-b" onClick={() => ctx.go({ kind: 'settings', section: 'plan' })}>{t('Set a date')}</button>}
        </>}
      </div>
    </section>
  )
}

/** A thin strip of equal pips, some on: a count at a glance. */
function Pips({ n, on, label }: { n: number; on: number; label: string }) {
  return (
    <span className="pips" role="img" aria-label={label}>
      {Array.from({ length: n }, (_, i) => <i key={i} className={i < on ? 'on' : ''} />)}
    </span>
  )
}

const studiedNote = (a: number, b: number) =>
  !b ? t('no study days yet') : b === 1 ? t(a ? 'studied on the 1 study day so far' : 'not studied on the 1 study day so far') : t('studied on {a} of the last {b} study days', { a, b })

/** Four tiles of one shape: what, how much, a strip, what the strip counts. */
function Stats({ p, ctx }: { p: Profile; ctx: Ctx }) {
  const tot = p.totals
  const last7 = p.recent_days.slice(-7)
  const studied = last7.filter((d) => d.minutes > 0).length
  const todayTasks = (ctx.today?.date === p.today ? ctx.today?.blocks ?? [] : []).flatMap((b) => b.tasks)
  const todayDone = todayTasks.filter((x) => x.status === 'done').length
  const avg = tot.test_total > 0 ? tot.test_correct / tot.test_total : null
  const [hv, hu] = splitDur(fmtHours(tot.minutes))
  const tiles = [
    { label: t('Total study'), v: hv, u: hu, pips: <Pips n={Math.max(last7.length, 1)} on={studied} label={studiedNote(studied, last7.length)} />,
      note: studiedNote(studied, last7.length) },
    { label: t('Tasks done'), v: String(tot.tasks_done), u: t(tot.tasks_done === 1 ? 'task' : 'tasks'),
      pips: <Pips n={Math.max(todayTasks.length, 1)} on={todayDone} label={t('today: {a} of {b}', { a: todayDone, b: todayTasks.length })} />,
      note: todayTasks.length ? t('today: {a} of {b}', { a: todayDone, b: todayTasks.length }) : t('nothing planned today') },
    { label: t('Tests'), v: String(tot.tests), u: t('taken'),
      pips: <Pips n={10} on={avg == null ? 0 : Math.round(avg * 10)} label={avg == null ? t('no graded tests yet') : t('{p}% of answers right', { p: Math.round(avg * 100) })} />,
      note: avg == null ? t('no graded tests yet') : t('{p}% of answers right', { p: Math.round(avg * 100) }) },
    { label: t('Streak'), v: String(tot.streak), u: t(tot.streak === 1 ? 'day' : 'days'),
      pips: <Pips n={7} on={Math.min(7, tot.streak)} label={t('{n} of 7 days', { n: Math.min(7, tot.streak) })} />,
      note: t('best {n} · 30+ min a day', { n: tot.best_streak }) },
  ]
  return (
    <div className="pf-stats">
      {tiles.map((x) => (
        <div key={x.label} className="card pf-stat">
          <span className="pf-stat-l">{x.label}</span>
          <span className="pf-stat-v">{x.v}<small>{x.u}</small></span>
          {x.pips}
          <span className="pf-stat-n">{x.note}</span>
        </div>
      ))}
    </div>
  )
}

/** Where each track is: a cell per unit (passed, the current one, the rest), and the unit being worked on. */
function Roadmap({ p, ctx, order }: { p: Profile; ctx: Ctx; order?: string[] }) {
  const cur = p.roadmap.findIndex((r) => r.current)
  return (
    <section className="card pf-card pf-road" aria-labelledby="pf-road-h">
      <header className="pf-h">
        <h2 id="pf-road-h">{t('Roadmap')}</h2>
        <span className="meta">
          {t(p.tracks.length === 1 ? '{n} track' : '{n} tracks', { n: p.tracks.length })}
          {cur >= 0 && <> · {t('phase {a} of {b}', { a: cur + 1, b: p.roadmap.length })}</>}
        </span>
      </header>
      {p.tracks.length === 0 && <p className="pf-empty">{ctx.meta?.plan?.key ? t('This plan has no tracks with units') : t('No plan yet')}</p>}
      <div className="pf-tracks">
        {p.tracks.map((x) => {
          const tone = trackTone(x.key, order)
          const idx = x.units.findIndex((u) => u === 'current' || u === 'tried')
          return (
            <div key={x.key} className="pf-track" style={{ ['--tone' as string]: tone }}>
              <div className="pf-track-h">
                <span className="pf-track-n"><i className="tone-dot" />{x.label}</span>
                <span className="meta">{idx >= 0 ? t('unit {a} of {b}', { a: idx + 1, b: x.total }) : t('{a} of {b} passed', { a: x.passed, b: x.total })}</span>
              </div>
              <div className="pf-cells" role="img" aria-label={t('{a} of {b} passed', { a: x.passed, b: x.total })}>
                {x.units.map((u, i) => <i key={i} className={'u-' + u} />)}
              </div>
              <div className="pf-track-now">{x.current ? <>{t('Now')}: {x.current}</> : x.passed === x.total && x.total ? t('All units passed') : t('Nothing started yet')}</div>
            </div>
          )
        })}
      </div>
      {p.roadmap.length > 0 && (
        <div className="pf-phases" aria-label={t('Phases')}>
          {p.roadmap.map((r) => (
            <span key={r.label} className={'chip-s' + (r.current ? ' acc' : r.end < p.today ? ' past' : '')} title={r.items.join(' · ')}>{phaseName(r)}</span>
          ))}
        </div>
      )}
    </section>
  )
}

/** The last seven study days as bars on an hour scale: time planned behind, time tracked in front. Seven columns are
    always drawn, so a plan a day old shows one bar on a chart rather than one bar filling the card; columns before the
    plan began stay empty. The card stretches to the roadmap's height and the scale fills it. */
function RecentDays({ p, ctx }: { p: Profile; ctx: Ctx }) {
  const real = p.recent_days.slice(-7)
  const pad = 7 - real.length
  const first = real[0]?.date ?? addDays(p.today, 1)
  const slots = [
    ...Array.from({ length: pad }, (_, i) => ({ date: addDays(first, i - pad), minutes: 0, planned: 0, off: true })),
    ...real.map((d) => ({ ...d, off: false })),
  ]
  const most = Math.max(60, ...real.map((d) => Math.max(d.minutes, d.planned)))
  const step = most <= 240 ? 60 : most <= 480 ? 120 : 180
  const top = Math.ceil(most / step) * step
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step)
  const tracked = real.reduce((a, d) => a + d.minutes, 0)
  const planned = real.reduce((a, d) => a + d.planned, 0)
  const pct = (v: number) => `${(v / top) * 100}%`
  return (
    <section className="card pf-card pf-days" aria-labelledby="pf-days-h">
      <header className="pf-h">
        <h2 id="pf-days-h">{t('Last study days')}</h2>
        <span className="meta pf-key"><i className="k-plan" />{t('planned')}<i className="k-done" />{t('tracked')}</span>
      </header>
      {real.length === 0 ? <p className="pf-empty">{t('Study days show up here once the plan has started')}</p> : (<>
        <div className="pf-days-sum">
          <span className="pf-days-v">{fmtHours(tracked)}</span>
          <span className="pf-days-n">{planned ? t('of {h} planned', { h: fmtHours(planned) }) : t('tracked')} · {t(real.length === 1 ? 'the last study day' : 'the last {n} study days', { n: real.length })}</span>
          {planned > 0 && <span className={'chip-s' + (tracked >= planned ? ' pos' : '')}>{Math.round((tracked / planned) * 100)}%</span>}
        </div>
        <div className="pf-chart">
          <div className="pf-axis" aria-hidden>
            {ticks.map((v) => <span key={v} style={{ bottom: pct(v) }}>{v ? fmtHours(v) : '0'}</span>)}
          </div>
          <div className="pf-plot">
            {ticks.map((v) => <i key={v} className="pf-gl" style={{ bottom: pct(v) }} />)}
            {slots.map((d) => {
              const now = d.date === p.today
              if (d.off) return <span key={d.date} className="pf-col off" title={t('Before the plan started')} />
              const tip = `${fmtDate(d.date)} · ${fmtHours(d.minutes)} ${t('tracked')}${d.planned ? ` · ${fmtHours(d.planned)} ${t('planned')}` : ''}`
              return (
                <button key={d.date} type="button" className={'pf-col' + (now ? ' now' : '')} title={tip} aria-label={tip} onClick={() => ctx.go({ kind: 'day', date: d.date })}>
                  {d.planned > 0 && <i className="plan" style={{ height: pct(d.planned) }} />}
                  {d.minutes > 0 && <i className="done" style={{ height: pct(d.minutes) }} />}
                  {d.minutes > 0 && <span className="pf-col-v mono" style={{ bottom: pct(d.minutes) }}>{fmtHours(d.minutes)}</span>}
                </button>
              )
            })}
          </div>
          <div className="pf-days-x">
            {slots.map((d) => (
              <span key={d.date} className={d.off ? 'off' : d.date === p.today ? 'now' : ''}>
                {d.date === p.today ? t('Today') : <>{weekday(d.date, true)} <b>{Number(d.date.slice(8))}</b></>}
              </span>
            ))}
          </div>
        </div>
      </>)}
    </section>
  )
}

/** The study year, full width. */
function YearCard({ act, ctx }: { act: Activity | null; ctx: Ctx }) {
  const tot = act?.days.reduce((a, d) => ({ min: a.min + d.minutes, on: a.on + (d.minutes >= 30 ? 1 : 0) }), { min: 0, on: 0 })
  const [open, toggle] = useFold('pf-year')
  return (
    <section className={'card pf-card pf-year' + (open ? '' : ' shut')} aria-labelledby="pf-year-h">
      <FoldHead id="pf-year-h" title={t('Study year')} open={open} toggle={() => toggle()}
        meta={tot && act && <span className="meta">{t('{h} studied · {n} active days', { h: fmtHours(tot.min), n: tot.on })} · {t('plan year from {date}', { date: fmtDate(act.start) })}</span>} />
      {open && (act ? <Heatmap days={act.days} onPick={(d) => ctx.go({ kind: 'day', date: d.date })} /> : <div className="heat-skel" />)}
    </section>
  )
}

/** The local account's picture: kept on this computer, copied into the data folder. Click to change it. */
function LocalPicture({ me, ctx }: { me: Me; ctx: Ctx }) {
  const [busy, run] = useBusy()
  const choose = () => {
    const inp = document.createElement('input')
    inp.type = 'file'; inp.accept = 'image/png,image/jpeg,image/webp,image/gif'
    inp.onchange = () => {
      const f = inp.files?.[0]
      if (f) run(async () => {
        try { await api.mePhoto(await squareAvatar(f)); ctx.refresh() }
        catch (e) { ctx.notify(t('The picture wasn\'t saved: {e}', { e: (e as Error).message }), 'err') }
      })
    }
    inp.click()
  }
  return (
    <div className="pf-pic">
      <button type="button" className="pf-av me-pic" onClick={choose} {...busyProps(busy)} aria-label={me.photo ? t('Change your picture') : t('Add a picture')} title={me.photo ? t('Change your picture') : t('Add a picture')}>
        {me.photo ? <img src={me.photo} alt="" draggable={false} /> : <span className="me-initial">{(me.name.trim()[0] ?? '').toUpperCase() || <ImageUp size={26} strokeWidth={1.4} />}</span>}
      </button>
      {me.photo && <button type="button" className="icon-btn sm pf-pic-x" {...busyProps(busy)} aria-label={t('Remove the picture')} title={t('Remove the picture')}
        onClick={() => run(async () => { if (await ctx.run(api.mePhotoDelete())) ctx.refresh() })}><X size={14} strokeWidth={1.6} /></button>}
    </div>
  )
}

/** The local account's name, edited in place. */
function LocalName({ me, ctx }: { me: Me; ctx: Ctx }) {
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, run] = useBusy()
  const save = () => run(async () => { if (draft !== null && await ctx.run(api.meName(draft))) { setDraft(null); ctx.refresh() } })
  if (draft !== null) {
    return (
      <form className="me-edit pf-name-edit" onSubmit={(e) => { e.preventDefault(); save() }}>
        <input className="input" value={draft} maxLength={60} autoFocus placeholder={t('Your name')} aria-label={t('Your name')}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setDraft(null) }} />
        <button type="submit" className="btn primary sm" {...busyProps(busy)}><span>{t('Save')}</span></button>
        <button type="button" className="btn ghost sm" onClick={() => setDraft(null)}>{t('Cancel')}</button>
      </form>
    )
  }
  return (
    <>
      <h1 className={'pf-name' + (me.name ? '' : ' t3')}>
        {me.name || t('Your name')}
        <button type="button" className="icon-btn sm" onClick={() => setDraft(me.name)} aria-label={t('Edit your name')} title={t('Edit your name')}><Pencil size={14} strokeWidth={1.5} /></button>
      </h1>
      <div className="pf-sub">{t('Local profile on this computer')}</div>
    </>
  )
}

/** GitHub is used only if the user says so. Asked once, here, when the gh command on this computer is logged in. */
function GithubOffer({ login, ctx }: { login: string; ctx: Ctx }) {
  const [busy, run] = useBusy()
  const pick = (v: 'on' | 'off') => run(async () => { if (await ctx.run(api.meGithub(v))) ctx.refresh() })
  return (
    <div className="pf-offer">
      <span>{t('This computer is signed in to GitHub as {login}. Show that profile here?', { login })}</span>
      <span className="pf-offer-b">
        <button type="button" className="btn sm" {...busyProps(busy)} onClick={() => pick('on')}><span>{t('Use GitHub')}</span></button>
        <button type="button" className="btn ghost sm" {...busyProps(busy)} onClick={() => pick('off')}><span>{t('Keep it local')}</span></button>
      </span>
    </div>
  )
}

/** Goals are display text you own. Editing them changes nothing in the plan or the thresholds. A goal shows the days
    left only when it names one of the plan's exams: a goal's own months are text, not a date. */
function Goals({ goals, exams, ctx }: { goals: Goal[]; exams: Profile['exams']; ctx: Ctx }) {
  const [draft, setDraft] = useState<Goal[] | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (i: number, k: keyof Goal, v: string) => setDraft((d) => d!.map((g, j) => (j === i ? { ...g, [k]: v } : g)))
  const save = async () => {
    setBusy(true)
    const r = await ctx.run(api.saveGoals(draft!.filter((g) => g.label.trim())))
    setBusy(false)
    if (r) { setDraft(null); ctx.refresh() }
  }
  const examOf = (g: Goal) => {
    const text = `${g.label} ${g.target} ${g.note}`.toLowerCase()
    return exams.find((e) => text.includes(e.label.toLowerCase()) || e.label.toLowerCase().includes(g.label.trim().toLowerCase() || '\u0000'))
  }

  const [open, toggle] = useFold('pf-goals')
  const shown = open || !!draft
  return (
    <section className={'card pf-card pf-goals' + (shown ? '' : ' shut')} aria-labelledby="pf-goals-h">
      <FoldHead id="pf-goals-h" title={t('Goals')} open={shown} toggle={() => { setDraft(null); toggle() }}
        meta={!draft && goals.length > 0 && <span className="meta">{goals.length}</span>}
        actions={!draft && <button type="button" className="btn ghost sm" onClick={() => setDraft(goals.map((g) => ({ ...g })))}><Pencil size={13} strokeWidth={1.6} />{t('Edit goals')}</button>} />
      {!shown ? null : <>
      {!draft && goals.length === 0 && <p className="pf-empty">{t('No goals yet')}</p>}
      {!draft && goals.length > 0 && (
        <div className="pf-goal-grid" style={{ ['--cols' as string]: goals.length === 4 ? 4 : Math.min(goals.length, 3), ['--cols-m' as string]: goals.length % 2 === 0 ? 2 : 1 }}>
          {goals.map((x) => {
            const ex = examOf(x)
            return (
              <article key={x.label} className="pf-goal" data-ask={`Goal: ${x.label} ${x.target}${x.note ? ` (${x.note})` : ''}`}>
                <div className="pf-goal-top">
                  <span className="pf-goal-a">{x.label}</span>
                  {ex && <span className={'chip-s' + (ex.days <= 30 ? ' warn' : '')} title={fmtDate(ex.date)}>{daysLeft(ex.days)}</span>}
                </div>
                <div className="pf-goal-t">{x.target || '–'}</div>
                {x.note && <GoalNote text={x.note} />}
              </article>
            )
          })}
        </div>
      )}
      {draft && (
        <form className="goal-edit pf-goal-edit" onSubmit={(e) => { e.preventDefault(); save() }}>
          {draft.map((g, i) => (
            <div key={i} className="goal-row">
              <div className="goal-row-top">
                <input className="input" maxLength={120} placeholder={t('Goal')} aria-label={t('Goal')} value={g.label} onChange={(e) => set(i, 'label', e.target.value)} />
                <input className="input" maxLength={300} placeholder={t('Target')} aria-label={t('Target')} value={g.target} onChange={(e) => set(i, 'target', e.target.value)} />
                <button type="button" className="icon-btn" aria-label={t('Remove goal')} title={t('Remove goal')} onClick={() => setDraft((d) => d!.filter((_, j) => j !== i))}><X size={15} strokeWidth={1.5} /></button>
              </div>
              <textarea className="input pf-goal-note-in" rows={3} maxLength={1000} placeholder={t('Note')} aria-label={t('Note')} value={g.note} onChange={(e) => set(i, 'note', e.target.value)} />
            </div>
          ))}
          <div className="inline-form">
            <button type="button" className="btn ghost sm" onClick={() => setDraft((d) => [...d!, { label: '', target: '', note: '' }])}><Plus size={13} strokeWidth={1.5} />{t('Add goal')}</button>
            <span className="grow" />
            <button className="btn ghost sm" type="button" onClick={() => setDraft(null)}>{t('Cancel')}</button>
            <button className="btn primary sm" type="submit" disabled={busy}>{t('Save')}</button>
          </div>
          <p className="pf-note">{t("Goals are your own notes. Thresholds and the plan don't change here")}</p>
        </form>
      )}
      </>}
    </section>
  )
}

/** A goal's note: three lines, and a "Show all" under it only when the note is longer than that. */
function GoalNote({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || open) return
    const check = () => setLong(el.scrollHeight > el.clientHeight + 1)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, text])
  return (
    <>
      <div ref={ref} className={'pf-goal-n' + (open ? '' : ' clamp3')}>{text}</div>
      {long && <button type="button" className="link pf-goal-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? t('Show less') : t('Show all')}</button>}
    </>
  )
}
