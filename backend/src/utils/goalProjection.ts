import { CALENDAR_DAY_YEARS, monthsToSaveIn, savedByMonth, targetDayPassed } from '@nuggets/shared';

/**
 * The day a goal is reached by when `months` more monthly amounts cover what is left, counted
 * in calendar months as the suggested monthly amount is (`monthsToSaveIn`, @nuggets/shared):
 * one amount goes in in each budget month, this month's first, so they are saved by the first
 * day of the month `months` after today's (two from Nov 15: November's and December's, by
 * Jan 1). With a target date in today's month that one amount meets, the day is the target
 * date: what is left of this month is the month to save in. So the day is on or before
 * `targetDate` exactly when `months` is at most `monthsToSaveIn(today, targetDate)`.
 *
 * Null past the last year a calendar date may be in (CALENDAR_DAY_YEARS): a goal saving a cent
 * a month toward a million would be met in the year 8 million, which a Date can't hold (a
 * RangeError: the goals list answered 500), and a year past 9999 isn't a 'YYYY-MM-DD' date.
 */
export function projectedDay(today: string, months: number, targetDate: string | null): string | null {
    if (!Number.isFinite(months)) return null;
    const { year, month } = savedByMonth(today, months);
    if (year > CALENDAR_DAY_YEARS.max) return null;
    const day = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
    const inTime = targetDate !== null && !targetDayPassed(today, targetDate) && months <= monthsToSaveIn(today, targetDate);
    return inTime && targetDate < day ? targetDate : day;
}
