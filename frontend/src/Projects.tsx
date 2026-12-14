import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, ArchiveRestore, ArrowUp, ArrowUpDown, Brain, FileText, FileType2, FolderClosed, MessageSquareText, MoreHorizontal,
  Paperclip, Pencil, Pin, PinOff, Plus, Search, Sprout, TextCursorInput, Trash2, X } from 'lucide-react'
import { api, ApiError, fmtDate, type Project, type ProjectFile, type ProjectFull } from './api'
import type { Ctx } from './App'
import { startProjectChat } from './Coach'
import { Switch } from './controls'
import { Dialog, Menu, type Item } from './menus'
import { t } from './i18n'

/* Projects (backend app/projects.py): a place for one piece of work. Its chats see its instructions, its documents and
   its memory; the coach saves notes there when asked to remember something in one of them. */

const SORT_KEY = 'ctu.projects.sort'
type Sort = 'activity' | 'name' | 'created'

/** "Nov 27", or "today" / "yesterday" for recent ones. */
function when(iso: string | undefined, today: string | undefined) {
  if (!iso) return ''
  const d = iso.slice(0, 10)
  if (today && d === today) return t('Today')
  if (today) {
    const y = new Date(today + 'T12:00:00'); y.setDate(y.getDate() - 1)
    if (y.toISOString().slice(0, 10) === d) return t('Yesterday')
  }
  return fmtDate(d)
}

function sizeLabel(f: ProjectFile) {
  if (f.kind === 'text') return t('{n} characters', { n: f.chars.toLocaleString() })
  const kb = f.size / 1024
  return kb < 1024 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1024).toFixed(1)} MB`
}

// ------------------------------------------------------------------ the list of projects
export function ProjectsPage({ ctx }: { ctx: Ctx }) {
  const [list, setList] = useState<Project[] | null>(null)
  const [archived, setArchived] = useState<Project[]>([])
  const [showArchived, setShowArchived] = useState(false)
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem(SORT_KEY) as Sort) || 'activity')
  const [sortOpen, setSortOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const sortBtn = useRef<HTMLButtonElement>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  useEffect(() => {
    api.projects().then((r) => setList(r.projects ?? [])).catch(() => setList([]))
    api.projects(true).then((r) => setArchived(r.projects ?? [])).catch(() => {})
  }, [ctx.version])
  useEffect(() => { localStorage.setItem(SORT_KEY, sort) }, [sort])
  useEffect(() => { if (searching) searchBox.current?.focus() }, [searching])

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const src = (showArchived ? archived : list ?? []).filter((p) => words.every((w) => (p.name + ' ' + p.description).toLowerCase().includes(w)))
    const by: Record<Sort, (a: Project, b: Project) => number> = {
      activity: (a, b) => (b.active_at ?? b.updated_at).localeCompare(a.active_at ?? a.updated_at),
      name: (a, b) => a.name.localeCompare(b.name),
      created: (a, b) => b.created_at.localeCompare(a.created_at),
    }
    return [...src].sort((a, b) => Number(b.pinned) - Number(a.pinned) || by[sort](a, b))
  }, [list, archived, showArchived, q, sort])
  const sortLabel: Record<Sort, string> = { activity: t('Last activity'), name: t('Name'), created: t('Date created') }

  return (
    <div className="page narrow prj-page">
      <header className="prj-top">
        <h1 className="title">{showArchived ? t('Archived projects') : t('Projects')}</h1>
        <div className="prj-tools">
          {searching
            ? <span className="prj-search"><Search size={15} strokeWidth={1.7} />
                <input ref={searchBox} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search projects…')} aria-label={t('Search projects')}
                  onKeyDown={(e) => { if (e.key === 'Escape') { setQ(''); setSearching(false) } }} />
                <button className="mini" onClick={() => { setQ(''); setSearching(false) }} aria-label={t('Close search')}><X size={14} /></button>
              </span>
            : <button className="icon-btn" onClick={() => setSearching(true)} aria-label={t('Search projects')} title={t('Search')}><Search size={17} strokeWidth={1.7} /></button>}
          <button ref={sortBtn} className="icon-btn" onClick={() => setSortOpen((o) => !o)} aria-label={t('Sort')} title={t('Sort: {by}', { by: sortLabel[sort] })}><ArrowUpDown size={17} strokeWidth={1.7} /></button>
          <Menu anchor={sortBtn} open={sortOpen} onClose={() => setSortOpen(false)} label={t('Sort')} align="end"
            items={(['activity', 'name', 'created'] as Sort[]).map((k) => ({ label: sortLabel[k], checked: sort === k, onSelect: () => setSort(k) }))} />
          <button className="btn primary sm" onClick={() => setCreating(true)}><Plus size={15} strokeWidth={1.8} />{t('New project')}</button>
        </div>
      </header>

      {list === null ? <div className="prj-list"><div className="prj-card skel" /><div className="prj-card skel" /></div>
        : shown.length === 0 ? (
          q ? <p className="prj-none">{t('No project matches “{q}”.', { q })}</p> : (
            <div className="prj-empty">
              <span className="prj-empty-i"><FolderClosed size={26} strokeWidth={1.4} /></span>
              <h2>{showArchived ? t('Nothing archived') : t('Keep a piece of work together')}</h2>
              {!showArchived && <p>{t('A project is for one course, exam or piece of work. Give it instructions and documents, and every chat inside it starts knowing them.')}</p>}
              {!showArchived && <button className="btn primary" onClick={() => setCreating(true)}><Plus size={15} strokeWidth={1.8} />{t('New project')}</button>}
            </div>
          )
        ) : (
          <div className="prj-list">
            {shown.map((p) => (
              <a key={p.id} className="prj-card" href={`#/projects/${p.id}`}>
                <span className="prj-ic"><FolderClosed size={18} strokeWidth={1.5} /></span>
                <span className="prj-b">
                  <span className="prj-n">{p.name}{p.pinned && <Pin size={12} strokeWidth={1.8} className="prj-pin" aria-label={t('Pinned')} />}</span>
                  {p.description && <span className="prj-d">{p.description}</span>}
                  <span className="prj-m">
                    {when(p.active_at ?? p.updated_at, ctx.meta?.today)}
                    {!!p.chats && <> · {t(p.chats === 1 ? '{n} chat' : '{n} chats', { n: p.chats })}</>}
                    {!!p.files && <> · {t(p.files === 1 ? '{n} document' : '{n} documents', { n: p.files })}</>}
                  </span>
                </span>
              </a>
            ))}
          </div>
        )}
      {(archived.length > 0 || showArchived) && (
        <button className="link prj-arch" onClick={() => setShowArchived((s) => !s)}>
          {showArchived ? t('Back to projects') : <><Archive size={13} strokeWidth={1.7} />{t('Archived ({n})', { n: archived.length })}</>}
        </button>
      )}
      <ProjectDialog open={creating} onClose={() => setCreating(false)} ctx={ctx}
        onSaved={(p) => { setCreating(false); location.hash = `#/projects/${p.id}` }} />
    </div>
  )
}

/** Create a project, or edit its name and goal. */
function ProjectDialog({ open, onClose, ctx, project, onSaved }: {
  open: boolean; onClose: () => void; ctx: Ctx; project?: Project; onSaved: (p: ProjectFull) => void
}) {
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setName(project?.name ?? ''); setDesc(project?.description ?? '') } }, [open, project])
  const save = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    const r = await ctx.run(project ? api.editProject(project.id, { name, description: desc }) : api.newProject(name, desc))
    setBusy(false)
    if (r) onSaved(r)
  }
  return (
    <Dialog open={open} onClose={onClose} title={project ? t('Edit details') : t('Create a project')}
      foot={<>
        <button className="btn" onClick={onClose}>{t('Cancel')}</button>
        <button className="btn primary" disabled={!name.trim() || busy} onClick={save}>{project ? t('Save') : t('Create project')}</button>
      </>}>
      <form className="dlg-form" onSubmit={(e) => { e.preventDefault(); save() }}>
        <label className="dlg-l">
          <span>{t('What are you working on?')}</span>
          <input className="input" autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={t('Name your project')} />
        </label>
        <label className="dlg-l">
          <span>{t('What are you trying to achieve?')}</span>
          <textarea className="input" rows={4} value={desc} maxLength={600} onChange={(e) => setDesc(e.target.value)}
            placeholder={t('Describe your project, goals, subject, etc…')} />
        </label>
      </form>
    </Dialog>
  )
}

// ------------------------------------------------------------------ one project
export function ProjectPage({ id, ctx }: { id: number; ctx: Ctx }) {
  const [p, setP] = useState<ProjectFull | null>(null)
  const [missing, setMissing] = useState(false)
  const [text, setText] = useState('')
  const [more, setMore] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [dlg, setDlg] = useState<null | 'edit' | 'instructions' | 'memory' | 'text' | 'delete'>(null)
  const [viewing, setViewing] = useState<{ name: string; text: string } | null>(null)
  const [uploading, setUploading] = useState(0)
  const moreBtn = useRef<HTMLButtonElement>(null)
  const addBtn = useRef<HTMLButtonElement>(null)
  const fileIn = useRef<HTMLInputElement>(null)
  const load = useCallback(() => {
    api.project(id).then((x) => { setP(x); setMissing(false) }).catch(() => setMissing(true))
  }, [id])
  useEffect(load, [load, ctx.version])
  const { setCrumb } = ctx
  useEffect(() => { setCrumb(p?.name ?? null) }, [p?.name, setCrumb])

  if (missing) return (
    <div className="page narrow"><div className="prj-empty"><h2>{t('This project is gone')}</h2>
      <a className="btn" href="#/projects">{t('All projects')}</a></div></div>
  )
  if (!p) return <div className="page narrow" />

  const edit = async (b: Parameters<typeof api.editProject>[1]) => { const r = await ctx.run(api.editProject(p.id, b)); if (r) setP(r); return r }
  const start = () => {
    const q = text.trim()
    if (!q) return
    setText('')
    startProjectChat({ id: p.id, name: p.name }, q, ctx)
  }
  const upload = async (files: FileList | null) => {
    if (!files?.length) return
    const list = [...files]
    setUploading((n) => n + list.length)
    for (const f of list) {
      try {
        const r = await api.projectUpload(p.id, f)
        setP(r)
      } catch (e) {
        ctx.notify(t('{name}: {why}', { name: f.name, why: e instanceof ApiError ? e.message : String(e) }), 'warn')
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }
  const view = async (f: ProjectFile) => {
    const r = await ctx.run(api.projectFile(p.id, f.id))
    if (r) setViewing({ name: r.name, text: r.text })
  }
  const menu: Item[] = [
    { label: t('Edit details'), icon: <Pencil size={15} strokeWidth={1.6} />, onSelect: () => setDlg('edit') },
    { sep: true },
    p.archived
      ? { label: t('Unarchive'), icon: <ArchiveRestore size={15} strokeWidth={1.6} />, onSelect: () => edit({ archived: false }) }
      : { label: t('Archive'), icon: <Archive size={15} strokeWidth={1.6} />, onSelect: () => edit({ archived: true }).then((r) => { if (r) ctx.notify(t('Project archived')) }) },
    { label: t('Delete'), icon: <Trash2 size={15} strokeWidth={1.6} />, danger: true, onSelect: () => setDlg('delete') },
  ]
  const addItems: Item[] = [
    { label: t('Upload from device'), hint: t('PDF or text files'), icon: <Paperclip size={15} strokeWidth={1.6} />, onSelect: () => fileIn.current?.click() },
    { label: t('Add text content'), icon: <TextCursorInput size={15} strokeWidth={1.6} />, onSelect: () => setDlg('text') },
  ]

  return (
    <div className="page wide prj-one">
      <header className="prj-head">
        <div className="prj-head-l">
          <h1 className="title">{p.name}</h1>
          {p.description && <p className="sub">{p.description}</p>}
          {p.archived && <span className="prj-arch-badge"><Archive size={12} strokeWidth={1.8} />{t('Archived')}</span>}
        </div>
        <div className="prj-head-r">
          <button className={'icon-btn' + (p.pinned ? ' on' : '')} aria-pressed={p.pinned} onClick={() => edit({ pinned: !p.pinned })}
            title={p.pinned ? t('Unpin from the sidebar') : t('Pin to the sidebar')} aria-label={p.pinned ? t('Unpin') : t('Pin')}>
            {p.pinned ? <PinOff size={17} strokeWidth={1.7} /> : <Pin size={17} strokeWidth={1.7} />}
          </button>
          <button ref={moreBtn} className="icon-btn" onClick={() => setMore((o) => !o)} aria-label={t('More')} aria-haspopup="menu" aria-expanded={more}>
            <MoreHorizontal size={18} strokeWidth={1.7} />
          </button>
          <Menu anchor={moreBtn} open={more} onClose={() => setMore(false)} items={menu} label={t('Project')} align="end" />
        </div>
      </header>

      <div className="prj-cols">
        <div className="prj-main">
          <form className="composer big prj-compose" onSubmit={(e) => { e.preventDefault(); start() }}>
            <div className="cbox" onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.querySelector('textarea')?.focus() }}>
              <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} disabled={!ctx.meta?.has_api_key}
                placeholder={ctx.meta?.has_api_key ? t('Start a chat in {name}…', { name: p.name }) : t('Agent is off')} aria-label={t('Start a chat in {name}', { name: p.name })}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); start() } }} />
              <div className="cbar">
                <span className="cbar-chip"><FolderClosed size={14} strokeWidth={1.6} /><span>{p.name}</span></span>
                <span className="cbar-gap" />
                <button className={'send' + (text.trim() ? ' on' : '')} type="submit" disabled={!text.trim()} aria-label={t('Send')}><ArrowUp size={16} strokeWidth={2} /></button>
              </div>
            </div>
          </form>

          {p.convos.length === 0 ? (
            <div className="prj-first">
              <Sprout size={34} strokeWidth={1.2} />
              <p>{t('Your project’s chats will be here. What you add on the right is kept in mind in every one of them.')}</p>
            </div>
          ) : (
            <ul className="prj-chats" aria-label={t('Chats in this project')}>
              {p.convos.map((c) => (
                <li key={c.id}>
                  <a href={`#/nix/${c.id}`} className="prj-chat">
                    <MessageSquareText size={15} strokeWidth={1.5} />
                    <span className="prj-chat-t">{c.title || t('Untitled')}</span>
                    <span className="prj-chat-m">{t('Last message {when}', { when: when(c.updated_at, ctx.meta?.today) })}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>

        <aside className="prj-side" aria-label={t('Project knowledge')}>
          <section className="prj-sec">
            <div className="prj-sec-h">
              <h2>{t('Instructions')}</h2>
              <button className="mini" onClick={() => setDlg('instructions')} aria-label={p.instructions ? t('Edit instructions') : t('Add instructions')}>
                {p.instructions ? <Pencil size={14} strokeWidth={1.6} /> : <Plus size={16} strokeWidth={1.6} />}
              </button>
            </div>
            {p.instructions
              ? <button className="prj-instr" onClick={() => setDlg('instructions')}>{p.instructions}</button>
              : <p className="prj-sec-n">{t('Tell {name} how to answer in this project’s chats.', { name: ctx.meta?.coach_name || t('the coach') })}</p>}
          </section>

          <section className="prj-sec">
            <div className="prj-sec-h">
              <h2>{t('Memory')}</h2>
              <button className="link prj-sec-a" onClick={() => setDlg('memory')}>{t('View memory')}</button>
            </div>
            <p className="prj-sec-n">
              {p.memory.length
                ? t(p.memory.length === 1 ? '{n} note from this project’s chats.' : '{n} notes from this project’s chats.', { n: p.memory.length })
                : t('Ask the coach to remember something in a chat here, and it is kept for this project.')}
            </p>
          </section>

          <section className="prj-sec">
            <div className="prj-sec-h">
              <h2>{t('Documents')}</h2>
              <button ref={addBtn} className="mini" onClick={() => setAddOpen((o) => !o)} aria-label={t('Add a document')} aria-haspopup="menu" aria-expanded={addOpen}>
                <Plus size={16} strokeWidth={1.6} />
              </button>
              <Menu anchor={addBtn} open={addOpen} onClose={() => setAddOpen(false)} items={addItems} label={t('Add a document')} align="end" />
              <input ref={fileIn} type="file" multiple hidden accept=".pdf,.txt,.md,.markdown,.csv,.json,.tex,.c,.h,.cpp,.hpp,.py,.js,.ts,.java,.go,.rs,.html,.css,.sql,.yaml,.yml,text/*,application/pdf"
                onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
            </div>
            {p.files.length === 0 && !uploading ? (
              <button className="prj-drop" onClick={() => fileIn.current?.click()}
                onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('over') }}
                onDragLeave={(e) => e.currentTarget.classList.remove('over')}
                onDrop={(e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); upload(e.dataTransfer.files) }}>
                <span className="prj-drop-art" aria-hidden="true"><FileText size={20} strokeWidth={1.3} /><FileType2 size={24} strokeWidth={1.3} /><Plus size={16} strokeWidth={1.6} /></span>
                <span>{t('Add PDFs, notes or other text for the coach to use in this project.')}</span>
              </button>
            ) : (
              <div className="prj-files"
                onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); upload(e.dataTransfer.files) }}>
                {p.files.map((f) => (
                  <div key={f.id} className="prj-file">
                    <button className="prj-file-b" onClick={() => view(f)} title={t('Show the text')}>
                      <span className={'prj-file-k k-' + f.kind}>{f.kind === 'pdf' ? 'PDF' : f.kind === 'text' ? t('TEXT') : (f.name.split('.').pop() ?? '').toUpperCase().slice(0, 4)}</span>
                      <span className="prj-file-n">{f.name}</span>
                      <span className="prj-file-m">{sizeLabel(f)}</span>
                    </button>
                    <button className="mini prj-file-x" onClick={async () => { const r = await ctx.run(api.delProjectFile(p.id, f.id)); if (r) setP(r) }}
                      aria-label={t('Remove {name}', { name: f.name })} title={t('Remove')}><X size={13} strokeWidth={1.8} /></button>
                  </div>
                ))}
                {uploading > 0 && <div className="prj-file up"><span className="busy-road" aria-hidden="true" /><span className="prj-file-n">{t('Reading…')}</span></div>}
              </div>
            )}
          </section>
        </aside>
      </div>

      <ProjectDialog open={dlg === 'edit'} onClose={() => setDlg(null)} ctx={ctx} project={p} onSaved={(r) => { setP(r); setDlg(null) }} />
      <InstructionsDialog open={dlg === 'instructions'} onClose={() => setDlg(null)} p={p} ctx={ctx}
        save={async (v) => { if (await edit({ instructions: v })) setDlg(null) }} />
      <MemoryDialog open={dlg === 'memory'} onClose={() => setDlg(null)} p={p} ctx={ctx} setP={setP} edit={edit} />
      <TextDialog open={dlg === 'text'} onClose={() => setDlg(null)}
        save={async (name, body) => { const r = await ctx.run(api.projectText(p.id, name, body)); if (r) { setP(r); setDlg(null) } }} />
      <Dialog open={dlg === 'delete'} onClose={() => setDlg(null)} title={t('Delete {name}?', { name: p.name })}
        sub={t('The project, its documents, its memory and its {n} chats are deleted. This can’t be undone.', { n: p.convos.length })}
        foot={<>
          <button className="btn" onClick={() => setDlg(null)}>{t('Cancel')}</button>
          <button className="btn bad" onClick={async () => { if (await ctx.run(api.delProject(p.id)) !== undefined) { setDlg(null); location.hash = '#/projects' } }}>{t('Delete project')}</button>
        </>} />
      <Dialog open={!!viewing} onClose={() => setViewing(null)} title={viewing?.name ?? ''} wide>
        <pre className="prj-text">{viewing?.text}</pre>
      </Dialog>
    </div>
  )
}

function InstructionsDialog({ open, onClose, p, ctx, save }: { open: boolean; onClose: () => void; p: Project; ctx: Ctx; save: (v: string) => void }) {
  const [v, setV] = useState('')
  useEffect(() => { if (open) setV(p.instructions) }, [open, p.instructions])
  const name = ctx.meta?.coach_name || t('the coach')
  return (
    <Dialog open={open} onClose={onClose} wide title={t('Set project instructions')}
      sub={t('How {name} should answer in the chats of {project}. They work alongside the coach’s own settings, and can’t change its rules.', { name, project: p.name })}
      foot={<>
        <button className="btn" onClick={onClose}>{t('Cancel')}</button>
        <button className="btn primary" disabled={v.trim() === p.instructions.trim()} onClick={() => save(v)}>{t('Save instructions')}</button>
      </>}>
      <textarea className="input dlg-big" autoFocus value={v} maxLength={8000} onChange={(e) => setV(e.target.value)}
        placeholder={t('For example: I study for the midterm on chapters 1–4. Use small numeric examples and quiz me at the end.')} />
    </Dialog>
  )
}

function MemoryDialog({ open, onClose, p, ctx, setP, edit }: {
  open: boolean; onClose: () => void; p: ProjectFull; ctx: Ctx; setP: (p: ProjectFull) => void
  edit: (b: { account_memory: boolean }) => Promise<unknown>
}) {
  const [note, setNote] = useState('')
  const add = async () => {
    const v = note.trim()
    if (!v) return
    const r = await ctx.run(api.projectNote(p.id, v))
    if (r) { setP(r); setNote('') }
  }
  return (
    <Dialog open={open} onClose={onClose} title={t('Memory')}>
      {p.memory.length === 0 ? (
        <div className="mem-empty">
          <Brain size={34} strokeWidth={1.2} />
          <b>{t('No memory yet')}</b>
          <span>{t('When you ask the coach to remember something in this project’s chats, it is kept here.')}</span>
        </div>
      ) : (
        <ul className="mem-list">
          {p.memory.map((n) => (
            <li key={n.id}>
              <span>{n.text}</span>
              <button className="mini" aria-label={t('Delete note')} title={t('Delete')}
                onClick={async () => { const r = await ctx.run(api.delProjectNote(p.id, n.id)); if (r) setP(r) }}><Trash2 size={13} strokeWidth={1.6} /></button>
            </li>
          ))}
        </ul>
      )}
      <form className="mem-add" onSubmit={(e) => { e.preventDefault(); add() }}>
        <input className="input" value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} placeholder={t('Add a note yourself…')} aria-label={t('New note')} />
        <button className="btn sm" disabled={!note.trim()}>{t('Add')}</button>
      </form>
      <div className="mem-acct">
        <div>
          <b>{t('Use account memory')}</b>
          <span>{t('Let the coach use the notes it keeps about you outside projects in this project’s chats too.')}</span>
        </div>
        <Switch checked={p.account_memory} onChange={(v) => edit({ account_memory: v })} label={t('Use account memory')} />
      </div>
    </Dialog>
  )
}

export function TextDialog({ open, onClose, save }: { open: boolean; onClose: () => void; save: (name: string, text: string) => void }) {
  const [name, setName] = useState('')
  const [body, setBody] = useState('')
  useEffect(() => { if (open) { setName(''); setBody('') } }, [open])
  return (
    <Dialog open={open} onClose={onClose} wide title={t('Add text content')}
      foot={<>
        <button className="btn" onClick={onClose}>{t('Cancel')}</button>
        <button className="btn primary" disabled={!body.trim()} onClick={() => save(name, body)}>{t('Add')}</button>
      </>}>
      <div className="dlg-form">
        <label className="dlg-l"><span>{t('Title')}</span>
          <input className="input" autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder={t('For example: Syllabus')} /></label>
        <label className="dlg-l"><span>{t('Content')}</span>
          <textarea className="input dlg-big" value={body} onChange={(e) => setBody(e.target.value)} placeholder={t('Paste or type the text…')} /></label>
      </div>
    </Dialog>
  )
}
