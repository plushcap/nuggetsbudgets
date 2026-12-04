import { centsAmount } from '@nuggets/shared';

/**
 * A dollar amount in whole cents. Most two-decimal amounts have no exact
 * float (0.1 + 0.2 !== 0.3), but their cents are integers, which add and compare
 * exactly: add money in cents, and compare amounts by their cents.
 */
export const toCents = (amount: number): number => Math.round(amount * 100);

/**
 * An amount as the API sends it (pg's NUMERIC text, or a number) in whole cents; 0 when it isn't one.
 * Not @nuggets/shared's amountCents, which reads ±Infinity as 0 and keeps -0 (this gives ±Infinity, and 0).
 */
export const centsOf = (value: unknown): number => toCents(parseFloat(String(value)) || 0);

/** A total in whole cents: each amount as it shows, to the cent, then added. */
export const sumCents = (amounts: ReadonlyArray<number | string | null | undefined>): number =>
  amounts.reduce<number>((sum, amount) => sum + centsOf(amount), 0);

/**
 * Whole cents as a dollar amount with at most two decimals: 103031 is 1030.31, the
 * double nearest it, which the box shows and JSON sends as 1030.31, as the API's toCents
 * reads it. A float sum isn't one (1030.3100000000002), and the API refuses it. -0 is 0.
 * The same function as @nuggets/shared's centsAmount.
 */
export const centsToAmount = centsAmount;

/**
 * `amount` spread over `months` (at least one), rounded up to the cent, so putting that aside
 * each month does get there. In whole cents, so an exact amount stays exact:
 * Math.ceil(x * 100) / 100 asked for 150.31 of 150.30, whose 150.3 * 100 is 15030.000000000002.
 * Whole cents divided by whole months is exact, or far enough from a whole number to round up.
 */
export const perMonthRoundedUp = (amount: number, months: number): number =>
  centsToAmount(Math.ceil(toCents(amount) / Math.max(1, months)));

/**
 * What to put aside each month over `months` to have `amount` when `held` is there already: what
 * is still missing (none when `held` covers it), spread with perMonthRoundedUp. A bill's monthly
 * budget, from its payment and its envelope's balance.
 */
export const perMonthToCover = (amount: number, held: number, months: number): number =>
  perMonthRoundedUp(centsToAmount(Math.max(0, toCents(amount) - toCents(held))), months);
