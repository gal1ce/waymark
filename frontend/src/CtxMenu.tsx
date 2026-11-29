import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/** Context menu kept inside the viewport; it scales in from the point that was clicked, and back into it when it
 *  closes (`leaving`, see motion.ts). */
export default function CtxMenu({ x, y, leaving, children }: { x: number; y: number; leaving?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth, h = el.offsetHeight
    setPos({
      left: x + w + 8 > window.innerWidth ? Math.max(8, x - w) : x,
      top: y + h + 8 > window.innerHeight ? Math.max(8, y - h) : y,
    })
  }, [x, y])
  useEffect(() => { ref.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true }) }, [])
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
  return (
    <div ref={ref} className={'ctxmenu' + (leaving ? ' leaving' : '')} role="menu" onKeyDown={onKey}
      style={{ left: pos.left, top: pos.top, transformOrigin: `${x - pos.left}px ${y - pos.top}px` }}>
      {children}
    </div>
  )
}
