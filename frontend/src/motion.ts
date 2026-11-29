import { useEffect, useState } from 'react'

/** How long things take to leave (--d-exit in index.css): leaving is quicker than arriving. */
export const EXIT_MS = 170
/** A panel's slide (--d-panel): the coach panel stays on screen this long after it is closed, while its column folds. */
export const PANEL_MS = 440

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** Keeps something on screen for `ms` after it is closed, so it can animate out instead of vanishing.
 *  `item` is the value to render (the last one while it leaves); `leaving` says to play the way out. */
export function useLeave<T>(value: T | null | undefined | false, ms = EXIT_MS): { item: T | null; leaving: boolean } {
  const live = value || null
  const [kept, setKept] = useState<T | null>(live)
  useEffect(() => {
    if (live) { setKept(live); return }
    if (reducedMotion()) { setKept(null); return }
    const t = window.setTimeout(() => setKept(null), ms)
    return () => window.clearTimeout(t)
  }, [live, ms])
  return { item: live ?? kept, leaving: !live && kept != null }
}
