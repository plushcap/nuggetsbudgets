/**
 * Calendar dates and instants.
 *
 * A **calendar date** is a day with no time of day: a Postgres DATE column such
 * as a transaction's transaction_date, a goal's target date, a budget period's
 * start_date/end_date, a bill's due date or a snapshot_date. The API sends it as
 * 'YYYY-MM-DD'. Older responses sent some as an ISO timestamp instead
 * ('YYYY-MM-DDT00:00:00.000Z', or 'YYYY-MM-DDT05:00:00.000Z' from a server five
 * hours west of UTC); its date part is the day, and every helper here accepts both.
 *
 * Never pass a calendar date to `new Date(value)`: that reads it as midnight UTC,
 * which is the evening before anywhere west of UTC, so the day shows, sorts into
 * a chart bucket and compares one day early (on the 1st, one month early). And
 * never take "today" from `toISOString()`: that is the UTC day, which is already
 * tomorrow on a US evening and still yesterday on an early morning east of UTC.
 * `npm run lint:guard` rejects both.
 *
 * An **instant** (a timestamptz: `created_at`, `*_at`, sync times, an account's
 * `import_balance_date`, an attachment's `date_uploaded`) is a moment, and
 * `new Date(iso)` is right for it. `formatInstantDate` shows the local day it
 * happened on. Classify a field by what it stores, not by its name.
 */

import { logger } from './logger';

type DateInput = string | null | undefined;

// 'YYYY-MM-DD', alone or followed by a time ('T…', or ' …' as Postgres prints one).
const DATE_PART = /^(\d{4})-(\d{2})-(\d{2})(?=$|[T ])/;

/** Local midnight of y-m-d (1-based month), also for years below 100. */
function localDate(year: number, month: number, day: number): Date {
  const date = new Date(2000, 0, 1);
  date.setFullYear(year, month - 1, day);
  return date;
}

function splitDatePart(part: string): [number, number, number] {
  const [year = NaN, month = NaN, day = NaN] = part.split('-').map(Number);
  return [year, month, day];
}

/**
 * The 'YYYY-MM-DD' day of a calendar date the API sent either as 'YYYY-MM-DD'
 * or as an ISO timestamp 'YYYY-MM-DDT…'. Null when there is no value or it is
 * not a real day.
 */
export function calendarDatePart(value: DateInput): string | null {
  if (!value) return null;
  const match = DATE_PART.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = localDate(year, month, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** The local calendar day of a `Date` (a date picker's choice, a computed day), as 'YYYY-MM-DD'. */
export function toCalendarDateString(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Today in the user's time zone, as 'YYYY-MM-DD': the default for any "today" date field. */
export function todayLocal(): string {
  return toCalendarDateString(new Date());
}

/**
 * A calendar date as a `Date` at local midnight of that day, for date-fns,
 * chart buckets and local getters (`getMonth()`, `getDate()`, ...). An Invalid
 * Date when the value is not a calendar date.
 */
export function parseCalendarDate(value: DateInput): Date {
  const part = calendarDatePart(value);
  return part ? localDate(...splitDatePart(part)) : new Date(NaN);
}

/** A day as the app's tables and lists write one: "Nov 14, 2026". Pass it as the formatters' `options`. */
export const MEDIUM_DATE: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

/**
 * Format a calendar date like `toLocaleDateString(locale, options)` does, on its
 * own day. '' when there is no value; the value unchanged when it is not a date.
 */
export function formatCalendarDate(value: DateInput, locale?: string, options?: Intl.DateTimeFormatOptions): string {
  if (!value) return '';
  const date = parseCalendarDate(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(locale, options);
}

/** A day without its year, as "Nov 14". Pass it as the formatters' `options`. */
export const MONTH_DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

/** A calendar date in US English, as "Nov 14, 2026" ({@link MEDIUM_DATE}). */
export const mediumDate = (day: string): string => formatCalendarDate(day, 'en-US', MEDIUM_DATE);

/** A calendar date in US English without its year, as "Nov 14" ({@link MONTH_DAY}). */
export const monthDay = (day: string): string => formatCalendarDate(day, 'en-US', MONTH_DAY);

/** A calendar date as the reader's locale writes {@link MEDIUM_DATE} ("Nov 14, 2026" in US English). */
export const localMediumDate = (day: string): string => formatCalendarDate(day, undefined, MEDIUM_DATE);

/** A calendar date as the reader's locale writes {@link MONTH_DAY} ("Nov 14" in US English). */
export const localMonthDay = (day: string): string => formatCalendarDate(day, undefined, MONTH_DAY);

/** The 'YYYY-MM' month a calendar date falls in (a month bucket key), or null. */
export function calendarMonthKey(value: DateInput): string | null {
  return calendarDatePart(value)?.slice(0, 7) ?? null;
}

/**
 * Format a 'YYYY-MM' month key (or the month of a calendar date), by default as
 * "October 2026". The value unchanged when it is not a month.
 */
export function formatCalendarMonth(
  month: string,
  locale: string = 'en-US',
  options: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric' },
): string {
  const key = /^\d{4}-\d{2}$/.test(month) ? month : calendarMonthKey(month);
  const firstOfMonth = key && calendarDatePart(`${key}-01`);
  return firstOfMonth ? formatCalendarDate(firstOfMonth, locale, options) : month;
}

/**
 * Whole calendar days from `from` to `to`: 1 from today to tomorrow, negative
 * when `to` is earlier, NaN when either is not a date. Counts days rather than
 * 24-hour spans, so a daylight-saving change between them doesn't skew it.
 */
export function calendarDaysBetween(from: DateInput, to: DateInput): number {
  const a = calendarDatePart(from);
  const b = calendarDatePart(to);
  if (!a || !b) return NaN;
  const utcMidnight = (part: string) => {
    const [year, month, day] = splitDatePart(part);
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    return date.getTime();
  };
  return Math.round((utcMidnight(b) - utcMidnight(a)) / 86_400_000);
}

/** Months as years: "7 years", "6 years 5 months", "5 months", "None". */
export function monthsText(months: number): string {
  if (months <= 0) return 'None';
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const y = years === 0 ? '' : `${years} ${years === 1 ? 'year' : 'years'}`;
  const m = rest === 0 ? '' : `${rest} ${rest === 1 ? 'month' : 'months'}`;
  return [y, m].filter(Boolean).join(' ');
}

/**
 * Compare two calendar dates for `Array.prototype.sort`: earliest first, with
 * values that are not dates last. Pass `(b, a)` for newest first.
 */
export function compareCalendarDates(a: DateInput, b: DateInput): number {
  const x = calendarDatePart(a);
  const y = calendarDatePart(b);
  if (x === y) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  return x < y ? -1 : 1;
}

/** Whether calendar date `date` falls within `start`..`end`, both days included. False when any is not a date. */
export function isCalendarDateInRange(date: DateInput, start: DateInput, end: DateInput): boolean {
  const day = calendarDatePart(date);
  const first = calendarDatePart(start);
  const last = calendarDatePart(end);
  return !!day && !!first && !!last && first <= day && day <= last;
}

/**
 * Format the local day an instant (a timestamptz such as `created_at`)
 * happened on, like `toLocaleDateString(locale, options)`. Not for calendar
 * dates. '' when there is no value; the value unchanged when it doesn't parse.
 */
export function formatInstantDate(value: DateInput, locale?: string, options?: Intl.DateTimeFormatOptions): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(locale, options);
}

/** Which day an instant fell on, said from today; null when it is further off. */
export function relativeDay(instant: string): 'Today' | 'Tomorrow' | 'Yesterday' | null {
  const day = new Date(instant).toDateString();
  const now = new Date();
  const dayFromNow = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).toDateString();
  if (day === dayFromNow(0)) return 'Today';
  if (day === dayFromNow(1)) return 'Tomorrow';
  return day === dayFromNow(-1) ? 'Yesterday' : null;
}

/** The day an instant fell on, "Nov 13", with the year only when it isn't this one; `options` add to it, such as the weekday. */
export const shortDay = (instant: string, options: Intl.DateTimeFormatOptions = {}): string =>
  formatInstantDate(instant, undefined, {
    month: 'short',
    day: 'numeric',
    ...(new Date(instant).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
    ...options,
  });

/** An instant's time of day, "3:00 AM". */
export const shortTime = (instant: string): string => new Date(instant).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/**
 * An instant, short, as a summary says it: "Today 3:00 AM", "Tomorrow 3:00 AM", "Nov 12, 3:00 AM",
 * with the year only when it isn't this one.
 */
export function shortInstant(instant: string): string {
  if (Number.isNaN(new Date(instant).getTime())) return instant;
  const relative = relativeDay(instant);
  return relative ? `${relative} ${shortTime(instant)}` : `${shortDay(instant)}, ${shortTime(instant)}`;
}

/** Display presets for calendar dates, built on the helpers above. */
export class DateUtils {
  /**
   * A calendar date ('YYYY-MM-DD' or 'YYYY-MM-DDT…') as a `Date` at local
   * midnight of that day. Throws when the value is not a calendar date.
   */
  static parseBusinessDate(dateString: string): Date {
    const date = parseCalendarDate(dateString);
    if (Number.isNaN(date.getTime())) {
      throw new Error('Invalid date format. Expected YYYY-MM-DD');
    }
    return date;
  }

  /** A calendar date as "Sep 1, 2025". */
  static formatForDisplay(dateString: string, locale: string = 'en-US'): string {
    return DateUtils.formatPreset(dateString, locale, MEDIUM_DATE);
  }

  /** A calendar date as "09/01/2025". */
  static formatDateUS(dateString: string): string {
    return DateUtils.formatPreset(dateString, 'en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
  }

  private static formatPreset(dateString: string, locale: string, options: Intl.DateTimeFormatOptions): string {
    if (!calendarDatePart(dateString)) {
      logger.warn({ dateString }, 'Date formatting error');
      return dateString;
    }
    return formatCalendarDate(dateString, locale, options);
  }
}

const MONTH_NAMES = Array.from({ length: 12 }, (_, i) => new Date(2000, i).toLocaleDateString('en-US', { month: 'long' }));

/** A month's name ("December"), by its number, 1 to 12. */
export const monthName = (month: number): string => MONTH_NAMES[month - 1] ?? '';
