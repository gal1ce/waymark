import type { CSSProperties, ReactNode } from 'react'

/** A swatch that opens the system colour picker: a rainbow until a colour of one's own is picked, then that colour.
 *  The input reports every value while the picker is dragged; the board makes them one undo step. */
export default function ColorPick({ value, onPick, label, className, children }: {
  value?: string; onPick: (c: string) => void; label: string; className?: string; children?: ReactNode
}) {
  return (
    <label className={'cpick ' + (className ?? '') + (value ? ' on' : '')} title={label} style={value ? ({ '--cp': value } as CSSProperties) : undefined}>
      <input type="color" value={value ?? '#ffffff'} aria-label={label} onChange={(e) => onPick(e.target.value)} />
      {children}
    </label>
  )
}
