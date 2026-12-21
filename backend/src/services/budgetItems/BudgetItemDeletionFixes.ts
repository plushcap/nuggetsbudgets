import { promises as fsp } from 'fs';
import { sql, type SqlBool } from 'kysely';
import {
  ATTACHMENT_NOT_ON_ITEM,
  BUDGET_MOVE_NOT_FOUND,
  BUDGET_MOVE_TO_OTHER_SIDE,
  NOT_AN_ENVELOPE,
  SAME_BUDGET_ITEM,
  budgetEventType,
  budgetExpenseType,
  budgetItemStatus,
  sameBudgetItemKind,
  transactionReviewStatus,
  type DeletionMoveBalanceAnswer,
  type DeletionMoveTransfersAnswer,
  type DeletionTransactionsFixAnswer,
} from '@nuggets/shared';
import { currentTenant, getDb, withSavepoint, withTenant } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { centsToAmount, centsToNumber, numericToCents } from '../../utils/money.js';
import { present } from '../../utils/present.js';
import { BudgetChangeError, BudgetService, lockBudgetItemRows } from '../BudgetService.js';
import { ControlPlaneError } from '../controlPlaneErrors.js';
import { DomainError } from '../domainErrors.js';
import { storedFilePath } from '../attachments/AttachmentService.js';
import { assertPeriodsOpen, assertTransactionsOpen, closedAmong, closedPeriodNamesOfTransactions } from '../budgetPeriods/closedPeriods.js';
import { addPeriodRows } from '../budgetPeriods/periodRows.js';
import { bulkUpdateTransactionsById } from '../transactions/update.js';
import { lockTransactions } from '../transactions/locks.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { BudgetItemArchiveError, remainingCents } from './BudgetItemArchiveService.js';
import { envelopeMoney, tenantPeriods, linked, periodRef } from './BudgetItemDeletionReport.js';
import { BUDGET_ITEM_KIND_MISMATCH, kindDifferences } from './definitionLock.js';

const logger = createLogger({ service: 'BudgetItemDeletionFixes' });

/**
 * The fixes for what keeps a budget item from being deleted (BudgetItemDeletionReport's
 * blockers), each a member's, each its own request (POST
 * /api/budgets/items/:uuid/deletion-fixes/…), each under the rules every other write of the same
 * rows keeps:
 *
 *   - its transactions, to another item of the same kind (sameBudgetItemKind, as a merge), each
 *     in its period, or unfiled (the period kept, back to review: a split's parent, as the goals
 *     migration did); through the transaction services' bulk edit, so the savings move rules,
 *     the splits and the closed periods hold. The ones a closed month keeps stay;
 *   - an envelope's money left, to another envelope of the same kind in the current open
 *     period: two ordinary budget changes (BudgetService), this one's planned amount down by its
 *     balance and the other's up by it, in one transaction; nothing links them;
 *   - its attachments, to any other budget item (an attachment counts in no figure), or
 *     deleted (one also on something else is only taken off the item);
 *   - its side of a budget move with an item outside the delete, to another item of the same
 *     kind in the same period (never to the item on the other side), under a merge's locks;
 *     not in a closed month.
 *
 * A closed month's history waits for the months to be reopened (Close-out, a ledger admin's).
 * The balance and budget move fixes take `preview`: they run, answer the figures before and
 * after, and roll back.
 */

interface FixItem {
  id: number;
  uuid: string;
  name: string;
  status: string | null;
  rollover: boolean;
  expense_type: string | null;
  type: string | null;
}

async function fixItem(uuid: string): Promise<FixItem> {
  const { rows } = await sql<FixItem>`
    SELECT id, uuid, name, status, COALESCE(rollover, false) AS rollover, expense_type, type
      FROM budget_items WHERE uuid = ${uuid}::uuid AND tenant_id = ${currentTenant}`.execute(getDb());
  const item = rows[0];
  if (!item) throw new BudgetItemArchiveError('Budget item not found', 404);
  return item;
}

/** A lock not granted in time, or a deadlock: 409 RECORD_BUSY, `nothingDone`. */
const lockOrBusy = async (lock: () => Promise<unknown>, nothingDone: string): Promise<void> => {
  await refuseIfBusy(
    lock,
    new ControlPlaneError(409, 'RECORD_BUSY', `Another change to these budget items was being saved at the same time, so ${nothingDone}. Try again.`),
    { logger, message: 'A budget item delete fix could not lock its rows in time' }
  );
};

const sameItem = () => new DomainError(400, SAME_BUDGET_ITEM, 'Choose another budget item: that is the one being deleted.');

/** A fix to an item of another kind: 409 BUDGET_ITEM_KIND_MISMATCH, naming both and how they differ (`fields`). */
function kindMismatch(item: FixItem, into: FixItem, what: string): DomainError {
  const { fields, text } = kindDifferences(item, into);
  return new DomainError(
    409,
    BUDGET_ITEM_KIND_MISMATCH,
    `${item.name}’s ${what} can’t move to ${into.name}: ${text}. There they would be counted ${into.name}’s way and change what its months show. ` +
      'Choose a budget item of the same kind.',
    { fields },
    { heading: `${item.name} and ${into.name} are different kinds of budget item` },
  );
}

/** Thrown to end a preview's savepoint, which rolls back what it wrote. */
class PreviewDone extends Error {}

/** `run`, or with `preview` its answer alone: run in a savepoint that is rolled back. */
async function previewing<T>(preview: boolean, run: () => Promise<T>): Promise<T> {
  if (!preview) return run();
  let answer: T | undefined;
  try {
    await withSavepoint(async () => {
      answer = await run();
      throw new PreviewDone();
    });
  } catch (err) {
    if (!(err instanceof PreviewDone)) throw err;
  }
  return present(answer, 'the preview');
}

/**
 * Rows for `itemId` in the periods `periodIds` names, each locked open first (409
 * BUDGET_PERIOD_CLOSED for a closed one, nothing saved): a closed month's list stays as it was
 * when it was closed (periodRows.ts).
 */
async function addOpenPeriodRows(itemId: number, periodIds: readonly (number | null)[]): Promise<number> {
  const open = [...new Set(periodIds.filter((id): id is number => id !== null))];
  await assertPeriodsOpen(open);
  // Each one still there, under the lock: a period deleted since it was read is a 409 to try again.
  const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM budget_period WHERE id = ANY(${open}::int[]) AND tenant_id = ${currentTenant}`.execute(getDb());
  if ((rows[0]?.n ?? 0) !== open.length) {
    throw new ControlPlaneError(409, 'RECORD_BUSY', 'A budget period was deleted at the same time, so nothing was saved. Try again.');
  }
  return addPeriodRows(itemId, open);
}

/** A line's planned amount (calculate_budget_for_period_item), in cents. */
async function plannedCents(lineId: number): Promise<number> {
  const { rows } = await sql<{ planned: string | null }>`SELECT calculate_budget_for_period_item(${lineId}::int) AS planned`.execute(getDb());
  return numericToCents(rows[0]?.planned);
}

/**
 * The item's transactions, locked with their split parents and their transfers' other sides
 * (in id order, as every write of several transactions locks them), each with its parent and
 * period; split into the ones that can change now and the ones a closed month keeps (their
 * own period, a split's, their parent's or a transfer's other side's: what
 * assertTransactionsOpen refuses).
 */
async function itemTransactions(itemId: number) {
  await lockTransactions(() => sql<SqlBool>`(
    budget_item_id = ${itemId}::int
    OR id IN (SELECT c.parent_transaction_id FROM transactions c WHERE c.budget_item_id = ${itemId}::int AND c.parent_transaction_id IS NOT NULL)
    OR transfer_transaction_id IN (SELECT s.id FROM transactions s WHERE s.budget_item_id = ${itemId}::int))`);
  const rows = await getDb()
    .selectFrom('transactions')
    .select(['id', 'parent_transaction_id', 'budget_period_id'])
    .where('budget_item_id', '=', itemId)
    .orderBy('id')
    .execute();
  const locked = await closedPeriodNamesOfTransactions(rows.map((row) => row.id));
  return { movable: rows.filter((row) => !locked.has(row.id)), locked: rows.length - rows.filter((row) => !locked.has(row.id)).length };
}

export class BudgetItemDeletionFixes {
  constructor(private readonly budgets: BudgetService = new BudgetService()) {}

  /**
   * The item `uuid` names and the one it gives something to, `intoUuid`: the ledger's budget
   * item rows lock shared (a period created meanwhile waits, as for a merge), then both items'
   * rows FOR NO KEY UPDATE in id order, read under the lock (an edit of either's kind waits).
   * Not the item itself (400 SAME_BUDGET_ITEM); `into` not archived (400 BUDGET_ITEM_ARCHIVED)
   * and of the same kind (409 BUDGET_ITEM_KIND_MISMATCH).
   */
  private async pair(uuid: string, intoUuid: string, what: string, nothingDone: string): Promise<{ item: FixItem; into: FixItem }> {
    await lockBudgetItemRows('retire', nothingDone);
    await lockOrBusy(() => sql`
      SELECT id FROM budget_items
       WHERE tenant_id = ${currentTenant} AND uuid IN (${uuid}::uuid, ${intoUuid}::uuid)
       ORDER BY id FOR NO KEY UPDATE`.execute(getDb()), nothingDone);
    const item = await fixItem(uuid);
    const into = await fixItem(intoUuid);
    if (item.id === into.id) throw sameItem();
    if (into.status === budgetItemStatus.enum.archived) {
      throw new BudgetChangeError(400, 'BUDGET_ITEM_ARCHIVED', `${into.name} is archived. Restore it first, or choose another budget item.`);
    }
    if (!sameBudgetItemKind(item, into)) throw kindMismatch(item, into, what);
    return { item, into };
  }

  /**
   * Move the item's transactions to `intoUuid`, each in the period it is in (the target given a
   * line there, in an open period). The ones a closed month keeps stay, and are counted.
   */
  async reassignTransactions(uuid: string, intoUuid: string, userId: number): Promise<DeletionTransactionsFixAnswer> {
    const { item, into } = await this.pair(uuid, intoUuid, 'transactions', 'no transactions were moved');
    const { movable, locked } = await itemTransactions(item.id);
    if (movable.length > 0) {
      const ids = movable.map((row) => row.id);
      // Their periods locked open (one closed since the read above is refused), then the
      // target's lines in them, before the edit files them there.
      await assertTransactionsOpen(ids);
      await addOpenPeriodRows(into.id, movable.map((row) => row.budget_period_id));
      await bulkUpdateTransactionsById(ids, { budget_item_id: into.id });
    }
    logger.info({ userId, budgetItem: item.uuid, into: into.uuid, moved: movable.length, locked }, 'Moved a budget item’s transactions to another, to delete it');
    return { moved: movable.length, left_in_closed_months: locked };
  }

  /**
   * Unfile the item's transactions: no budget item, the period kept, and back to review (a
   * split's parent goes back, as the goals migration did). The ones a closed month keeps stay.
   */
  async unfileTransactions(uuid: string, userId: number): Promise<DeletionTransactionsFixAnswer> {
    await lockOrBusy(() => sql`
      SELECT id FROM budget_items WHERE uuid = ${uuid}::uuid AND tenant_id = ${currentTenant} FOR NO KEY UPDATE`.execute(getDb()), 'no transactions were unfiled');
    const item = await fixItem(uuid);
    const { movable, locked } = await itemTransactions(item.id);
    if (movable.length > 0) {
      await bulkUpdateTransactionsById(movable.map((row) => row.id), { budget_item_id: null });
      const review = [...new Set(movable.map((row) => row.parent_transaction_id ?? row.id))];
      await bulkUpdateTransactionsById(review, { review_status: transactionReviewStatus.enum['needs review'] });
    }
    logger.info({ userId, budgetItem: item.uuid, unfiled: movable.length, locked }, 'Unfiled a budget item’s transactions, to delete it');
    return { moved: movable.length, left_in_closed_months: locked };
  }

  /**
   * Move the envelope's money left (its balance in the current open period) to `intoUuid`, an
   * envelope of the same kind: in that period this one's planned amount falls by the balance and
   * the other's rises by it (for income, the other way round, so each one's remaining moves by
   * the balance), two budget changes recorded as events of the difference. 409
   * NO_OPEN_BUDGET_PERIOD without an open period after the closed ones.
   */
  async moveBalance(uuid: string, intoUuid: string, userId: number, preview: boolean): Promise<DeletionMoveBalanceAnswer> {
    return previewing(preview, async () => {
      const { item, into } = await this.pair(uuid, intoUuid, 'money', 'no money was moved');
      if (!item.rollover) throw new DomainError(400, NOT_AN_ENVELOPE, `${item.name} doesn’t roll over, so it has no balance to move.`);
      if (item.status === budgetItemStatus.enum.archived) {
        throw new BudgetChangeError(400, 'BUDGET_ITEM_ARCHIVED', `${item.name} is archived. Restore it first to move its money.`);
      }
      // Where its money is, and how much: the report's definition (envelopeMoney).
      const chosen = await envelopeMoney(item.id, await tenantPeriods());
      const period = chosen.period;
      if (!period) {
        throw new BudgetChangeError(
          409,
          'NO_OPEN_BUDGET_PERIOD',
          `${item.name} has no line in an open budget period after the closed ones to move the money in. Ask an admin to reopen the latest closed month from Close-out.`,
        );
      }
      // The receiving envelope's line there (made in the open period, locked open first).
      await addOpenPeriodRows(into.id, [period.id]);

      // Both envelopes' lines in every month, their periods first (FOR SHARE), then the lines
      // (FOR NO KEY UPDATE, in id order), as an archive reads a balance: a budget change or a
      // move on one, which locks its line before it reads a figure, waits or is waited for.
      const { rows: lines } = await sql<{ id: number; budget_item_id: number; budget_period_id: number }>`
        SELECT id, budget_item_id, budget_period_id FROM budget_period_items
         WHERE budget_item_id IN (${item.id}::int, ${into.id}::int) AND tenant_id = ${currentTenant}
         ORDER BY id`.execute(getDb());
      await closedAmong(lines.map((line) => line.budget_period_id));
      await lockOrBusy(() => sql`
        SELECT id FROM budget_period_items WHERE id = ANY(${lines.map((line) => line.id)}::int[]) ORDER BY id FOR NO KEY UPDATE`.execute(getDb()),
      'no money was moved');
      const lineOf = (owner: FixItem) =>
        present(lines.find((line) => line.budget_item_id === owner.id && line.budget_period_id === period.id), `${owner.name}’s line`).id;
      // Read again under the locks: a line made, or a month closed, since the choice above is a 409 to try again.
      const locked = await envelopeMoney(item.id, await tenantPeriods());
      if (locked.period?.id !== period.id || locked.lineId !== chosen.lineId) {
        throw new ControlPlaneError(409, 'RECORD_BUSY', `${item.name}’s budget was being changed at the same time, so no money was moved. Try again.`);
      }
      const fromLine = lineOf(item);
      const toLine = lineOf(into);
      const figures = async (line: number) => ({ planned: await plannedCents(line), balance: await remainingCents(line) });

      const fromBefore = await figures(fromLine);
      const toBefore = await figures(toLine);
      // The money left, as the report shows it (envelopeMoney reads the same line).
      const amount = locked.cents;
      if (amount !== 0) {
        const change = item.expense_type === budgetExpenseType.enum.Income ? amount : -amount;
        await this.budgets.updateBudgetAmount(fromLine, centsToAmount(fromBefore.planned + change), userId, `Moved ${item.name}’s balance to ${into.name}`);
        await this.budgets.updateBudgetAmount(toLine, centsToAmount(toBefore.planned - change), userId, `${item.name}’s balance moved in`);
      }
      const fromAfter = await figures(fromLine);
      const toAfter = await figures(toLine);
      if (!preview) {
        logger.info({ userId, budgetItem: item.uuid, into: into.uuid, periodId: period.id }, 'Moved an envelope’s balance to another, to delete it');
      }
      const answer = (owner: FixItem, was: { planned: number; balance: number }, now: { planned: number; balance: number }) => ({
        uuid: owner.uuid,
        name: owner.name,
        planned: { before: centsToNumber(was.planned), after: centsToNumber(now.planned) },
        balance: { before: centsToNumber(was.balance), after: centsToNumber(now.balance) },
      });
      return {
        preview,
        period: periodRef(period),
        amount: centsToNumber(amount),
        from: answer(item, fromBefore, fromAfter),
        to: answer(into, toBefore, toAfter),
      };
    });
  }

  /** Move the attachments `attachmentUuids` names, all on the item (else 404 ATTACHMENT_NOT_ON_ITEM, nothing moved), to `intoUuid`. */
  async moveAttachments(uuid: string, intoUuid: string, attachmentUuids: readonly string[], userId: number): Promise<{ moved: number }> {
    // Both items' rows first (FOR NO KEY UPDATE, in id order), read under the lock: a delete of
    // either (FOR UPDATE) is waited for, and then the item is not found, rather than the move
    // failing on its key.
    await lockOrBusy(() => sql`
      SELECT id FROM budget_items
       WHERE tenant_id = ${currentTenant} AND uuid IN (${uuid}::uuid, ${intoUuid}::uuid)
       ORDER BY id FOR NO KEY UPDATE`.execute(getDb()), 'no attachments were moved');
    const item = await fixItem(uuid);
    const into = await fixItem(intoUuid);
    if (item.id === into.id) throw sameItem();
    const { rows } = await sql<{ attachment_id: number }>`
      DELETE FROM attachment_links
       WHERE tenant_id = ${currentTenant} AND budget_item_id = ${item.id}::int
         AND attachment_id IN (SELECT id FROM attachments WHERE uuid = ANY(${[...attachmentUuids]}::uuid[]))
       RETURNING attachment_id`.execute(getDb());
    if (rows.length !== new Set(attachmentUuids).size) throw notOnItem(item);
    // On the target once, if it was there already.
    await sql`
      INSERT INTO attachment_links (attachment_id, budget_item_id)
      SELECT x.id, ${into.id}::int FROM unnest(${rows.map((row) => row.attachment_id)}::int[]) AS x(id)
       WHERE NOT EXISTS (SELECT 1 FROM attachment_links k WHERE k.attachment_id = x.id AND k.budget_item_id = ${into.id}::int)`.execute(getDb());
    logger.info({ userId, budgetItem: item.uuid, into: into.uuid, moved: rows.length }, 'Moved a budget item’s attachments to another, to delete it');
    return { moved: rows.length };
  }

  /**
   * Delete the attachments `attachmentUuids` names, all on the item (else 404
   * ATTACHMENT_NOT_ON_ITEM, nothing deleted), in a transaction of their own, then their files,
   * best effort, once it has committed (as AttachmentService.remove). One also on something else
   * (a transaction, a merchant, a holding event, a paycheck, a goal or a W-2) is only taken off the item.
   */
  async deleteAttachments(tenantId: number, uuid: string, attachmentUuids: readonly string[], userId: number): Promise<{ deleted: number; detached: number }> {
    const done = await withTenant(tenantId, async () => {
      await lockOrBusy(() => sql`
        SELECT id FROM budget_items WHERE uuid = ${uuid}::uuid AND tenant_id = ${currentTenant} FOR NO KEY UPDATE`.execute(getDb()),
      'no attachments were deleted');
      const item = await fixItem(uuid);
      const { rows } = await sql<{ id: number; safe_filename: string | null; also_linked: boolean }>`
        SELECT a.id, a.safe_filename,
               EXISTS (SELECT 1 FROM attachment_links o WHERE o.attachment_id = a.id AND o.budget_item_id IS DISTINCT FROM ${item.id}::int) AS also_linked
          FROM attachments a
         WHERE a.tenant_id = ${currentTenant} AND a.uuid = ANY(${[...attachmentUuids]}::uuid[])
           AND EXISTS (SELECT 1 FROM attachment_links l WHERE l.attachment_id = a.id AND l.budget_item_id = ${item.id}::int)
         ORDER BY a.id FOR UPDATE`.execute(getDb());
      if (rows.length !== new Set(attachmentUuids).size) throw notOnItem(item);
      const detach = rows.filter((row) => row.also_linked).map((row) => row.id);
      const remove = rows.filter((row) => !row.also_linked);
      await sql`DELETE FROM attachment_links WHERE budget_item_id = ${item.id}::int AND attachment_id = ANY(${detach}::int[])`.execute(getDb());
      await sql`DELETE FROM attachments WHERE id = ANY(${remove.map((row) => row.id)}::int[])`.execute(getDb());
      return { item, files: remove.flatMap((row) => (row.safe_filename ? [row.safe_filename] : [])), deleted: remove.length, detached: detach.length };
    });
    for (const name of done.files) {
      // safe_filename is the database's ([a-zA-Z0-9._-] only); kept inside the directory all the same.
      const file = storedFilePath(name);
      if (file) await fsp.unlink(file).catch(() => undefined);
    }
    logger.info({ userId, budgetItem: done.item.uuid, deleted: done.deleted, detached: done.detached }, 'Deleted a budget item’s attachments, to delete it');
    return { deleted: done.deleted, detached: done.detached };
  }

  /**
   * Move the item's side of each budget move `eventUuids` names to `intoUuid`, an item of the
   * same kind, in the same period: the target's line there (made in an open period, as a merge
   * makes one), never in a closed month (409 BUDGET_PERIOD_CLOSED), and never the item on the
   * move's other side (400 BUDGET_MOVE_TO_OTHER_SIDE). The other side stays, its record of the
   * line it came from or went to pointed at the target's. Under a merge's locks: the budget item
   * rows lock, both items (FOR NO KEY UPDATE), the periods (FOR SHARE), then both items' lines
   * there (FOR NO KEY UPDATE, in id order).
   */
  async moveTransfers(uuid: string, intoUuid: string, eventUuids: readonly string[], userId: number, preview: boolean): Promise<DeletionMoveTransfersAnswer> {
    return previewing(preview, async () => {
      const { item, into } = await this.pair(uuid, intoUuid, 'budget moves', 'no budget moves were changed');
      const db = getDb();
      const { rows: events } = await sql<{
        id: number; uuid: string; type: string; transfer_uuid: string | null; related_transaction_id: number | null; budget_period_id: number;
      }>`
        SELECT bpt.id, bpt.uuid, bpt.type, bpt.metadata->>'transfer_uuid' AS transfer_uuid, bpt.related_transaction_id, bpi.budget_period_id
          FROM budget_period_transactions bpt
          JOIN budget_period_items bpi ON bpi.id = bpt.budget_period_item_id
         WHERE bpt.tenant_id = ${currentTenant}
           AND bpt.uuid = ANY(${[...eventUuids]}::uuid[])
           AND (bpt.budget_item_id = ${item.id}::int OR bpi.budget_item_id = ${item.id}::int)
         ORDER BY bpt.id`.execute(db);
      const notFound = () =>
        new DomainError(404, BUDGET_MOVE_NOT_FOUND, `One of those budget moves isn’t ${item.name}’s any more. Reload the page and try again.`);
      if (events.length !== eventUuids.length) throw notFound();
      const eventIds = events.map((event) => event.id);
      const { rows: others } = await sql<{
        id: number; type: string; transfer_uuid: string | null; related_transaction_id: number | null; item_id: number;
      }>`
        SELECT o.id, o.type, o.metadata->>'transfer_uuid' AS transfer_uuid, o.related_transaction_id, bpi.budget_item_id AS item_id
          FROM budget_period_transactions o
          JOIN budget_period_items bpi ON bpi.id = o.budget_period_item_id
         WHERE o.tenant_id = ${currentTenant}
           AND NOT (o.id = ANY(${eventIds}::int[]))
           AND ((o.type = 'transfer' AND o.metadata->>'transfer_uuid' = ANY(${events.flatMap((e) => (e.transfer_uuid ? [e.transfer_uuid] : []))}::text[]))
                OR o.related_transaction_id = ANY(${eventIds}::int[])
                OR o.id = ANY(${events.flatMap((e) => (e.related_transaction_id === null ? [] : [e.related_transaction_id]))}::int[]))
         ORDER BY o.id`.execute(db);
      // A side of a move: a move event, or one another item's event points at (a move recorded
      // before moves carried their transfer's uuid). Never a planned amount on its own.
      if (events.some((event) => event.type !== budgetEventType.enum.transfer && !others.some((other) => linked(event, other)))) throw notFound();
      if (events.some((event) => others.some((other) => linked(event, other) && other.item_id === into.id))) {
        throw new DomainError(
          400,
          BUDGET_MOVE_TO_OTHER_SIDE,
          `${into.name} is on the other side of one of these budget moves: it would be a move from ${into.name} to itself. Choose another budget item.`,
        );
      }

      const periodIds = [...new Set(events.map((event) => event.budget_period_id))];
      await addOpenPeriodRows(into.id, periodIds);
      // Read again under the periods' locks: one deleted with its period since is not moved.
      const { rows: still } = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM budget_period_transactions WHERE id = ANY(${eventIds}::int[])`.execute(db);
      if ((still[0]?.n ?? 0) !== events.length) {
        throw notFound();
      }
      const { rows: lines } = await sql<{ id: number; budget_item_id: number; budget_period_id: number }>`
        SELECT id, budget_item_id, budget_period_id FROM budget_period_items
         WHERE budget_period_id = ANY(${periodIds}::int[]) AND budget_item_id IN (${item.id}::int, ${into.id}::int) AND tenant_id = ${currentTenant}
         ORDER BY id`.execute(db);
      await lockOrBusy(() => sql`
        SELECT id FROM budget_period_items WHERE id = ANY(${lines.map((line) => line.id)}::int[]) ORDER BY id FOR NO KEY UPDATE`.execute(db),
      'no budget moves were changed');
      const intoLine = (periodId: number) =>
        present(lines.find((line) => line.budget_item_id === into.id && line.budget_period_id === periodId), `${into.name}’s line`).id;
      const figures = async (periodId: number) => ({ planned: await plannedCents(intoLine(periodId)), left: await remainingCents(intoLine(periodId)) });
      const before = new Map<number, { planned: number; left: number }>();
      for (const periodId of periodIds) before.set(periodId, await figures(periodId));

      for (const event of events) {
        const oldLine = (await db.selectFrom('budget_period_transactions').select('budget_period_item_id').where('id', '=', event.id).executeTakeFirstOrThrow()).budget_period_item_id;
        const target = intoLine(event.budget_period_id);
        await db.updateTable('budget_period_transactions').set({ budget_item_id: into.id, budget_period_item_id: target }).where('id', '=', event.id).execute();
        // The other side records the line the money came from or went to: now the target's.
        const otherIds = others.filter((other) => linked(event, other)).map((other) => other.id);
        await sql`
          UPDATE budget_period_transactions o
             SET metadata = o.metadata
                 || CASE WHEN o.metadata->>'to_item_id' = ${String(oldLine)} THEN jsonb_build_object('to_item_id', ${target}::int) ELSE '{}'::jsonb END
                 || CASE WHEN o.metadata->>'from_item_id' = ${String(oldLine)} THEN jsonb_build_object('from_item_id', ${target}::int) ELSE '{}'::jsonb END
           WHERE o.id = ANY(${otherIds}::int[]) AND o.metadata IS NOT NULL`.execute(db);
      }

      const periods = new Map((await tenantPeriods()).map((period) => [period.id, period]));
      const months: DeletionMoveTransfersAnswer['months'] = [];
      for (const periodId of periodIds) {
        const was = present(before.get(periodId), 'the figures before');
        const now = await figures(periodId);
        months.push({
          period: periodRef(present(periods.get(periodId), 'the period')),
          into: {
            uuid: into.uuid,
            name: into.name,
            planned: { before: centsToNumber(was.planned), after: centsToNumber(now.planned) },
            left: { before: centsToNumber(was.left), after: centsToNumber(now.left) },
          },
        });
      }
      if (!preview) {
        logger.info({ userId, budgetItem: item.uuid, into: into.uuid, moved: events.length }, 'Moved a budget item’s side of budget moves to another, to delete it');
      }
      return { preview, moved: events.length, months };
    });
  }
}

/** An attachment named that isn't on the item: 404 ATTACHMENT_NOT_ON_ITEM, nothing changed. */
function notOnItem(item: FixItem): DomainError {
  return new DomainError(404, ATTACHMENT_NOT_ON_ITEM, `One of those attachments isn’t on ${item.name} any more. Reload the page and try again.`);
}
