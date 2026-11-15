import './display.css';

/**
 * What the page-template components share: the card padding, the page's vertical rhythm, the
 * field-label ink and the pill button. Classes here are Radix-variable arbitrary classes
 * (Idiom A): no colour is written out.
 */

/** A length that follows the theme's scaling setting, as Radix's own space steps do. */
export const scaled = (px: number): string => `calc(${px}px * var(--scaling))`;

/** The space between a page's blocks, and between the two columns of a detail page: the design's 20px. */
export const BLOCK_GAP = scaled(20);

/** The same space on the design's bespoke screens, and between their columns: 24px. */
export const ROOMY_GAP = scaled(24);

/**
 * A template card's inner padding, set on the Radix `<Card>`: 16px on a phone, the design's 20px
 * from `sm`. (A Card's own sizes give 16px or 24px.)
 */
export const CARD_PAD = '[--card-padding:var(--space-4)] sm:[--card-padding:calc(20px*var(--scaling))]';

/** A card whose children run to its edges (a table, a header bar): they pad themselves. */
export const CARD_FLUSH = '[--card-padding:0px]';

/** The padding of a block inside a flush card, to match CARD_PAD. */
export const CARD_PAD_X = { initial: '4', sm: scaled(20) } as const;

/**
 * A field label's and a gray badge's ink: a little lighter than body text, darker than muted
 * text (the design's dark gray, between gray 11 and gray 12 in either appearance).
 */
export const LABEL_INK = 'text-[color-mix(in_srgb,var(--gray-11)_60%,var(--gray-12))]';

/**
 * The props of a pill: a sub-page link under a tab bar, or a filter chip. The chosen one is the
 * primary fill (navy on paper, gold on navy); the others are the secondary button, rounded.
 * Spread on a Radix `<Button>`.
 */
export const pillProps = (chosen: boolean) =>
  chosen
    ? ({ size: '2', radius: 'full', variant: 'solid' } as const)
    : ({ size: '2', radius: 'full', variant: 'soft', color: 'gray' } as const);

/**
 * Secondary text one step under the body's 14px: a description, a field label, a table's note
 * (the design's 13px/18px). It is display.css's `note-text` class, on a `Text` with no `size`.
 */
export const SMALL_TEXT = 'note-text';

/** Class names joined, leaving out what is empty or false. */
export const cx = (...names: (string | false | null | undefined)[]): string => names.filter(Boolean).join(' ');
