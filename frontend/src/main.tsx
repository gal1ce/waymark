import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import './index.css'
import './design.css'
import App from './App.tsx'
import { Offline, PairScreen } from './Tablet.tsx'
import { api } from './api.ts'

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

// installed on a tablet's home screen (manifest.webmanifest): the page knows, for the full-screen button and spacing
if (matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches) document.documentElement.classList.add('installed')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
