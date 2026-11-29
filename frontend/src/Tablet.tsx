import { useEffect, useRef, useState } from 'react'
import { encode } from 'uqr'
import { Check, Copy, KeyRound, Maximize, Minimize, PencilLine, RefreshCw, TabletSmartphone, Trash2, Wifi, WifiOff } from 'lucide-react'
import type { Ctx } from './App'
import { BrandMark } from './App'
import { api, ApiError, type LanStatus } from './api'
import { t, tx } from './i18n'
import { Switch } from './controls'
import { busyProps, useBusy } from './interact'
import { Grid, Group, Row } from './settingsui'
import { longDate } from './dates'

/* Waymark on a tablet or phone (backend app/lan.py). The computer runs the app; the tablet reaches it over the home
   network once it is paired: Settings → Tablet (on the computer) turns this on and shows a QR code and a 6-digit code,
   and the tablet's first visit shows the pairing screen below. */

/** A QR code drawn as one SVG path: dark squares on a white card, whatever the theme (cameras read it best that way). */
function Qr({ text, size = 196 }: { text: string; size?: number }) {
  const q = encode(text, { ecc: 'M', border: 2 })
  let d = ''
  q.data.forEach((row, y) => row.forEach((on, x) => { if (on) d += `M${x} ${y}h1v1h-1z` }))
  return (
    <svg className="qr" width={size} height={size} viewBox={`0 0 ${q.size} ${q.size}`} role="img" aria-label={t('QR code: {url}', { url: text })} shapeRendering="crispEdges">
      <rect width={q.size} height={q.size} fill="#fff" />
      <path d={d} fill="#111" />
    </svg>
  )
}

function CopyText({ text }: { text: string }) {
  const [ok, setOk] = useState(false)
  return (
    <span className="lan-url">
      <span className="mono">{text}</span>
      <button type="button" className="icon-btn sm" aria-label={t('Copy the address')} title={ok ? t('Copied') : t('Copy the address')}
        onClick={() => navigator.clipboard?.writeText(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1400) }, () => {})}>
        {ok ? <Check size={14} strokeWidth={2} /> : <Copy size={14} strokeWidth={1.7} />}
      </button>
    </span>
  )
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 2) return t('just now')
  if (m < 60) return t('{n} min ago', { n: m })
  if (m < 60 * 24) return t('{n} h ago', { n: Math.round(m / 60) })
  return longDate(iso.slice(0, 10))
}

/** Settings → Tablet, on the computer. */
export function TabletSection({ ctx }: { ctx: Ctx }) {
  const [s, setS] = useState<LanStatus | null>(null)
  const [busy, run] = useBusy()
  const [left, setLeft] = useState(0)
  const [naming, setNaming] = useState<{ id: string; name: string } | null>(null)
  const load = () => api.lan().then(setS).catch((e) => setS((x) => x ?? { on: false, port: 0, running: false, error: e instanceof ApiError ? e.message : String(e), addresses: [], pairing: null, devices: [], local: false }))
  useEffect(() => { load() }, [ctx.version])
  // a device that pairs while this page is open shows up at once (the server sends "lan" on the stream: ctx.version)
  useEffect(() => { if (s?.pairing) setLeft(s.pairing.left) }, [s?.pairing?.code])
  useEffect(() => {
    if (!s?.pairing) return
    const i = setInterval(() => setLeft((x) => { if (x <= 1) { load(); return 0 } return x - 1 }), 1000)
    return () => clearInterval(i)
  }, [s?.pairing?.code])

  if (!s) return null
  if (s.local === false && s.error) return <Grid><Group wide title={t('Tablet')} note={tx(s.error)} /></Grid>
  const host = s.addresses[0]
  const base = host ? `http://${host}:${s.port}` : null
  const link = base && s.pairing ? `${base}/pair?s=${encodeURIComponent(s.pairing.secret)}` : null
  const toggle = (on: boolean) => run(async () => { const r = await ctx.run(api.lanSet(on)); if (r) setS(r) })
  const code = () => run(async () => { const r = await ctx.run(api.lanCode()); if (r) setS(r) })
  const forget = async (id: string, name: string) => {
    const ok = await ctx.confirm({ title: t('Remove “{name}”?', { name }), body: t('It can no longer open Waymark until it is paired again.'), action: t('Remove'), danger: true })
    if (ok) { const r = await ctx.run(api.lanForget(id)); if (r) setS(r) }
  }
  const rename = async () => {
    if (!naming) return
    const r = await ctx.run(api.lanRename(naming.id, naming.name))
    if (r) setS(r)
    setNaming(null)
  }

  return (
    <Grid>
      <Group wide title={t('Use Waymark on a tablet or phone')}
        note={t('This computer keeps running Waymark; a tablet on the same Wi-Fi opens it in its browser, with the same plan, notes and coach. Nothing is open to the network until a device is paired with a code from this page.')}>
        <Row label={t('Network access')} hint={s.running ? t('On, port {p}. Turning it off cuts every tablet off at once.', { p: s.port }) : t('Off: Waymark only answers this computer.')}>
          <Switch checked={s.on} onChange={toggle} disabled={busy} label={t('Network access')} />
        </Row>
        {s.on && !s.running && <Row tone="warn" label={t('Network access couldn\'t start')} hint={s.error ? tx(s.error) : undefined}>
          <button type="button" className="btn sm" {...busyProps(busy)} onClick={() => toggle(true)}><RefreshCw size={14} strokeWidth={1.6} /><span>{t('Try again')}</span></button>
        </Row>}
        {s.running && !host && <Row tone="warn" label={t('No network found')} hint={t('This computer isn\'t on a Wi-Fi or cable network right now. Connect it, then come back to this page.')} />}
      </Group>

      {s.running && base && (
        <Group wide title={t('Pair a device')} note={t('Do this once on each tablet or phone. It has to be on the same Wi-Fi as this computer.')}>
          <div className="lan-pair">
            <ol className="lan-steps">
              <li>{t('On the tablet, scan the code with the camera, or open this address in Chrome:')} <CopyText text={base} /></li>
              <li>{t('If it asks for a code, type the 6 digits shown here.')}</li>
              <li>{t('In Chrome\'s menu (⋮), choose “Add to Home screen” for an icon of its own. The full-screen button at the top right hides the browser\'s bars, and stays on next time.')}</li>
            </ol>
            {s.pairing && link ? (
              <div className="lan-code">
                <Qr text={link} />
                <div className="lan-digits mono" aria-label={t('Pairing code {c}', { c: s.pairing.code.split('').join(' ') })}>
                  {s.pairing.code.slice(0, 3)}<span>{s.pairing.code.slice(3)}</span>
                </div>
                <div className="lan-left">{t('Works once, for {m}:{s} more', { m: Math.floor(left / 60), s: String(left % 60).padStart(2, '0') })}</div>
                <button type="button" className="btn ghost sm" {...busyProps(busy)} onClick={code}><RefreshCw size={14} strokeWidth={1.6} /><span>{t('New code')}</span></button>
              </div>
            ) : (
              <div className="lan-code empty">
                <KeyRound size={22} strokeWidth={1.5} />
                <p>{t('A code works once and for 10 minutes.')}</p>
                <button type="button" className="btn primary sm" {...busyProps(busy)} onClick={code}><span>{t('Show a pairing code')}</span></button>
              </div>
            )}
          </div>
          {s.addresses.length > 1 && <p className="lan-alt">{t('If that address doesn\'t open, try: {list}', { list: s.addresses.slice(1).map((a) => `http://${a}:${s.port}`).join(' · ') })}</p>}
        </Group>
      )}

      {s.on && (
        <Group wide title={t('Paired devices')} note={s.devices.length ? undefined : t('None yet.')}>
          {s.devices.map((d) => (
            <Row key={d.id} label={naming?.id === d.id
              ? <input className="input sm" autoFocus value={naming.name} maxLength={60} aria-label={t('Device name')}
                  onChange={(e) => setNaming({ id: d.id, name: e.target.value })} onBlur={rename}
                  onKeyDown={(e) => { if (e.key === 'Enter') rename(); if (e.key === 'Escape') setNaming(null) }} />
              : <span className="lan-dev"><TabletSmartphone size={16} strokeWidth={1.6} />{d.name}</span>}
              hint={t('Paired {a} · last seen {b}', { a: longDate(d.paired.slice(0, 10)), b: ago(d.seen) })}>
              <span className="lan-dev-acts">
                <button type="button" className="icon-btn sm" aria-label={t('Rename')} title={t('Rename')} onClick={() => setNaming({ id: d.id, name: d.name })}><PencilLine size={15} strokeWidth={1.6} /></button>
                <button type="button" className="btn danger sm" onClick={() => forget(d.id, d.name)}><Trash2 size={14} strokeWidth={1.6} /><span>{t('Remove')}</span></button>
              </span>
            </Row>
          ))}
        </Group>
      )}

      {s.on && (
        <Group wide title={t('Good to know')}>
          <Row label={t('Keep this computer awake')} hint={t('The tablet works only while Waymark runs here and the computer isn\'t asleep. While network access is on, Waymark doesn\'t stop by itself when its tabs are closed.')} />
          <Row label={t('Firewall')} hint={t('The first time, Windows or macOS may ask whether Waymark may use the network: allow it on private networks (home), not public ones.')} />
          <Row label={t('A new address')} hint={t('If the router gives this computer a new address, the address above changes and each tablet is paired again. Giving the computer a fixed address in the router\'s settings avoids that.')} />
          <Row label={t('Only at home')} hint={t('The connection isn\'t encrypted, like most devices on a home network. Use it on a Wi-Fi you trust, not in a café.')} />
        </Group>
      )}
    </Grid>
  )
}

/** The tablet's first visit: Waymark answers only once this device is paired. */
export function PairScreen() {
  const [code, setCode] = useState('')
  const [err, setErr] = useState<string | null>(() => new URLSearchParams(location.search).get('pair') === 'expired'
    ? t('That pairing link ran out or was used already. Show a new code on the computer: Settings → Tablet.') : null)
  const [busy, run] = useBusy()
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => { document.title = t('Pair this device') + ' · Waymark' }, [])
  const send = (c: string) => run(async () => {
    try {
      await api.lanPair(c)
      location.replace('/')
    } catch (e) {
      setErr(e instanceof ApiError ? tx(e.message) : t('The computer can\'t be reached. Is Waymark running on it?'))
      setCode('')
      box.current?.focus()
    }
  })
  return (
    <div className="pair-screen">
      <div className="pair-card">
        <BrandMark className="pair-mark" />
        <h1>{t('Pair this device')}</h1>
        <p>{t('On the computer that runs Waymark, open Settings → Tablet and turn on network access. Then scan the QR code shown there, or type its 6-digit code:')}</p>
        <form onSubmit={(e) => { e.preventDefault(); if (code.length === 6) send(code) }}>
          <input ref={box} className="pair-input mono" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6} autoFocus
            value={code} aria-label={t('Pairing code')} placeholder="000000"
            onChange={(e) => { const v = e.target.value.replace(/\D/g, '').slice(0, 6); setCode(v); setErr(null); if (v.length === 6) send(v) }} />
          <button type="submit" className="btn primary lg" {...busyProps(busy)} disabled={busy || code.length !== 6}>{t('Pair')}</button>
        </form>
        {err && <p className="pair-err" role="alert">{err}</p>}
        <p className="pair-foot"><Wifi size={14} strokeWidth={1.6} />{t('The tablet and the computer need to be on the same Wi-Fi.')}</p>
      </div>
    </div>
  )
}

/** Shown instead of the app when the computer stopped answering (asleep, Waymark closed, another Wi-Fi). */
export function Offline({ retry }: { retry: () => void }) {
  return (
    <div className="pair-screen">
      <div className="pair-card">
        <WifiOff size={36} strokeWidth={1.4} className="pair-mark" />
        <h1>{t('The computer isn\'t answering')}</h1>
        <p>{t('Waymark runs on your computer. Check that it is on and awake, that Waymark is running, and that this device is on the same Wi-Fi.')}</p>
        <button type="button" className="btn primary lg" onClick={retry}><RefreshCw size={16} strokeWidth={1.6} /><span>{t('Try again')}</span></button>
      </div>
    </div>
  )
}

const FULL = 'ctu.full'
const fsOk = () => typeof document !== 'undefined' && document.fullscreenEnabled && !matchMedia('(display-mode: fullscreen)').matches

/** The whole app full screen, for a tablet: the browser's bars go away. Browsers only allow it from a tap, so a chosen
 *  full screen comes back on the first tap after the page reloads (the choice is kept on the device). */
export function useAppFullscreen(): [boolean, () => void, boolean] {
  const [on, setOn] = useState(() => !!document.fullscreenElement)
  useEffect(() => {
    const ch = () => setOn(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', ch)
    let again: ((e: Event) => void) | null = null
    let want = false
    try { want = localStorage.getItem(FULL) === '1' } catch { /* private mode */ }
    if (want && fsOk() && !document.fullscreenElement) {
      again = (e: Event) => {
        if ((e.target as HTMLElement).closest?.('.app-full')) return   // the button itself decides
        document.documentElement.requestFullscreen?.().catch(() => {})
        if (again) window.removeEventListener('pointerup', again, true)
        again = null
      }
      window.addEventListener('pointerup', again, true)
    }
    return () => { document.removeEventListener('fullscreenchange', ch); if (again) window.removeEventListener('pointerup', again, true) }
  }, [])
  const toggle = () => {
    const next = !document.fullscreenElement
    try { localStorage.setItem(FULL, next ? '1' : '0') } catch { /* private mode */ }
    if (next) document.documentElement.requestFullscreen?.().catch(() => {})
    else document.exitFullscreen?.().catch(() => {})
  }
  return [on, toggle, fsOk()]
}

export function FullscreenButton() {
  const [on, toggle, ok] = useAppFullscreen()
  if (!ok) return null
  return (
    <button type="button" className="icon-btn app-full" onClick={toggle} aria-pressed={on} aria-label={on ? t('Leave full screen') : t('Full screen')} title={on ? t('Leave full screen') : t('Full screen')}>
      {on ? <Minimize size={17} strokeWidth={1.6} /> : <Maximize size={17} strokeWidth={1.6} />}
    </button>
  )
}
