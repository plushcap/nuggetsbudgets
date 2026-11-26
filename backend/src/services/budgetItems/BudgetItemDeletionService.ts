import { sql } from 'kysely';
import {
  BUDGET_ITEM_DELETE_BLOCKED,
  BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH,
  type BudgetItemDeleted,
  type BudgetItemDeletionReport,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { lockBudgetItemRows } from '../BudgetService.js';
import { ControlPlaneError } from '../controlPlaneErrors.js';
import { DomainError } from '../domainErrors.js';
import { assertPeriodsOpen } from '../budgetPeriods/closedPeriods.js';
import { closedMonthFigures, firstChangedMonth, type ClosedMonth } from '../budgetPeriods/periodFigures.js';
import { isLockConflict } from '../transactions/locks.js';
import { currentTenant } from './BudgetItemArchiveService.js';
import { deletionFacts, loadDeletionItems, type DeletionFacts } from './BudgetItemDeletionReport.js';
import { lockTagRulesIfNamed } from '../tagRules/TagRuleService.js';

const logger = createLogger({ service: 'BudgetItemDeletion' });

/** A lock not granted in time, or a deadlock: 409 RECORD_BUSY, nothing deleted. */
async function lockOrBusy(lock: () => Promise<unknown>): Promise<void> {
  try {
    await lock();
  } catch (err) {
    if (!isLockConflict(err)) throw err;
    logger.warn({ err }, 'A budget item delete could not lock its items or budget periods in time; nothing deleted');
    throw new ControlPlaneError(
      409,
      'RECORD_BUSY',
      'Another change to these budget items or their budget periods was being saved at the same time, so nothing was deleted. Try again.',
    );
  }
}

/** Whether `text` names one of `uuids`, in any case. */
const namesAny = (text: string, uuids: readonly string[]) => {
  const lower = text.toLowerCase();
  return uuids.some((uuid) => lower.includes(uuid.toLowerCase()));
};

/**
 * `value` (JSON) without what names one of `uuids` (in any case): a string that does is
 * undefined; an array drops each entry that names one anywhere inside it (an object holding the
 * uuid goes whole: `[{ uuid: X, score: 0.8 }]` leaves `[]`, not `[{ score: 0.8 }]`); an object
 * keeps its other properties, with what names one taken out of each.
 */
export function withoutUuids(value: unknown, uuids: readonly string[]): unknown {
  if (typeof value === 'string') return namesAny(value, uuids) ? undefined : value;
  if (Array.isArray(value)) return value.filter((entry) => !namesAny(JSON.stringify(entry) ?? '', uuids));
  if (value !== null && typeof value === 'object') {
    const kept: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const left = withoutUuids(entry, uuids);
      if (!namesAny(key, uuids) && left !== undefined) kept[key] = left;
    }
    return kept;
  }
  return value;
}

const listOf = (names: readonly string[]) =>
  (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Something still blocks the delete: 409 BUDGET_ITEM_DELETE_BLOCKED, with the report as it stands (`report`). Nothing was deleted. */
export function deleteBlocked(report: BudgetItemDeletionReport): DomainError {
  const blocked = report.items.filter((item) => !item.safe).map((item) => item.name);
  return new DomainError(
    409,
    BUDGET_ITEM_DELETE_BLOCKED,
    `${listOf(blocked)} can’t be deleted yet: ${blocked.length === 1 ? 'it still has' : 'they still have'} history that needs fixing first. ` +
      'Nothing was deleted. The report shows what is left.',
    { report },
    { heading: `${listOf(blocked)} can’t be deleted yet` },
  );
}

/**
 * The delete's own check found that it would change a closed month's figures: 409
 * BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH, naming the month. Something else went wrong (every
 * blocker was cleared, and still the month would have moved), so nothing was deleted.
 */
export function closedMonthWouldChange(month: ClosedMonth): DomainError {
  return new DomainError(
    409,
    BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH,
    `Deleting would have changed the figures of ${month.name}, which is closed. Something else went wrong, so nothing was deleted.`,
    { budget_period_uuid: month.uuid, budget_period_name: month.name },
    { heading: 'Nothing was deleted' },
  );
}

/**
 * Deleting budget items that have history (POST /api/budgets/item-deletion, a ledger admin's):
 * one or several at once, only while nothing blocks any of them (BudgetItemDeletionReport), and
 * with no record of them left but the log line. A budget move between two of them goes with
 * them.
 *
 * Under locks, the blockers are read again before anything is written: a transaction filed,
 * a budget move made or a month closed since the report was read makes it refuse (409
 * BUDGET_ITEM_DELETE_BLOCKED, with the fresh report), nothing deleted. The locks, in order:
 *
 *   - the ledger's budget item rows lock, shared (lockBudgetItemRows: a period created waits,
 *     and a reopen, which gives the active items rows, too);
 *   - the items FOR UPDATE, in id order: a transaction or a budget event written with one of
 *     them (its key, FOR KEY SHARE) waits, then finds it gone; an edit of one (FOR UPDATE)
 *     waits, or is waited for;
 *   - every period of the ledger FOR SHARE, in id order: none is closed or reopened meanwhile
 *     (closing and reopening take the row FOR UPDATE), and the closed months' figures read
 *     before and after the delete are of the same months;
 *   - their lines FOR UPDATE, in id order: a budget change or move on one (FOR NO KEY UPDATE)
 *     waits, or is waited for.
 *
 * A wait past the lock timeout, or a deadlock, is a 409 RECORD_BUSY, nothing deleted.
 *
 * Then, in order: their budget events (by then all in open months; moves only between the
 * items deleted), the notifications about them and what names them without a key (the goals
 * migration's archive rows, a note's recorded change), what their keys cascade to (matching
 * rules, alert history, merchant suggestions, bill due dates, retirement spending rows), and
 * last their lines, closed months' (empty by then) included, and the items, whose tags and
 * notes go by delete_polymorphic_references.
 *
 * The guard: in the same transaction every closed period's figures are worked out before the
 * delete and after it, as the Budget page and the close-out statement work them out
 * (periodFigures.ts). Should any differ, the delete is refused, 409
 * BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH, and the request rolls back.
 */
export class BudgetItemDeletionService {
  /**
   * Whether the report leaves anything that blocks the delete. The one place the delete asks;
   * a test that wants to see the guard catch a missed blocker answers false here.
   */
  protected blocked(report: BudgetItemDeletionReport): boolean {
    return !report.can_delete;
  }

  async delete(uuids: readonly string[], userId: number): Promise<BudgetItemDeleted> {
    const db = getDb();
    // The tag rules naming them are turned off as they go: their lock first, before any write.
    const named = await db.selectFrom('budget_items').select('id').where('uuid', 'in', [...uuids]).execute();
    await lockTagRulesIfNamed('budget_item', named.map((row) => row.id));
    await lockBudgetItemRows('retire', 'nothing was deleted');
    await lockOrBusy(() => sql`
      SELECT id FROM budget_items
       WHERE uuid = ANY(${[...uuids]}::uuid[]) AND tenant_id = ${currentTenant}
       ORDER BY id FOR UPDATE`.execute(db));
    const items = await loadDeletionItems(uuids);
    const ids = items.map((item) => item.id);
    await lockOrBusy(() => sql`SELECT id FROM budget_period WHERE tenant_id = ${currentTenant} ORDER BY id FOR SHARE`.execute(db));
    await lockOrBusy(() => sql`
      SELECT id FROM budget_period_items
       WHERE budget_item_id = ANY(${ids}::int[]) AND tenant_id = ${currentTenant}
       ORDER BY id FOR UPDATE`.execute(db));

    const facts: DeletionFacts = await deletionFacts(items, { mayDelete: true, withMonths: false });
    if (this.blocked(facts.report)) throw deleteBlocked((await deletionFacts(items, { mayDelete: true, withMonths: true })).report);
    const before = await closedMonthFigures();

    const counts = await this.remove(facts);

    const changed = firstChangedMonth(before, await closedMonthFigures());
    if (changed) {
      logger.error({ userId, budgetItems: items.map((item) => item.uuid), budgetPeriod: changed.uuid }, 'A budget item delete would have changed a closed month; nothing deleted');
      throw closedMonthWouldChange(changed);
    }

    const deleted = items.map((item) => ({ uuid: item.uuid, name: item.name }));
    logger.info({ userId, budgetItems: deleted, counts }, 'Deleted budget items with their history');
    return { deleted, counts };
  }

  /** The writes, in the order the class comment gives; how many of each went. */
  private async remove(facts: DeletionFacts): Promise<BudgetItemDeleted['counts']> {
    const db = getDb();
    const { itemIds, lineIds, closedLineIds, eventIds, eventPeriodIds } = facts.targets;
    const count = (result: { numDeletedRows?: bigint | undefined; numUpdatedRows?: bigint | undefined } | undefined) =>
      Number(result?.numDeletedRows ?? result?.numUpdatedRows ?? 0);
    const anyOf = (column: string, values: readonly number[]) => sql<boolean>`${sql.ref(column)} = ANY(${[...values]}::int[])`;
    const warned = facts.report.items.reduce(
      (sum, item) => ({ tags: sum.tags + item.warnings.tags, notes: sum.notes + item.warnings.notes }),
      { tags: 0, notes: 0 },
    );

    // Their budget events, each in an open month (the blockers leave none in a closed one; the
    // periods are locked open to the end of the transaction).
    await assertPeriodsOpen(eventPeriodIds);
    const events = count(await db.deleteFrom('budget_period_transactions').where(anyOf('id', eventIds)).executeTakeFirst());

    const notifications = count(await db.deleteFrom('notifications').where(anyOf('id', facts.targets.notificationIds)).executeTakeFirst());
    await db.deleteFrom('notification_deliveries').where(anyOf('id', facts.targets.deliveryIds)).execute();
    // Another item's budget move whose other side a merge moved off one of their lines still
    // records that line: pointed at the line the other side is on now (else the record goes).
    // Its figures don't change: a budget figure reads the event's own line, never this record.
    // Closed-period exception: this writes the event even in a closed month. Its record (the
    // metadata's to_item_id / from_item_id) is no figure, and left as it is it would keep naming
    // the deleted line; closedPeriodWriters.test.ts lists the exception.
    const { rows: stale } = await sql<{ id: number; metadata: Record<string, unknown>; other_line: number | null }>`
      SELECT o.id, o.metadata,
             (SELECT s.budget_period_item_id FROM budget_period_transactions s
               WHERE s.id <> o.id AND s.type = 'transfer' AND s.metadata->>'transfer_uuid' = o.metadata->>'transfer_uuid'
                 AND NOT (s.id = ANY(${eventIds}::int[]))
               ORDER BY s.id LIMIT 1) AS other_line
        FROM budget_period_transactions o
       WHERE o.id = ANY(${facts.targets.stalePointerIds}::int[])`.execute(db);
    for (const row of stale) {
      const metadata = { ...row.metadata };
      for (const key of ['to_item_id', 'from_item_id']) {
        if (!lineIds.includes(Number(metadata[key]))) continue;
        if (row.other_line === null) delete metadata[key];
        else metadata[key] = row.other_line;
      }
      await sql`UPDATE budget_period_transactions SET metadata = ${JSON.stringify(metadata)}::jsonb WHERE id = ${row.id}`.execute(db);
    }

    const archiveRows = count(await db.deleteFrom('goal_history_archive').where(anyOf('id', facts.targets.archiveIds)).executeTakeFirst());
    // A goal's budget move with one of them, as the archive copied it: its record of their line cleared.
    const lineTexts = lineIds.map(String);
    for (const key of ['to_item_id', 'from_item_id']) {
      await sql`
        UPDATE goal_history_archive SET row_data = row_data #- ${`{metadata,${key}}`}::text[]
         WHERE id = ANY(${facts.targets.archivePointerIds}::int[]) AND row_data->'metadata'->>${key} = ANY(${lineTexts}::text[])`.execute(db);
    }

    // A note elsewhere that names one of them or one of their lines: its recorded change
    // cleared, and what names it taken out of its meta (the rest of the meta stays).
    const uuids = facts.targets.namedUuids;
    const { rows: noted } = await sql<{ id: number; applied_ref: string | null; meta: unknown }>`
      SELECT id, applied_ref::text AS applied_ref, meta FROM annotations WHERE id = ANY(${facts.targets.appliedRefIds}::int[])`.execute(db);
    for (const note of noted) {
      const ref = note.applied_ref !== null && namesAny(note.applied_ref, uuids) ? null : note.applied_ref;
      const meta = note.meta === null ? null : (withoutUuids(note.meta, uuids) ?? null);
      await sql`UPDATE annotations SET applied_ref = ${ref}::jsonb, meta = ${meta === null ? null : JSON.stringify(meta)}::jsonb WHERE id = ${note.id}`.execute(db);
    }
    const appliedRefs = noted.length;

    const matchingRules = count(await db.deleteFrom('budget_item_matching_rules').where(anyOf('budget_item_id', itemIds)).executeTakeFirst());
    const alerts = count(await db.deleteFrom('budget_alert_tracking')
      .where((eb) => eb.or([anyOf('budget_item_id', itemIds), anyOf('budget_period_item_id', lineIds)]))
      .executeTakeFirst());
    const merchantSuggestions = count(await db.deleteFrom('budget_item_usage_history').where(anyOf('budget_item_id', itemIds)).executeTakeFirst());
    const billOccurrences = count(await db.deleteFrom('bill_occurrences').where(anyOf('budget_item_id', itemIds)).executeTakeFirst());
    const retirementSpending = count(await db.deleteFrom('retirement_spending_items').where(anyOf('budget_item_id', itemIds)).executeTakeFirst());

    // The last step: their lines in every month, the closed months' (empty by then) included,
    // then the items.
    const lines = count(await db.deleteFrom('budget_period_items').where(anyOf('id', lineIds)).executeTakeFirst());
    await db.deleteFrom('budget_items').where(anyOf('id', itemIds)).execute();

    return {
      events,
      lines,
      lines_in_closed_months: closedLineIds.length,
      matching_rules: matchingRules,
      bill_occurrences: billOccurrences,
      alerts,
      merchant_suggestions: merchantSuggestions,
      retirement_spending: retirementSpending,
      notifications,
      archive_rows: archiveRows,
      applied_refs: appliedRefs,
      tags: warned.tags,
      notes: warned.notes,
    };
  }
}
