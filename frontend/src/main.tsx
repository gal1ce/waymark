import { Component, StrictMode, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import './index.css'
import './design.css'
import './theme.css'
import './pages.css'
import App from './App.tsx'
import { Offline, PairScreen } from './Tablet.tsx'
import { api } from './api.ts'
import { installGlide } from './glide.ts'
import { installFit } from './fit.ts'

/** On a tablet (Waymark reached over the network, backend app/lan.py) the app opens only once the device is paired;
 *  on the computer itself this is one quick request and then the app. */
function Root() {
  const [st, setSt] = useState<'check' | 'app' | 'pair' | 'offline'>('check')
  const check = () => {
    api.lanMe().then((m) => setSt(m.lan && !m.paired ? 'pair' : 'app'))
      // the computer itself always answers; a tablet whose computer is asleep doesn't
      .catch(() => setSt(['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? 'app' : 'offline'))
  }
  useEffect(check, [])
  if (st === 'check') return null
  if (st === 'pair') return <PairScreen />
  if (st === 'offline') return <Offline retry={() => { setSt('check'); check() }} />
  return <App />
}

/** A part of the page that throws doesn't leave a blank window: this says what broke and offers a reload. */
class Crash extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    const e = this.state.error
    if (!e) return this.props.children
    const tr = (localStorage.getItem('ctu.lang') ?? navigator.language).startsWith('tr')
    return (
      <div className="crash">
        <h1>{tr ? 'Bir şey bozuldu' : 'Something broke'}</h1>
        <p>{tr ? 'Sayfanın bir parçası hata verdi. Yeniden yüklemek genelde düzeltir; Waymark yeni güncellendiyse onu da yeniden başlat.'
          : 'A part of the page failed. Reloading usually fixes it; if Waymark was just updated, restart it too.'}</p>
        <pre>{e.message}</pre>
        <button className="btn primary" onClick={() => location.reload()}>{tr ? 'Yeniden yükle' : 'Reload'}</button>
      </div>
    )
  }
}

// installed on a tablet's home screen (manifest.webmanifest): the page knows, for the full-screen button and spacing
if (matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches) document.documentElement.classList.add('installed')

// Full screen on a phone or tablet takes the whole screen (class "is-full", index.css): the browser may still report
// the hidden system bars' room as safe-area insets, which left an empty band at the top and the bottom, and 100dvh
// can stop short of the screen there; in full screen there is no browser bar, so the page's plain 100% is the screen.
{
  const fsMode = matchMedia('(display-mode: fullscreen)')
  const sync = () => document.documentElement.classList.toggle('is-full', !!document.fullscreenElement || fsMode.matches)
  sync()
  document.addEventListener('fullscreenchange', sync)
  fsMode.addEventListener('change', sync)
}

installGlide()
installFit()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Crash><Root /></Crash>
  </StrictMode>,
)
