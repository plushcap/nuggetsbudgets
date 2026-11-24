import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { findOrCreateMerchant } from '../merchantNames.js';
import { createLogger } from '../../utils/logger.js';
import { toCents, centsToAmount, invalidAmountAnswer, readCents } from '../../utils/money.js';
import { firstMissingReference } from '../tenantReferences.js';
import {
  badRequest,
  filingUnderBudgetItem,
  invalidReference,
  invalidUuidReference,
  notFound,
  savingsMoveItemKind,
  savingsMovePeriodRequired,
  TransactionRefusal,
  transferAmountZero,
} from './refusal.js';
import { namesTransferBudgetItem, transactionType, type PairTransactionType, type TransferBudgetSide } from '@nuggets/shared';
import { assertPeriodsOpen } from '../budgetPeriods/closedPeriods.js';
import { savingsMoveTakesItem } from './lookup.js';

/**
 * Transfers: money moved between two accounts (POST /api/transfer), and a period's
 * balance moved to the next period on the same account (POST /api/transfer/period).
 *
 * Each writes two transactions that point at each other with opposite amounts. The
 * database checks that at COMMIT, so both sides are written in the request's
 * one transaction, and a refusal comes before anything is written.
 *
 * Between two accounts the pair is a transfer, a payment (toward a liability) or a savings
 * move: a transfer whose one side may be filed under a budget item, which counts in the
 * budget as an expense or an income does. The budget ignores a transfer and a payment, and a
 * savings move's other side.
 */

const logger = createLogger({ service: 'Transfers' });

/** POST /api/transfer's body: accounts and period by id or uuid. */
export interface TransferInput {
  source_account_id?: number;
  source_account_uuid?: string;
  destination_account_id?: number;
  destination_account_uuid?: string;
  /** A number or decimal text, as sent (moneyInput): read in whole cents below. */
  amount: number | string;
  transaction_date: string;
  type: PairTransactionType;
  description?: string;
  budget_period_id?: number | null;
  budget_period_uuid?: string;
  /** A savings move's budget item, on the source side (from) or the destination side (to), by id or uuid: one side at most. */
  from_budget_item_id?: number | string | null;
  from_budget_item_uuid?: string | null;
  to_budget_item_id?: number | string | null;
  to_budget_item_uuid?: string | null;
}

export interface TransferResult {
  source_transaction_uuid: string;
  destination_transaction_uuid: string;
}

/** A transfer written: its two sides, and which one a savings move filed under a budget item (none: null). */
export type CreatedTransfer = TransferResult & { budget_item_side: TransferBudgetSide | null };

/** The merchant word for each kind of pair: "Payment: Card", "Transfer: Savings", "Savings move: Savings". */
const MERCHANT_WORD: Record<PairTransactionType, string> = {
  payment: 'Payment',
  transfer: 'Transfer',
  'savings move': 'Savings move',
};

/** The two sides of a transfer, written and linked to each other. */
type Side = {
  account_id: number;
  amount: string;
  description: string | null;
  transaction_date: string;
  merchant_id: number | null;
  type: string;
  budget_period_id: number | null;
  budget_item_id?: number | null;
};
async function writeLinkedPair(source: Side, destination: Side & { transfer_source_account_id: number }) {
  const common = { status: 'pending', review_status: 'reviewed', created_at: sql<Date>`NOW()`, updated_at: sql<Date>`NOW()` };
  const sourceTx = await getDb()
    .insertInto('transactions')
    .values({ ...source, ...common })
    .returning(['id', 'uuid'])
    .executeTakeFirstOrThrow();
  const destTx = await getDb()
    .insertInto('transactions')
    .values({ ...destination, ...common })
    .returning(['id', 'uuid'])
    .executeTakeFirstOrThrow();
  await getDb().updateTable('transactions').set({ transfer_transaction_id: destTx.id }).where('id', '=', sourceTx.id).execute();
  await getDb().updateTable('transactions').set({ transfer_transaction_id: sourceTx.id }).where('id', '=', destTx.id).execute();
  return { sourceTx, destTx };
}

/** The id of the row of `table` with this uuid, or the 404 `error` when none has it. */
async function idForUuid(table: 'accounts' | 'budget_period', uuid: string, error: string): Promise<number> {
  const row = await getDb().selectFrom(table).select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!row?.id) throw notFound(error);
  return row.id;
}

/**
 * A savings move's budget item and the side it files under, checked under RLS: an id that names
 * no item of this ledger is 400 INVALID_REFERENCE naming its field (firstMissingReference, with the
 * other ids), a uuid that names none the same. transferCreateSchema allows one only on a savings
 * move, and on one side; a caller that skips it is refused the same way.
 */
async function savingsMoveBudgetItem(input: TransferInput): Promise<{ side: TransferBudgetSide; id?: number | string; budgetItemId?: number } | null> {
  const from = namesTransferBudgetItem(input, 'from');
  const to = namesTransferBudgetItem(input, 'to');
  if (!from && !to) return null;
  if (input.type !== transactionType.enum['savings move']) {
    throw badRequest('Only a savings move is filed under a budget item: the budget counts no transfer or payment.');
  }
  if (from && to) {
    throw badRequest('A savings move is filed under a budget item on one side at most, the from side or the to side.');
  }
  const side: TransferBudgetSide = from ? 'from' : 'to';
  const id = side === 'from' ? input.from_budget_item_id : input.to_budget_item_id;
  if (id != null) return { side, id };
  const uuid = side === 'from' ? input.from_budget_item_uuid : input.to_budget_item_uuid;
  const row = await getDb().selectFrom('budget_items').select('id').where('uuid', '=', String(uuid)).executeTakeFirst();
  if (!row) throw invalidUuidReference(side === 'from' ? 'from_budget_item_uuid' : 'to_budget_item_uuid');
  return { side, budgetItemId: row.id };
}

/**
 * Move `amount` from one account to another: a negative side on the source and a
 * positive one on the destination, both under a "Payment: …", "Transfer: …" or "Savings
 * move: …" merchant named for the destination. `amount` (> 0), the date and the type were
 * checked by transferCreateSchema (shared). A savings move's budget item goes on the side it
 * names, which then counts in the budget, filed under the transfer's budget period (one is
 * needed: 400 BUDGET_PERIOD_REQUIRED, and not a closed one), and any line but a Transfer line
 * (400 SAVINGS_MOVE_ITEM_KIND).
 */
export async function createTransfer(input: TransferInput): Promise<CreatedTransfer> {
  const { amount, transaction_date, type, description } = input;

  let sourceAccountId: number | null = input.source_account_id ? Number(input.source_account_id) : null;
  if (!sourceAccountId && input.source_account_uuid) {
    sourceAccountId = await idForUuid('accounts', input.source_account_uuid, 'Source account not found for source_account_uuid');
  }
  let destinationAccountId: number | null = input.destination_account_id ? Number(input.destination_account_id) : null;
  if (!destinationAccountId && input.destination_account_uuid) {
    destinationAccountId = await idForUuid(
      'accounts', input.destination_account_uuid, 'Destination account not found for destination_account_uuid',
    );
  }
  let budgetPeriodId: number | null = input.budget_period_id ? Number(input.budget_period_id) : null;
  if (!budgetPeriodId && input.budget_period_uuid) {
    budgetPeriodId = await idForUuid('budget_period', input.budget_period_uuid, 'Budget period not found for budget_period_uuid');
  }

  if (!sourceAccountId || !destinationAccountId) throw badRequest('Source and destination accounts are required');
  if (sourceAccountId === destinationAccountId) throw badRequest('Cannot transfer to the same account');

  const budget = await savingsMoveBudgetItem(input);

  // Numeric ids from the body name rows of this ledger, checked before anything is
  // written, as a transaction's are: the foreign key would refuse them with a 500.
  const missing = await firstMissingReference({
    source_account_id: sourceAccountId,
    destination_account_id: destinationAccountId,
    budget_period_id: budgetPeriodId,
    from_budget_item_id: budget?.side === 'from' ? budget.id : undefined,
    to_budget_item_id: budget?.side === 'to' ? budget.id : undefined,
  });
  if (missing) throw invalidReference(missing);
  const budgetItemId = budget === null ? null : (budget.budgetItemId ?? Number(budget.id));
  // Under any line but a Transfer line, whose actual counts in no budget total (400
  // SAVINGS_MOVE_ITEM_KIND, naming the field the body named it by).
  if (budget !== null && budgetItemId !== null && !(await savingsMoveTakesItem(budgetItemId))) {
    throw savingsMoveItemKind(`${budget.side}_budget_item_${budget.id != null ? 'id' : 'uuid'}`);
  }
  // The budget counts a side under the period it is filed under: one without counts nowhere.
  if (budgetItemId !== null && !budgetPeriodId) throw savingsMovePeriodRequired();
  // Not filed under a closed period (409 BUDGET_PERIOD_CLOSED): the budget side files under
  // the same period, so this is its check too.
  await assertPeriodsOpen([budgetPeriodId]);

  // Whole cents: both sides are written from the same exact amount.
  const amountCents = toCents(amount);
  if (amountCents === null) throw badRequest('Amount must have at most 2 decimal places');

  const destination = await getDb().selectFrom('accounts').select('name').where('id', '=', destinationAccountId).executeTakeFirst();
  if (!destination) throw notFound('Destination account not found');

  // "Payment: Card", "Transfer: Savings" or "Savings move: Savings". Names are unique per
  // ledger ignoring case.
  const merchantName = `${MERCHANT_WORD[type]}: ${destination.name}`;
  const merchant = await findOrCreateMerchant(merchantName);
  logger.info({ merchantId: merchant.id, created: merchant.created }, `Merchant for ${type}`);

  const side = {
    description: description?.trim() || null,
    transaction_date,
    merchant_id: merchant.id,
    type,
    budget_period_id: budgetPeriodId,
  };
  // The side's budget item deleted since it was checked: 400 INVALID_REFERENCE, naming the field
  // the body named it by.
  const budgetField = budget === null ? 'from_budget_item_id' : (`${budget.side}_budget_item_${budget.id != null ? 'id' : 'uuid'}` as const);
  const { sourceTx, destTx } = await filingUnderBudgetItem(budgetField, () => writeLinkedPair(
    {
      ...side, account_id: sourceAccountId, amount: centsToAmount(-Math.abs(amountCents)),
      budget_item_id: budget?.side === 'from' ? budgetItemId : null,
    },
    {
      ...side, account_id: destinationAccountId, amount: centsToAmount(Math.abs(amountCents)), transfer_source_account_id: sourceAccountId,
      budget_item_id: budget?.side === 'to' ? budgetItemId : null,
    },
  ));

  logger.info(
    { sourceTransactionId: sourceTx.id, destTransactionId: destTx.id, type, merchantId: merchant.id, budgetItemId, budgetSide: budget?.side ?? null },
    'Transfer created successfully',
  );
  return { source_transaction_uuid: sourceTx.uuid, destination_transaction_uuid: destTx.uuid, budget_item_side: budget?.side ?? null };
}

export interface PeriodMoveInput {
  account_uuid: string;
  source_period_uuid: string;
  /** Signed balance to move forward (the UI defaults it to the period's balance): a number or decimal text, as sent. */
  amount: number | string;
  description?: string | undefined;
}

/**
 * Move an account's period balance to the NEXT period (same account, two periods):
 * -amount on the source period's last day and +amount on the next period's first, so
 * each month's balance shifts and both reconcile. Excluded from spending
 * (type='transfer') but counted in each period's account balance.
 */
export async function movePeriodBalance(
  input: PeriodMoveInput,
): Promise<TransferResult & { next_period_name: string }> {
  // Whole cents, before anything is looked up or written: 12.345 is refused, not
  // rounded, and so is an amount that would round to a 0.00 pair (a transfer moves money).
  const read = readCents(input.amount);
  if (!('cents' in read)) throw new TransactionRefusal(400, invalidAmountAnswer('amount', read.problem));
  const cents = read.cents;
  if (cents === 0) throw transferAmountZero("There's no amount to move: it can't be 0.");

  const account = await getDb().selectFrom('accounts').select(['id', 'name']).where('uuid', '=', input.account_uuid).executeTakeFirst();
  if (!account) throw notFound('Account not found');

  const source = await getDb()
    .selectFrom('budget_period').select(['id', 'name', 'start_date', 'end_date'])
    .where('uuid', '=', input.source_period_uuid).executeTakeFirst();
  if (!source) throw notFound('Source budget period not found');

  // Periods are ordered by start date: the next is the first to start after this one.
  const next = await getDb()
    .selectFrom('budget_period').select(['id', 'name', 'start_date', 'end_date'])
    .where('start_date', '>', source.start_date)
    .orderBy('start_date', 'asc').limit(1).executeTakeFirst();
  if (!next) throw badRequest("The next budget period doesn't exist yet. Create it first, then move the balance.");
  // One side lands in each period, so both are open (409 BUDGET_PERIOD_CLOSED).
  await assertPeriodsOpen([source.id, next.id]);

  // Under its own merchant, so these read as a "Budget Period Transfer" in the ledger. The
  // source period loses `cents`, the next gains it.
  const merchantId = (await findOrCreateMerchant('Budget Period Transfer')).id;
  const note = input.description?.trim() || `Moved ${source.name} balance to ${next.name}`;
  const side = { account_id: account.id, description: note, merchant_id: merchantId, type: 'transfer' };
  const { sourceTx, destTx } = await writeLinkedPair(
    { ...side, amount: centsToAmount(-cents), transaction_date: source.end_date, budget_period_id: source.id },
    {
      ...side, amount: centsToAmount(cents), transaction_date: next.start_date, budget_period_id: next.id,
      transfer_source_account_id: account.id,
    },
  );

  logger.info({ accountId: account.id, fromPeriod: source.id, toPeriod: next.id }, 'Budget period transfer created');
  return {
    source_transaction_uuid: sourceTx.uuid,
    destination_transaction_uuid: destTx.uuid,
    next_period_name: next.name,
  };
}
