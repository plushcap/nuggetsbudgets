/**
 * Calendar-day arithmetic for the retirement engine, on 'YYYY-MM-DD' text (shared can't use the
 * backend's `utils/calendarDate.ts`). Never through a `Date` in local time.
 */

/** A day's month as a count of months since year 0, so two months subtract. */
export const monthIndexOf = (day: string): number => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;

/** The year of a month index. */
export const yearOfMonthIndex = (index: number): number => Math.floor(index / 12);

const pad = (n: number, width: number): string => String(n).padStart(width, '0');

const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** `day` plus `months`, its day of the month kept, or the month's last when it has fewer days (Jan 31 + 1 = Feb 28). */
export function addMonthsToDay(day: string, months: number): string {
  const index = monthIndexOf(day) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const dayOfMonth = Math.min(Number(day.slice(8, 10)), daysInMonth(year, month));
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(dayOfMonth, 2)}`;
}

/** The day before `day`. */
export function previousDay(day: string): string {
  const date = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)) - 1));
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1, 2)}-${pad(date.getUTCDate(), 2)}`;
}
