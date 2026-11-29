/** The "you are here" mark of a row of choices (a segmented control, underline tabs, the sidebar's pages) is one piece
 *  that glides from the old choice to the new one, instead of one lighting up and another going dark.
 *
 *  It works on the markup the app already has: a container (.seg, .tabs, the sidebar's nav) whose chosen child has the class
 *  `on`. The container gets `glide` and draws the mark itself (its ::before, see "glide" in index.css), placed from
 *  --g-x/--g-y/--g-w/--g-h. A change of the chosen child moves the mark on a spring; a change of size (the sidebar
 *  folding, a window resize) puts it in place at once, so it never trails behind its row. */

const SEL = '.seg, .tabs, nav.nav'   // nav.nav: the avatar's size class is also "nav"
const watched = new WeakSet<HTMLElement>()
let ro: ResizeObserver | null = null

function place(c: HTMLElement, animate: boolean) {
  if (!c.isConnected) { ro?.unobserve(c); watched.delete(c); return }
  if (!watched.has(c)) {
    watched.add(c)
    ro?.observe(c)
    c.classList.add('glide')
    animate = false
  }
  // one choice on: the mark shows it. None, or several (a row of toggles), and each one shows its own state
  const ons = c.querySelectorAll<HTMLElement>(':scope > .on')
  const on = ons.length === 1 ? ons[0] : null
  if (!on || !on.offsetWidth) { c.classList.add('g-none'); return }
  // the first placement after there was none doesn't fly in from where the mark last was
  const still = !animate || c.classList.contains('g-none')
  c.classList.toggle('g-still', still)
  c.classList.remove('g-none')
  const s = c.style
  s.setProperty('--g-x', on.offsetLeft + 'px')
  s.setProperty('--g-y', on.offsetTop + 'px')
  s.setProperty('--g-w', on.offsetWidth + 'px')
  s.setProperty('--g-h', on.offsetHeight + 'px')
}

const due = new Map<HTMLElement, boolean>()
let frame = 0
function schedule(c: HTMLElement, animate: boolean) {
  due.set(c, (due.get(c) ?? false) || animate)
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0
    const list = [...due]
    due.clear()
    for (const [el, a] of list) place(el, a)
  })
}

function scan(root: Element) {
  if (root.matches(SEL)) schedule(root as HTMLElement, false)
  root.querySelectorAll<HTMLElement>(SEL).forEach((c) => schedule(c, false))
}

export function installGlide() {
  if (ro || typeof ResizeObserver === 'undefined') return
  ro = new ResizeObserver((entries) => { for (const e of entries) place(e.target as HTMLElement, false) })
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'attributes') {
        const el = m.target as HTMLElement
        // React rewrote the container's own class (a prop changed) and took `glide` with it
        if (el.matches(SEL) && !el.classList.contains('glide')) { watched.delete(el); schedule(el, false) }
        const p = el.parentElement
        if (p?.matches(SEL)) schedule(p, true)
      } else {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue
          const el = n as Element
          const p = el.parentElement
          if (p?.matches(SEL)) schedule(p, true)    // a choice added or swapped in (React keyed rows)
          if (el.firstElementChild) scan(el)
          else if (el.matches(SEL)) schedule(el as HTMLElement, false)
        }
      }
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
  scan(document.body)
}
