import type { CloseOutStatement } from '@nuggets/shared';
import type { EnvelopeReconciliation, ZeroBalanceAccount, ZeroBalanceSummary } from '../../services/api';
import { centsToAmount } from '../../utils/currency';

/**
 * A closed month's saved close-out statement (`statement` in its close-out status, money in
 * whole cents) as the Close-out sections read their live figures: the same shapes, so a closed
 * month shows what it showed at the close through the same components.
 */

/**
 * The period statement's figures, as calculateActualRemaining gives them; null when the month had
 * no items. `savedToGoals` is what a statement saved while savings goals were in the budget took
 * off the actual remaining for them ("Less: saved to goals"), null when it took nothing: every
 * statement saved since saves 0, since a goal isn't in the budget.
 */
export function savedStatementFigures(saved: CloseOutStatement) {
  const figures = saved.statement;
  if (!figures) return null;
  return {
    actualIncome: centsToAmount(figures.actual_income_cents),
    monthlyActual: centsToAmount(figures.monthly_actual_cents),
    envelopeBudgetAmount: centsToAmount(figures.envelope_budget_cents),
    savedToGoals: figures.savings_budget_cents === 0 ? null : centsToAmount(figures.savings_budget_cents),
    actualRemaining: centsToAmount(figures.actual_remaining_cents),
    fixedRemaining: centsToAmount(figures.fixed_remaining_cents),
    estimatedRemaining: centsToAmount(figures.estimated_remaining_cents),
  };
}

/** The zero-balance audit as it stood (GET /accounts/zero-balance's shape): balanced is exactly 0, as the server counts it. */
export function savedZeroBalance(saved: CloseOutStatement): { accounts: ZeroBalanceAccount[]; summary: ZeroBalanceSummary } {
  const accounts = saved.zero_balance.map((account): ZeroBalanceAccount => {
    const cents = account.period_balance_cents;
    return {
      uuid: account.uuid,
      name: account.name,
      // The account's type as it was saved: a value the vocabulary may not know shows as written.
      account_type: account.account_type as ZeroBalanceAccount['account_type'],
      icon: account.icon,
      color: account.color,
      period_balance: centsToAmount(cents),
      current_balance: centsToAmount(account.balance_cents),
      is_balanced: cents === 0,
      adjustment_needed: centsToAmount(Math.abs(cents)),
      adjustment_direction: cents < 0 ? 'credit' : cents > 0 ? 'debit' : 'balanced',
    };
  });
  return {
    accounts,
    summary: {
      total_accounts: accounts.length,
      balanced_count: accounts.filter((account) => account.is_balanced).length,
      needs_adjustment_count: accounts.filter((account) => !account.is_balanced).length,
      total_adjustment_amount: centsToAmount(saved.zero_balance.reduce((sum, account) => sum + Math.abs(account.period_balance_cents), 0)),
    },
  };
}

/** The envelope reconciliation as it stood (envelopeReconciliation's shape); null when there was nothing to reconcile. */
export function savedEnvelopeReconciliation(saved: CloseOutStatement): EnvelopeReconciliation | null {
  const { accounts, reconciliation } = saved.envelope;
  const [first] = accounts;
  if (!first || !reconciliation) return null;
  return {
    envelope_account: { uuid: first.uuid, name: first.name, icon: first.icon, actual_balance: centsToAmount(reconciliation.actual_cents) },
    budget_summary: {
      expected_balance: centsToAmount(reconciliation.expected_cents),
      envelope_items_count: reconciliation.envelope_items_count,
      total_budgeted: centsToAmount(reconciliation.budgeted_cents),
      total_spent: centsToAmount(reconciliation.spent_cents),
    },
    variance: {
      amount: centsToAmount(reconciliation.variance_cents),
      status: reconciliation.status,
      percentage: reconciliation.percentage,
    },
  };
}

/** The envelope savings transfer as it stood: what EnvelopeSavingsTransferSection otherwise works out from the items and the transfers. */
export interface SavedSavingsTransfer {
  account: { uuid: string; name: string } | null;
  transferredCents: number;
  transferCount: number;
  envelopeBudgetCents: number;
  envelopeSpendingCents: number;
}

export function savedSavingsTransfer(saved: CloseOutStatement): SavedSavingsTransfer {
  const transfer = saved.savings_transfer;
  return {
    account: transfer.account,
    transferredCents: transfer.transferred_cents,
    transferCount: transfer.transfer_count,
    envelopeBudgetCents: transfer.envelope_budget_cents,
    envelopeSpendingCents: transfer.envelope_spending_cents,
  };
}
