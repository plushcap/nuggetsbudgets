import React from 'react';
import { Box } from '@radix-ui/themes';
import type { BudgetItemUsage } from '@nuggets/shared';
import Notice from '../Notice';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { useBudgetItemUsageQuery } from '../../hooks/queries';
import { MEDIUM_DATE, formatCalendarDate } from '../../utils/dateUtils';

/**
 * A budget item's kind (income or expense, monthly or envelope) and whether it rolls over
 * can't change once it has history: a transaction, money moved or a starting balance, planned
 * amounts in more than one month or in one gone by, a goal that counts it. The budget figures
 * are worked out from the item as it is now, so the change would restate past months. The
 * server decides (`definition_locked` on the item and on its usage) and refuses the change
 * (409 BUDGET_ITEM_DEFINITION_LOCKED); the edit pages and dialogs disable the controls by its
 * word and say why.
 */

/**
 * The item's usage, for a dialog that has only its uuid: whether its history fixes its kind
 * (false until the usage has loaded) and where a change of its starting balance would be filed.
 */
export function useDefinitionLock(uuid: string | null | undefined): {
  locked: boolean;
  loading: boolean;
  startingBalanceFiling: BudgetItemUsage['starting_balance_filing'];
  startingBalanceDate: BudgetItemUsage['starting_balance_date'];
} {
  const usage = useBudgetItemUsageQuery(uuid ?? null);
  return {
    locked: usage.data?.definition_locked === true,
    loading: usage.isLoading,
    startingBalanceFiling: usage.data?.starting_balance_filing ?? null,
    startingBalanceDate: usage.data?.starting_balance_date ?? null,
  };
}

/** The short reason, shown under a disabled control. */
export const DEFINITION_LOCKED_REASON =
  'This can’t change: the item has transactions or budget history, and past months would show differently. Make a new budget item for the new way, and archive this one.';

/** The reason in full, naming the item. */
export const definitionLockedText = (name: string): string =>
  `${name} has transactions or budget history, so its kind and whether it rolls over can’t change: that would change what past months show. ` +
  'Make a new budget item for the new way, and archive this one when it is no longer needed.';

/** Shown where a choice would change the item's kind, once its history fixes that. */
export const DefinitionLockedNote: React.FC<{ name: string; id?: string }> = ({ name, id }) => (
  <Box {...(id ? { id } : {})}>
    <Notice tone="warn" title="This can’t change any more">
      {definitionLockedText(name)}
    </Notice>
  </Box>
);

/**
 * By the starting-balance field, before saving: the month the starting balance is in (or one
 * after it) is closed, so a change is filed in the current open month instead. Nothing while
 * a change goes where the starting balance is.
 */
export function startingBalanceFilingText(filing: BudgetItemUsage['starting_balance_filing'] | undefined): string | null {
  if (!filing) return null;
  return filing.filed_in_period_name
    ? `${filing.closed_period_name} is closed, so a change here is filed in ${filing.filed_in_period_name} as a correction. The closed months keep their figures; the balance from ${filing.filed_in_period_name} on includes it.`
    : `${filing.closed_period_name} is closed and no open budget period comes after it, so the starting balance can’t be changed until there is one.`;
}

/**
 * How the starting-balance date field may change: the server's word (`starting_balance_date` on
 * the item's usage), never worked out here. A new date moves the starting balance to its month,
 * so the server refuses one with a closed month between (409 BUDGET_PERIOD_CLOSED); clearing it
 * leaves the starting balance where it is.
 */
export interface StartingBalanceDateControl {
  /** No date may be set: the picker is off, with `hint` saying why. */
  disabled: boolean;
  /** The date may be cleared (the clear button stays, the picker off or not). */
  canClear: boolean;
  /** The first and last days the picker offers ('YYYY-MM-DD'); null for no limit that way. */
  earliest: string | null;
  latest: string | null;
  /** Why some dates, or all, can't be chosen; null while any can. */
  hint: string | null;
}

/** The control for the field from the usage answer; while it hasn't loaded, or for an item that doesn't roll over, any date. */
export function startingBalanceDateControl(rule: BudgetItemUsage['starting_balance_date'] | undefined): StartingBalanceDateControl {
  const open: StartingBalanceDateControl = { disabled: false, canClear: true, earliest: null, latest: null, hint: null };
  if (!rule) return open;
  const closed = rule.closed_period_name ?? 'A month';
  if (!rule.can_set) {
    return {
      ...open,
      disabled: true,
      canClear: rule.can_clear,
      hint: `This can’t change while ${closed} is closed: the starting balance stays in the month it is in.${rule.can_clear ? ' The date can still be cleared, which leaves it there.' : ''}`,
    };
  }
  const day = (value: string) => formatCalendarDate(value, undefined, MEDIUM_DATE);
  const range =
    rule.earliest && rule.latest ? `from ${day(rule.earliest)} to ${day(rule.latest)}`
    : rule.earliest ? `from ${day(rule.earliest)} on`
    : rule.latest ? `up to ${day(rule.latest)}`
    : null;
  return {
    ...open,
    canClear: rule.can_clear,
    earliest: rule.earliest,
    latest: rule.latest,
    hint: range ? `${closed} is closed, so a new date can be ${range}: the starting balance can’t move across a closed month.` : null,
  };
}

/** The saved item's answer, when its starting-balance change was filed in another month: what the toast says. */
export function startingBalanceCorrectionText(
  correction: { amount: number; closed_period_name: string; filed_in_period_name: string } | undefined,
): string | null {
  if (!correction) return null;
  return `${correction.closed_period_name} is closed, so the correction of ${ledgerMoney(correction.amount)} was filed in ${correction.filed_in_period_name}.`;
}
