/* What a picture block says about itself besides its drawing, the same for graph, diagram and scene blocks:

     title "Tangent as a limit of secants"     a caption under the picture
     step "First the curve"                    the lines after it belong to this step; the picture is shown step by
                                               step (‹ 1/3 ›), each step adding its lines to the ones before
     h = 2                                     a number the lines use: a slider under the picture
     h = 2 {0 < h < 5}                         the slider's ends (unset: -10 to 10, or the animation's)
     animate h 2 0.05 4s                       h runs from 2 to 0.05 in 4 seconds when ▶ is pressed (loop: again and again)

   Lines before the first step are always shown. Everything else is passed on to the picture's own reader. */

import { evalNum } from './graphcore'

export type Param = { name: string; value: number; min: number; max: number; line: number }
export type Anim = { name: string; from: number; to: number; secs: number; loop: boolean }
export type FigMeta = {
  title?: string
  /** the steps' captions, in order (empty: no steps) */
  steps: string[]
  /** the picture's own lines (meta lines removed), with the step each belongs to (0: before any step) */
  lines: { text: string; step: number; n: number }[]
  params: Param[]
  anims: Anim[]
  errors: string[]
}

const QUOTED = /^\s*(title|step)\s+"([^"]*)"\s*$/i
const ANIM = /^\s*animate\s+([a-zA-Zα-ω](?:_\w+)?)\s+(\S+)\s+(\S+)(?:\s+([\d.]+)\s*s)?(\s+loop)?\s*$/i
/** a slider: one name (not x, y or z, which are lines and planes) set to a plain number */
const PARAM = /^\s*([a-wA-WZα-ω](?:_\w+)?)\s*=\s*(-?[\d.]+(?:e-?\d+)?)\s*(?:\{\s*(\S+)\s*<=?\s*\1\s*<=?\s*(\S+)\s*\})?\s*$/

export function readMeta(src: string): FigMeta {
  const out: FigMeta = { steps: [], lines: [], params: [], anims: [], errors: [] }
  src.split('\n').forEach((raw, n) => {
    const q = QUOTED.exec(raw)
    if (q) {
      if (q[1].toLowerCase() === 'title') out.title = q[2]
      else out.steps.push(q[2])
      return
    }
    const a = ANIM.exec(raw)
    if (a) {
      try {
        out.anims.push({ name: a[1], from: evalNum(a[2]), to: evalNum(a[3]), secs: Math.min(60, Math.max(0.3, Number(a[4] ?? 3))), loop: !!a[5] })
      } catch (e) { out.errors.push(`animate ${a[1]}: ${(e as Error).message}`) }
      return
    }
    const p = PARAM.exec(raw)
    if (p && !/^[xyz]$/.test(p[1])) {
      let ends: [number, number] | undefined
      if (p[3] !== undefined) {
        try { ends = [evalNum(p[3]), evalNum(p[4])] } catch (e) { out.errors.push(`${p[1]}: ${(e as Error).message}`) }
        if (ends && !(ends[1] > ends[0])) { out.errors.push(`${p[1]}: the upper end must be bigger`); ends = undefined }
      }
      out.params.push({ name: p[1], value: Number(p[2]), min: ends?.[0] ?? NaN, max: ends?.[1] ?? NaN, line: out.lines.length })
    }
    out.lines.push({ text: raw, step: out.steps.length, n })
  })
  for (const p of out.params) {
    if (Number.isFinite(p.min)) { p.value = Math.min(p.max, Math.max(p.min, p.value)); continue }
    const an = out.anims.find((x) => x.name === p.name)
    p.min = Math.min(an ? Math.min(an.from, an.to) : -10, p.value)
    p.max = Math.max(an ? Math.max(an.from, an.to) : 10, p.value)
  }
  // an animation of a name no line sets: it still runs (the lines read it), from its start
  for (const an of out.anims) {
    if (!out.params.some((p) => p.name === an.name)) {
      out.params.push({ name: an.name, value: an.from, min: Math.min(an.from, an.to), max: Math.max(an.from, an.to), line: -1 })
    }
  }
  return out
}

/** The picture's lines as shown: only the steps up to `step` (all when there are no steps), the sliders at `values`.
 *  A view or look line holds for every step, wherever it is written.
 *  Each line keeps `n`, its place in the block as written (-1: a line added for an animated number). */
export function linesFor(m: FigMeta, step: number, values: Record<string, number>): { text: string; later: boolean; n: number }[] {
  const shown = m.lines.map((l, i) => {
    const p = m.params.find((x) => x.line === i)
    const v = p ? values[p.name] : undefined
    return { text: p ? `${p.name} = ${+(v ?? p.value).toFixed(4)}` : l.text, later: m.steps.length > 0 && l.step > step + 1 && !/^\s*(view|look)\s/i.test(l.text), n: l.n }
  })
  // a slider that no line sets (an animation of it): its value goes first, so the lines below can read it
  const extra = m.params.filter((p) => p.line < 0).map((p) => ({ text: `${p.name} = ${+(values[p.name] ?? p.value).toFixed(4)}`, later: false, n: -1 }))
  return [...extra, ...shown]
}
