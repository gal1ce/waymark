/* The fonts a note can be written in: one list for documents and boards. Each loads from Google Fonts (index.html);
   all of them have Turkish letters (ğ ş ı İ). */

export type FontKey = 'serif' | 'sans' | 'mono' | 'hand' | 'print' | 'chalk' | 'chalkhead'

export const FONT_STACK: Record<FontKey, string> = {
  serif: "var(--serif)",
  sans: "var(--sans)",
  mono: "var(--figs)",
  hand: "'Caveat', 'Patrick Hand', cursive",
  print: "'Patrick Hand', 'Caveat', cursive",
  /** an architect's / teacher's capitals on a blackboard */
  chalk: "'Architects Daughter', 'Patrick Hand', cursive",
  /** drawn, decorated capitals for a board's titles */
  chalkhead: "'Fredericka the Great', 'Architects Daughter', serif",
}

/** a card's font when it has none: on a blackboard as on paper, the serif */
export const DEFAULT_FONT: FontKey = 'serif'
export const DEFAULT_SIZE = 16
/** the sizes the − / + buttons step through (px) */
export const SIZE_STEPS = [10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 56, 64, 72, 96, 128]
export const stepSize = (now: number, up: boolean) =>
  up ? SIZE_STEPS.find((s) => s > now) ?? now : [...SIZE_STEPS].reverse().find((s) => s < now) ?? now

/** Turkish text: capitals need lang="tr" to make i → İ */
export const looksTurkish = (s: string) => /[ğşıİĞŞ]/.test(s)
