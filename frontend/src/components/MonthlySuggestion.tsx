import React from 'react';
import { Button } from '@radix-ui/themes';
import { ledgerMoney } from './LedgerMoneyFormat';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { centsToAmount, toCents } from '../utils/currency';
import { DateUtils } from '../utils/dateUtils';
import { type MonthlyToTarget, monthlyToTarget } from '../utils/envelopeSavings';

/**
 * What it takes each month to reach `targetAmount` by `targetDate` from what is `saved`
 * (monthlyToTarget), counted from the household's today (its time zone's, as the server
 * counts; the browser's day until the settings have loaded).
 */
export function useMonthlyToTarget(
  targetAmount: number | null | undefined,
  saved: number | null | undefined,
  targetDate: string | null | undefined,
): MonthlyToTarget {
  const { today } = useHouseholdToday();
  return monthlyToTarget(targetAmount, saved, targetDate, today);
}

/** Whether a monthly amount entered or planned falls short of what the plan needs (by its cents). */
export const fallsShort = (plan: MonthlyToTarget, monthly: number | null | undefined): boolean =>
  plan.state === 'needed' && toCents(monthly != null && Number.isFinite(monthly) ? monthly : 0) < toCents(plan.amount);

const months = (count: number): string => `${count.toLocaleString('en-US')} ${count === 1 ? 'month' : 'months'}`;

interface MonthlySuggestionProps {
  /** The sum, from useMonthlyToTarget. */
  plan: MonthlyToTarget;
  /** The monthly amount entered (a form) or planned (a goal's page), to say or offer the difference. */
  monthly?: number | null | undefined;
  /** A form's: puts the suggested amount in its monthly box. "Use it" shows while the box holds less. */
  onUse?: ((amount: number) => void) | undefined;
  /**
   * `hint` (the default) is a form's line under a field: the suggestion, or why there is none
   * once the date has passed, else `fallback`. `summary` is a page's sentence about a saved
   * goal: every answer in words, with what is left, the months, and how the plan compares.
   */
  detail?: 'hint' | 'summary';
  /** What a hint shows while there is nothing to suggest (no target or date yet, or already saved). */
  fallback?: React.ReactNode;
}

/**
 * The suggested monthly amount, in words: "$250.00 a month gets there by Jun 1, 2027.", and in
 * a form a "Use it" button that fills the monthly box. One wording for the goal forms, the
 * goal's page and a budget item's envelope. Offered, never applied by itself.
 */
const MonthlySuggestion: React.FC<MonthlySuggestionProps> = ({ plan, monthly, onUse, detail = 'hint', fallback = null }) => {
  const summary = detail === 'summary';

  if (plan.state === 'no-target') return summary ? <>Set a target amount to see what it takes each month.</> : <>{fallback}</>;
  if (plan.state === 'funded') return summary ? <>The target is saved: nothing more is needed each month.</> : <>{fallback}</>;
  if (plan.state === 'no-date') {
    return summary ? <>{ledgerMoney(plan.remaining)} is left to save. Set a target date to see what it takes each month.</> : <>{fallback}</>;
  }
  if (plan.state === 'past') {
    return summary ? (
      <>
        The target date, {DateUtils.formatForDisplay(plan.targetDate)}, has passed with {ledgerMoney(plan.remaining)} left to save. Move the date to
        see what it takes each month.
      </>
    ) : (
      <>That date has passed. Pick a later one to see what it takes each month.</>
    );
  }

  const short = fallsShort(plan, monthly);
  const planned = monthly != null && Number.isFinite(monthly) ? toCents(monthly) : 0;
  return (
    <>
      {ledgerMoney(plan.amount)} a month gets there by {DateUtils.formatForDisplay(plan.targetDate)}
      {summary ? `: ${ledgerMoney(plan.remaining)} left over ${months(plan.months)}.` : '.'}
      {summary && planned > 0 && (
        <>
          {' '}
          {short
            ? `The planned ${ledgerMoney(centsToAmount(planned))} a month is ${ledgerMoney(centsToAmount(toCents(plan.amount) - planned))} short.`
            : `The planned ${ledgerMoney(centsToAmount(planned))} a month covers it.`}
        </>
      )}
      {summary && planned <= 0 && ' No monthly contribution is planned.'}
      {onUse && short && (
        <>
          {' '}
          <Button type="button" size="1" variant="ghost" onClick={() => onUse(plan.amount)}>
            Use it
          </Button>
        </>
      )}
    </>
  );
};

export default MonthlySuggestion;
