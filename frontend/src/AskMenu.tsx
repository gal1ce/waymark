import { useEffect, type ReactNode } from 'react'
import { Copy, Lightbulb, ListChecks, MessageSquareText, Sparkles, Wand2 } from 'lucide-react'
import type { Ctx } from './App'
import { CoachAvatar } from './Coach'
import CtxMenu from './CtxMenu'
import { t, type Key } from './i18n'
import { isTouch } from './interact'

/** A question the menu sends in one step. `label` is what the conversation shows as the user's question; `prompt` is
 *  what the coach reads: in [brackets], so the server's language detection ignores it and the reply comes in the
 *  user's language. */
export type Preset = { label: string; prompt: string }

const QUICK: { key: string; label: Key; icon: ReactNode; prompt: string }[] = [
  { key: '1', label: 'Explain this', icon: <Lightbulb size={15} strokeWidth={1.6} />, prompt: '[quick action: explain the quoted part]' },
  { key: '2', label: 'Give an example', icon: <Sparkles size={15} strokeWidth={1.6} />, prompt: '[quick action: give one concrete, worked example of the quoted part]' },
  { key: '3', label: 'Explain it more simply', icon: <Wand2 size={15} strokeWidth={1.6} />, prompt: '[quick action: explain the quoted part more simply, as to a beginner, with an everyday comparison]' },
  { key: '4', label: 'Quiz me on this', icon: <ListChecks size={15} strokeWidth={1.6} />, prompt: '[quick action: quiz me on the quoted part: ask one short question at a time and wait for my answer]' },
]

/** The right-click (on a touch screen: press-and-hold) menu over the app: what was clicked, a few questions about it
 *  that go to the coach at once, a question of one's own, and Copy for selected text. Keys 1–4 pick a question. */
export function AskMenu({ ctx, x, y, context, selection, exam, leaving, onAsk, onClose }: {
  ctx: Ctx; x: number; y: number; context: string; selection: string
  /** a graded test is open: only a question of one's own (the coach gives rules and words, not answers) */
  exam: boolean
  leaving?: boolean
  onAsk: (preset?: Preset) => void; onClose: () => void
}) {
  const name = ctx.meta?.coach_name || t('the coach')
  const quick = context && !exam ? QUICK : []
  const copy = () => { navigator.clipboard?.writeText(selection).catch(() => {}); onClose() }
  useEffect(() => {
    if (leaving) return
    const k = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const q = quick.find((x) => x.key === e.key)
      if (q) { e.preventDefault(); onAsk({ label: t(q.label), prompt: q.prompt }) }
      else if (e.key.toLowerCase() === 'a') { e.preventDefault(); onAsk() }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [quick, onAsk, leaving])
  return (
    <CtxMenu x={x} y={y} leaving={leaving}>
      <div className="am-head">
        <CoachAvatar ctx={ctx} size="xs" />
        <span>{t('Ask {name}', { name })}</span>
      </div>
      {context && (
        <blockquote className="am-quote" title={context.length > 160 ? context.slice(0, 400) : undefined}>
          <span className="am-quote-l">{selection ? t('Selected text') : t('About this')}</span>
          {context}
        </blockquote>
      )}
      {quick.map((q) => (
        <button key={q.key} role="menuitem" className="am-item" onClick={() => onAsk({ label: t(q.label), prompt: q.prompt })}>
          {q.icon}<span>{t(q.label)}</span>{!isTouch() && <kbd>{q.key}</kbd>}
        </button>
      ))}
      <button role="menuitem" className="am-item am-own" onClick={() => onAsk()}>
        <MessageSquareText size={15} strokeWidth={1.6} /><span>{quick.length ? t('Ask something else…') : t('Ask {name}…', { name })}</span>{!isTouch() && <kbd>A</kbd>}
      </button>
      {selection && (
        <>
          <div className="am-sep" />
          <button role="menuitem" className="am-item" onClick={copy}><Copy size={15} strokeWidth={1.6} /><span>{t('Copy')}</span>{!isTouch() && <kbd>Ctrl C</kbd>}</button>
        </>
      )}
      {!isTouch() && <div className="ctx-foot">{t('Shift + right click for the browser menu')}</div>}
    </CtxMenu>
  )
}
