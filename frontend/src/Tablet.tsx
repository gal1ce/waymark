import { useEffect, useRef, useState } from 'react'
import { encode } from 'uqr'
import { Check, Copy, House, Laptop, Maximize, Minimize, Monitor, MoonStar, Smartphone, Tablet as TabletIcon, PencilLine, QrCode, RefreshCw, Router, ShieldCheck, TabletSmartphone, Trash2, Wifi, WifiOff } from 'lucide-react'
import type { Ctx } from './App'
import { BrandMark } from './App'
import { api, ApiError, type LanStatus } from './api'
import { t, tx } from './i18n'
import { Switch } from './controls'
import { busyProps, useBusy } from './interact'
import { Grid, Group } from './settingsui'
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

/** the device's icon, from the kind its name starts with (lan.device_name; a renamed one keeps the tablet) */
const DevIcon = ({ name }: { name: string }) => /\b(PC|Mac)\b/.test(name) ? <Monitor size={20} strokeWidth={1.5} />
  : /phone|iPhone/i.test(name) ? <Smartphone size={20} strokeWidth={1.5} /> : <TabletIcon size={20} strokeWidth={1.5} />

/** a device that sent anything in the last two and a half minutes is open on it now (the app pings every 30 s) */
const online = (iso: string) => Date.now() - new Date(iso).getTime() < 150_000

/** The computer and the tablet, joined by a line that moves while network access is on. */
function LinkArt({ on }: { on: boolean }) {
  return (
    <div className={'lan-art' + (on ? ' on' : '')} aria-hidden>
      <span className="lan-art-d"><Laptop size={26} strokeWidth={1.4} /></span>
      <span className="lan-art-l"><i /><i /><i /><i /><i /></span>
      <span className="lan-art-d"><TabletSmartphone size={26} strokeWidth={1.4} /></span>
    </div>
  )
}

/** Settings → Tablet, on the computer. */
export function TabletSection({ ctx }: { ctx: Ctx }) {
  const [s, setS] = useState<LanStatus | null>(null)
  const [busy, run] = useBusy()
  const [left, setLeft] = useState(0)
  const [naming, setNaming] = useState<{ id: string; name: string } | null>(null)
  /** a device that paired while this page was open: its card says so for a while */
  const [fresh, setFresh] = useState<string | null>(null)
  const known = useRef<Set<string> | null>(null)
  const take = (r: LanStatus) => {
    const ids = new Set(r.devices.map((d) => d.id))
    if (known.current) { const n = r.devices.find((d) => !known.current!.has(d.id)); if (n) { setFresh(n.id); setTimeout(() => setFresh((f) => (f === n.id ? null : f)), 8000) } }
    known.current = ids
    setS(r)
  }
  const load = () => api.lan().then(take).catch((e) => setS((x) => x ?? { on: false, port: 0, running: false, error: e instanceof ApiError ? e.message : String(e), addresses: [], pairing: null, devices: [], local: false }))
  useEffect(() => { load() }, [ctx.version])
  // "online" goes stale: look again every half minute while the page is open
  useEffect(() => { const i = setInterval(load, 30000); return () => clearInterval(i) }, [])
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
  const toggle = (on: boolean) => run(async () => { const r = await ctx.run(api.lanSet(on)); if (r) take(r) })
  const code = () => run(async () => { const r = await ctx.run(api.lanCode()); if (r) take(r) })
  const forget = async (id: string, name: string) => {
    const ok = await ctx.confirm({ title: t('Remove “{name}”?', { name }), body: t('It can no longer open Waymark until it is paired again.'), action: t('Remove'), danger: true })
    if (ok) { const r = await ctx.run(api.lanForget(id)); if (r) take(r) }
  }
  const rename = async () => {
    if (!naming) return
    const r = await ctx.run(api.lanRename(naming.id, naming.name))
    if (r) take(r)
    setNaming(null)
  }
  const live = s.devices.filter((d) => online(d.seen)).length
  const failed = s.on && !s.running

  return (
    <div className="lan">
      <section className={'lan-hero' + (s.running ? ' on' : '') + (failed ? ' bad' : '')}>
        <LinkArt on={s.running} />
        <div className="lan-hero-b">
          <h2>{s.running ? t('Network access is on') : failed ? t('Network access couldn\'t start') : t('Network access is off')}</h2>
          {s.running ? (
            <p className="lan-hero-s">
              {base ? <CopyText text={base} /> : <span className="lan-warn">{t('No network found')}</span>}
              <span className="lan-pill">{live ? <><i className="lan-dot" />{t('{n} open now', { n: live })}</> : s.devices.length ? t('{n} paired', { n: s.devices.length }) : t('No device paired yet')}</span>
            </p>
          ) : (
            <p>{failed ? (s.error ? tx(s.error) : '') : t('Turn it on to open Waymark from a tablet or phone on the same Wi-Fi, with the same plan, notes and coach. Nothing can reach it until a device is paired with a code from this page.')}</p>
          )}
          {s.running && !host && <p className="lan-warn">{t('This computer isn\'t on a Wi-Fi or cable network right now. Connect it, then come back to this page.')}</p>}
        </div>
        <div className="lan-hero-c">
          {failed
            ? <button type="button" className="btn sm" {...busyProps(busy)} onClick={() => toggle(true)}><RefreshCw size={14} strokeWidth={1.6} /><span>{t('Try again')}</span></button>
            : <Switch checked={s.on} onChange={toggle} disabled={busy} label={t('Network access')} />}
        </div>
      </section>

      {s.running && base && (
        <Group title={t('Pair a device')} note={t('Once on each tablet or phone, on the same Wi-Fi as this computer.')}>
          <div className="lan-pair">
            <ol className="lan-steps">
              <li>
                <span className="lan-step-n">1</span>
                <div><b>{t('Open Waymark on the tablet')}</b><p>{t('Scan the QR code with the camera, or type this address into Chrome:')}</p><CopyText text={base} /></div>
              </li>
              <li>
                <span className="lan-step-n">2</span>
                <div><b>{t('Type the code')}</b><p>{t('If the tablet asks for one, the 6 digits beside these steps. Scanning the QR code skips this.')}</p></div>
              </li>
              <li>
                <span className="lan-step-n">3</span>
                <div><b>{t('Keep it on the home screen')}</b><p>{t('Chrome’s menu (⋮) → “Add to Home screen”. In the app, the full-screen button at the top right hides the browser’s bars.')}</p></div>
              </li>
            </ol>
            {s.pairing && link ? (
              <div className="lan-code">
                <div className="lan-qr"><Qr text={link} size={176} /></div>
                <div className="lan-digits mono" aria-label={t('Pairing code {c}', { c: s.pairing.code.split('').join(' ') })}>
                  {s.pairing.code.slice(0, 3)}<span>{s.pairing.code.slice(3)}</span>
                </div>
                <div className="lan-time" aria-hidden><span style={{ width: `${(100 * left) / 600}%` }} /></div>
                <div className="lan-left">{t('Works once, for {m}:{s} more', { m: Math.floor(left / 60), s: String(left % 60).padStart(2, '0') })}</div>
                <button type="button" className="btn ghost sm" {...busyProps(busy)} onClick={code}><RefreshCw size={14} strokeWidth={1.6} /><span>{t('New code')}</span></button>
              </div>
            ) : (
              <div className="lan-code empty">
                <div className="lan-qr ghost"><QrCode size={40} strokeWidth={1.2} /></div>
                <p>{t('A code works once and for 10 minutes.')}</p>
                <button type="button" className="btn primary sm" {...busyProps(busy)} onClick={code}><span>{t('Show a pairing code')}</span></button>
              </div>
            )}
          </div>
          {s.addresses.length > 1 && <p className="lan-alt">{t('If that address doesn\'t open, try: {list}', { list: s.addresses.slice(1).map((a) => `http://${a}:${s.port}`).join(' · ') })}</p>}
        </Group>
      )}

      {s.on && (
        <Group title={t('Paired devices')}>
          {s.devices.length ? (
            <ul className="lan-devs">
              {s.devices.map((d) => {
                const on = online(d.seen)
                return (
                  <li key={d.id} className={'lan-dev' + (fresh === d.id ? ' fresh' : '')}>
                    <span className={'lan-dev-i' + (on ? ' on' : '')}><DevIcon name={d.name} /></span>
                    <div className="lan-dev-b">
                      {naming?.id === d.id
                        ? <input className="input sm" autoFocus value={naming.name} maxLength={60} aria-label={t('Device name')}
                            onChange={(e) => setNaming({ id: d.id, name: e.target.value })} onBlur={rename}
                            onKeyDown={(e) => { if (e.key === 'Enter') rename(); if (e.key === 'Escape') setNaming(null) }} />
                        : <b>{d.name}</b>}
                      <span className="lan-dev-s">
                        {fresh === d.id ? <span className="lan-new"><Check size={12} strokeWidth={2.4} />{t('Paired just now')}</span>
                          : on ? <span className="lan-on"><i className="lan-dot" />{t('Open now')}</span>
                          : t('Last seen {b}', { b: ago(d.seen) })}
                        <span className="lan-sep">·</span>{t('paired {a}', { a: longDate(d.paired.slice(0, 10)) })}
                      </span>
                    </div>
                    <span className="lan-dev-acts">
                      <button type="button" className="icon-btn sm" aria-label={t('Rename')} title={t('Rename')} onClick={() => setNaming({ id: d.id, name: d.name })}><PencilLine size={15} strokeWidth={1.6} /></button>
                      <button type="button" className="icon-btn sm lan-rm" aria-label={t('Remove')} title={t('Remove')} onClick={() => forget(d.id, d.name)}><Trash2 size={15} strokeWidth={1.6} /></button>
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : <p className="lan-none">{t('None yet. A device shows up here as soon as it is paired.')}</p>}
        </Group>
      )}

      {s.on && (
        <Group title={t('Good to know')}>
          <div className="lan-tips">
            <div><span><MoonStar size={17} strokeWidth={1.6} /></span><b>{t('Keep this computer awake')}</b><p>{t('The tablet works while Waymark runs here and the computer isn\'t asleep. While this is on, Waymark doesn\'t stop when its tabs close.')}</p></div>
            <div><span><ShieldCheck size={17} strokeWidth={1.6} /></span><b>{t('Firewall')}</b><p>{t('Windows or macOS may ask once whether Waymark may use the network: allow it on private (home) networks only.')}</p></div>
            <div><span><Router size={17} strokeWidth={1.6} /></span><b>{t('A new address')}</b><p>{t('If the router gives this computer a new address, tablets are paired again. A fixed address in the router\'s settings avoids that.')}</p></div>
            <div><span><House size={17} strokeWidth={1.6} /></span><b>{t('Only at home')}</b><p>{t('The connection isn\'t encrypted, like most home devices. Use it on a Wi-Fi you trust, not in a café.')}</p></div>
          </div>
        </Group>
      )}
    </div>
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
