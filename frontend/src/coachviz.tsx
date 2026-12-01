import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CodeBlock } from './CodeBlock'
import { GraphPlot } from './Graph'
import { DiagramSvg } from './Diagram'
import { CAM_3D, CAM_FLAT, readDiagram, type Cam } from './diagramcore'
import { readAll } from './graphcore'
import { MD_CODE } from './codefmt'
import type { GraphFn, GraphView } from './api'
import { t } from './i18n'

/* Pictures the coach draws in a reply, written as fenced blocks the app renders:

     ```graph                              ```diagram
     y = x^2 - 2                           box (0,0,0) (2,2,2) blue
     (1.41, 0) "root" ne                   arrow (1,1,2) (1,1,3) red "$F$" n
     view -3 3 -3 5                        ```
     ```

   A graph's lines are the notebook's (graphcore); "view x0 x1 y0 y1" sets what it shows. A diagram's lines are
   the board's (diagramcore); with only 2D points it is seen flat, like paper, else in 3D and can be turned.
   A block still being written (an unclosed fence) is shown as code until it closes, so half a picture isn't drawn. */

const VIEW = /^\s*view\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*$/i

export function readGraphBlock(src: string): { fns: GraphFn[]; view?: GraphView } {
  let view: GraphView | undefined
  const fns: GraphFn[] = []
  for (const line of src.split('\n')) {
    const m = VIEW.exec(line)
    if (m) {
      const [x0, x1, y0, y1] = m.slice(1).map(Number)
      if (x1 > x0 && y1 > y0) view = { x0, x1, y0, y1 }
    } else if (line.trim() && !line.trim().startsWith('#')) fns.push({ expr: line.trim() })
  }
  return { fns, view }
}

function useWidth(min: number) {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(360)
  // measured before the first paint, so the picture is never shown at a guessed width and then redrawn
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    setW(Math.max(min, el.clientWidth))
    const ro = new ResizeObserver(() => setW(Math.max(min, el.clientWidth)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [min])
  return [box, w] as const
}

function ChatGraph({ src }: { src: string }) {
  const { fns, view } = useMemo(() => readGraphBlock(src), [src])
  const reads = useMemo(() => readAll(fns), [fns])
  const bad = reads.filter((r) => r.kind === 'error').length
  if (!fns.length || bad === fns.length) return <CodeBlock code={src} lang="graph" />
  return (
    <figure className="chat-fig" aria-label={t('Graph')}>
      <GraphPlot fns={fns} reads={reads} view={view} height={260} />
      {bad > 0 && <figcaption className="chat-fig-note">{t('{n} lines could not be drawn', { n: bad })}</figcaption>}
    </figure>
  )
}

function ChatDiagram({ src }: { src: string }) {
  const flat = !/\([^()]*,[^()]*,[^()]*\)/.test(src)
  const [cam, setCam] = useState<Cam>(flat ? CAM_FLAT : CAM_3D)
  const [box, w] = useWidth(160)
  const lines = useMemo(() => readDiagram(src), [src])
  const bad = lines.filter((l) => l.error).length
  if (!lines.some((l) => l.prims.length)) return <CodeBlock code={src} lang="diagram" />
  return (
    <figure className="chat-fig dg" ref={box} aria-label={t('Diagram')}>
      <DiagramSvg src={src} cam={cam} width={w} height={flat ? 200 : 280} onCam={flat ? undefined : setCam} />
      {(bad > 0 || !flat) && (
        <figcaption className="chat-fig-note">
          {bad > 0 ? t('{n} lines could not be drawn', { n: bad }) : t('Drag to turn it')}
        </figcaption>
      )}
    </figure>
  )
}

/** Where the reply's last unclosed fence starts (-1 when every fence is closed): a picture at or after it is still
 *  being written. Kept in context so the `code` component below stays one stable component; a new function on each
 *  render would make React unmount and remount every picture, which flickers. */
const WritingFrom = createContext(-1)

export function PicturesFor({ text, children }: { text: string; children: ReactNode }) {
  const open = (text.match(/^\s*```/gm)?.length ?? 0) % 2 === 1
  return <WritingFrom.Provider value={open ? text.lastIndexOf('```') : -1}>{children}</WritingFrom.Provider>
}

function CodeOrPicture(p: { className?: string; children?: ReactNode; node?: { position?: { start: { offset?: number } } } }) {
  const lastOpen = useContext(WritingFrom)
  const lang = /language-([\w+#-]+)/.exec(p.className ?? '')?.[1] ?? ''
  const src = String(p.children ?? '').replace(/\n$/, '')
  const writing = lastOpen >= 0 && (p.node?.position?.start.offset ?? -1) >= lastOpen - 1
  if (!writing && lang === 'graph') return <ChatGraph src={src} />
  if (!writing && lang === 'diagram') return <ChatDiagram src={src} />
  return MD_CODE.code(p)
}

/** MD_CODE plus the coach's pictures; render the Markdown inside <PicturesFor text>. A picture's block is drawn only
 *  once its fence has closed (react-markdown closes an open fence at the end of the text). */
export const CODE_WITH_PICTURES = { ...MD_CODE, code: CodeOrPicture }
