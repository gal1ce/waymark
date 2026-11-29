import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight, X } from 'lucide-react'
import { useLeave } from './motion'
import { t } from './i18n'

/** One line of a menu: an action, a choice (checked), or a way into a submenu (`sub`), with a value shown on the right
 *  (the current choice, like "Last activity"). A separator is { sep: true }. */
export type Item =
  | { sep: true }
  | { sep?: false; label: ReactNode; icon?: ReactNode; hint?: ReactNode; value?: ReactNode; checked?: boolean; danger?: boolean
      disabled?: boolean; onSelect?: () => void; sub?: Item[]; keep?: boolean; key?: string
      /** what a search in a long submenu matches (the label, when it is plain text) */
      text?: string; loading?: boolean }

/** A menu opened from a button: placed under it (or over it when there is no room), closed by a click outside,
 *  Escape or a choice. A submenu opens beside its line on hover, a click or →. Keys: ↑ ↓ move, Enter picks, ← back. */
export function Menu({ anchor, open, onClose, items, label, className = '', head, foot, align = 'start' }: {
  anchor: RefObject<HTMLElement | null>; open: boolean; onClose: () => void; items: Item[]; label: string; className?: string
  head?: ReactNode; foot?: ReactNode; align?: 'start' | 'end'
}) {
  const shown = useLeave(open)
  const ref = useRef<HTMLDivElement>(null)
  const [sub, setSub] = useState<number | null>(null)
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  useEffect(() => { if (!open) setSub(null) }, [open])
  useLayoutEffect(() => {
    if (!shown.item) return
    const place = () => {
      const a = anchor.current, p = ref.current
      if (!a || !p) return
      const r = a.getBoundingClientRect(), w = p.offsetWidth, h = p.offsetHeight
      const vw = window.innerWidth, vh = window.innerHeight
      const below = vh - r.bottom - 8, above = r.top - 8
      const up = h + 6 > below && above > below
      p.style.top = `${up ? Math.max(8, r.top - 6 - h) : Math.max(8, Math.min(vh - 8 - h, r.bottom + 6))}px`
      const left = align === 'end' ? r.right - w : r.left
      p.style.left = `${Math.min(Math.max(8, left), vw - 8 - w)}px`
      p.style.transformOrigin = `${align === 'end' ? 'right' : 'left'} ${up ? 'bottom' : 'top'}`
    }
    place()
    if (!open) return
    const down = (e: PointerEvent) => {
      const tg = e.target as Node
      if (!ref.current?.contains(tg) && !anchor.current?.contains(tg)) close.current()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close.current(); anchor.current?.focus() }
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key, true)
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[role^=menuitem]:not(:disabled)')?.focus({ preventScroll: true }))
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [open, shown.item, anchor, align])
  if (!shown.item) return null
  return createPortal(
    <div ref={ref} className={'mn ' + className + (shown.leaving ? ' leaving' : '')} role="menu" aria-label={label}>
      {head}
      <List items={items} onDone={onClose} sub={sub} setSub={setSub} />
      {foot && <div className="mn-foot">{foot}</div>}
    </div>,
    document.body,
  )
}

const SEARCH_FROM = 12

function List({ items: all, onDone, sub, setSub, back }: {
  items: Item[]; onDone: () => void; sub: number | null; setSub: (i: number | null) => void; back?: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  // a long submenu (models, projects) gets a search box on top
  const [q, setQ] = useState('')
  const searchable = !!back && all.filter((x) => !x.sep).length > SEARCH_FROM
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const items = !words.length ? all : all.filter((x) => {
    if (x.sep) return false
    const hay = (x.text ?? (typeof x.label === 'string' ? x.label : '')).toLowerCase()
    return words.every((w) => hay.includes(w))
  })
  const onKey = (e: React.KeyboardEvent) => {
    const all = [...(box.current?.querySelectorAll<HTMLElement>(':scope > [role^=menuitem]:not(:disabled)') ?? [])]
    const i = all.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopPropagation()
      all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
    } else if (e.key === 'ArrowLeft' && back) { e.preventDefault(); e.stopPropagation(); back() }
  }
  return (
    <div ref={box} className={'mn-list' + (searchable ? ' long' : '')} onKeyDown={onKey}>
      {searchable && <input className="mn-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search…')} aria-label={t('Search')}
        autoFocus onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); (box.current?.querySelector(':scope > .mn-row > [role^=menuitem]') as HTMLElement | null)?.focus() } }} />}
      {searchable && !items.length && <div className="mn-empty">{t('Nothing matches')}</div>}
      {items.map((it, i) => {
        if (it.sep) return <div key={'s' + i} className="mn-sep" role="separator" />
        const open = sub === i
        return (
          <div key={it.key ?? i} className="mn-row" onPointerEnter={() => setSub(it.sub ? i : null)}>
            <button type="button" role={it.checked != null ? 'menuitemradio' : 'menuitem'} aria-checked={it.checked ?? undefined}
              aria-haspopup={it.sub ? 'menu' : undefined} aria-expanded={it.sub ? open : undefined}
              className={'mn-i' + (it.danger ? ' danger' : '') + (open ? ' open' : '') + (it.hint ? ' two' : '')} disabled={it.disabled}
              onClick={() => { if (it.sub) { setSub(open ? null : i); return } it.onSelect?.(); if (!it.keep) onDone() }}
              onKeyDown={(e) => { if (it.sub && (e.key === 'ArrowRight' || e.key === 'Enter')) { e.preventDefault(); setSub(i); requestAnimationFrame(() => (e.currentTarget.parentElement?.querySelector('.mn-sub [role^=menuitem]') as HTMLElement | null)?.focus()) } }}>
              {it.icon && <span className="mn-ic">{it.icon}</span>}
              <span className="mn-l">
                <span className="mn-t">{it.label}</span>
                {it.hint && <span className="mn-h">{it.hint}</span>}
              </span>
              {it.value != null && <span className="mn-v">{it.value}</span>}
              {it.checked && <Check size={14} strokeWidth={2} className="mn-ck" />}
              {it.sub && <ChevronRight size={14} strokeWidth={1.8} className="mn-chev" />}
            </button>
            {open && it.sub && (
              <div className="mn mn-sub" role="menu">
                <List items={it.sub} onDone={onDone} sub={null} setSub={() => {}}
                  back={() => { setSub(null); (box.current?.querySelectorAll<HTMLElement>(':scope > .mn-row > [role^=menuitem]')[i])?.focus() }} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** A dialog over the page: a title with a close button, the body, and the buttons at the foot. It scales in and out
 *  (motion.ts); Escape and a click on the dimmed page close it. */
export function Dialog({ open, onClose, title, sub, children, foot, wide, className = '' }: {
  open: boolean; onClose: () => void; title: ReactNode; sub?: ReactNode; children?: ReactNode; foot?: ReactNode; wide?: boolean; className?: string
}) {
  const shown = useLeave(open)
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close.current() } }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [open])
  if (!shown.item) return null
  return createPortal(
    <div className={'modal-wrap' + (shown.leaving ? ' leaving' : '')} onPointerDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={'modal dlg' + (wide ? ' wide' : '') + (className ? ' ' + className : '')} role="dialog" aria-modal="true">
        <div className="dlg-h">
          <div className="dlg-ht">
            <h2 className="dlg-t">{title}</h2>
            {sub && <p className="dlg-s">{sub}</p>}
          </div>
          <button type="button" className="icon-btn sm dlg-x" onClick={onClose} aria-label={t('Close')}><X size={16} strokeWidth={1.6} /></button>
        </div>
        {children != null && <div className="dlg-b">{children}</div>}
        {foot && <div className="dlg-f">{foot}</div>}
      </div>
    </div>,
    document.body,
  )
}
