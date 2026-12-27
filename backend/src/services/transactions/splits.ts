import { moveDocumentLinks } from '../attachments/links.js';
import { moveConversationLinks } from '../conversations/chatRecords.js';
import { sql, type Selectable } from 'kysely';
import type { Transactions } from '../../db/schema.generated.js';
import { getDb } from '../../db/withTenant.js';
import { asId, firstMissingReference, tenantTagIds } from '../tenantReferences.js';
import { createLogger } from '../../utils/logger.js';
import { toCents, centsToAmount, centsToNumber } from '../../utils/money.js';
import {
  badRequest,
  filingUnderBudgetItem,
  incomeOnLiability,
  invalidCategoryReference,
  invalidReference,
  invalidTagReference,
  invalidUuidReference,
  notFound,
  offsetSplitRefused,
  savingsMoveSplitRefused,
  splitOfSplitRefused,
  splitPaysBill,
  splitsChanged,
  transferSplitRefused,
} from './refusal.js';
import { INCOME_ON_LIABILITY_SPLIT_ERROR, isIncomeOnLiability } from './rules.js';
import { lockingTransactions } from './locks.js';
import { assertPeriodsOpen, assertTransactionsOpen } from '../budgetPeriods/closedPeriods.js';
import { present } from '../../utils/present.js';
import { isUuid } from '../../middleware/routeParams.js';
import { getTransactionDetail, type TransactionDetail } from './list.js';
import { writeCategoriesByHand } from './categories.js';
import { annotationSubjectType, taggableType, transactionType } from '@nuggets/shared';
import { setTagsByHand, tagManyByHand } from '../tags/TaggingService.js';
import { giveSplitsTaxType, takeSplitsTaxType } from '../dividends/taxTypes.js';
import { isOffset } from '../activity/offsets.js';
import { billsPaidBy } from '../bills/BillService.js';
import { runTagRuleQueue } from '../tagRules/queue.js';

/**
 * Splitting a transaction across budget items (POST /:uuid/split, which also re-splits
 * one) and putting it back together (DELETE /:uuid/unsplit).
 *
 * The parent keeps the money: a split moves only its envelope to its splits, so neither
 * changes an account balance, and balances are computed on read. The splits add
 * up to the parent to the cent, which the database checks at COMMIT, so
 * the parent and its splits are written in the request's one transaction.
 *
 * A re-split names the splits it keeps by uuid and changes them in place, so what hangs off one
 * (bill and paycheck links, notes, attachments, tags, its category) stays on it. The ones it
 * leaves out, and all of them on an unsplit, are deleted ({@link deleteSplits}).
 */

const logger = createLogger({ service: 'TransactionSplits' });

/**
 * Lock the splits of transaction `parentId` for changing or deleting them (FOR UPDATE, in id
 * order), once the parent is locked (locks.ts). A split another write holds past the pool's
 * lock_timeout is a 409 TRANSACTION_BUSY, nothing saved.
 */
function lockSplits(parentId: number): Promise<{ id: number; uuid: string }[]> {
  return lockingTransactions(() =>
    getDb().selectFrom('transactions').select(['id', 'uuid']).where('parent_transaction_id', '=', parentId).orderBy('id').forUpdate().execute()
  );
}

/**
 * Delete the splits `ids` of transaction `parentId`, once {@link lockSplits} holds them. What a
 * person recorded on them moves to the transaction first, since it would go with them:
 *   - their attachments, what Agent Chat links to them, and their notes (annotations, and the notes field, each on a line of its
 *     own after the parent's). The pages never show a split's, only its parent's;
 *   - their paycheck links, one to a paycheck, unless the parent or a split that stays is linked to
 *     it already. The paycheck's page compares what its deposits add up to with its net pay;
 *   - one's link from a tax filing's payment, unless the parent has one: a transaction is one payment.
 * What they are for taxes is the transaction's again, when they all say the same.
 * What says how a split was filed goes with it: its description, tags, category, and link to a bill
 * (or that it isn't the bill's payment). The bill it paid would be unpaid again without a word, and
 * on the parent the link would count the other splits' money toward it: so that is a 409
 * SPLIT_PAYS_BILL, naming the bills, until `unlinkBills` says the person knows. Another write
 * holding one of these rows past the pool's lock_timeout is a 409 TRANSACTION_BUSY.
 */
async function deleteSplits(parentId: number, ids: readonly number[], unlinkBills: boolean): Promise<void> {
  if (ids.length === 0) return;
  const db = getDb();
  if (!unlinkBills) {
    const bills = await billsPaidBy(ids);
    if (bills.length > 0) throw splitPaysBill(bills);
  }
  await lockingTransactions(async () => {
    await moveDocumentLinks('transaction_id', ids, parentId);
    await moveConversationLinks('transaction_id', ids, parentId);
    await db.updateTable('annotations').set({ subject_id: parentId }).where('subject_type', '=', annotationSubjectType.enum.transaction).where('subject_id', 'in', ids).execute();
    await sql`
      UPDATE transactions p
         SET notes = concat_ws(E'\n', NULLIF(p.notes, ''), s.notes)
        FROM (SELECT string_agg(c.notes, E'\n' ORDER BY c.id) AS notes FROM transactions c WHERE c.id = ANY (${[...ids]}::int[]) AND c.notes <> '') s
       WHERE p.id = ${parentId} AND s.notes IS NOT NULL
    `.execute(db);
    await sql`
      UPDATE paycheck_deposits SET transaction_id = ${parentId}
       WHERE id IN (
             SELECT min(d.id) FROM paycheck_deposits d
              WHERE d.transaction_id = ANY (${[...ids]}::int[])
                AND NOT EXISTS (
                      SELECT 1 FROM paycheck_deposits k JOIN transactions t ON t.id = k.transaction_id
                       WHERE k.paycheck_id = d.paycheck_id AND t.id <> ALL (${[...ids]}::int[])
                         AND (t.id = ${parentId} OR t.parent_transaction_id = ${parentId}))
              GROUP BY d.paycheck_id)
    `.execute(db);
    await sql`
      UPDATE tax_payments SET transaction_id = ${parentId}
       WHERE id = (SELECT min(p.id) FROM tax_payments p WHERE p.transaction_id = ANY (${[...ids]}::int[]))
         AND NOT EXISTS (SELECT 1 FROM tax_payments k WHERE k.transaction_id = ${parentId})
    `.execute(db);
  });
  await takeSplitsTaxType(parentId, ids);
  await db.deleteFrom('transactions').where('id', 'in', ids).execute();
}

/**
 * One split as a request sends it. Each may name its budget item, period and tags by
 * uuid alongside (or instead of) the numeric ids. Checked loosely, as the route always
 * has: `amount` is a number, the rest is resolved here. One with a `uuid` is a split there is,
 * kept: a field it leaves out (undefined) stays as it is, and null clears it.
 */
export interface SplitInput {
  uuid?: string | null | undefined;
  amount: number;
  description?: string;
  budget_item_id?: number | null;
  budget_item_uuid?: string | null | undefined;
  budget_period_id?: number | null;
  budget_period_uuid?: string | null | undefined;
  budget_period_item_id?: number | null;
  tag_ids?: unknown[];
  tag_uuids?: unknown[];
  /** A category a person chose for the split, by uuid; resolved to `category_id`. */
  category_uuid?: string | null | undefined;
  category_id?: number | null | undefined;
  [key: string]: unknown;
}

/**
 * The ids of the rows of `table` with these uuids. Categories are locked FOR KEY SHARE, in id
 * order, as the insert's foreign key check would: a delete of one under way is waited for, and
 * then names no row (400 INVALID_REFERENCE), where the insert was refused (23503, a 500).
 */
async function idsByUuid(table: 'budget_items' | 'budget_period' | 'tags' | 'categories', uuids: string[]): Promise<Map<string, number>> {
  const ids = new Map<string, number>();
  if (uuids.length === 0) return ids;
  const query = getDb().selectFrom(table).select(['id', 'uuid']).where('uuid', 'in', uuids);
  const rows = await (table === 'categories' ? query.orderBy('id').forKeyShare() : query).execute();
  // Keyed in lower case, as Postgres answers a uuid; look one up with toLowerCase().
  for (const row of rows) if (row.uuid) ids.set(row.uuid.toLowerCase(), row.id);
  return ids;
}

/**
 * Resolve each split's uuids to ids, and check its ids name rows of this ledger. Fills in the
 * splits as it goes: each field by id (tags as `tag_ids`), null where it is cleared, undefined
 * where the split leaves it out.
 */
async function resolveSplits(splits: SplitInput[]): Promise<void> {
  const uuidsOf = (key: 'budget_item_uuid' | 'budget_period_uuid' | 'category_uuid'): string[] => {
    const set = new Set<string>();
    for (const s of splits) if (typeof s[key] === 'string') set.add(s[key]);
    return Array.from(set);
  };
  const tagUuids = new Set<string>();
  for (const s of splits) {
    // Only uuids are looked up (text that isn't one names no tag, and would fail the query).
    if (Array.isArray(s.tag_uuids)) for (const t of s.tag_uuids) if (isUuid(t)) tagUuids.add(t);
  }
  const budgetItemIds = await idsByUuid('budget_items', uuidsOf('budget_item_uuid'));
  const periodIds = await idsByUuid('budget_period', uuidsOf('budget_period_uuid'));
  const tagIds = await idsByUuid('tags', Array.from(tagUuids));
  const categoryIds = await idsByUuid('categories', uuidsOf('category_uuid'));

  for (const split of splits) {
    // A budget item or period named by uuid (transactionSplitSchema checked it is one) is the
    // ledger's, or the split is refused, 400 INVALID_REFERENCE, nothing written: one
    // that named another ledger's row, or none, was dropped, the split saved without it.
    if (split.budget_item_uuid && !split.budget_item_id) {
      const id = budgetItemIds.get(split.budget_item_uuid.toLowerCase());
      if (id === undefined) throw invalidUuidReference('budget_item_uuid');
      split.budget_item_id = id;
    }
    if (split.budget_period_uuid && !split.budget_period_id) {
      const id = periodIds.get(split.budget_period_uuid.toLowerCase());
      if (id === undefined) throw invalidUuidReference('budget_period_uuid');
      split.budget_period_id = id;
    }
    if (split.budget_item_id !== undefined || split.budget_item_uuid !== undefined) split.budget_item_id ||= null;
    if (split.budget_period_id !== undefined || split.budget_period_uuid !== undefined) split.budget_period_id ||= null;
    // A category chosen for the split is the ledger's too (only by uuid: a split names no
    // category by id).
    split.category_id = split.category_uuid === undefined ? undefined : null;
    if (split.category_uuid) {
      const id = categoryIds.get(split.category_uuid.toLowerCase());
      if (id === undefined) throw invalidCategoryReference();
      split.category_id = id;
    }
    // Each tag a split names is the ledger's, or the split is refused, 400 INVALID_REFERENCE,
    // as its other references are: one that named another ledger's tag, or none,
    // was dropped, the split saved without it, 200.
    if (Array.isArray(split.tag_uuids)) {
      const resolved = split.tag_uuids.map((u) => (typeof u === 'string' ? tagIds.get(u.toLowerCase()) : undefined));
      if (resolved.some((id) => id === undefined)) throw invalidTagReference('tag_uuids');
      split.tag_ids = Array.from(new Set([...(split.tag_ids || []), ...(resolved as number[])]));
    }
    // Numeric ids a split sent name rows of this ledger, and so do its tags.
    const missing = await firstMissingReference({
      budget_item_id: split.budget_item_id,
      budget_period_id: split.budget_period_id,
      budget_period_item_id: split.budget_period_item_id,
    });
    if (missing) throw invalidReference(missing);
    if (Array.isArray(split.tag_ids)) {
      const asked = split.tag_ids.map(asId);
      if (asked.some((id) => id === null)) throw invalidTagReference('tag_ids');
      const found = await tenantTagIds(asked as number[]);
      if (found.length !== asked.length) throw invalidTagReference('tag_ids');
      split.tag_ids = found;
    }
  }
}

/**
 * Write one split of `parent`: a new one, or with `keptId` the one it keeps, changed in place.
 * Either takes the parent's type, status, account, merchant, date, review status and assignee. Of
 * the rest a kept one changes only what the request says. The database works out its budget line
 * (`budget_period_item_id`) from its budget item and period. Answers its id.
 */
async function writeSplit(parent: Selectable<Transactions>, split: SplitInput, cents: number, keptId: number | undefined): Promise<number> {
  const values = {
    amount: centsToAmount(cents),
    type: parent.type,
    status: parent.status,
    account_id: parent.account_id,
    merchant_id: parent.merchant_id,
    transaction_date: parent.transaction_date,
    review_status: parent.review_status,
    assigned_to: parent.assigned_to,
    // A field left out is undefined, which Kysely leaves out of the statement.
    budget_item_id: split.budget_item_id,
    budget_period_id: split.budget_period_id,
    description: keptId !== undefined && split.description === undefined ? undefined : split.description || parent.description,
  };
  // Its budget item deleted since it was checked: 400 INVALID_REFERENCE, naming the field it was named by.
  return filingUnderBudgetItem(split.budget_item_uuid ? 'budget_item_uuid' : 'budget_item_id', async () => {
    if (keptId !== undefined) {
      await getDb().updateTable('transactions').set(values).where('id', '=', keptId).execute();
      return keptId;
    }
    const child = await getDb()
      .insertInto('transactions')
      .values({ ...values, parent_transaction_id: parent.id })
      .returning('id')
      .executeTakeFirstOrThrow();
    return child.id;
  });
}

/**
 * Make `splits` the splits of a transaction: one that names a split it has (its `uuid`) is
 * changed in place, the others are new, and the splits it has that none names are deleted
 * ({@link deleteSplits}, which `unlinkBills` is for). `splitCents` are the splits' amounts in
 * whole cents, which the route has checked.
 */
export async function splitTransaction(
  uuid: string,
  splits: SplitInput[],
  splitCents: number[],
  userId: number | null,
  { unlinkBills = false }: { unlinkBills?: boolean } = {}
): Promise<TransactionDetail> {
  const db = getDb();
  // The parent, locked: an edit of its amount made meanwhile waits, or is waited
  // for, so the splits are checked against the amount it ends up with. And
  // locked before a re-split deletes its splits, as everything locks a parent before
  // its splits (locks.ts). A lock held too long is a 409 TRANSACTION_BUSY.
  const parent = await lockingTransactions(() =>
    db.selectFrom('transactions').selectAll().where('uuid', '=', uuid).forUpdate().executeTakeFirst()
  );
  if (!parent) throw notFound('Transaction not found');
  // One split of a transaction isn't split again: splits are one level deep.
  if (parent.parent_transaction_id !== null) throw splitOfSplitRefused();
  // A side of a transfer isn't split, nor split again: one split before the rule
  // keeps its splits until it is unsplit.
  if (parent.transfer_transaction_id !== null) throw transferSplitRefused();
  // Nor a savings move left without its other side: its splits would be savings moves with no pair.
  if (parent.type === transactionType.enum['savings move']) throw savingsMoveSplitRefused();
  if (parent.type === transactionType.enum['balance adjustment'] && (await isOffset(parent.id))) throw offsetSplitRefused();

  // The splits take the parent's type and account, and a liability account takes no
  // income: an income on one from before that rule is refused here, not by the
  // database when its splits are inserted (a 500).
  if (parent.type === transactionType.enum.income) {
    // FOR KEY SHARE, as the database reads it: an edit making the account a liability
    // is waited for.
    const account = await db.selectFrom('accounts').select('type').where('id', '=', parent.account_id).forKeyShare().executeTakeFirst();
    if (isIncomeOnLiability(parent.type, account?.type)) throw incomeOnLiability(INCOME_ON_LIABILITY_SPLIT_ERROR);
  }

  // The splits add up to the parent, to the cent, checked before anything is
  // written: a re-split changes and deletes the splits there are below.
  const splitsCents = splitCents.reduce((sum, cents) => sum + cents, 0);
  const parentCents = toCents(parent.amount ?? '0') ?? 0;
  if (splitsCents !== parentCents) {
    logger.warn({
      uuid,
      parentAmount: centsToNumber(parentCents),
      splitsSum: centsToNumber(splitsCents),
      difference: centsToNumber(Math.abs(splitsCents - parentCents)),
    }, 'Split amounts do not sum to parent amount');
    throw badRequest('Split amounts must sum to transaction amount', {
      expected: centsToNumber(parentCents),
      actual: centsToNumber(splitsCents),
    });
  }

  await resolveSplits(splits);

  // Not a transaction of a closed period (its own or a split's it has), and no split is filed
  // under one: 409 BUDGET_PERIOD_CLOSED, nothing written.
  await assertTransactionsOpen([parent.id]);
  await assertPeriodsOpen(splits.map((split) => split.budget_period_id));

  // The splits there are, locked after the parent, in id order: one held by another write (a
  // bulk edit) is then a 409, not a 500 at its change or delete.
  const there = parent.is_split_parent ? await lockSplits(parent.id) : [];
  // The id of the one each split keeps, undefined for a new one. One it names that isn't there is
  // refused (409 SPLITS_CHANGED). Those that none names go.
  const keptIds = splits.map(({ uuid: named }) => {
    if (!named) return undefined;
    const kept = there.find((split) => split.uuid === named.toLowerCase());
    if (!kept) throw splitsChanged();
    return kept.id;
  });
  const goneIds = there.map((split) => split.id).filter((id) => !keptIds.includes(id));
  await deleteSplits(parent.id, goneIds, unlinkBills);

  // Mark parent as split and clear its ENVELOPE assignment only.
  //
  // The envelope moves to the children (calculate_actual_for_period_item
  // excludes is_split_parent rows), so budget_item_id/budget_period_item_id
  // must be cleared. But budget_period_id is deliberately KEPT: the parent
  // is the row that carries the money for account/period reconciliation.
  // The zero-balance close-out sums PARENTS only
  // (`parent_transaction_id IS NULL AND budget_period_id = <period>`), so a
  // parent with a null period still counts toward the account balance while
  // silently dropping out of the period — leaving an unexplainable gap.
  await db
    .updateTable('transactions')
    .set({ is_split_parent: true, budget_item_id: null, budget_period_item_id: null })
    .where('id', '=', parent.id)
    .execute();

  const categories = new Map<number, number | null>();
  const made: number[] = [];
  for (const [index, split] of splits.entries()) {
    const keptId = keptIds[index];
    const id = await writeSplit(parent, split, present(splitCents[index], "each split's cents"), keptId);
    if (keptId === undefined) made.push(id);
    // Its tags, by hand, as listed: two of one report on a split are refused.
    if (split.tag_ids) {
      const tagIds = split.tag_ids as number[];
      if (keptId === undefined) await tagManyByHand(taggableType.enum.transaction, [id], tagIds, userId);
      else await setTagsByHand(taggableType.enum.transaction, id, tagIds, userId);
    }
    // A category a person chose for it stays, whatever the rules say; null takes a kept one's off.
    if (split.category_id !== undefined) categories.set(id, split.category_id);
  }
  await writeCategoriesByHand(categories, userId);
  await giveSplitsTaxType(parent.id, made);

  // The rules give the splits their tags and categories now (the triggers queued them), so
  // the answer says what they have; settling again before COMMIT finds nothing.
  await runTagRuleQueue();

  logger.info({ parentId: parent.id, parentUuid: uuid, splits: splits.length, kept: there.length - goneIds.length, deleted: goneIds.length }, 'Transaction split successfully');

  // The parent with its names, tags and splits (each with its budget item and tags), as
  // GET /:uuid answers it: the split answer listed the splits without them.
  const updated = await getTransactionDetail(uuid);
  // The parent was locked and updated in this transaction: not finding it is an internal failure (a 500).
  if (!updated) throw new Error('The split parent could not be read back');
  return updated;
}

/** Delete a split transaction's splits ({@link deleteSplits}); it is an ordinary transaction again. */
export async function unsplitTransaction(uuid: string, { unlinkBills = false }: { unlinkBills?: boolean } = {}): Promise<Selectable<Transactions>> {
  const db = getDb();
  // The parent, locked before its splits are (locks.ts): deleting the splits first and
  // then updating the parent deadlocked with Delete Transactions, which locks the parent
  // first. An edit or a split of it made meanwhile waits for this one too. Then its splits,
  // which it deletes. A lock held too long is a 409 TRANSACTION_BUSY.
  const parent = await lockingTransactions(() =>
    db
      .selectFrom('transactions')
      .selectAll()
      .where('uuid', '=', uuid)
      .where('is_split_parent', '=', true)
      .forUpdate()
      .executeTakeFirst()
  );
  if (!parent) throw notFound('Split transaction not found');

  const splits = await lockSplits(parent.id);
  // Its splits stay while it, or one of them, is in a closed period (409 BUDGET_PERIOD_CLOSED).
  await assertTransactionsOpen([parent.id]);
  await deleteSplits(parent.id, splits.map((split) => split.id), unlinkBills);
  await db.updateTable('transactions').set({ is_split_parent: false }).where('id', '=', parent.id).execute();

  logger.info({ parentId: parent.id, parentUuid: uuid }, 'Transaction unsplit successfully');

  return db.selectFrom('transactions').selectAll().where('uuid', '=', uuid).executeTakeFirstOrThrow();
}
