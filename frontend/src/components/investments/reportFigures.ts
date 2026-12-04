import { centsOf } from '../../utils/currency';
import type { TextTone } from '../displayTones';

/**
 * What the investment report pages (tax, costs, exposure, reconciliation) share: a figure's tone
 * by its sign, and the small wording helpers.
 */

/** A loss red, by its cents (-0.004 is $0.00); a gain keeps the surface's own ink. */
export const lossTone = (amount: number | null | undefined): TextTone => (centsOf(amount) < 0 ? 'red' : 'ink');

/** A percentage the API already rounded, as "2.05%". */
export const percentText = (percentage: number): string => `${percentage.toFixed(2)}%`;

/** A column a phone's table leaves out. */
export const DESKTOP_ONLY = 'max-sm:hidden';
/** A line that stands in for those columns, on a phone only. */
export const PHONE_ONLY = 'sm:hidden';
