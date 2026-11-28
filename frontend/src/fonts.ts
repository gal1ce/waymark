/* The fonts a note can be written in: one list for documents and boards. Each loads from Google Fonts (index.html);
   all of them have Turkish letters (ğ ş ı İ). */

export type FontKey = 'serif' | 'sans' | 'mono' | 'hand' | 'print' | 'chalk' | 'chalkhead'
  | 'quill' | 'copperplate' | 'formal' | 'letter' | 'scrawl' | 'oldprint' | 'caslon' | 'notebook' | 'fineline' | 'marker'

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
  // a professor's notes from the 1800s: quill and ink, copperplate, a formal hand, an old letter, notes in a hurry
  quill: "'Meddon', 'Petit Formal Script', cursive",
  copperplate: "'Pinyon Script', 'Petit Formal Script', cursive",
  formal: "'Petit Formal Script', 'Pinyon Script', cursive",
  letter: "'La Belle Aurore', 'Caveat', cursive",
  scrawl: "'Zeyada', 'Caveat', cursive",
  // the printed page of those days: a 19th-century textbook, an 18th-century book
  oldprint: "'Old Standard TT', var(--serif)",
  caslon: "'Libre Caslon Text', var(--serif)",
  // everyday hands: a school notebook, a fine pen, a felt pen
  notebook: "'Kalam', 'Patrick Hand', cursive",
  fineline: "'Shadows Into Light', 'Caveat', cursive",
  marker: "'Covered By Your Grace', 'Patrick Hand', cursive",
}

/** the fonts in the order and groups a font list shows them */
export const FONT_GROUPS: { group: 'print' | 'hand' | 'ink' | 'board'; keys: FontKey[] }[] = [
  { group: 'print', keys: ['serif', 'sans', 'mono', 'oldprint', 'caslon'] },
  { group: 'hand', keys: ['hand', 'print', 'notebook', 'fineline', 'marker'] },
  { group: 'ink', keys: ['quill', 'copperplate', 'formal', 'letter', 'scrawl'] },
  { group: 'board', keys: ['chalk', 'chalkhead'] },
]

/** a card's font when it has none: on a blackboard as on paper, the serif */
export const DEFAULT_FONT: FontKey = 'serif'
export const DEFAULT_SIZE = 16
/** the sizes the − / + buttons step through (px) */
export const SIZE_STEPS = [10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 56, 64, 72, 96, 128]
export const stepSize = (now: number, up: boolean) =>
  up ? SIZE_STEPS.find((s) => s > now) ?? now : [...SIZE_STEPS].reverse().find((s) => s < now) ?? now

/** Turkish text: capitals need lang="tr" to make i → İ */
export const looksTurkish = (s: string) => /[ğşıİĞŞ]/.test(s)

/** How much larger a font must be set for its small letters to look as large as the serif's (x-heights measured in
 *  Firefox at 100 px: serif 48 px over the font's own):
 *  formulas and code written in it are scaled by this so they don't shrink next to the text */
export const FONT_SCALE: Record<FontKey, number> = {
  serif: 1.0, sans: 0.91, mono: 0.91, hand: 1.33, print: 1.02, chalk: 1.02, chalkhead: 0.94, quill: 1.17, copperplate: 1.41, formal: 0.81, letter: 1.04, scrawl: 1.26, oldprint: 1.04, caslon: 0.89, notebook: 0.94, fineline: 0.79, marker: 0.98,
}
