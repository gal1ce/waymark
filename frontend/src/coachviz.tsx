import { createContext, useContext, type ReactNode } from 'react'
import { MD_CODE } from './codefmt'
import { Picture } from './figure'

/* Pictures the coach draws in a reply, written as fenced blocks the app renders:

     ```graph                              ```diagram
     y = x^2 - 2                           box (0,0,0) (2,2,2) blue
     (1.41, 0) "root" ne                   arrow (1,1,2) (1,1,3) red "$F$" n
     view -3 3 -3 5                        ```
     ```

   A graph's lines are the notebook's (graphcore); "view x0 x1 y0 y1" sets what it shows. A diagram's lines are
   the board's (diagramcore); with only 2D points it is seen flat, like paper, else in 3D and can be turned.
   A ```scene is a 3D scene (scenecore: surfaces, curves, notes, 4D polytopes) drawn with three.js. Any of them may
   carry a title, steps, sliders and an animation (figmeta); figure.tsx draws them with their bar.
   A block still being written (an unclosed fence) is shown as code until it closes, so half a picture isn't drawn. */

export { readGraphBlock } from './figure'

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
  if (!writing && (lang === 'graph' || lang === 'diagram' || lang === 'scene' || lang === 'tikz')) return <Picture key={src} kind={lang} src={src} />
  return MD_CODE.code(p)
}

/** MD_CODE plus the coach's pictures; render the Markdown inside <PicturesFor text>. A picture's block is drawn only
 *  once its fence has closed (react-markdown closes an open fence at the end of the text). */
export const CODE_WITH_PICTURES = { ...MD_CODE, code: CodeOrPicture }
