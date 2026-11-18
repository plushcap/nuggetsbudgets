import './display.css';
import { cx } from './templateStyles';

/**
 * The colours the display components speak in. Each is a role, not a hue: the theme decides
 * what it looks like on paper, on navy (a NavySurface) and in dark mode. The class names are
 * written out whole so Tailwind finds them in the source.
 */

/** A status: what a dot, a status word or a figure's colour says. */
export type StatusTone = 'green' | 'amber' | 'red' | 'gray' | 'gold' | 'blue';

/** A figure's or a line's colour: a status, or the surface's own ink (the default). */
export type TextTone = StatusTone | 'ink';

/** A bar's or a segment's fill. `ink` is navy on paper and white on navy; `muted` is "the rest". */
export type BarTone = 'ink' | 'gold' | 'blue' | 'muted' | 'plum' | 'green' | 'amber' | 'red' | 'pale';

/** Text in a tone: step 11 of its scale (on navy: the design's mint, peach and coral). */
export const TONE_TEXT: Record<TextTone, string> = {
  ink: 'text-[var(--gray-12)]',
  gray: 'text-[var(--gray-11)]',
  green: 'text-[var(--green-11)]',
  amber: 'text-[var(--amber-11)]',
  red: 'text-[var(--red-11)]',
  gold: 'text-[var(--accent-11)]',
  blue: 'text-[var(--blue-11)]',
};

/** A status dot's fill: step 9 of its scale. */
export const TONE_DOT: Record<StatusTone, string> = {
  green: 'bg-[var(--green-9)]',
  amber: 'bg-[var(--amber-9)]',
  red: 'bg-[var(--red-9)]',
  gray: 'bg-[var(--gray-8)]',
  gold: 'bg-[var(--accent-9)]',
  blue: 'bg-[var(--blue-9)]',
};

/** A bar's fill (display.css sets the bar colours per surface). */
export const BAR_FILL: Record<BarTone, string> = {
  ink: 'bg-[var(--bar-ink)]',
  gold: 'bg-[var(--bar-gold)]',
  blue: 'bg-[var(--bar-blue)]',
  muted: 'bg-[var(--bar-muted)]',
  plum: 'bg-[var(--bar-plum)]',
  green: 'bg-[var(--green-9)]',
  amber: 'bg-[var(--amber-9)]',
  red: 'bg-[var(--red-9)]',
  // What isn't known (a fund with no composition): the lightest fill, its swatch edged.
  pale: 'bg-[var(--bar-pale)]',
};

/** The pale swatch's edge, so it shows on the card. */
export const PALE_EDGE = 'shadow-[inset_0_0_0_1px_var(--bar-pale-edge)]';

/** A legend swatch's edge: only the muted one has any, and only where display.css gives it one (on navy). */
export const SWATCH_EDGE = 'shadow-[inset_0_0_0_1px_var(--bar-muted-edge)]';

/** The order segments without a tone of their own take theirs in. */
export const BAR_SERIES: readonly BarTone[] = ['ink', 'gold', 'blue', 'muted', 'plum', 'green'];

/** A top accent on a card: a 3px bar in the tone's text colour (the design's brick red, not the fill red). */
export const TONE_ACCENT: Record<StatusTone, string> = {
  green: 'bg-[var(--green-11)]',
  amber: 'bg-[var(--amber-9)]',
  red: 'bg-[var(--red-11)]',
  gray: 'bg-[var(--gray-8)]',
  gold: 'bg-[var(--accent-9)]',
  blue: 'bg-[var(--blue-9)]',
};

/** Class names joined, the empty ones left out: `cx` of templateStyles.ts under the name the display components use. */
export const classes = cx;
