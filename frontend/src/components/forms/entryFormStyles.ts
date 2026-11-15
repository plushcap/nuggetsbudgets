/**
 * Classes the entry forms share (the account, transaction and transfer forms). Each is passed
 * through a prop the control already has; nothing here sets a colour.
 */

/**
 * The amount as the form's figure: 18px bold in a box of the fields' own height. For a
 * `CurrencyInput`'s `className`.
 */
export const LARGE_AMOUNT = '[&_input]:text-[length:calc(18px*var(--scaling))]! [&_input]:font-bold!';

/** A segmented control in a form: the design's 36px, and no wider than its field on a phone. */
export const SEGMENTS = 'h-[calc(36px*var(--scaling))] min-w-0';
