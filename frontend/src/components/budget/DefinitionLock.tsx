import React from 'react';
import { Box } from '@radix-ui/themes';
import type { BudgetItemUsage } from '@nuggets/shared';
import Notice from '../Notice';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { useBudgetItemUsageQuery } from '../../hooks/queries';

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
} {
  const usage = useBudgetItemUsageQuery(uuid ?? null);
  return {
    locked: usage.data?.definition_locked === true,
    loading: usage.isLoading,
    startingBalanceFiling: usage.data?.starting_balance_filing ?? null,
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
 * By the starting-balance date, which it disables: the same closed month keeps the starting
 * balance where it is. A change of the amount is filed elsewhere as a correction, but a moved
 * date has no difference to file, so the server refuses it (409 BUDGET_PERIOD_CLOSED). Null
 * while the date can change.
 */
export function startingBalanceDateLockText(filing: BudgetItemUsage['starting_balance_filing'] | undefined): string | null {
  return filing ? `This can’t change while ${filing.closed_period_name} is closed: the starting balance stays in the month it is in.` : null;
}

/** The saved item's answer, when its starting-balance change was filed in another month: what the toast says. */
export function startingBalanceCorrectionText(
  correction: { amount: number; closed_period_name: string; filed_in_period_name: string } | undefined,
): string | null {
  if (!correction) return null;
  return `${correction.closed_period_name} is closed, so the correction of ${ledgerMoney(correction.amount)} was filed in ${correction.filed_in_period_name}.`;
}
