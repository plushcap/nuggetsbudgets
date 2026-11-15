import { monthsToSaveIn, targetDayPassed } from '@nuggets/shared';
import { centsToAmount, toCents } from './currency';
import { calendarDatePart, todayLocal, toCalendarDateString } from './dateUtils';

/**
 * What it takes each month to have a target amount saved by a target date: the one sum behind
 * every "a month gets there" suggestion (the goal forms, the goal's page, a budget item's
 * envelope).
 *
 * - `no-target`: no target amount above zero (or one that isn't a number): nothing to reach.
 * - `funded`: what is saved has reached the target, whatever the date.
 * - `no-date`: something is left, with no (or an unreadable) date to save it by.
 * - `past`: something is left and the date is before today: no monthly amount gets there.
 * - `needed`: `amount` a month, for `months` months, saves what is left.
 *
 * `remaining` and `amount` are dollar amounts with at most two decimals, worked out in cents.
 */
export type MonthlyToTarget =
  | { state: 'no-target' }
  | { state: 'funded'; remaining: 0 }
  | { state: 'no-date'; remaining: number }
  | { state: 'past'; remaining: number; targetDate: string }
  | { state: 'needed'; remaining: number; targetDate: string; months: number; amount: number };

/**
 * The months left to save in: calendar months, this month counted and the target's not, never
 * fewer than one. The one definition, shared with the server's goal projection.
 */
export { monthsToSaveIn };

/**
 * The monthly amount that reaches `targetAmount` by `targetDate`, given what is `saved` now
 * (see {@link MonthlyToTarget} for the answers). What is left, in whole cents, is divided by
 * the months left to save in ({@link monthsToSaveIn}: calendar months, for a goal and an envelope
 * alike) and rounded up to the cent, so paying it every month
 * does get there: the last month may then need a few cents less, never more. What is saved
 * may be below zero (an overspent envelope): there is that much more to save.
 *
 * `today` is the household's day ('YYYY-MM-DD'); the browser's when not given.
 */
export function monthlyToTarget(
  targetAmount: number | null | undefined,
  saved: number | null | undefined,
  targetDate: string | null | undefined,
  today: string = todayLocal(),
): MonthlyToTarget {
  if (targetAmount == null || !Number.isFinite(targetAmount) || toCents(targetAmount) <= 0) return { state: 'no-target' };
  const savedCents = saved != null && Number.isFinite(saved) ? toCents(saved) : 0;
  // In whole cents: 1000 − 849.70 is 150.29999999999995 in floats, and 150.30 left is 150.30.
  const remainingCents = toCents(targetAmount) - savedCents;
  if (remainingCents <= 0) return { state: 'funded', remaining: 0 };
  const remaining = centsToAmount(remainingCents);

  const targetDay = calendarDatePart(targetDate);
  const from = calendarDatePart(today);
  if (!targetDay || !from) return { state: 'no-date', remaining };
  if (targetDayPassed(from, targetDay)) return { state: 'past', remaining, targetDate: targetDay };

  const months = monthsToSaveIn(from, targetDay);
  // Whole cents over whole months: exact, or far enough from a whole number to round up.
  return { state: 'needed', remaining, targetDate: targetDay, months, amount: centsToAmount(Math.ceil(remainingCents / months)) };
}

/**
 * What an envelope needs saved each month to reach its target by its target date, for the
 * "monthly amount is too low" check: {@link monthlyToTarget}'s sum, but a target already past
 * asks for everything that's left now (one month), and a reached one for nothing. Returns null
 * without a target amount or a target date — there is nothing to check against.
 */
export function requiredMonthlySavings(
  targetAmount: number,
  balance: number,
  targetDate: string | null | undefined,
  today: Date | string = todayLocal(),
): { amount: number; remaining: number; months: number } | null {
  const from = typeof today === 'string' ? today : toCalendarDateString(today);
  const plan = monthlyToTarget(targetAmount, balance, targetDate, from);
  if (plan.state === 'needed') return { amount: plan.amount, remaining: plan.remaining, months: plan.months };
  if (plan.state === 'past') return { amount: plan.remaining, remaining: plan.remaining, months: 1 };
  const targetDay = calendarDatePart(targetDate);
  if (plan.state === 'funded' && targetDay) return { amount: 0, remaining: 0, months: monthsToSaveIn(from, targetDay) };
  return null;
}
