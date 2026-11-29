import { useEffect, useId, useRef, useState } from 'react'
import { useReduced, type NixMood } from './Scenery'

/* Waymark-chan, the coach's mascot. She is a set of drawn poses (public/girl; the drawings and the script that turns
   them into these frames are in docs/mascot/girl), all aligned so the face sits in the same place in every frame. She
   changes pose with what is going on: she waves hello when the page opens and now and then while you idle, leans in
   to look at the box while you type, puts a hand to her chin while the coach thinks, and cheers when clicked. A small
   squash hides each swap; she breathes and blinks in between. Coordinates are in the frames' own pixels (1024 square). */

type Pose = 'idle' | 'wave' | 'think' | 'look' | 'cheer'
const BLINKS: Record<Pose, boolean> = { idle: true, wave: true, think: true, look: true, cheer: false }
const VIEW = { x: 212, y: 36, w: 640, h: 600 }        // head to hips: the bottom fades into the greeting below
const src = (name: string) => `/girl/${name}.webp`

export function WayChan({ mood = 'idle', size }: { mood?: NixMood; size?: number }) {
  const id = useId().replace(/:/g, '')
  const reduce = useReduced()
  const [blink, setBlink] = useState(false)
  const [cheer, setCheer] = useState(0)
  const [wave, setWave] = useState(true)               // hello when she first appears
  const loaded = useRef(false)

  // every frame is fetched once up front, so a swap never shows an empty frame
  useEffect(() => {
    if (loaded.current) return
    loaded.current = true
    for (const p of Object.keys(BLINKS) as Pose[]) {
      new Image().src = src(p)
      if (BLINKS[p]) new Image().src = src(p + '-blink')
    }
  }, [])
  // the hello wave ends, and comes back now and then while nothing happens
  useEffect(() => {
    if (wave) { const t = window.setTimeout(() => setWave(false), 2200); return () => window.clearTimeout(t) }
    if (reduce || mood !== 'idle') return
    const t = window.setTimeout(() => setWave(true), 25000 + Math.random() * 20000)
    return () => window.clearTimeout(t)
  }, [wave, mood, reduce])
  useEffect(() => {
    if (!cheer) return
    const t = window.setTimeout(() => setCheer(0), 1600)
    return () => window.clearTimeout(t)
  }, [cheer])
  useEffect(() => {
    if (reduce) return
    let t = 0
    const next = () => {
      t = window.setTimeout(() => {
        setBlink(true); window.setTimeout(() => setBlink(false), 130)
        if (Math.random() < 0.25) window.setTimeout(() => { setBlink(true); window.setTimeout(() => setBlink(false), 120) }, 260)
        next()
      }, 2400 + Math.random() * 3600)
    }
    next()
    return () => window.clearTimeout(t)
  }, [reduce])

  const pose: Pose = cheer ? 'cheer' : mood === 'think' ? 'think' : mood === 'look' ? 'look' : wave ? 'wave' : 'idle'
  const frame = blink && BLINKS[pose] ? pose + '-blink' : pose
  return (
    <svg className={`waychan pose-${pose}`} viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.w} ${VIEW.h}`}
      style={size ? { width: size } : undefined} aria-hidden="true" onClick={() => setCheer((c) => c + 1)}>
      <defs>
        {/* only the bottom fades; above and beside the view she may reach out of it (arms up, a hop), the svg
            overflows, so the mask covers the whole frame and more */}
        <linearGradient id={`f${id}`} gradientUnits="userSpaceOnUse" x1="0" y1={VIEW.y + VIEW.h * 0.8} x2="0" y2={VIEW.y + VIEW.h}>
          <stop offset="0" stopColor="#fff" /><stop offset="1" stopColor="#000" />
        </linearGradient>
        <mask id={`m${id}`} maskUnits="userSpaceOnUse" x="-200" y="-200" width="1424" height={VIEW.y + VIEW.h + 200}>
          <rect x="-200" y="-200" width="1424" height={VIEW.y + VIEW.h + 200} fill={`url(#f${id})`} />
        </mask>
      </defs>
      <g mask={`url(#m${id})`}>
        <g className="wc-breathe">
          {/* keyed by pose, so each new pose plays the swap squash once */}
          <g key={pose} className="wc-swap">
            <image href={src(frame)} x="0" y="0" width="1024" height="1024" />
          </g>
        </g>
      </g>
    </svg>
  )
}
