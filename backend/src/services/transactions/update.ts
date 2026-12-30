import { sql, type Selectable, type Updateable } from 'kysely';
import { followOffsets, releaseOffsets } from '../activity/offsets.js';
import { websiteUrlProblem, transactionReviewStatus, transactionType } from '@nuggets/shared';
import type { Transactions } from '../../db/schema.generated.js';
import { getDb } from '../../db/withTenant.js';
import { getCurrentTenantId } from '../../context/requestContext.js';
import { isAssignableUser } from '../MembershipService.js';
import { firstMissingReference } from '../tenantReferences.js';
import { createLogger } from '../../utils/logger.js';
import { toCents, readCents, invalidAmountAnswer, centsToAmount } from '../../utils/money.js';
import {
  badRequest,
  filingUnderBudgetItem,
  incomeOnLiability,
  invalidAssignee,
  invalidReference,
  notFound,
  savingsMoveItemKind,
  savingsMoveOneSide,
  savingsMovePairOnly,
  savingsMoveSameAccount,
  TransactionRefusal,
  transferAmountZero,
} from './refusal.js';
import { periodItemId, recordNetWorth, savingsMoveTakesItem, transactionIdByUuid } from './lookup.js';
import { lockingTransactions, lockTransactions } from './locks.js';
import {
  INVALID_TYPE_ERROR,
  TRANSACTION_TYPES,
  TRANSFER_TYPES,
  isIncomeOnLiability,
  signForType,
  transactionVocabularyError,
} from './rules.js';
import { oneRow } from '../../utils/present.js';
import { assertPeriodsOpen, assertTransactionsOpen, budgetPeriodClosed, closedPeriodOfTransactions } from '../budgetPeriods/closedPeriods.js';

/** Changing and deleting transactions: one edit, a bulk edit, and a delete. */

const logger = createLogger({ service: 'TransactionUpdates' });

/** A transaction after an edit (PUT /:uuid): t.* plus joined names. */
export type UpdatedTransaction = Omit<Selectable<Transactions>, 'transaction_date'> & {
  transaction_date: string; // cast to TEXT in the query
  account_name: string | null;
  account_uuid: string | null;
  budget_item_name: string | null;
  budget_period_name: string | null;
  merchant_name: string | null;
};

const EDITABLE_FIELDS = [
  'description', 'notes', 'amount', 'type', 'status', 'budget_item_id',
  'merchant_id', 'budget_period_id', 'budget_period_item_id', 'review_status', 'transaction_date', 'assigned_to',
  'external_transaction_id', 'external_link'
];
const BULK_EDITABLE_FIELDS = [
  'review_status', 'status', 'budget_item_id', 'budget_period_id',
  'budget_period_item_id', 'assigned_to'
];
/** Foreign keys, where '' (as a form sends "none") is null. */
const KEY_FIELDS = ['budget_item_id', 'merchant_id', 'budget_period_id', 'budget_period_item_id', 'assigned_to'];
/** Free text, where '' is null. */
const TEXT_FIELDS = ['description', 'notes', 'external_transaction_id', 'external_link'];

/**
 * What a transaction of a closed budget period keeps until the period is reopened: its
 * money, its day, where it is filed and whether it was reviewed. Its notes, assignee and
 * links (and its tags, annotations and attachments, which other routes write) still change.
 */
const LOCKED_IN_CLOSED_PERIOD = [
  'amount', 'type', 'status', 'transaction_date', 'description', 'merchant_id',
  'budget_item_id', 'budget_period_id', 'budget_period_item_id', 'review_status',
] as const;
type LockedField = typeof LOCKED_IN_CLOSED_PERIOD[number];
const LOCKED_ID_FIELDS: readonly string[] = ['merchant_id', 'budget_item_id', 'budget_period_id', 'budget_period_item_id'];

/** Whether `sent` is the value the transaction already has for `field` (a whole-form save sends every field back). */
function sameAsStored(field: LockedField, sent: unknown, stored: unknown): boolean {
  if (field === 'amount') return toCents(sent as string | number) === toCents((stored as string | null) ?? '0');
  if (LOCKED_ID_FIELDS.includes(field)) return (sent == null ? null : Number(sent)) === ((stored as number | null) ?? null);
  return ((sent as string | null | undefined) ?? null) === ((stored as string | null) ?? null);
}

/** The fields of `updates` in `allowed`, with "none" as null. */
function pickUpdate(updates: Record<string, unknown>, allowed: string[], emptyTextIsNull: boolean): Record<string, unknown> {
  const updateData: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(updates)) {
    if (!allowed.includes(key)) continue;
    let processedValue = value;
    if (KEY_FIELDS.includes(key) && (value === '' || value === null || value === undefined)) processedValue = null;
    if (emptyTextIsNull && TEXT_FIELDS.includes(key) && value === '') processedValue = null;
    updateData[key] = processedValue;
  }
  return updateData;
}

/**
 * Whether `link` is an http(s) URL, written with its scheme. It's user-provided and rendered as a
 * hyperlink for the ledger's members, so it is checked as a website is (websiteUrlProblem): no
 * user name or password in it, which reads as another site's address.
 */
function isHttpUrl(link: string): boolean {
  try {
    const parsed = new URL(link);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && websiteUrlProblem(link).problem === null;
  } catch {
    return false;
  }
}

const REVIEWED = transactionReviewStatus.enum.reviewed;
const SAVINGS_MOVE = transactionType.enum['savings move'];

/**
 * A savings move is filed under a budget item on one side at most (refusal.ts
 * savingsMoveOneSide): the first of `ids` that would be filed under one, by a write giving each
 * of `ids` a budget item, while it is a side of a savings move whose other side has one or is
 * among `ids` too. The other sides are locked first (bulkUpdateTransactions). Refused with 409
 * SAVINGS_MOVE_ONE_SIDE, nothing saved.
 */
async function refuseSavingsMoveBothSides(ids: number[]): Promise<void> {
  const { rows } = await sql<{ uuid: string; other_uuid: string }>`
    SELECT t.uuid, o.uuid AS other_uuid
      FROM transactions t
      JOIN transactions o ON o.id = t.transfer_transaction_id
     WHERE t.id = ANY(${ids}::int[])
       AND (t.type = ${SAVINGS_MOVE} OR o.type = ${SAVINGS_MOVE})
       AND (o.budget_item_id IS NOT NULL OR o.id = ANY(${ids}::int[]))
     ORDER BY t.id
     LIMIT 1
  `.execute(getDb());
  const both = rows[0];
  if (both) throw savingsMoveOneSide({ transaction_uuid: both.uuid, other_transaction_uuid: both.other_uuid });
}

/**
 * Giving the savings moves among `ids` a budget item: each must be a pair's side (one left
 * without its other side, deleted on its own, takes none: 400 SAVINGS_MOVE_PAIR_ONLY, which the
 * database refuses at COMMIT too), and the item any line but a Transfer line, whose actual counts
 * in no budget total (400 SAVINGS_MOVE_ITEM_KIND). The first refused, in id order, is named by
 * `transaction_uuid`; nothing is saved.
 */
async function refuseSavingsMoveFiling(ids: number[], budgetItemId: number): Promise<void> {
  const sides = await getDb()
    .selectFrom('transactions')
    .select(['uuid', 'transfer_transaction_id'])
    .where('id', 'in', ids)
    .where('type', '=', SAVINGS_MOVE)
    .orderBy('id')
    .execute();
  const first = sides[0];
  if (!first) return;
  const lone = sides.find((side) => side.transfer_transaction_id === null);
  if (lone) throw savingsMovePairOnly({ transaction_uuid: lone.uuid });
  if (!(await savingsMoveTakesItem(budgetItemId))) throw savingsMoveItemKind('budget_item_id', { transaction_uuid: first.uuid });
}

/**
 * Mark reviewed the parts of the split transactions among `ids` that need review, for a write that
 * marks those reviewed: the charge was looked at whole, and a part left behind would keep its
 * month from closing. A part flagged stays flagged (someone set that on purpose), and it goes one
 * way only: a parent put back to "needs review" leaves its parts as they are, and a part never
 * changes its parent. The write has locked the parts with their parents, in id order (locks.ts),
 * and checked their periods (closedPeriods.ts: a transaction's splits' are among its own).
 */
async function reviewParts(ids: number[]): Promise<void> {
  await getDb()
    .updateTable('transactions')
    .set({ review_status: REVIEWED, updated_at: sql<Date>`CURRENT_TIMESTAMP` })
    .where('parent_transaction_id', 'in', ids)
    .where('review_status', '=', transactionReviewStatus.enum['needs review'])
    .execute();
}

/**
 * PUT /api/transactions/bulk: set the review status, status, envelope or assignee of
 * many transactions at once. Marking a split transaction reviewed marks its parts that need
 * review too ({@link reviewParts}); `updated` counts the transactions named. Uuids that name nothing are skipped; none found is a 404.
 * A budget item isn't set on a side of a savings move whose other side has one (409
 * SAVINGS_MOVE_ONE_SIDE, nothing saved), nor a Transfer line on one (400 SAVINGS_MOVE_ITEM_KIND),
 * nor any on a savings move left without its other side (400 SAVINGS_MOVE_PAIR_ONLY).
 */
export async function bulkUpdateTransactions(
  transactionUuids: readonly string[],
  updates: Record<string, unknown>,
): Promise<{ updated: number; transactions: { id: number; uuid: string; review_status: string | null; status: string | null }[] }> {
  // Their ids in one query, in the order sent: a uuid sent twice names its row twice, and one
  // that names nothing is skipped. A text that isn't a uuid fails the cast, as each lookup's did.
  const { rows } = await sql<{ id: number }>`
    SELECT t.id
      FROM unnest(${transactionUuids}::uuid[]) WITH ORDINALITY AS u(uuid, ord)
      JOIN transactions t ON t.uuid = u.uuid
     ORDER BY u.ord
  `.execute(getDb());
  const transactionIds = rows.map((row) => row.id);
  if (transactionIds.length === 0) throw notFound('No valid transactions found');
  return bulkUpdateTransactionsById(transactionIds, updates);
}

/**
 * {@link bulkUpdateTransactions} for transactions named by id (a service that has read and
 * locked them already: a budget item's delete fixes), under the same rules: the same fields,
 * the ledger's references, the closed periods (409 BUDGET_PERIOD_CLOSED, nothing saved) and
 * the savings move rules.
 */
export async function bulkUpdateTransactionsById(
  transactionIds: number[],
  updates: Record<string, unknown>,
): Promise<{ updated: number; transactions: { id: number; uuid: string; review_status: string | null; status: string | null }[] }> {
  if (transactionIds.length === 0) return { updated: 0, transactions: [] };
  const updateData = pickUpdate(updates, BULK_EDITABLE_FIELDS, false);
  if (Object.keys(updateData).length === 0) throw badRequest('No valid fields to update');

  const vocabularyError = transactionVocabularyError(updateData);
  if (vocabularyError) throw badRequest(vocabularyError);

  // Numeric ids from the body name rows of this ledger.
  const missing = await firstMissingReference({
    budget_item_id: updateData.budget_item_id,
    budget_period_id: updateData.budget_period_id,
    budget_period_item_id: updateData.budget_period_item_id,
  });
  if (missing) throw invalidReference(missing);

  if (updateData.assigned_to != null && !(await isAssignableUser(updateData.assigned_to, getCurrentTenantId()))) {
    throw invalidAssignee();
  }

  // In id order, as every write of several transactions locks them (locks.ts): the
  // UPDATE alone locks them in the order it scans them, both sides of a transfer included.
  // Giving them a budget item, the other sides of their pairs too, in the same order: whether
  // a savings move's other side has one is read under its lock.
  const filing = updateData.budget_item_id != null;
  // Marking them reviewed, their splits, which are marked with them.
  const reviewing = updateData.review_status === REVIEWED;
  await lockTransactions((eb) => eb.or([
    eb('id', 'in', transactionIds),
    ...(filing ? [eb('transfer_transaction_id', 'in', transactionIds)] : []),
    ...(reviewing ? [eb('parent_transaction_id', 'in', transactionIds)] : []),
  ]));
  // A closed period's transactions keep their review status, status and budget (409
  // BUDGET_PERIOD_CLOSED, nothing saved), and none is filed under a closed period. Who a
  // transaction is assigned to isn't part of the closed month.
  if (Object.keys(updateData).some((key) => key !== 'assigned_to')) {
    await assertTransactionsOpen(transactionIds);
    await assertPeriodsOpen([updateData.budget_period_id as number | null | undefined]);
  }
  if (filing) {
    await refuseSavingsMoveFiling(transactionIds, Number(updateData.budget_item_id));
    await refuseSavingsMoveBothSides(transactionIds);
  }
  // The budget item deleted since it was checked: 400 INVALID_REFERENCE, nothing saved.
  const result = await filingUnderBudgetItem('budget_item_id', () => getDb()
    .updateTable('transactions')
    .set({ ...(updateData as Updateable<Transactions>), updated_at: sql<Date>`CURRENT_TIMESTAMP` })
    .where('id', 'in', transactionIds)
    .returning(['id', 'uuid', 'review_status', 'status'])
    .execute());
  if (reviewing) await reviewParts(transactionIds);
  return { updated: result.length, transactions: result };
}

/**
 * PUT /api/transactions/:uuid: edit one transaction, under the money rules and
 * the ledger's references. Answers the transaction as it now is. A side of a pair changes
 * type with its other side (a transfer, a payment or a savings move); a savings move is filed
 * under a budget item on one side at most (409 SAVINGS_MOVE_ONE_SIDE). A split transaction
 * marked reviewed marks its parts that need review ({@link reviewParts}); one that was reviewed
 * already and is sent back so (a whole-form save) leaves them as they are.
 */
export async function updateTransaction(uuid: string, updates: Record<string, unknown>): Promise<UpdatedTransaction> {
  const transactionId = await transactionIdByUuid(uuid);
  if (!transactionId) throw notFound('Transaction not found');

  // Locked, so a split of this transaction made meanwhile waits for this edit
  // and checks its splits against the amount this one leaves. The other side of a
  // transfer is locked with it, in id order: two edits of a transfer's two sides
  // then wait for each other instead of deadlocking. So are its splits, when it is marked
  // reviewed: they are marked with it. A lock held too long (Delete
  // Transactions holding the range) is a 409 TRANSACTION_BUSY.
  const locked = await lockingTransactions(() =>
    getDb()
      .selectFrom('transactions')
      .select([
        'id', 'uuid', 'account_id', 'amount', 'type', 'status', 'review_status', 'is_split_parent', 'parent_transaction_id', 'transfer_transaction_id',
        'transaction_date', 'description', 'merchant_id', 'budget_item_id', 'budget_period_id', 'budget_period_item_id',
      ])
      .where((eb) => eb.or([
        eb('id', '=', transactionId),
        eb('id', '=', eb.selectFrom('transactions as t').select('t.transfer_transaction_id').where('t.id', '=', transactionId)),
        ...(updates.review_status === REVIEWED ? [eb('parent_transaction_id', '=', transactionId)] : []),
      ]))
      .orderBy('id')
      .forUpdate()
      .execute()
  );
  const target = locked.find((row) => row.id === transactionId);
  if (!target) throw notFound('Transaction not found');

  // A split parent's budget items are its children's. The DB trigger keeps
  // the parent's cleared whatever is sent; say so rather than drop it quietly.
  if ((updates.budget_item_id || updates.budget_period_item_id) && target.is_split_parent) {
    throw badRequest('This transaction is split. Change the budget item on each split instead.');
  }

  const updateData = pickUpdate(updates, EDITABLE_FIELDS, true);

  const vocabularyError = transactionVocabularyError(updateData, target);
  if (vocabularyError) throw badRequest(vocabularyError);

  // Numeric ids from the body name rows of this ledger.
  const missing = await firstMissingReference({
    merchant_id: updateData.merchant_id,
    budget_item_id: updateData.budget_item_id,
    budget_period_id: updateData.budget_period_id,
    budget_period_item_id: updateData.budget_period_item_id,
  });
  if (missing) throw invalidReference(missing);

  // Never store a javascript:/data: or other non-http(s) link. ('' was made null
  // above, which clears the field.)
  if (typeof updateData.external_link === 'string' && updateData.external_link.length > 0 && !isHttpUrl(updateData.external_link)) {
    throw badRequest('external_link must be a valid http(s) URL');
  }

  // Money rules, as create applies them: the amount is whole cents and
  // signed for its type. A split's amount is the sum of its splits, so neither
  // the parent's nor a split's amount or type changes here. The two sides of a
  // transfer stay equal and opposite: a new amount moves both, and each side
  // keeps its direction.
  let otherSide: { id: number; amount: string; type: string } | null = null;
  if ('amount' in updateData || 'type' in updateData) {
    const sentType = 'type' in updateData ? updateData.type : target.type;
    if (sentType !== target.type && (typeof sentType !== 'string' || !TRANSACTION_TYPES.includes(sentType))) {
      throw badRequest(INVALID_TYPE_ERROR);
    }
    // A savings move is a pair: a transaction that is no pair's side doesn't become one.
    if (sentType === SAVINGS_MOVE && sentType !== target.type && target.transfer_transaction_id == null) throw savingsMovePairOnly();
    // Nor a pair on one account (a balance carried into the next period): nothing moves between
    // accounts. Its other side is locked with it above.
    if (sentType === SAVINGS_MOVE && sentType !== target.type) {
      const pair = locked.find((row) => row.id === target.transfer_transaction_id);
      if (pair && pair.account_id === target.account_id) throw savingsMoveSameAccount();
    }
    const type = sentType as string;
    // No income on a liability account (an edit can't move a transaction to another
    // account). One from before that rule keeps its type when it's sent back as it was,
    // left out of the write: the database refuses any write of that type to that account.
    if (type === transactionType.enum.income) {
      // FOR KEY SHARE, as the database reads it: an edit making the account a
      // liability is waited for.
      const account = await getDb().selectFrom('accounts').select('type').where('id', '=', target.account_id).forKeyShare().executeTakeFirst();
      if (isIncomeOnLiability(type, account?.type)) {
        if (type !== target.type) throw incomeOnLiability();
        delete updateData.type;
      }
    }
    const currentCents = toCents(target.amount ?? '0') ?? 0;
    const sent = 'amount' in updateData ? readCents(updateData.amount) : { cents: currentCents };
    if (!('cents' in sent)) throw new TransactionRefusal(400, invalidAmountAnswer('amount', sent.problem));
    const sentCents = sent.cents;

    // What was there sent back unchanged (a whole-form save) is left as it is.
    let cents = sentCents;
    if (sentCents !== currentCents || type !== target.type) {
      const otherId = target.transfer_transaction_id;
      const other = otherId == null ? undefined : await lockingTransactions(() =>
        getDb()
          .selectFrom('transactions')
          .select(['id', 'is_split_parent'])
          .where('id', '=', otherId)
          .forUpdate()
          .executeTakeFirst()
      );
      cents = other && currentCents !== 0
        ? (currentCents < 0 ? -Math.abs(sentCents) : Math.abs(sentCents))
        : signForType(type, sentCents);

      if (cents !== currentCents || type !== target.type) {
        if (target.is_split_parent) {
          throw badRequest('This transaction is split. To change its amount or type, change its splits or unsplit it first.');
        }
        if (target.parent_transaction_id != null) {
          throw badRequest('This is one split of a transaction. Change the splits on that transaction instead.');
        }
        if (other) {
          if (!TRANSFER_TYPES.includes(type)) {
            throw badRequest('This transaction is one side of a transfer, so its type can only be payment, transfer or savings move.');
          }
          if (other.is_split_parent) {
            throw badRequest('The other side of this transfer is split. Unsplit it first to change the amount or type.');
          }
          // A transfer moves money, as creating one requires: 0 on one side would
          // set both to 0, which the database's check (equal and opposite) lets through.
          // One already 0, from before, keeps saving as it is (cents === currentCents).
          if (cents === 0 && cents !== currentCents) throw transferAmountZero();
          otherSide = { id: other.id, amount: centsToAmount(-cents), type };
        }
      }
    }
    updateData.amount = centsToAmount(cents);
  }

  // A transaction of a closed period (its own, a split's, its parent's or its transfer's
  // other side's) keeps what LOCKED_IN_CLOSED_PERIOD lists: a change to one is refused, 409
  // BUDGET_PERIOD_CLOSED, nothing saved. And none is moved into a closed period.
  const closedPeriod = await closedPeriodOfTransactions([transactionId]);
  if (closedPeriod && LOCKED_IN_CLOSED_PERIOD.some((field) => field in updateData && !sameAsStored(field, updateData[field], target[field]))) {
    throw budgetPeriodClosed(closedPeriod);
  }
  // What a closed period keeps was sent back as it is (a whole-form save): none of it is
  // written, so no trigger works the period item out again from it.
  if (closedPeriod) for (const field of LOCKED_IN_CLOSED_PERIOD) delete updateData[field];
  if ('budget_period_id' in updateData && !sameAsStored('budget_period_id', updateData.budget_period_id, target.budget_period_id)) {
    await assertPeriodsOpen([updateData.budget_period_id as number | null]);
  }

  // A savings move counts in the budget on the side filed under a budget item, one side at
  // most: two would cancel out. With this edit (its type moves both sides), this side and the
  // other, as locked above, aren't both filed while either is a savings move.
  const pairSide = target.transfer_transaction_id == null ? undefined : locked.find((row) => row.id === target.transfer_transaction_id);
  if (pairSide) {
    const typeAfter = 'type' in updateData ? updateData.type : target.type;
    const itemAfter = 'budget_item_id' in updateData ? updateData.budget_item_id : target.budget_item_id;
    const otherTypeAfter = otherSide?.type ?? pairSide.type;
    if ((typeAfter === SAVINGS_MOVE || otherTypeAfter === SAVINGS_MOVE) && itemAfter != null && pairSide.budget_item_id != null) {
      throw savingsMoveOneSide({ transaction_uuid: uuid, other_transaction_uuid: pairSide.uuid });
    }
    // Under any line but a Transfer line, whose actual counts in no budget
    // total (400 SAVINGS_MOVE_ITEM_KIND): this side given one while it is a savings move, or
    // either side filed under one when the pair becomes a savings move. An item sent back as it
    // is (a whole-form save) of a savings move from before is left as it is.
    const itemChanged = 'budget_item_id' in updateData && !sameAsStored('budget_item_id', updateData.budget_item_id, target.budget_item_id);
    const becomes = typeAfter === SAVINGS_MOVE && typeAfter !== target.type;
    if (typeAfter === SAVINGS_MOVE && itemAfter != null && (itemChanged || becomes) && !(await savingsMoveTakesItem(Number(itemAfter)))) {
      throw savingsMoveItemKind('budget_item_id', { transaction_uuid: uuid });
    }
    if (becomes && pairSide.budget_item_id != null && !(await savingsMoveTakesItem(pairSide.budget_item_id))) {
      throw savingsMoveItemKind('budget_item_id', { transaction_uuid: pairSide.uuid });
    }
  } else if (
    ('type' in updateData ? updateData.type : target.type) === SAVINGS_MOVE &&
    updateData.budget_item_id != null &&
    !sameAsStored('budget_item_id', updateData.budget_item_id, target.budget_item_id)
  ) {
    // A savings move left without its other side (the other side deleted on its own) takes no
    // budget item: only a pair's side counts in the budget (the database refuses it at COMMIT too).
    throw savingsMovePairOnly({ transaction_uuid: uuid });
  }

  // A budget item and period sent together file the transaction in that envelope,
  // when the period has one for the item.
  if (!closedPeriod && updates.budget_item_id && updates.budget_period_id) {
    const envelope = await periodItemId(updates.budget_item_id as number, updates.budget_period_id as number);
    if (envelope !== null) updateData.budget_period_item_id = envelope;
  }

  // (A closed period's transaction sent back unchanged has nothing to write, and is answered as it is.)
  if (Object.keys(updateData).length === 0 && !closedPeriod) throw badRequest('No valid fields to update');

  if (updateData.assigned_to != null && !(await isAssignableUser(updateData.assigned_to, getCurrentTenantId()))) {
    throw invalidAssignee();
  }

  const updated = Object.keys(updateData).length === 0
    ? { id: target.id, uuid, account_id: target.account_id }
    // The budget item deleted since it was checked: 400 INVALID_REFERENCE, nothing saved.
    : await filingUnderBudgetItem('budget_item_id', () => getDb()
      .updateTable('transactions')
      .set({ ...(updateData as Updateable<Transactions>), updated_at: sql<Date>`CURRENT_TIMESTAMP` })
      // WHERE condition (no user filtering - shared data)
      .where('id', '=', transactionId)
      .returning(['id', 'uuid', 'account_id'])
      .executeTakeFirst());
  if (!updated) throw notFound('Transaction not found');
  if (updateData.review_status === REVIEWED && target.review_status !== REVIEWED && target.is_split_parent) await reviewParts([transactionId]);

  // The other side of the transfer, with the opposite amount.
  if (otherSide) {
    await getDb()
      .updateTable('transactions')
      .set({ amount: otherSide.amount, type: otherSide.type, updated_at: sql<Date>`CURRENT_TIMESTAMP` })
      .where('id', '=', otherSide.id)
      .execute();
  }

  if ('amount' in updateData || 'transaction_date' in updateData) await followOffsets(otherSide ? [updated.id, otherSide.id] : [updated.id]);

  if (updated.account_id) await recordNetWorth();

  // Multi-join t.* select, kept as raw sql
  const fetched = await sql<UpdatedTransaction>`
    SELECT
      t.*,
      t.transaction_date::TEXT as transaction_date,
      a.name as account_name,
      a.uuid as account_uuid,
      bi.name as budget_item_name,
      bp.name as budget_period_name,
      m.name as merchant_name
    FROM transactions t
    LEFT JOIN accounts a ON t.account_id = a.id
    LEFT JOIN budget_items bi ON t.budget_item_id = bi.id
    LEFT JOIN budget_period bp ON t.budget_period_id = bp.id
    LEFT JOIN merchants m ON t.merchant_id = m.id
    WHERE t.id = ${updated.id}
  `.execute(getDb());

  logger.info({
    transactionId: updated.id,
    uuid,
    accountId: updated.account_id,
    transferTransactionId: otherSide?.id,
  }, 'Transaction updated successfully');

  return oneRow(fetched.rows, 'the updated transaction');
}

/**
 * DELETE /api/transactions/:uuid: delete a transaction, with its splits (by cascade)
 * and the other side of a transfer. One split on its own isn't deleted. Their documents stay in
 * the library; only their links to them go (attachment_links, ON DELETE CASCADE).
 */
export async function deleteTransaction(uuid: string): Promise<void> {
  const transactionId = await transactionIdByUuid(uuid);
  if (!transactionId) throw notFound('Transaction not found');

  const transaction = await getDb()
    .selectFrom('transactions')
    .select(['account_id', 'parent_transaction_id', 'transfer_transaction_id'])
    .where('id', '=', transactionId)
    .executeTakeFirst();
  const accountId = transaction?.account_id;

  // A split's amounts add up to the transaction it's part of, so one split
  // isn't deleted on its own.
  if (transaction?.parent_transaction_id != null) {
    throw badRequest('This is one split of a transaction. Change the splits on that transaction, or unsplit it, instead.');
  }

  // The two sides of a transfer go together: one left behind would
  // show money arriving that never left, or leaving for nowhere.
  const transferTransactionId = transaction?.transfer_transaction_id ?? null;
  const ids = transferTransactionId == null ? [transactionId] : [transactionId, transferTransactionId];

  // Both sides and their splits, locked in id order first (locks.ts): the DELETE alone
  // takes them in the order it scans them, and the splits after both sides.
  await lockTransactions((eb) => eb.or([eb('id', 'in', ids), eb('parent_transaction_id', 'in', ids)]), { forDelete: true });
  // Not out of a closed period (409 BUDGET_PERIOD_CLOSED): either side's, or a split's.
  await assertTransactionsOpen(ids);
  await releaseOffsets(ids);
  const result = await getDb().deleteFrom('transactions').where('id', 'in', ids).executeTakeFirst();
  if (Number(result.numDeletedRows) === 0) throw notFound('Transaction not found');

  if (accountId) await recordNetWorth();

  logger.info({ transactionId, uuid, accountId, transferTransactionId }, 'Transaction deleted successfully');
}
