import { MONTHS } from './api'

/** The colour a track wears on Calendar, Profile and Tests: the same track the same tone on every page.
 *  A plan of one's own colours its tracks in the plan's order; the preset plan's blocks have fixed tones; the
 *  end-of-day test is neutral. Tones are theme tokens (--trk-*, theme.css), so Mono turns them into greys. */
const PRESET: Record<string, number> = { math: 1, c: 2, eng: 3, kintsugi: 4 }
// a practice test asked for in chat names the preset plan's subjects by name (tests_eod._practice_topic)
const TOPIC: Record<string, string> = { 'topic:math': 'math', 'topic:c': 'c', 'topic:c++': 'kintsugi', 'topic:english': 'eng' }

export function trackTone(key: string | null | undefined, order?: string[]): string {
  if (!key) return 'var(--t3)'
  if (key === 'test' || key === 'eod') return 'var(--trk-test)'
  const k = TOPIC[key] ?? key
  const i = order?.indexOf(k) ?? -1
  if (i >= 0) return `var(--trk-${(i % 6) + 1})`
  if (PRESET[k]) return `var(--trk-${PRESET[k]})`
  let h = 0
  for (const ch of k) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return `var(--trk-${(h % 6) + 1})`
}

/** A duration as a figure and its unit, for a big number with a small unit beside it ("3.4" "h"). */
export function splitDur(text: string): [string, string] {
  const i = text.indexOf(' ')
  return i < 0 ? [text, ''] : [text.slice(0, i), text.slice(i + 1)]
}

/** A roadmap phase's months with their years ("Nov 2026", "Dec 2026 – Sep 2027"): its stored label reads like a date. */
export const phaseName = (r: { start: string; end: string }) => {
  const m = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1].slice(0, 3)} ${d.slice(0, 4)}`
  return r.start.slice(0, 7) === r.end.slice(0, 7) ? m(r.start) : `${m(r.start)} – ${m(r.end)}`
}

