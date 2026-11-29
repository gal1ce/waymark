import { useEffect, useRef } from 'react'
import { reducedMotion } from './motion'

/** The temporary chat's mark: a small ghost, drawn in the line style of the other icons. It is alive in a quiet way:
 *  its eyes follow the pointer while it moves nearby, wander off to a side now and then when nothing happens, and it
 *  blinks every few seconds. `on` (a temporary chat is open) fills it in. All of it is done on the SVG nodes directly,
 *  so it never re-renders, and it holds still when the system asks for less motion. */
export function Ghost({ size = 16, on = false }: { size?: number; on?: boolean }) {
  const eyes = useRef<SVGGElement>(null)
  useEffect(() => {
    const g = eyes.current
    if (!g || reducedMotion()) return
    let look = { x: 0, y: 0 }, at = { x: 0, y: 0 }
    let lastMove = 0, raf = 0, blinkT = 0, wanderT = 0, wanderLoop = 0
    const svg = g.ownerSVGElement!
    const aim = (x: number, y: number) => {
      const r = svg.getBoundingClientRect()
      const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height * 0.45)
      const d = Math.hypot(dx, dy) || 1
      const k = Math.min(1, d / 120)          // close to it the eyes move less far
      look = { x: (dx / d) * 1.5 * k, y: (dy / d) * 1.1 * k }
    }
    const move = (e: PointerEvent) => { lastMove = performance.now(); aim(e.clientX, e.clientY); go() }
    const go = () => { if (!raf) raf = requestAnimationFrame(step) }
    const step = () => {
      raf = 0
      // nothing moved for a while: back to the middle
      if (performance.now() - lastMove > 2500 && !wanderT) look = { x: 0, y: 0 }
      at = { x: at.x + (look.x - at.x) * 0.25, y: at.y + (look.y - at.y) * 0.25 }
      g.setAttribute('transform', `translate(${at.x.toFixed(2)} ${at.y.toFixed(2)})`)
      if (Math.abs(look.x - at.x) + Math.abs(look.y - at.y) > 0.02) go()
    }
    const blink = () => {
      g.classList.add('blink')
      window.setTimeout(() => g.classList.remove('blink'), 140)
      // now and then a double blink
      if (Math.random() < 0.2) window.setTimeout(() => { g.classList.add('blink'); window.setTimeout(() => g.classList.remove('blink'), 120) }, 260)
      blinkT = window.setTimeout(blink, 2600 + Math.random() * 4200)
    }
    const wander = () => {
      if (performance.now() - lastMove > 2500) {
        const a = Math.random() * Math.PI * 2
        look = { x: Math.cos(a) * 1.4, y: Math.sin(a) * 0.8 }
        go()
        wanderT = window.setTimeout(() => { wanderT = 0; go() }, 900 + Math.random() * 700)
      }
      wanderLoop = window.setTimeout(wander, 4000 + Math.random() * 5000)
    }
    blinkT = window.setTimeout(blink, 1200 + Math.random() * 2000)
    wanderLoop = window.setTimeout(wander, 3000 + Math.random() * 3000)
    window.addEventListener('pointermove', move, { passive: true })
    return () => {
      window.removeEventListener('pointermove', move)
      cancelAnimationFrame(raf)
      window.clearTimeout(blinkT); window.clearTimeout(wanderT); window.clearTimeout(wanderLoop)
    }
  }, [])
  return (
    <svg className={'ghost' + (on ? ' on' : '')} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path className="ghost-body" d="M5 20V11a7 7 0 0 1 14 0v9l-2.33-1.5-2.34 1.5L12 18.5 9.67 20l-2.34-1.5L5 20Z"
        stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
      <g ref={eyes}>
        <ellipse className="ghost-eye" cx="9.6" cy="11" rx="1.15" ry="1.6" />
        <ellipse className="ghost-eye" cx="14.4" cy="11" rx="1.15" ry="1.6" />
      </g>
    </svg>
  )
}
