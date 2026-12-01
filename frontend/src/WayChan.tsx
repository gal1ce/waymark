import { useEffect, useId, useRef, useState } from 'react'
import { useReduced, type NixMood } from './Scenery'

/* Waymark-chan, the coach's mascot. She is a set of drawn poses (public/girl; the drawings and the script that turns
   them into these frames are in docs/mascot/girl), all aligned so the face sits in the same place in every frame. She
   changes pose with what is going on: she waves hello when she appears and now and then while you idle, leans in to
   look at the box while you type, puts a hand to her chin while the coach thinks, and cheers when clicked; poked
   three times in a row, she folds her arms and sulks for a moment. Outside the coach's page she follows the day from a
   corner (Buddy.tsx), which hands her a pose to hold (`act`). A small squash hides each swap; she breathes and blinks
   in between. Coordinates are in the frames' own pixels (1024 square). */

export type Pose = 'idle' | 'wave' | 'think' | 'look' | 'cheer' | 'meh'
  | 'go' | 'worried' | 'clap' | 'comfort' | 'thumbs' | 'sleep' | 'read'
// whether a pose has a frame with the eyes shut, to blink with (cheer and clap already smile with them shut)
const BLINKS: Record<Pose, boolean> = {
  idle: true, wave: true, think: true, look: true, cheer: false, meh: true,
  go: true, worried: true, clap: false, comfort: true, thumbs: true, sleep: false, read: true,
}
// the poses drawn so far; one not drawn yet stands in with the closest drawn one (asleep: idle with the eyes shut)
const DRAWN = new Set<Pose>(['idle', 'wave', 'think', 'look', 'cheer', 'meh', 'go', 'worried', 'clap', 'comfort', 'thumbs', 'sleep', 'read'])
const STAND_IN: Partial<Record<Pose, Pose>> = { go: 'cheer', worried: 'think', clap: 'cheer', comfort: 'idle', thumbs: 'cheer', read: 'look' }
const POKES = 3, POKE_MS = 1500                         // this many clicks this close together make her sulk
// what of the frame shows: head to hips on the coach's page (the bottom fades into the greeting below), head to waist
// in the corner of the other pages
const VIEWS = { stage: { x: 212, y: 36, w: 640, h: 600 }, corner: { x: 262, y: 28, w: 500, h: 520 } }
const src = (name: string) => `/girl/${name}.webp`

function frameOf(pose: Pose, blink: boolean): { key: Pose; file: string } {
  if (!DRAWN.has(pose) && pose === 'sleep') return { key: 'sleep', file: 'idle-blink' }
  const p = DRAWN.has(pose) ? pose : STAND_IN[pose] ?? 'idle'
  return { key: p, file: blink && BLINKS[pose] && BLINKS[p] ? p + '-blink' : p }
}

export function WayChan({ mood = 'idle', size, act, view = 'stage', onPoke }: {
  mood?: NixMood
  size?: number
  /** a pose to hold for now (a reaction, asleep, reading), over the mood */
  act?: Pose | null
  view?: keyof typeof VIEWS
  /** after a click: whether she cheered or, poked once too often, sulks */
  onPoke?: (r: 'cheer' | 'meh') => void
}) {
  const id = useId().replace(/:/g, '')
  const reduce = useReduced()
  const [blink, setBlink] = useState(false)
  const [cheer, setCheer] = useState(0)
  const [wave, setWave] = useState(true)               // hello when she first appears
  const [meh, setMeh] = useState(0)
  const pokes = useRef<number[]>([])
  const V = VIEWS[view]

  // every frame is fetched once up front, so a swap never shows an empty frame
  useEffect(() => {
    for (const p of DRAWN) {
      new Image().src = src(p)
      if (BLINKS[p]) new Image().src = src(p + '-blink')
    }
  }, [])
  // the hello wave ends, and comes back now and then while nothing happens
  useEffect(() => {
    if (wave) { const t = window.setTimeout(() => setWave(false), 2200); return () => window.clearTimeout(t) }
    if (reduce || mood !== 'idle' || act) return
    const t = window.setTimeout(() => setWave(true), 25000 + Math.random() * 20000)
    return () => window.clearTimeout(t)
  }, [wave, mood, act, reduce])
  useEffect(() => {
    if (!cheer) return
    const t = window.setTimeout(() => setCheer(0), 1600)
    return () => window.clearTimeout(t)
  }, [cheer])
  useEffect(() => {
    if (!meh) return
    const t = window.setTimeout(() => setMeh(0), 2500)
    return () => window.clearTimeout(t)
  }, [meh])
  // a click cheers; a third one close behind the others is one too many
  const poke = () => {
    const now = Date.now()
    pokes.current = [...pokes.current.filter((t) => now - t < POKE_MS), now]
    if (pokes.current.length >= POKES) { pokes.current = []; setCheer(0); setMeh((m) => m + 1); onPoke?.('meh') }
    else if (!meh) { setCheer((c) => c + 1); onPoke?.('cheer') }
  }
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

  const pose: Pose = meh ? 'meh' : cheer ? 'cheer' : act ? act : mood === 'think' ? 'think' : mood === 'look' ? 'look' : wave ? 'wave' : 'idle'
  const frame = frameOf(pose, blink)
  return (
    <svg className={`waychan pose-${pose} view-${view}`} viewBox={`${V.x} ${V.y} ${V.w} ${V.h}`}
      style={size ? { width: size } : undefined} aria-hidden="true" onClick={poke}>
      <defs>
        {/* only the bottom fades; above and beside the view she may reach out of it (arms up, a hop), the svg
            overflows, so the mask covers the whole frame and more */}
        <linearGradient id={`f${id}`} gradientUnits="userSpaceOnUse" x1="0" y1={V.y + V.h * 0.78} x2="0" y2={V.y + V.h}>
          <stop offset="0" stopColor="#fff" /><stop offset="1" stopColor="#000" />
        </linearGradient>
        <mask id={`m${id}`} maskUnits="userSpaceOnUse" x="-200" y="-200" width="1424" height={V.y + V.h + 200}>
          <rect x="-200" y="-200" width="1424" height={V.y + V.h + 200} fill={`url(#f${id})`} />
        </mask>
      </defs>
      <g mask={`url(#m${id})`}>
        <g className="wc-breathe">
          {/* keyed by the frame's pose, so each new pose plays the swap squash once */}
          <g key={frame.key} className="wc-swap">
            <image href={src(frame.file)} x="0" y="0" width="1024" height="1024" />
          </g>
        </g>
      </g>
    </svg>
  )
}
