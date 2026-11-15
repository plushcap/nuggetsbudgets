/**
 * The one way the months to a target date are counted, for a goal and for an envelope alike,
 * in the browser (the monthly amount suggested) and on the server (a goal's projection).
 *
 * Money goes into a goal or an envelope once in each budget period, and a period is a calendar
 * month. So the months are calendar months, and days of the month don't count.
 */

/** A calendar day's months since year 0, so two days' months subtract. */
const monthIndex = (day: string): number => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;

/**
 * The months left to save in, from `today` to `targetDate` (both 'YYYY-MM-DD'; `today` is the
 * household's day): one for each calendar month from today's up to, not including, the
 * target's, and never fewer than one.
 *
 * - This month counts: what is left of it is a month to save in, whatever today's day is.
 * - The target's month doesn't: the money is to be saved before that month begins. So any day
 *   of next month is one month away, and Nov 15 to Jan 10 is two (November and December).
 * - A target in this month has one month, this one.
 * - A target day before today has passed ({@link targetDayPassed}): there are no months to
 *   save in, and callers say so instead of asking. Asked anyway, the answer is 1.
 */
export const monthsToSaveIn = (today: string, targetDate: string): number => Math.max(1, monthIndex(targetDate) - monthIndex(today));

/** Whether `targetDate` is a day before `today` (both 'YYYY-MM-DD'): by the day, not the month. */
export const targetDayPassed = (today: string, targetDate: string): boolean => targetDate < today;

/**
 * The month `months` monthly amounts from `today` are saved by, as its first day: saving in
 * this month and each one after it, the last of them is in hand when the month `months` after
 * today's begins (two amounts from Nov 15: November's and December's, saved by Jan 1). The
 * year may be past 9999: the caller checks it.
 */
export const savedByMonth = (today: string, months: number): { year: number; month: number } => {
  const index = monthIndex(today) + months;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
};

/**
 * The cases every side that counts months is tested against (the browser's suggestion and the
 * server's projection): `months` is {@link monthsToSaveIn}, `passed` is {@link targetDayPassed}.
 */
export const SAVING_MONTHS_CASES: readonly { today: string; target: string; months: number; passed: boolean; why: string }[] = [
  { today: '2026-11-15', target: '2026-11-15', months: 1, passed: false, why: 'the target is today' },
  { today: '2026-11-15', target: '2026-11-30', months: 1, passed: false, why: 'later this month' },
  { today: '2026-11-01', target: '2026-11-30', months: 1, passed: false, why: 'the whole of this month' },
  { today: '2026-11-15', target: '2026-12-01', months: 1, passed: false, why: 'the first day of next month' },
  { today: '2026-11-15', target: '2026-12-31', months: 1, passed: false, why: 'the last day of next month' },
  { today: '2026-11-30', target: '2026-12-01', months: 1, passed: false, why: 'across a month end, a day apart' },
  { today: '2026-11-15', target: '2027-01-01', months: 2, passed: false, why: 'December to January' },
  { today: '2026-11-15', target: '2027-01-14', months: 2, passed: false, why: 'a day short of two months by the day' },
  { today: '2026-11-15', target: '2027-01-15', months: 2, passed: false, why: 'two months to the day' },
  { today: '2026-11-15', target: '2027-01-31', months: 2, passed: false, why: 'the end of the target month' },
  { today: '2026-12-31', target: '2027-01-01', months: 1, passed: false, why: 'the last day of a year to the first of the next' },
  { today: '2026-12-01', target: '2027-12-01', months: 12, passed: false, why: 'a year' },
  { today: '2026-12-31', target: '2028-02-01', months: 14, passed: false, why: 'over two year ends' },
  { today: '2027-01-31', target: '2027-02-28', months: 1, passed: false, why: 'from a 31-day month into February' },
  { today: '2027-01-31', target: '2027-03-01', months: 2, passed: false, why: 'over a 28-day February' },
  { today: '2028-01-31', target: '2028-02-29', months: 1, passed: false, why: 'to a leap day' },
  { today: '2028-02-29', target: '2028-03-01', months: 1, passed: false, why: 'from a leap day' },
  { today: '2028-02-29', target: '2029-02-28', months: 12, passed: false, why: 'a leap day to the next February' },
  { today: '2026-11-15', target: '2026-11-14', months: 1, passed: true, why: 'yesterday, in this month' },
  { today: '2026-11-15', target: '2026-10-31', months: 1, passed: true, why: 'last month' },
  { today: '2026-11-15', target: '2025-11-15', months: 1, passed: true, why: 'a year ago' },
  { today: '2027-01-01', target: '2026-12-31', months: 1, passed: true, why: 'the last day of last year' },
];
