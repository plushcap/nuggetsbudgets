import { calendarDatePart, parseCalendarDate, todayLocal } from './dateUtils';
import { perMonthToCover } from './currency';

/**
 * When a bill is due, by the backend's rule (backend/src/services/bills/schedule.ts):
 * its anchor date (recurring_next_payment_date) plus whole multiples of its frequency
 * in months, on the anchor's day of the month, or the month's last day when the month
 * is shorter (an anchor of Jan 31 is due Feb 28, then Mar 31). Days are 'YYYY-MM-DD'.
 */

const pad = (value: number) => String(value).padStart(2, '0');

/** The bill's due day `months` months after its anchor's month. */
function dueDayAfter(anchor: string, months: number): string {
  const index = Number(anchor.slice(0, 4)) * 12 + Number(anchor.slice(5, 7)) - 1 + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const lastDay = new Date(year, month, 0).getDate();
  return `${year}-${pad(month)}-${pad(Math.min(Number(anchor.slice(8, 10)), lastDay))}`;
}

/**
 * The first day on or after `today` that the bill is due ('YYYY-MM-DD'), or null
 * without a valid anchor and a whole number of months. A payment due later this
 * month is this month's: counting whole months alone skipped it (Jan 15 monthly,
 * on Mar 10, gave Apr 15).
 */
export function nextDueDate(anchor: string | undefined | null, frequencyMonths: number | undefined | null, today: string = todayLocal()): string | null {
  const start = calendarDatePart(anchor ?? undefined);
  if (!start || !frequencyMonths || !Number.isInteger(frequencyMonths) || frequencyMonths < 1) return null;
  if (start >= today) return start;

  const monthsToToday =
    (Number(today.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(today.slice(5, 7)) - Number(start.slice(5, 7));
  // The last due month on or before today's month; its day may still be ahead.
  let periods = Math.floor(monthsToToday / frequencyMonths);
  let due = dueDayAfter(start, periods * frequencyMonths);
  while (due < today) {
    periods += 1;
    due = dueDayAfter(start, periods * frequencyMonths);
  }
  return due;
}

/** {@link nextDueDate} as a `Date` at local midnight, for date math and display. */
export function calculateNextPaymentDate(anchor: string | undefined | null, frequencyMonths: number | undefined | null): Date | null {
  const due = nextDueDate(anchor, frequencyMonths);
  return due ? parseCalendarDate(due) : null;
}

/**
 * A bill's Frequency, as the bill forms offer it: how often it is due (`months`) and whether it
 * saves up in an envelope (`envelope`, the item's rollover; an Envelope rather than a Monthly
 * item). A bill due less often than monthly saves up between payments. A monthly one is paid from
 * each month's budget, or saved in an envelope when its amount varies: the same amount is budgeted
 * every month, and the envelope's balance takes a high bill and keeps what a low one leaves.
 * The item's history fixes whether it saves up (`definition_locked`).
 */
export interface BillSchedule {
  /** The select's value. */
  key: string;
  months: number;
  envelope: boolean;
  label: string;
}

export const BILL_SCHEDULES: readonly BillSchedule[] = [
  { key: '1', months: 1, envelope: false, label: 'Monthly' },
  { key: '1-envelope', months: 1, envelope: true, label: 'Monthly, saved in an envelope' },
  { key: '2', months: 2, envelope: true, label: 'Every 2 months' },
  { key: '3', months: 3, envelope: true, label: 'Quarterly (3 months)' },
  { key: '6', months: 6, envelope: true, label: 'Every 6 months' },
  { key: '12', months: 12, envelope: true, label: 'Yearly (12 months)' },
  { key: '24', months: 24, envelope: true, label: 'Every 2 years' },
];

/** The Frequency choice of a bill due every `months` that saves up (`envelope`) or not. */
export const billScheduleKey = (months: number, envelope: boolean): string =>
  months === 1 && envelope ? '1-envelope' : String(months);

/** The schedule a Frequency choice stands for; undefined for a value the list doesn't have. */
export const billScheduleOf = (key: string): BillSchedule | undefined =>
  BILL_SCHEDULES.find((schedule) => schedule.key === key);

/**
 * What a bill budgets each month when no amount is given: what covers its `amount` by when it is
 * due, less what its envelope holds (`held`). A monthly bill budgets its amount: a monthly
 * envelope's balance takes a bill's highs and lows rather than being spent down.
 */
export const defaultBillBudget = (amount: number, held: number, months: number): number =>
  perMonthToCover(amount, months > 1 ? held : 0, months);
