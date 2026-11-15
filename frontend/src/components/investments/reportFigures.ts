import { centsOf } from '../../utils/currency';
import type { TextTone } from '../displayTones';

/**
 * What the investment report pages (tax, costs, exposure, reconciliation) share: totals in whole
 * cents, a figure's tone by its sign, and the small wording helpers.
 */

/** A total in whole cents: each amount as it shows, to the cent, then added. */
export const sumCents = (amounts: ReadonlyArray<number | string | null | undefined>): number =>
  amounts.reduce<number>((sum, amount) => sum + centsOf(amount), 0);

/** A loss red, by its cents (-0.004 is $0.00); a gain keeps the surface's own ink. */
export const lossTone = (amount: number | null | undefined): TextTone => (centsOf(amount) < 0 ? 'red' : 'ink');

/** "1 sale", "3 sales". */
export const counted = (count: number, one: string, many: string): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** A percentage the API already rounded, as "2.05%". */
export const percentText = (percentage: number): string => `${percentage.toFixed(2)}%`;

/** "A", "A and B", "A, B and C". */
export function listed(names: readonly string[]): string {
  const last = names[names.length - 1] ?? '';
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${last}` : last;
}

/** How the reports write a day: "Oct 5, 2026". */
export const DAY_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

/** A column a phone's table leaves out. */
export const DESKTOP_ONLY = 'max-sm:hidden';
/** A line that stands in for those columns, on a phone only. */
export const PHONE_ONLY = 'sm:hidden';
