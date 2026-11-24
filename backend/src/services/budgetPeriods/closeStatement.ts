import { sql } from 'kysely';
import {
  amountCents,
  budgetExpenseType,
  calculateActualRemaining,
  centsAmount,
  closeOutStatementSchema,
  envelopeReconciliation,
  transactionReviewStatus,
  transactionType,
  type CloseOutStatement,
  type MoneyFormat,
  type RemainingItem,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { zeroBalanceAudit } from '../accounts/AccountQueries.js';
import { moneyText, readTenantMoneyFormat } from '../tenantMoneyFormat.js';
import { budgetPeriodItems, envelopeBalanceThroughPeriod, envelopeTransfers } from './BudgetPeriodReads.js';
import { BudgetPeriodError } from './BudgetPeriodError.js';

/**
 * A period's close-out figures, and the statement a close saves of them.
 *
 * {@link closeOutFigures} works out, from the ledger's own figures, the three close-out checks
 * (the one definition closing enforces) and the statement the Close-out page shows beside them:
 * the period statement, the zero-balance accounts, the envelope reconciliation and the envelope
 * savings transfer. Closing a period saves that statement in the same transaction, under the
 * close's locks ({@link saveStatements}); a closed period's page shows the saved copy
 * ({@link savedStatement}), since the account side moves with what closing doesn't lock: an
 * unfiled transaction dated in the month, an account made an envelope or zero-balance account (or
 * no longer one), hidden or closed. {@link changesSinceClose} says what has moved since.
 *
 * A statement belongs to one close: its row keeps the period's `closed_at`, and is read only
 * while the period's `closed_at` is that one. A reopen deletes it ({@link deleteStatement}); a
 * close after the reopen saves a new one. A period closed before statements were kept has none.
 */

const logger = createLogger({ service: 'BudgetPeriodCloseStatement' });

/** One close-out check: whether it is finished, and the line the page shows under its name. */
export interface CloseOutCheck {
  key: 'statement' | 'accounts' | 'envelopes';
  title: string;
  complete: boolean;
  note: string;
}

/** A period as its figures are worked out. */
export interface FiguredPeriod {
  id: number;
  uuid: string;
  start_date: string;
  end_date: string;
}

/** A period's checks and its statement, as they stand. */
export interface CloseOutFigures {
  steps: CloseOutCheck[];
  statement: CloseOutStatement;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The fields read of a period item (budgetPeriodItems: NUMERIC as text). */
type FiguredItem = RemainingItem & { calculated_budget: string | null; calculated_actual: string | null; calculated_remaining: string | null };

/**
 * How many of the period's transactions still need review: the ones filed under it, and the
 * ones of its days filed under no period (splits and opening balances aside), which closing
 * would leave behind as the Home page's warning.
 */
async function needsReviewCount(period: FiguredPeriod): Promise<number> {
  const { rows } = await sql<{ count: string }>`
    SELECT COUNT(*) AS count
      FROM transactions t
     WHERE t.review_status = ${sql.lit(transactionReviewStatus.enum['needs review'])}
       AND (t.budget_period_id = ${period.id}
            OR (t.budget_period_id IS NULL
                AND t.parent_transaction_id IS NULL
                AND t.type IS DISTINCT FROM ${sql.lit(transactionType.enum['starting balance'])}
                AND t.transaction_date BETWEEN ${period.start_date}::date AND ${period.end_date}::date))
  `.execute(getDb());
  return Number(rows[0]?.count ?? 0);
}

/** The envelope account the savings transfers are counted on, and what was transferred to it in the period; none without one. */
async function savingsTransfers(periodUuid: string) {
  try {
    return await envelopeTransfers(periodUuid);
  } catch (err) {
    // No envelope account is a refusal of the route's, not a failure: nothing was transferred.
    if (err instanceof BudgetPeriodError && err.code === 'NO_ENVELOPE_ACCOUNT') return null;
    throw err;
  }
}

/**
 * The close-out checks of a period and its statement, each from the ledger's own figures:
 *
 *   1. Review statement: the period has budget items, none overspent (a monthly expense or
 *      an envelope with less than nothing left, to the cent), and no transaction of the
 *      period still needs review;
 *   2. Balance accounts: every zero-balance account's transactions of the period add up to 0;
 *   3. Reconcile envelopes: the envelope accounts hold what the envelopes say, to the cent
 *      (nothing to reconcile without an envelope account or envelopes).
 */
export async function closeOutFigures(period: FiguredPeriod): Promise<CloseOutFigures> {
  const items = (await budgetPeriodItems(period.uuid)) as FiguredItem[];
  const overspent = items.filter((item) =>
    amountCents(item.calculated_remaining) < 0
    && ((item.type === 'Monthly' && item.expense_type === budgetExpenseType.enum.Expense) || item.type === 'Envelope')).length;
  const toReview = await needsReviewCount(period);
  const statementCheck: CloseOutCheck = { key: 'statement', title: 'Review statement', complete: true, note: 'Nothing overspent' };
  if (items.length === 0) {
    Object.assign(statementCheck, { complete: false, note: 'No budget items this period' });
  } else if (overspent > 0 || toReview > 0) {
    const notes = [
      overspent > 0 ? plural(overspent, 'item overspent', 'items overspent') : null,
      toReview > 0 ? plural(toReview, 'transaction to review', 'transactions to review') : null,
    ].filter((note): note is string => note !== null);
    Object.assign(statementCheck, { complete: false, note: notes.join(', ') });
  }

  const { accounts: zeroAccounts } = await zeroBalanceAudit(period.uuid);
  const balanced = zeroAccounts.filter((account) => account.is_balanced).length;
  const balanceCheck: CloseOutCheck = zeroAccounts.length === 0
    ? { key: 'accounts', title: 'Balance accounts', complete: true, note: 'No zero-balance accounts' }
    : { key: 'accounts', title: 'Balance accounts', complete: balanced === zeroAccounts.length, note: `${balanced} of ${zeroAccounts.length} balanced` };

  const envelopeBalances = (await envelopeBalanceThroughPeriod(period.uuid)).accounts;
  const named = new Map(
    envelopeBalances.length === 0
      ? []
      : (await getDb().selectFrom('accounts').select(['uuid', 'name', 'icon']).where('uuid', 'in', envelopeBalances.map((a) => a.uuid)).execute())
          .map((row) => [row.uuid, row] as const),
  );
  const envelopeAccounts = envelopeBalances.map((account) => ({
    uuid: account.uuid,
    name: named.get(account.uuid)?.name ?? '',
    icon: named.get(account.uuid)?.icon ?? null,
    balance_cents: amountCents(account.balance),
  }));
  const reconciliation = envelopeReconciliation(
    items.map((item) => ({
      type: item.type ?? '',
      calculated_budget: centsAmount(amountCents(item.calculated_budget)),
      calculated_actual: centsAmount(amountCents(item.calculated_actual)),
      calculated_remaining: centsAmount(amountCents(item.calculated_remaining)),
    })),
    envelopeAccounts.map((account) => ({
      uuid: account.uuid, name: account.name, icon: account.icon, is_envelope_account: true, calculated_balance: centsAmount(account.balance_cents),
    })),
  );
  const variance = reconciliation?.variance ?? null;
  const format = await readTenantMoneyFormat();
  const reconcileCheck: CloseOutCheck = !variance
    ? { key: 'envelopes', title: 'Reconcile envelopes', complete: true, note: envelopeAccounts.length > 0 ? 'Nothing to reconcile' : 'No envelope account' }
    : variance.status === 'balanced'
      ? { key: 'envelopes', title: 'Reconcile envelopes', complete: true, note: 'Balanced' }
      : { key: 'envelopes', title: 'Reconcile envelopes', complete: false, note: `${moneyText(Math.abs(variance.amount), format)} variance` };
  const steps = [statementCheck, balanceCheck, reconcileCheck];

  // The envelope savings transfer, as the Close-out page works it out: what the envelopes
  // planned less what they spent, against what was transferred to the envelope account.
  const envelopeItems = items.filter((item) => item.type === 'Envelope');
  const transfers = await savingsTransfers(period.uuid);
  const remaining = items.length > 0 ? calculateActualRemaining(items) : null;

  const statement: CloseOutStatement = {
    version: 1,
    steps,
    statement: remaining && {
      actual_income_cents: amountCents(remaining.actualIncome),
      monthly_actual_cents: amountCents(remaining.monthlyActual),
      envelope_budget_cents: amountCents(remaining.envelopeBudgetAmount),
      // A goal isn't in the budget: only a statement saved while goals were has any.
      savings_budget_cents: 0,
      actual_remaining_cents: amountCents(remaining.remaining),
      fixed_remaining_cents: amountCents(remaining.fixedRemaining),
      estimated_remaining_cents: amountCents(remaining.estimatedRemaining),
    },
    zero_balance: zeroAccounts.map((account) => ({
      uuid: account.uuid,
      name: account.name,
      account_type: account.account_type,
      icon: account.icon,
      color: account.color,
      period_balance_cents: amountCents(account.period_balance),
      balance_cents: amountCents(account.current_balance),
    })),
    envelope: {
      accounts: envelopeAccounts,
      reconciliation: reconciliation?.envelope_account && reconciliation.budget_summary && reconciliation.variance
        ? {
            actual_cents: amountCents(reconciliation.envelope_account.actual_balance),
            expected_cents: amountCents(reconciliation.budget_summary.expected_balance),
            envelope_items_count: reconciliation.budget_summary.envelope_items_count,
            budgeted_cents: amountCents(reconciliation.budget_summary.total_budgeted),
            spent_cents: amountCents(reconciliation.budget_summary.total_spent),
            variance_cents: amountCents(reconciliation.variance.amount),
            status: reconciliation.variance.status,
            percentage: reconciliation.variance.percentage,
          }
        : null,
    },
    savings_transfer: {
      account: transfers ? { uuid: transfers.envelope_account.uuid, name: transfers.envelope_account.name } : null,
      transferred_cents: transfers ? amountCents(transfers.net_transfer_amount) : 0,
      transfer_count: transfers?.transfer_count ?? 0,
      envelope_budget_cents: envelopeItems.reduce((sum, item) => sum + amountCents(item.calculated_budget), 0),
      envelope_spending_cents: envelopeItems.reduce((sum, item) => sum + Math.abs(amountCents(item.calculated_actual)), 0),
    },
  };
  return { steps, statement };
}

/**
 * Save each period's statement, for the close that has just set its `closed_at`: in the
 * transaction of the close, after it, so the row takes that close's `closed_at` from the period
 * itself. A period that isn't closed gets none. One already saved for the period (an earlier
 * close's, which a reopen would have deleted) is replaced.
 */
export async function saveStatements(statements: readonly { periodId: number; statement: CloseOutStatement }[]): Promise<void> {
  if (statements.length === 0) return;
  const rows = statements.map(({ periodId, statement }) => ({ id: periodId, statement: closeOutStatementSchema.parse(statement) }));
  await sql`
    INSERT INTO budget_period_close_statements (budget_period_id, closed_at, statement)
    SELECT bp.id, bp.closed_at, s.statement
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS s(id integer, statement jsonb)
      JOIN budget_period bp ON bp.id = s.id
     WHERE bp.closed_at IS NOT NULL
    ON CONFLICT (tenant_id, budget_period_id)
      DO UPDATE SET closed_at = EXCLUDED.closed_at, statement = EXCLUDED.statement, created_at = CURRENT_TIMESTAMP
  `.execute(getDb());
}

/** Delete the period's saved statement (a reopen: the next close saves its own). */
export async function deleteStatement(periodId: number): Promise<void> {
  await getDb().deleteFrom('budget_period_close_statements').where('budget_period_id', '=', periodId).execute();
}

/**
 * The statement saved by the period's current close, as its row read it (the period's query
 * joins it on the period's `closed_at`, to the microsecond, in the same snapshot); null while it
 * is open, or when it was closed before statements were kept. One that doesn't read as a
 * statement is logged and treated as none.
 */
export function savedStatement(period: { id: number; saved_statement: unknown; saved_statement_id: number | null }): CloseOutStatement | null {
  if (period.saved_statement_id === null) return null;
  const parsed = closeOutStatementSchema.safeParse(period.saved_statement);
  if (!parsed.success) {
    logger.error(
      { statementId: period.saved_statement_id, periodId: period.id, issues: parsed.error.issues.map((issue) => issue.path.join('.')) },
      "A saved close-out statement does not read as one; showing today's figures",
    );
    return null;
  }
  return parsed.data;
}

/** "Checking", "Checking and Savings", "Checking, Savings and Cash". */
function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What has been added to a set of accounts, and what has gone from it, by uuid. */
function accountChanges<T extends { uuid: string; name: string }>(before: readonly T[], after: readonly T[]) {
  const was = new Set(before.map((account) => account.uuid));
  const is = new Set(after.map((account) => account.uuid));
  return {
    added: after.filter((account) => !was.has(account.uuid)).map((account) => account.name),
    removed: before.filter((account) => !is.has(account.uuid)).map((account) => account.name),
  };
}

const isAre = (names: readonly string[]) => (names.length === 1 ? 'is' : 'are');

const STATEMENT_LINES: readonly [keyof NonNullable<CloseOutStatement['statement']>, string][] = [
  ['actual_income_cents', 'actual income'],
  ['monthly_actual_cents', 'spent on monthly expenses'],
  ['envelope_budget_cents', 'planned for envelopes'],
  ['savings_budget_cents', 'saved to goals'],
  ['actual_remaining_cents', 'actual remaining'],
  ['fixed_remaining_cents', 'unpaid fixed bills'],
  ['estimated_remaining_cents', 'estimated remaining'],
];

/**
 * What differs between a closed period's saved statement and its figures as they stand today,
 * a line each, written for people; empty when nothing does. The account side first (the
 * envelope accounts, then the zero-balance accounts), then the period statement, the savings
 * transfer, and the checks.
 */
export async function changesSinceClose(periodName: string, saved: CloseOutStatement, today: CloseOutStatement): Promise<string[]> {
  const format: MoneyFormat = await readTenantMoneyFormat();
  const money = (cents: number) => moneyText(centsAmount(cents), format);
  const moved = (from: number, to: number) => `has changed by ${money(Math.abs(to - from))}, from ${money(from)} to ${money(to)}`;
  const since = `Since ${periodName} closed`;
  const lines: string[] = [];

  const envelopes = accountChanges(saved.envelope.accounts, today.envelope.accounts);
  if (envelopes.added.length > 0 || envelopes.removed.length > 0) {
    const parts = [
      ...(envelopes.added.length > 0 ? [`${nameList(envelopes.added)} ${isAre(envelopes.added)} now counted as ${envelopes.added.length === 1 ? 'an envelope account' : 'envelope accounts'}`] : []),
      ...(envelopes.removed.length > 0 ? [`${nameList(envelopes.removed)} ${isAre(envelopes.removed)} no longer counted as ${envelopes.removed.length === 1 ? 'an envelope account' : 'envelope accounts'}`] : []),
    ];
    lines.push(`${since}, ${parts.join(', and ')}.`);
  } else {
    const before = saved.envelope.accounts.reduce((sum, account) => sum + account.balance_cents, 0);
    const now = today.envelope.accounts.reduce((sum, account) => sum + account.balance_cents, 0);
    if (before !== now) {
      const whose = saved.envelope.accounts.length === 1 ? "the envelope account's" : "the envelope accounts'";
      lines.push(`${since}, ${whose} money through it ${moved(before, now)}.`);
    }
  }

  const zero = accountChanges(saved.zero_balance, today.zero_balance);
  if (zero.added.length > 0) {
    lines.push(`${since}, ${nameList(zero.added)} ${isAre(zero.added)} now checked as ${zero.added.length === 1 ? 'a zero-balance account' : 'zero-balance accounts'}.`);
  }
  if (zero.removed.length > 0) {
    lines.push(`${since}, ${nameList(zero.removed)} ${isAre(zero.removed)} no longer checked as ${zero.removed.length === 1 ? 'a zero-balance account' : 'zero-balance accounts'}.`);
  }
  for (const account of saved.zero_balance) {
    const now = today.zero_balance.find((candidate) => candidate.uuid === account.uuid);
    if (now && now.period_balance_cents !== account.period_balance_cents) {
      lines.push(`${since}, ${account.name}'s total for it ${moved(account.period_balance_cents, now.period_balance_cents)}.`);
    }
  }

  if (saved.statement && today.statement) {
    const was = saved.statement;
    const is = today.statement;
    const changed = STATEMENT_LINES
      .filter(([key]) => was[key] !== is[key])
      .map(([key, label]) => `${label} from ${money(was[key])} to ${money(is[key])}`);
    if (changed.length > 0) lines.push(`${since}, its statement has changed: ${changed.join('; ')}.`);
  } else if (saved.statement !== today.statement) {
    lines.push(saved.statement ? `${since}, it has no budget items to make a statement of.` : `${since}, it has budget items: its statement is today's.`);
  }

  const transferredBefore = saved.savings_transfer.transferred_cents;
  const transferredNow = today.savings_transfer.transferred_cents;
  if (transferredBefore !== transferredNow) {
    lines.push(`${since}, what was transferred to the envelope account in it ${moved(transferredBefore, transferredNow)}.`);
  }

  // A step whose note has money in it (the envelope variance) is compared by its figures, not
  // its text: a change of the ledger's money format alone changed the text.
  const envelopeState = (statement: CloseOutStatement) => {
    const reconciliation = statement.envelope.reconciliation;
    return reconciliation ? `${reconciliation.status}:${reconciliation.variance_cents}` : `none:${statement.envelope.accounts.length > 0}`;
  };
  for (const step of saved.steps) {
    const now = today.steps.find((candidate) => candidate.key === step.key);
    const differs = now && (now.complete !== step.complete
      || (step.key === 'envelopes' ? envelopeState(saved) !== envelopeState(today) : now.note !== step.note));
    if (now && differs) {
      lines.push(`${step.title}: ${step.note} at the close; ${now.note} today.`);
    }
  }
  return lines;
}
