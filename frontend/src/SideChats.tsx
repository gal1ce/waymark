import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, FolderClosed, FolderInput, ListFilter, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import { api, fmtDate, type Convo, type Project } from './api'
import type { Ctx } from './App'
import { LIST_EV } from './Coach'
import { Dialog, Menu, type Item } from './menus'
import { t } from './i18n'

/* The sidebar's conversations, like a chat app's: what is pinned (projects and chats) on top, then the chats, which
   can be grouped (by day or by project) and sorted (by last activity or when they were started). Each row has a menu
   on its "…" and on a right click (where the pointer is): pin, rename (in a dialog), move to a project, delete. The
   first 20 show; "View all" opens the rest. */

type Group = 'none' | 'date' | 'project'
type Sort = 'activity' | 'created'
type Prefs = { group: Group; sort: Sort; pinnedOpen: boolean; chatsOpen: boolean }
const PREFS = 'ctu.sidechats'
const FIRST = 20

function readPrefs(): Prefs {
  const d: Prefs = { group: 'none', sort: 'activity', pinnedOpen: true, chatsOpen: true }
  try { return { ...d, ...JSON.parse(localStorage.getItem(PREFS) ?? '{}') } } catch { return d }
}

const dayLabel = (ds: string, today: string) => {
  if (ds === today) return t('Today')
  const y = new Date(today + 'T12:00:00'); y.setDate(y.getDate() - 1)
  if (!Number.isNaN(y.getTime()) && ds === y.toISOString().slice(0, 10)) return t('Yesterday')
  return fmtDate(ds)
}

export function SideChats({ ctx, active, activeProject, onOpen }: {
  ctx: Ctx; active: number | null; activeProject: number | null; onOpen: (id: number) => void
}) {
  const [list, setList] = useState<Convo[] | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [prefs, setPrefs] = useState<Prefs>(readPrefs)
  const [all, setAll] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [edit, setEdit] = useState<{ id: number; title: string } | null>(null)
  const filterBtn = useRef<HTMLButtonElement>(null)
  const load = useCallback(() => {
    api.convos().then((x) => setList(x.convos ?? [])).catch(() => setList((l) => l ?? []))
    api.projects().then((x) => setProjects(x.projects ?? [])).catch(() => {})
  }, [])
  useEffect(() => { load() }, [load, ctx.version])
  useEffect(() => { window.addEventListener(LIST_EV, load); return () => window.removeEventListener(LIST_EV, load) }, [load])
  const set = (p: Partial<Prefs>) => setPrefs((x) => { const n = { ...x, ...p }; localStorage.setItem(PREFS, JSON.stringify(n)); return n })
  const changed = () => { load(); window.dispatchEvent(new Event(LIST_EV)) }

  const today = ctx.meta?.today ?? ''
  const pinnedProjects = projects.filter((p) => p.pinned)
  const pinnedChats = (list ?? []).filter((c) => c.pinned)
  const chats = useMemo(() => {
    const xs = (list ?? []).filter((c) => !c.pinned)
    const key = (c: Convo) => (prefs.sort === 'created' ? c.created_at : c.updated_at)
    return [...xs].sort((a, b) => key(b).localeCompare(key(a)) || b.id - a.id)
  }, [list, prefs.sort])
  const visible = all ? chats : chats.slice(0, FIRST)
  const groups = useMemo(() => {
    if (prefs.group === 'none') return [{ key: 'all', label: '', items: visible }]
    const m = new Map<string, { label: string; items: Convo[] }>()
    for (const c of visible) {
      const k = prefs.group === 'date' ? (prefs.sort === 'created' ? c.created_at : c.updated_at).slice(0, 10) : String(c.project_id ?? 0)
      const label = prefs.group === 'date' ? dayLabel(k, today) : c.project ?? t('No project')
      if (!m.has(k)) m.set(k, { label, items: [] })
      m.get(k)!.items.push(c)
    }
    const out = [...m.entries()].map(([key, g]) => ({ key, ...g }))
    // by project: the chats outside any project last
    if (prefs.group === 'project') out.sort((a, b) => Number(a.key === '0') - Number(b.key === '0'))
    return out
  }, [visible, prefs.group, prefs.sort, today])

  if (!list || (!list.length && !pinnedProjects.length)) return null

  const rename = async (title: string) => {
    if (!edit) return
    const v = title.trim()
    const id = edit.id
    setEdit(null)
    if (v && v !== edit.title) { await ctx.run(api.renameConvo(id, v)); changed() }
  }
  const remove = async (c: Convo) => {
    if (!(await ctx.confirm({ title: t('Delete this chat?'), body: c.title || t('Untitled'), action: t('Delete'), danger: true }))) return
    if (await ctx.run(api.delConvo(c.id)) !== undefined) { changed(); if (c.id === active) ctx.go({ kind: 'nix' }) }
  }
  const row = (c: Convo) => (
    <ChatRow key={c.id} c={c} on={c.id === active} projects={projects} onOpen={() => onOpen(c.id)}
      onPin={async () => { await ctx.run(api.pinConvo(c.id, !c.pinned)); changed() }}
      onRename={() => setEdit({ id: c.id, title: c.title })}
      onMove={async (pid) => { await ctx.run(api.moveConvo(c.id, pid)); changed() }}
      onDelete={() => remove(c)} />
  )

  const filterItems: Item[] = [
    { label: t('Group by'), value: { none: t('None'), date: t('Date'), project: t('Project') }[prefs.group],
      sub: (['none', 'date', 'project'] as Group[]).map((g) => ({ label: { none: t('None'), date: t('Date'), project: t('Project') }[g], checked: prefs.group === g, onSelect: () => set({ group: g }) })) },
    { label: t('Sort by'), value: prefs.sort === 'activity' ? t('Last activity') : t('Date created'),
      sub: (['activity', 'created'] as Sort[]).map((s) => ({ label: s === 'activity' ? t('Last activity') : t('Date created'), checked: prefs.sort === s, onSelect: () => set({ sort: s }) })) },
  ]

  return (
    <div className="side-recents sc" aria-label={t('Conversations')}>
      <RenameChat open={edit != null} title={edit?.title ?? ''} onClose={() => setEdit(null)} onSave={rename} />
      {(pinnedProjects.length > 0 || pinnedChats.length > 0) && (
        <section className="sc-sec">
          <button className="sc-h" aria-expanded={prefs.pinnedOpen} onClick={() => set({ pinnedOpen: !prefs.pinnedOpen })}>
            <span>{t('Pinned')}</span><ChevronDown size={13} strokeWidth={1.8} className="sc-chev" />
          </button>
          {prefs.pinnedOpen && (
            <div className="sc-list">
              {pinnedProjects.map((p) => (
                <a key={'p' + p.id} href={`#/projects/${p.id}`} className={'sc-row sc-proj' + (activeProject === p.id ? ' on' : '')}>
                  <FolderClosed size={15} strokeWidth={1.6} className="sc-pi" /><span className="sc-t">{p.name}</span>
                </a>
              ))}
              {pinnedChats.map(row)}
            </div>
          )}
        </section>
      )}
      {chats.length > 0 && (
        <section className="sc-sec">
          <div className="sc-hrow">
            <button className="sc-h" aria-expanded={prefs.chatsOpen} onClick={() => set({ chatsOpen: !prefs.chatsOpen })}>
              <span>{t('Chats')}</span><ChevronDown size={13} strokeWidth={1.8} className="sc-chev" />
            </button>
            <button ref={filterBtn} className={'mini sc-filter' + (prefs.group !== 'none' || prefs.sort !== 'activity' ? ' set' : '')}
              onClick={() => setFilterOpen((o) => !o)} aria-label={t('Group and sort')} title={t('Group and sort')} aria-haspopup="menu" aria-expanded={filterOpen}>
              <ListFilter size={14} strokeWidth={1.7} />
            </button>
            <Menu anchor={filterBtn} open={filterOpen} onClose={() => setFilterOpen(false)} items={filterItems} label={t('Group and sort')} className="sc-fmenu" />
          </div>
          {prefs.chatsOpen && (
            <div className="sc-list">
              {groups.map((g) => (
                <div key={g.key} className="sc-group">
                  {g.label && <div className="sc-gl">{g.label}</div>}
                  {g.items.map(row)}
                </div>
              ))}
              {chats.length > FIRST && (
                <button className="sc-all" onClick={() => setAll((a) => !a)}>{all ? t('Show less') : t('View all ({n})', { n: chats.length })}</button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  )
}

function ChatRow({ c, on, projects, onOpen, onPin, onRename, onMove, onDelete }: {
  c: Convo; on: boolean; projects: Project[]; onOpen: () => void; onPin: () => void; onRename: () => void
  onMove: (pid: number | null) => void; onDelete: () => void
}) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  // a right click opens the same menu where the pointer is (anchored to a point there)
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const pt = useRef<HTMLSpanElement>(null)
  const items: Item[] = [
    { label: c.pinned ? t('Unpin') : t('Pin'), icon: c.pinned ? <PinOff size={15} strokeWidth={1.6} /> : <Pin size={15} strokeWidth={1.6} />, onSelect: onPin },
    { label: t('Rename'), icon: <Pencil size={15} strokeWidth={1.6} />, onSelect: onRename },
    { label: t('Move to project'), icon: <FolderInput size={15} strokeWidth={1.6} />, value: c.project ?? undefined,
      sub: [
        ...projects.map((p) => ({ label: p.name, checked: c.project_id === p.id, onSelect: () => onMove(p.id) })),
        ...(projects.length ? [{ sep: true as const }] : []),
        { label: t('No project'), checked: c.project_id == null, onSelect: () => onMove(null) },
      ] },
    { sep: true },
    { label: t('Delete'), icon: <Trash2 size={15} strokeWidth={1.6} />, danger: true, onSelect: onDelete },
  ]
  return (
    <div className={'sc-row' + (on ? ' on' : '') + (open || at ? ' menu' : '')}
      onContextMenu={(e) => { if (e.shiftKey) return; e.preventDefault(); e.stopPropagation(); setOpen(false); setAt({ x: e.clientX, y: e.clientY }) }}>
      <button className="sc-open" onClick={onOpen} title={c.title || t('Untitled')} aria-current={on ? 'page' : undefined}>
        <span className="sc-dot" aria-hidden="true" />
        <span className="sc-t">{c.title || t('Untitled')}</span>
      </button>
      <button ref={btn} className="sc-more" onClick={() => setOpen((o) => !o)} aria-label={t('Chat options')} aria-haspopup="menu" aria-expanded={open}>
        <MoreHorizontal size={15} strokeWidth={1.8} />
      </button>
      <Menu anchor={btn} open={open} onClose={() => setOpen(false)} items={items} label={t('Chat options')} />
      {at && createPortal(<span ref={pt} className="menu-pt" style={{ left: at.x, top: at.y }} aria-hidden="true" />, document.body)}
      <Menu anchor={pt} open={at != null} onClose={() => setAt(null)} items={items} label={t('Chat options')} />
    </div>
  )
}

/** Renaming a chat: a small dialog with the name selected, Enter saves, Escape or Cancel leaves it as it was. */
export function RenameChat({ open, title, onClose, onSave }: { open: boolean; title: string; onClose: () => void; onSave: (title: string) => void }) {
  // the name is put in as the dialog opens (not after), so the box mounts with it and selects it
  const [v, setV] = useState(title)
  const [for_, setFor] = useState<string | null>(null)
  const now = open ? title : null
  if (now !== for_) { setFor(now); if (now != null) setV(now) }
  const ok = v.trim().length > 0
  return (
    <Dialog open={open} onClose={onClose} title={t('Rename chat')} className="rename-dlg"
      foot={<>
        <button className="btn" onClick={onClose}>{t('Cancel')}</button>
        <button className="btn primary" disabled={!ok} onClick={() => onSave(v)}>{t('Save')}</button>
      </>}>
      <form className="dlg-form" onSubmit={(e) => { e.preventDefault(); if (ok) onSave(v) }}>
        <input className="input" autoFocus onFocus={(e) => e.currentTarget.select()} value={v} maxLength={80} aria-label={t('New chat name')} placeholder={t('New chat name')}
          onChange={(e) => setV(e.target.value)} />
      </form>
    </Dialog>
  )
}
