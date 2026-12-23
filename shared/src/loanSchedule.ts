import { addMonthsToDay, monthIndexOf } from './retirementDates.js';

/**
 * A loan's payoff: the one place the math is. The loan page's what-if, the server's payoff dates
 * and the MCP tools all run it, so they never disagree.
 *
 * Money is whole cents and positive. Interest is charged once a month, a twelfth of the year's
 * rate on what is owed, rounded to the cent (a loan that charges by the day differs a little). A
 * payment covers the month's interest first, then the balance; escrow is never in it. The last
 * payment is only what is left, or takes the few dollars rounding left over ({@link smallRest}).
 */

/** A rate (percent a year) from a day on. The earliest also counts before its day. */
export interface LoanRate {
  effective_date: string;
  rate: number;
}

/** What a payoff is worked out from. */
export interface LoanTerms {
  /** Owed now. */
  owedCents: number;
  /** Paid each month toward the loan: interest and principal, no escrow. */
  paymentCents: number;
  /** The day the next payment is due. */
  nextPayment: string;
  /** The day of the month payments fall on (the month's last day where it is shorter); the next payment's by default. */
  dueDay?: number | undefined;
  rates: readonly LoanRate[];
  /** One payment on top, made with the first payment due on or after its day. */
  oneTime?: { date: string; cents: number } | null | undefined;
  /** A payment on top every year, made with that month's (1 to 12). */
  yearly?: { month: number; cents: number } | null | undefined;
}

/** One month's payment, and what is owed after it. */
export interface LoanMonth {
  date: string;
  interestCents: number;
  /** Off the balance by the monthly payment; below 0 when it doesn't cover the interest. */
  principalCents: number;
  /** Off the balance on top of it: one-time and yearly payments. */
  extraCents: number;
  owedCents: number;
}

export interface LoanProjection {
  months: LoanMonth[];
  /** The last payment's day; null when the loan is never paid off this way. */
  payoffDate: string | null;
  /** All the interest still to pay; null when it is never paid off. */
  interestCents: number | null;
  /** Whether the monthly payment is more than the next month's interest. */
  coversInterest: boolean;
}

/** The most months a payoff is followed: past a hundred years the loan reads as never paid off. */
export const LOAN_MAX_MONTHS = 1200;

/** The rate on `day`: the latest that has started, else the earliest; 0 with none. */
export function loanRateOn(rates: readonly LoanRate[], day: string): number {
  let started: LoanRate | undefined;
  let earliest: LoanRate | undefined;
  for (const rate of rates) {
    if (!earliest || rate.effective_date < earliest.effective_date) earliest = rate;
    if (rate.effective_date <= day && (!started || rate.effective_date > started.effective_date)) started = rate;
  }
  return (started ?? earliest)?.rate ?? 0;
}

/** A month's interest on `owedCents` at `rate` percent a year. */
export const monthInterestCents = (owedCents: number, rate: number): number => Math.round((owedCents * rate) / 1200);

/** The payment day `index` months after `first`, on `dueDay` or the month's last day. */
export function loanPaymentDay(first: string, index: number, dueDay: number = Number(first.slice(8, 10))): string {
  // From the first of the month, so a short month doesn't lose the day for good.
  const month = addMonthsToDay(`${first.slice(0, 7)}-01`, index).slice(0, 7);
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return `${month}-${String(Math.min(dueDay, lastDay)).padStart(2, '0')}`;
}

/** The day of month `index` of a loan's payments. */
const paymentDay = (terms: LoanTerms, index: number): string =>
  index === 0 ? terms.nextPayment : loanPaymentDay(terms.nextPayment, index, terms.dueDay);

/** What is paid on top in the payment due `date` (the one after `previous`). */
function extraDue(terms: LoanTerms, date: string, previous: string | null): number {
  const { oneTime, yearly } = terms;
  const once = oneTime && oneTime.date <= date && (previous === null || oneTime.date > previous) ? oneTime.cents : 0;
  return once + (yearly && yearly.month === Number(date.slice(5, 7)) ? yearly.cents : 0);
}

/**
 * Whether a payment that leaves `restCents` is the last, and takes it. A lender's payment is rounded
 * to the cent, so after a long term a few dollars are over: they go with the last payment rather
 * than in a month of their own.
 */
const smallRest = (restCents: number, paymentCents: number): boolean => restCents <= Math.min(paymentCents / 50, 20_00);

/** The loan month by month until it is paid off (or never is). `exact` leaves a small rest for a month of its own. */
export function projectLoan(terms: LoanTerms, { exact = false }: { exact?: boolean } = {}): LoanProjection {
  const months: LoanMonth[] = [];
  let owed = Math.max(0, terms.owedCents);
  if (owed === 0) return { months, payoffDate: null, interestCents: 0, coversInterest: true };
  const coversInterest = terms.paymentCents > monthInterestCents(owed, loanRateOn(terms.rates, terms.nextPayment));
  // A balance this far past what is owed only runs away.
  const runaway = owed * 10;
  let interestTotal = 0;
  let previous: string | null = null;
  for (let index = 0; index < LOAN_MAX_MONTHS && owed > 0 && owed <= runaway; index++) {
    const date = paymentDay(terms, index);
    const interest = monthInterestCents(owed, loanRateOn(terms.rates, date));
    let principal = Math.min(terms.paymentCents - interest, owed);
    const extra = Math.min(extraDue(terms, date, previous), owed - principal);
    if (!exact && smallRest(owed - principal - extra, terms.paymentCents)) principal = owed - extra;
    owed -= principal + extra;
    interestTotal += interest;
    months.push({ date, interestCents: interest, principalCents: principal, extraCents: extra, owedCents: owed });
    previous = date;
  }
  const paidOff = owed === 0;
  return { months, payoffDate: paidOff ? months.at(-1)?.date ?? null : null, interestCents: paidOff ? interestTotal : null, coversInterest };
}

/** The level payment that pays `owedCents` off in `months` at `rate` percent a year. */
export function levelPaymentCents(owedCents: number, rate: number, months: number): number {
  const monthly = rate / 1200;
  if (monthly === 0) return Math.ceil(owedCents / months);
  return Math.round((owedCents * monthly) / (1 - (1 + monthly) ** -months));
}

/**
 * The smallest monthly payment (interest and principal) that has the loan paid off by `day`, its
 * other terms as they are; null when `day` is before the next payment.
 */
export function paymentToPayOffBy(terms: LoanTerms, day: string): number | null {
  if (day < terms.nextPayment) return null;
  const paidBy = (paymentCents: number): boolean => {
    const { payoffDate } = projectLoan({ ...terms, paymentCents }, { exact: true });
    return payoffDate !== null && payoffDate <= day;
  };
  let low = 0;
  // All of it with the next payment.
  let high = terms.owedCents + monthInterestCents(terms.owedCents, loanRateOn(terms.rates, terms.nextPayment));
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (paidBy(middle)) high = middle;
    else low = middle;
  }
  return high;
}

/** A loan's own schedule: what it was to be, from what was borrowed. */
export interface LoanSchedule {
  /** The level payment it began with. */
  paymentCents: number;
  payoffDate: string;
  /** What was to be owed after each payment, the first a month after the loan began. */
  points: { date: string; owedCents: number }[];
}

/** The original schedule: a level payment over the term, worked out again when the rate changes. */
export function originalLoanSchedule(loan: { originalCents: number; startDate: string; termMonths: number; rates: readonly LoanRate[] }): LoanSchedule {
  const { originalCents, startDate, termMonths, rates } = loan;
  let owed = originalCents;
  let rate = loanRateOn(rates, startDate);
  let payment = levelPaymentCents(owed, rate, termMonths);
  const first = payment;
  const points: LoanSchedule['points'] = [];
  for (let index = 1; index <= termMonths; index++) {
    const date = loanPaymentDay(startDate, index);
    const now = loanRateOn(rates, date);
    if (now !== rate) {
      rate = now;
      payment = levelPaymentCents(owed, rate, termMonths - index + 1);
    }
    // The last payment takes the cents the rounding left.
    owed = index === termMonths ? 0 : Math.max(0, owed + monthInterestCents(owed, rate) - payment);
    points.push({ date, owedCents: owed });
  }
  return { paymentCents: first, payoffDate: loanPaymentDay(startDate, termMonths), points };
}

/** What a schedule says is owed on `day`; `originalCents` before its first payment. */
export function scheduledOwedOn(schedule: LoanSchedule, originalCents: number, day: string): number {
  let owed = originalCents;
  for (const point of schedule.points) {
    if (point.date > day) break;
    owed = point.owedCents;
  }
  return owed;
}

/** What a loan costs from here on, refinanced at `rate` over `termMonths`. */
export interface Refinance {
  paymentCents: number;
  payoffDate: string | null;
  interestCents: number | null;
  /** The new payment less the present one, below 0 when it is less. */
  paymentChangeCents: number;
  /** Months until the lower payment has paid the closing costs back; null when the payment isn't lower. */
  breakEvenMonths: number | null;
  /** What it saves over the loan's life: the interest it saves, less the closing costs. Null when either loan is never paid off. */
  savesCents: number | null;
}

export function refinanceLoan(terms: LoanTerms, offer: { rate: number; termMonths: number; costsCents: number }): Refinance {
  const paymentCents = levelPaymentCents(terms.owedCents, offer.rate, offer.termMonths);
  const now = projectLoan(terms);
  const then = projectLoan({ ...terms, paymentCents, rates: [{ effective_date: terms.nextPayment, rate: offer.rate }] });
  const lower = terms.paymentCents - paymentCents;
  return {
    paymentCents,
    payoffDate: then.payoffDate,
    interestCents: then.interestCents,
    paymentChangeCents: -lower,
    breakEvenMonths: lower > 0 ? Math.ceil(offer.costsCents / lower) : null,
    savesCents: now.interestCents === null || then.interestCents === null ? null : now.interestCents - then.interestCents - offer.costsCents,
  };
}

/** The shares of a loan paid off that are worth marking, in percent. */
export const LOAN_MILESTONES = [25, 50, 75, 100] as const;

/** The highest milestone `owedCents` of `originalCents` has reached; 0 for none. */
export function loanMilestone(originalCents: number, owedCents: number): number {
  return LOAN_MILESTONES.reduce<number>((reached, percent) => (owedCents <= milestoneOwed(originalCents, percent) ? percent : reached), 0);
}

const milestoneOwed = (originalCents: number, percent: number): number => Math.floor((originalCents * (100 - percent)) / 100);

/** Each milestone: reached already, or the day the projection reaches it (null: never). */
export function loanMilestones(originalCents: number, owedCents: number, months: readonly LoanMonth[]): { percent: number; reached: boolean; date: string | null }[] {
  return LOAN_MILESTONES.map((percent) => {
    const target = milestoneOwed(originalCents, percent);
    if (owedCents <= target) return { percent, reached: true, date: null };
    return { percent, reached: false, date: months.find((month) => month.owedCents <= target)?.date ?? null };
  });
}

/** What each year's payments go to. */
export function loanYears(months: readonly LoanMonth[]): { year: string; interestCents: number; principalCents: number }[] {
  const years = new Map<string, { year: string; interestCents: number; principalCents: number }>();
  for (const month of months) {
    const year = month.date.slice(0, 4);
    const total = years.get(year) ?? { year, interestCents: 0, principalCents: 0 };
    total.interestCents += month.interestCents;
    total.principalCents += month.principalCents + month.extraCents;
    years.set(year, total);
  }
  return [...years.values()];
}

/** Which loan extra money goes to first: the highest rate (the least interest), or the smallest balance (the soonest win). */
export const LOAN_PAYOFF_ORDERS = ['avalanche', 'snowball'] as const;
export type LoanPayoffOrder = (typeof LOAN_PAYOFF_ORDERS)[number];

export interface LoanPayoffPlan {
  /** Each loan's payoff, in the order they are paid off; the ones never paid off last (null). */
  loans: { uuid: string; payoffDate: string | null }[];
  /** The day the last is paid off; null when one never is. */
  debtFreeDate: string | null;
  interestCents: number | null;
}

/**
 * Paying several loans with one extra amount a month: every loan gets its own payment, and the
 * extra, with the payments of the loans already paid off, goes to one loan at a time in `order`.
 */
export function planLoanPayoffs(loans: readonly (LoanTerms & { uuid: string })[], extraCents: number, order: LoanPayoffOrder): LoanPayoffPlan {
  const open = loans.filter((loan) => loan.owedCents > 0).map((loan) => ({ loan, owed: loan.owedCents, payoffDate: null as string | null }));
  const first = open.map(({ loan }) => loan.nextPayment).sort()[0];
  if (first === undefined) return { loans: [], debtFreeDate: null, interestCents: 0 };
  const runaway = open.reduce((sum, { owed }) => sum + owed, 0) * 10;
  let interestTotal = 0;

  for (let step = 0; step < LOAN_MAX_MONTHS; step++) {
    const monthStart = addMonthsToDay(`${first.slice(0, 7)}-01`, step);
    /** Money for whichever loan is first in the order: the extra, and what the paid-off loans no longer take. */
    let spare = extraCents;
    const owing: { state: (typeof open)[number]; date: string; rate: number }[] = [];
    for (const state of open) {
      const index = monthIndexOf(monthStart) - monthIndexOf(state.loan.nextPayment);
      if (index < 0) continue;
      const date = paymentDay(state.loan, index);
      if (state.owed === 0) {
        spare += state.loan.paymentCents;
        continue;
      }
      const rate = loanRateOn(state.loan.rates, date);
      const interest = monthInterestCents(state.owed, rate);
      interestTotal += interest;
      const due = state.owed + interest;
      const previous = index === 0 ? null : paymentDay(state.loan, index - 1);
      let paid = Math.min(state.loan.paymentCents, due);
      const own = Math.min(extraDue(state.loan, date, previous), due - paid);
      if (smallRest(due - paid - own, state.loan.paymentCents)) paid = due - own;
      spare += Math.max(0, state.loan.paymentCents - paid);
      state.owed = due - paid - own;
      if (state.owed === 0) state.payoffDate = date;
      else owing.push({ state, date, rate });
    }
    owing.sort((a, b) => (order === 'avalanche' ? b.rate - a.rate || a.state.owed - b.state.owed : a.state.owed - b.state.owed || b.rate - a.rate));
    for (const { state, date } of owing) {
      const paid = Math.min(spare, state.owed);
      spare -= paid;
      state.owed -= paid;
      if (state.owed === 0) state.payoffDate = date;
    }
    const left = open.reduce((sum, { owed }) => sum + owed, 0);
    if (left === 0 || left > runaway) break;
  }

  const far = '9999-12-31';
  const done = open
    .map(({ loan, payoffDate }) => ({ uuid: loan.uuid, payoffDate }))
    .sort((a, b) => (a.payoffDate ?? far).localeCompare(b.payoffDate ?? far));
  const last = done.at(-1)?.payoffDate ?? null;
  return { loans: done, debtFreeDate: last, interestCents: last === null ? null : interestTotal };
}
