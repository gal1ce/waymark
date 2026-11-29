/** Every popup stays on the screen.
 *
 *  Most of the app's popups are placed by CSS beside what opened them (a menu under its button, a submenu beside its
 *  line, a style panel over the board), which knows nothing of the window's edges: near an edge they ran off it.
 *  This watches for popups as they appear and, once they are laid out, moves them back inside the window with the
 *  `translate` property (which adds to their own placement and to the `transform` their entrance animates). A popup
 *  taller than the window gets the window's height and scrolls. A submenu that would leave the right edge opens to the
 *  left of its menu instead (class `flip`), so it never covers the menu it belongs to.
 *
 *  Popups that place themselves in the window already (controls.tsx Popover, menus.tsx Menu, CtxMenu, the draggable
 *  Ask popup) aren't watched: a nudge would fight their own placement. */

const SEL = ['.mn-sub', '.pop', '.ctl-list-pop', '.clr-pop', '.look-pop', '.tstyle-pop', '.mp-pop', '.glook-pop',
  '.filter-pop', '.st-pop'].join(', ')
const M = 8   // the margin kept from the window's edge

function fit(el: HTMLElement) {
  if (!el.isConnected) return
  const s = el.style
  // measure where the popup's own placement puts it: without the last nudge
  const was = s.translate
  s.translate = ''
  if (el.classList.contains('mn-sub')) el.classList.remove('flip')
  let r = el.getBoundingClientRect()
  if (!r.width && !r.height) { s.translate = was; return }
  const vw = document.documentElement.clientWidth, vh = window.innerHeight
  if (el.classList.contains('mn-sub') && r.right > vw - M) {
    el.classList.add('flip')
    r = el.getBoundingClientRect()
  }
  // taller than the window: as tall as it can be, and it scrolls
  if (r.height > vh - 2 * M) {
    s.maxHeight = `${vh - 2 * M}px`
    s.overflowY = 'auto'
    r = el.getBoundingClientRect()
  }
  let dx = 0, dy = 0
  if (r.right > vw - M) dx = vw - M - r.right
  if (r.left + dx < M) dx = M - r.left
  if (r.bottom > vh - M) dy = vh - M - r.bottom
  if (r.top + dy < M) dy = M - r.top
  s.translate = dx || dy ? `${Math.round(dx)}px ${Math.round(dy)}px` : ''
}

const seen = new WeakSet<HTMLElement>()
let ro: ResizeObserver | null = null

function watch(el: HTMLElement) {
  if (seen.has(el)) return
  seen.add(el)
  // after layout, and again when its entrance has played (it is measured at full size) or its content changes size
  requestAnimationFrame(() => fit(el))
  el.addEventListener('animationend', () => fit(el), { once: true })
  ro?.observe(el)
}

export function installFit() {
  if (ro || typeof ResizeObserver === 'undefined') return
  ro = new ResizeObserver((es) => {
    for (const e of es) {
      const el = e.target as HTMLElement
      if (!el.isConnected) { ro?.unobserve(el); continue }
      fit(el)
    }
  })
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue
      const el = n as HTMLElement
      if (el.matches(SEL)) watch(el)
      if (el.firstElementChild) el.querySelectorAll<HTMLElement>(SEL).forEach(watch)
    }
  }).observe(document.body, { subtree: true, childList: true })
  window.addEventListener('resize', () => document.querySelectorAll<HTMLElement>(SEL).forEach(fit))
}
