import {
  addMonthsToDay,
  centsAmount,
  isCalendarDay,
  loanStatus,
  monthIndexOf,
  type Loan,
  type LoanDetail,
  type LoanMonth,
  type LoanPlan,
  type LoanPlanTerms,
  type LoanPlanCreateRequest,
} from '@nuggets/shared';
import type { TrendPoint } from '../components/reports/TrendChart';
import { centsToAmount, toCents } from './currency';
import { formatCalendarMonth, monthsText } from './dateUtils';

/**
 * What the loan pages share: a loan's months as chart points, and the words for its payoff. The
 * payoff itself is `@nuggets/shared`'s loanSchedule.ts, which the server runs too.
 */

/** A month as the pages name a payoff: "Mar 2031". */
export const shortMonth = (day: string): string => formatCalendarMonth(day, 'en-US', { month: 'short', year: 'numeric' });

/** The most months of a projection a chart draws: one that is never paid off stops here. */
const MAX_CHART_MONTHS = 480;

/** What was owed each month so far, the last value of a month; today's is the last point. */
export function historyPoints(history: LoanDetail['history']): TrendPoint[] {
  return [...new Map(history.map(({ date, owed }) => [shortMonth(date), owed]))].map(([x, y]) => ({ x, y }));
}

/**
 * A projection as one point a month, from today's balance on: a month with no payment keeps the one
 * before it. A payment still due this month shows from the next, so the line starts where the
 * balance's own ends.
 */
export function projectionPoints(today: string, owed: number, months: readonly LoanMonth[]): TrendPoint[] {
  const owedAfter = new Map(months.map((month) => [monthIndexOf(month.date), month.owedCents]));
  const now = monthIndexOf(today);
  const last = months[months.length - 1];
  const count = last ? Math.min(monthIndexOf(last.date) - now, MAX_CHART_MONTHS) : 0;
  const points: TrendPoint[] = [{ x: shortMonth(today), y: owed }];
  let left = owedAfter.get(now) ?? toCents(owed);
  for (let at = 1; at <= count; at++) {
    left = owedAfter.get(now + at) ?? left;
    points.push({ x: shortMonth(addMonthsToDay(`${today.slice(0, 7)}-01`, at)), y: centsAmount(left) });
  }
  return points;
}

/** The calculator's boxes: a whole monthly payment, and the payments on top (0 and '' for none). */
export interface TriedPayment {
  monthly: number;
  oneTimeAmount: number;
  oneTimeDate: string;
  yearlyAmount: number;
  yearlyMonth: number;
}

/** How a loan is paid now: its bill's amount, and the payments on top of the plan it follows. */
export function presentPayment(loan: Loan): TriedPayment {
  const plan = loan.plans.find((candidate) => candidate.in_use);
  return paymentOfPlan(loan, plan ?? null);
}

/** What the calculator shows for a saved plan. */
export function paymentOfPlan(loan: Loan, plan: LoanPlan | null): TriedPayment {
  return {
    monthly: plan?.monthly_payment ?? loan.bill?.monthly_amount ?? 0,
    oneTimeAmount: plan?.one_time_amount ?? 0,
    oneTimeDate: plan?.one_time_date ?? '',
    yearlyAmount: plan?.yearly_amount ?? 0,
    yearlyMonth: plan?.yearly_month ?? 1,
  };
}

/** The boxes as the payoff math and a saved plan read them. A one-time payment counts once it has its day. */
export function planOfTried(tried: TriedPayment): LoanPlanTerms & Omit<LoanPlanCreateRequest, 'name'> {
  const once = tried.oneTimeAmount > 0 && isCalendarDay(tried.oneTimeDate);
  const yearly = tried.yearlyAmount > 0;
  return {
    monthly_payment: tried.monthly,
    one_time_amount: once ? tried.oneTimeAmount : null,
    one_time_date: once ? tried.oneTimeDate : null,
    yearly_amount: yearly ? tried.yearlyAmount : null,
    yearly_month: yearly ? tried.yearlyMonth : null,
  };
}

export const sameTried = (a: TriedPayment, b: TriedPayment): boolean => JSON.stringify(planOfTried(a)) === JSON.stringify(planOfTried(b));

/** How far one payoff is from another, in words: "1 year 4 months sooner", "2 months later", null for the same month. */
export function payoffDifference(from: string | null, to: string | null): string | null {
  if (from === null || to === null) return null;
  const sooner = monthIndexOf(from) - monthIndexOf(to);
  if (sooner === 0) return null;
  return `${monthsText(Math.abs(sooner))} ${sooner > 0 ? 'sooner' : 'later'}`;
}

/** Loans still being paid: active, with something owed (or a balance that couldn't be read). */
export const isOwedOn = (loan: Loan): boolean => loan.status === loanStatus.enum.active && !loan.paid_off;

/** What the loans come to together. */
export interface LoanTotals {
  /** null while one balance can't be read. */
  owed: number | null;
  monthly: number;
  /** The day the last is paid off; null when one never is, or has no bill to plan with. */
  debtFreeBy: string | null;
}

export function loanTotals(loans: readonly Loan[]): LoanTotals {
  const owing = loans.filter(isOwedOn);
  const ends = owing.map((loan) => loan.outlook?.payoff_date ?? null);
  return {
    owed: owing.some((loan) => loan.owed === null) ? null : centsToAmount(owing.reduce((sum, loan) => sum + toCents(loan.owed ?? 0), 0)),
    monthly: centsToAmount(owing.reduce((sum, loan) => sum + toCents(loan.bill?.monthly_amount ?? 0), 0)),
    debtFreeBy: ends.reduce<string | null>((latest, end) => (latest === null || end === null ? null : end > latest ? end : latest), ends[0] ?? null),
  };
}

/** A rate as people write it: "6.5%". */
export const rateText = (rate: number): string => `${rate.toLocaleString('en-US', { maximumFractionDigits: 3 })}%`;

/** A balance kept by hand is old after this many days: a payment has likely been made since. */
export const STALE_BALANCE_DAYS = 35;
