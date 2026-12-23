import { sql } from 'kysely';
import {
  annotationSubjectType,
  budgetEventTransactionType,
  budgetEventType,
  budgetItemStatus,
  type BudgetItemDeletionReport,
  type BudgetItemDeletionReportItem,
} from '@nuggets/shared';
import { currentTenant, getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { containsPattern } from '../../utils/likePattern.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { addMonths, dueDateIn } from '../bills/schedule.js';
import { closedPeriodNamesOfTransactions, periodsOfTransactions } from '../budgetPeriods/closedPeriods.js';
import { monthTotals, periodLines } from '../budgetPeriods/periodFigures.js';
import { BudgetItemArchiveError, remainingCents } from './BudgetItemArchiveService.js';

/**
 * What deleting budget items would do: the report (GET /api/budgets/item-deletion/report), and
 * the facts the delete reads again under its locks (BudgetItemDeletionService) before it
 * writes anything.
 *
 * What blocks a delete (each has a fix, BudgetItemDeletionFixes):
 *
 *   1. a transaction filed under the item (split children and the sides of transfers and
 *      savings moves included);
 *   2. its history in a closed month: a budget event (a planned amount, a starting balance, a
 *      budget move) or a transaction there. A line with neither doesn't block: it goes too;
 *   3. an envelope's money left, its balance in the current open period;
 *   4. an attachment on it (the database refuses deleting an item with one);
 *   5. a budget move between it and an item outside the delete: deleting it would take the
 *      other item's side too;
 *   6. the loan it pays, whose payment it is (the loan takes another bill, or none, first).
 *
 * Everything else of the item's goes with it, and the report counts it (`warnings`).
 *
 * Every query runs on the request's tenant transaction (getDb(), under RLS) and names the
 * tenant as well, as the archive service's do.
 */

/** A budget item being deleted, as its row has it. */
export interface DeletionItem {
  id: number;
  uuid: string;
  name: string;
  status: string | null;
  rollover: boolean;
  expense_type: string | null;
  type: string | null;
  isbill: boolean;
  recurring_next_payment_date: string | null;
  recurring_payment_frequency: number | null;
}

/** A period of the ledger, oldest first. */
export interface TenantPeriod {
  id: number;
  uuid: string;
  name: string;
  year: number;
  month_number: number;
  start_date: string;
  end_date: string;
  closed: boolean;
  started: boolean;
  current: boolean;
}

/** A period as the answers name it. */
export const periodRef = (period: TenantPeriod) => ({ uuid: period.uuid, name: period.name, year: period.year, month_number: period.month_number });

/** The items `uuids` name, in id order; one that isn't the ledger's is a 404. */
export async function loadDeletionItems(uuids: readonly string[]): Promise<DeletionItem[]> {
  const wanted = [...new Set(uuids)];
  const { rows } = await sql<DeletionItem>`
    SELECT id, uuid, name, status, COALESCE(rollover, false) AS rollover, expense_type, type, COALESCE(isbill, false) AS isbill,
           recurring_next_payment_date, recurring_payment_frequency
      FROM budget_items
     WHERE uuid = ANY(${wanted}::uuid[]) AND tenant_id = ${currentTenant}
     ORDER BY id
  `.execute(getDb());
  if (rows.length !== wanted.length) throw new BudgetItemArchiveError('Budget item not found', 404);
  return rows;
}

/** Every period of the ledger, oldest first, with whether it is closed, has started, or holds today. */
export async function tenantPeriods(): Promise<TenantPeriod[]> {
  const { rows } = await sql<TenantPeriod>`
    SELECT bp.id, bp.uuid, bp.name, bp.year, bp.month_number, bp.start_date, bp.end_date,
           bp.closed_at IS NOT NULL AS closed,
           bp.start_date <= app_today() AS started,
           app_today() BETWEEN bp.start_date AND bp.end_date AS current
      FROM budget_period bp
     WHERE bp.tenant_id = ${currentTenant}
     ORDER BY bp.start_date, bp.id
  `.execute(getDb());
  return rows;
}

/**
 * The current open period: of the periods after every closed one (that `holds` keeps), the one
 * the household's today falls in, else the latest that has started, else the earliest ahead (the
 * choice startingBalanceFiling makes for a correction). Null when none.
 */
export function currentOpenPeriod(periods: readonly TenantPeriod[], holds: (period: TenantPeriod) => boolean): TenantPeriod | null {
  let lastClosed = -1;
  periods.forEach((period, index) => {
    if (period.closed) lastClosed = index;
  });
  const open = periods.slice(lastClosed + 1).filter(holds);
  return open.find((period) => period.current) ?? open.filter((period) => period.started).pop() ?? open[0] ?? null;
}

/** An envelope's money left ({@link envelopeMoney}). */
export interface EnvelopeMoney {
  /** The period it is moved in; null when the envelope has no line in a period after every closed one. */
  period: TenantPeriod | null;
  /** The envelope's line in `period`, where its balance is read and its planned amount changed. */
  lineId: number | null;
  /** Its balance there (calculate_remaining_for_period_item), in cents; with no `period`, at its latest line. */
  cents: number;
}

/**
 * An envelope's money left, and where it is moved: the one definition, which the report's
 * blocker shows and the move-balance fix moves. The period is the current open one
 * ({@link currentOpenPeriod}) among the periods after every closed one that the envelope has a
 * line in, as startingBalanceFiling picks a correction's (an archived period counts), and the
 * money its remaining on that line. With no such line (every line in a closed month) there is no
 * period to move it in: the balance is its latest line's, and the fix answers 409
 * NO_OPEN_BUDGET_PERIOD.
 */
export async function envelopeMoney(itemId: number, periods: readonly TenantPeriod[]): Promise<EnvelopeMoney> {
  const { rows: lines } = await sql<{ id: number; budget_period_id: number }>`
    SELECT id, budget_period_id FROM budget_period_items
     WHERE budget_item_id = ${itemId}::int AND tenant_id = ${currentTenant}
     ORDER BY id
  `.execute(getDb());
  const lineIn = new Map(lines.map((line) => [line.budget_period_id, line.id]));
  const period = currentOpenPeriod(periods, (candidate) => lineIn.has(candidate.id));
  const latest = [...periods].reverse().find((candidate) => lineIn.has(candidate.id));
  const lineId = period ? (lineIn.get(period.id) ?? null) : null;
  const readFrom = lineId ?? (latest ? lineIn.get(latest.id) ?? null : null);
  return { period, lineId, cents: readFrom === null ? 0 : await remainingCents(readFrom) };
}

interface Line { id: number; uuid: string; budget_item_id: number; budget_period_id: number }
interface Event {
  id: number;
  uuid: string;
  owner: number;
  budget_period_id: number;
  type: string;
  transaction_type: string;
  amount: string;
  transfer_uuid: string | null;
  related_transaction_id: number | null;
  description: string | null;
  created_at: Date;
}
interface Counterpart {
  id: number;
  type: string;
  transfer_uuid: string | null;
  related_transaction_id: number | null;
  item_id: number;
  item_uuid: string;
  item_name: string;
}
interface Txn { id: number; owner: number; budget_period_id: number | null; amount: string | null }
interface AttachmentRow {
  uuid: string;
  name: string;
  original_filename: string;
  file_size: string | number | null;
  mime_type: string | null;
  date_uploaded: Date | null;
  budget_item_id: number;
  also_linked: boolean;
}

/** Whether two budget events are the two sides of one move: the same transfer (metadata's transfer_uuid), or one pointing at the other. */
export const linked = (a: { id: number; type: string; transfer_uuid: string | null; related_transaction_id: number | null }, b: typeof a) =>
  a.id !== b.id
  && ((a.type === budgetEventType.enum.transfer && b.type === budgetEventType.enum.transfer && a.transfer_uuid !== null && a.transfer_uuid === b.transfer_uuid)
    || a.related_transaction_id === b.id
    || b.related_transaction_id === a.id);

/** What the delete removes, by id, beyond the items' own rows and what their keys cascade to. */
export interface DeletionTargets {
  itemIds: number[];
  lineIds: number[];
  closedLineIds: number[];
  eventIds: number[];
  eventPeriodIds: number[];
  notificationIds: number[];
  deliveryIds: number[];
  archiveIds: number[];
  /** Archive rows (a goal's budget move with one of them) whose record of one of their lines is cleared. */
  archivePointerIds: number[];
  /** Budget events of other items whose record of the line a move came from or went to is one of theirs (a merge moved the move's other side). */
  stalePointerIds: number[];
  appliedRefIds: number[];
  /** The items' uuids and their lines': what a note elsewhere may name them by. */
  namedUuids: string[];
}

/** Everything a report and a delete read about the items. */
export interface DeletionFacts {
  items: DeletionItem[];
  report: BudgetItemDeletionReport;
  targets: DeletionTargets;
}

const countBy = <T>(rows: readonly T[], key: (row: T) => number | null | undefined) => {
  const counts = new Map<number, number>();
  for (const row of rows) {
    const id = key(row);
    if (id != null) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
};

/**
 * The report on `items` (loaded by {@link loadDeletionItems}), and the rows a delete removes.
 * `mayDelete`: the caller is a ledger admin. `withMonths`: work out the open months' figures
 * with and without the items (the page shows them; the delete needs none).
 */
export async function deletionFacts(
  items: readonly DeletionItem[],
  options: { mayDelete: boolean; withMonths: boolean },
): Promise<DeletionFacts> {
  const db = getDb();
  const ids = items.map((item) => item.id);
  const idSet = new Set(ids);
  const itemUuidPatterns = items.map((item) => containsPattern(item.uuid));
  const periods = await tenantPeriods();
  const periodById = new Map(periods.map((period) => [period.id, period]));
  const today = await appToday();

  const { rows: lines } = await sql<Line>`
    SELECT id, uuid, budget_item_id, budget_period_id FROM budget_period_items
     WHERE budget_item_id = ANY(${ids}::int[]) AND tenant_id = ${currentTenant}
     ORDER BY id
  `.execute(db);
  const lineIds = lines.map((line) => line.id);
  const lineOwner = new Map(lines.map((line) => [line.id, line.budget_item_id]));

  // The items' budget events: each one's item, or on one of their lines.
  const { rows: eventRows } = await sql<Omit<Event, 'owner'> & { budget_item_id: number | null; line_item_id: number }>`
    SELECT bpt.id, bpt.uuid, bpt.budget_item_id, bpi.budget_item_id AS line_item_id, bpi.budget_period_id,
           bpt.type, bpt.transaction_type, bpt.amount, bpt.metadata->>'transfer_uuid' AS transfer_uuid,
           bpt.related_transaction_id, bpt.description, bpt.created_at
      FROM budget_period_transactions bpt
      JOIN budget_period_items bpi ON bpi.id = bpt.budget_period_item_id
     WHERE bpt.tenant_id = ${currentTenant}
       AND (bpt.budget_item_id = ANY(${ids}::int[]) OR bpt.budget_period_item_id = ANY(${lineIds}::int[]))
     ORDER BY bpt.id
  `.execute(db);
  const events: Event[] = eventRows.map((row) => ({
    ...row,
    owner: idSet.has(row.line_item_id) ? row.line_item_id : (row.budget_item_id ?? row.line_item_id),
  }));
  const eventIds = events.map((event) => event.id);

  // The other side of each move, when it is another item's.
  const counterparts = eventIds.length === 0 ? [] : (await sql<Counterpart>`
    SELECT o.id, o.type, o.metadata->>'transfer_uuid' AS transfer_uuid, o.related_transaction_id,
           bpi.budget_item_id AS item_id, bi.uuid AS item_uuid, bi.name AS item_name
      FROM budget_period_transactions o
      JOIN budget_period_items bpi ON bpi.id = o.budget_period_item_id
      JOIN budget_items bi ON bi.id = bpi.budget_item_id
     WHERE o.tenant_id = ${currentTenant}
       AND NOT (o.id = ANY(${eventIds}::int[]))
       AND ((o.type = 'transfer' AND o.metadata->>'transfer_uuid' = ANY(${events.flatMap((e) => (e.transfer_uuid ? [e.transfer_uuid] : []))}::text[]))
            OR o.related_transaction_id = ANY(${eventIds}::int[])
            OR o.id = ANY(${events.flatMap((e) => (e.related_transaction_id === null ? [] : [e.related_transaction_id]))}::int[]))
     ORDER BY o.id
  `.execute(db)).rows;

  // Another item's budget event that records one of their lines as where a move's money came
  // from or went to, though the move's other side is no longer theirs (a merge moved it): the
  // delete points it at the line that side is on now.
  const stalePointers = lineIds.length === 0 ? [] : (await sql<{ id: number }>`
    SELECT o.id FROM budget_period_transactions o
     WHERE o.tenant_id = ${currentTenant}
       AND NOT (o.id = ANY(${eventIds}::int[]))
       AND (o.metadata->>'to_item_id' = ANY(${lineIds.map(String)}::text[]) OR o.metadata->>'from_item_id' = ANY(${lineIds.map(String)}::text[]))
     ORDER BY o.id`.execute(db)).rows;

  // The transactions filed under the items, and which a closed month keeps.
  const { rows: txns } = await sql<Txn>`
    SELECT t.id, t.budget_item_id AS owner, t.budget_period_id, t.amount
      FROM transactions t
     WHERE t.budget_item_id = ANY(${ids}::int[]) AND t.tenant_id = ${currentTenant}
     ORDER BY t.id
  `.execute(db);
  const locked = await closedPeriodNamesOfTransactions(txns.map((txn) => txn.id));
  const touchedClosed = new Map<number, Set<number>>();
  for (const item of items) {
    const lockedOfItem = txns.filter((txn) => txn.owner === item.id && locked.has(txn.id)).map((txn) => txn.id);
    if (lockedOfItem.length === 0) continue;
    const touched = (await periodsOfTransactions(lockedOfItem)).filter((id) => periodById.get(id)?.closed === true);
    touchedClosed.set(item.id, new Set(touched));
  }

  const loans = await db.selectFrom('loans').select(['budget_item_id', 'uuid', 'name']).where((eb) => eb('budget_item_id', '=', eb.fn.any(eb.val(ids)))).execute();
  const { rows: attachments } = await sql<AttachmentRow>`
    SELECT a.uuid, a.name, a.original_filename, a.file_size, a.mime_type, a.date_uploaded, l.budget_item_id,
           EXISTS (SELECT 1 FROM attachment_links o WHERE o.attachment_id = a.id AND o.id <> l.id) AS also_linked
      FROM attachment_links l JOIN attachments a ON a.id = l.attachment_id
     WHERE l.budget_item_id = ANY(${ids}::int[]) AND l.tenant_id = ${currentTenant}
     ORDER BY a.id, l.budget_item_id
  `.execute(db);

  // What goes with them.
  const rules = countBy((await sql<{ budget_item_id: number }>`
    SELECT budget_item_id FROM budget_item_matching_rules WHERE budget_item_id = ANY(${ids}::int[]) AND tenant_id = ${currentTenant}`.execute(db)).rows,
  (row) => row.budget_item_id);
  // Transactions that record one of their rules as what matched them, filed wherever: the
  // record goes with the rule (ON DELETE SET NULL).
  const ruleLinks = countBy((await sql<{ budget_item_id: number }>`
    SELECT r.budget_item_id
      FROM transactions t JOIN budget_item_matching_rules r ON r.id = t.budget_matching_rule_id
     WHERE r.budget_item_id = ANY(${ids}::int[]) AND r.tenant_id = ${currentTenant}`.execute(db)).rows,
  (row) => row.budget_item_id);
  const usage = countBy((await sql<{ budget_item_id: number }>`
    SELECT budget_item_id FROM budget_item_usage_history WHERE budget_item_id = ANY(${ids}::int[]) AND tenant_id = ${currentTenant}`.execute(db)).rows,
  (row) => row.budget_item_id);
  const tags = countBy((await sql<{ taggable_id: number }>`
    SELECT taggable_id FROM taggings
     WHERE taggable_type = 'budget_item' AND taggable_id = ANY(${ids}::int[]) AND tenant_id = ${currentTenant}`.execute(db)).rows,
  (row) => row.taggable_id);
  const notes = countBy((await sql<{ subject_type: string; subject_id: number }>`
    SELECT subject_type, subject_id FROM annotations
     WHERE tenant_id = ${currentTenant}
       AND ((subject_type = 'budget_item' AND subject_id = ANY(${ids}::int[]))
            OR (subject_type = 'budget_period_item' AND subject_id = ANY(${lineIds}::int[])))`.execute(db)).rows,
  (row) => (row.subject_type === annotationSubjectType.enum.budget_item ? row.subject_id : lineOwner.get(row.subject_id)));
  const { rows: alertRows } = await sql<{ id: number; budget_item_id: number; budget_period_item_id: number }>`
    SELECT id, budget_item_id, budget_period_item_id FROM budget_alert_tracking
     WHERE tenant_id = ${currentTenant}
       AND (budget_item_id = ANY(${ids}::int[]) OR budget_period_item_id = ANY(${lineIds}::int[]))`.execute(db);
  const alertOwner = (row: { budget_item_id: number; budget_period_item_id: number }) =>
    (idSet.has(row.budget_item_id) ? row.budget_item_id : lineOwner.get(row.budget_period_item_id));
  const alerts = countBy(alertRows, alertOwner);
  const { rows: occurrences } = await sql<{ uuid: string; budget_item_id: number; due_date: string }>`
    SELECT uuid, budget_item_id, due_date FROM bill_occurrences
     WHERE budget_item_id = ANY(${ids}::int[]) AND tenant_id = ${currentTenant} ORDER BY due_date`.execute(db);
  const { rows: tagRules } = await sql<{ budget_item_id: number; uuid: string; name: string }>`
    SELECT DISTINCT ref.budget_item_id, r.uuid, r.name, r.sort_order, r.id
      FROM tag_rule_references ref JOIN tag_rules r ON r.id = ref.tag_rule_id
     WHERE ref.budget_item_id = ANY(${ids}::int[]) AND ref.tenant_id = ${currentTenant}
     ORDER BY r.sort_order, r.id`.execute(db);
  const { rows: spending } = await sql<{ budget_item_id: number; uuid: string; name: string }>`
    SELECT r.budget_item_id, p.uuid, p.name
      FROM retirement_spending_items r JOIN retirement_plans p ON p.id = r.plan_id
     WHERE r.budget_item_id = ANY(${ids}::int[]) AND r.tenant_id = ${currentTenant}
     ORDER BY p.name, p.id`.execute(db);

  // Notifications about them: by their keys, or naming one of their lines, bill due dates or
  // themselves in what they hold (a budget item rule's names its line, a bill rule's its due
  // date). They are deleted, with the delivery records that stop one being queued twice.
  const lineUuids = lines.map((line) => line.uuid);
  const occurrenceUuids = occurrences.map((occurrence) => occurrence.uuid);
  const namedUuids = [...items.map((item) => item.uuid), ...lineUuids, ...occurrenceUuids];
  const { rows: notificationRows } = await sql<{ id: number; related_budget_item_id: number | null; related_alert_tracking_id: number | null; data: string | null }>`
    SELECT n.id, n.related_budget_item_id, n.related_alert_tracking_id, n.template_data::text AS data
      FROM notifications n
     WHERE n.tenant_id = ${currentTenant}
       AND (n.related_budget_item_id = ANY(${ids}::int[])
            OR n.related_alert_tracking_id = ANY(${alertRows.map((row) => row.id)}::int[])
            OR n.template_data::text ILIKE ANY(${namedUuids.map(containsPattern)}::text[]))
     ORDER BY n.id`.execute(db);
  const uuidOwner = new Map<string, number>([
    ...items.map((item) => [item.uuid, item.id] as const),
    ...lines.map((line) => [line.uuid, line.budget_item_id] as const),
    ...occurrences.map((occurrence) => [occurrence.uuid, occurrence.budget_item_id] as const),
  ]);
  const alertById = new Map(alertRows.map((row) => [row.id, row]));
  const ownerOfText = (text: string | null) => {
    if (!text) return undefined;
    const lower = text.toLowerCase();
    for (const [uuid, owner] of uuidOwner) if (lower.includes(uuid.toLowerCase())) return owner;
    return undefined;
  };
  const notifications = countBy(notificationRows, (row) => {
    if (row.related_budget_item_id !== null && idSet.has(row.related_budget_item_id)) return row.related_budget_item_id;
    const alert = row.related_alert_tracking_id === null ? undefined : alertById.get(row.related_alert_tracking_id);
    return alert ? alertOwner(alert) : ownerOfText(row.data);
  });
  const deliveryKeys = [...lineUuids.map((uuid) => `budget_item:${uuid}`), ...occurrenceUuids.map((uuid) => `bill:${uuid}`)];
  const { rows: deliveryRows } = await sql<{ id: number }>`
    SELECT id FROM notification_deliveries WHERE subject_key = ANY(${deliveryKeys}::text[]) AND tenant_id = ${currentTenant}`.execute(db);

  // The goals migration's archive: a row that names one of them (its kind or goal fields, an
  // account or envelope link of it) or the pointer to one of their events (a budget move's other
  // side). Its goals' own rows name goals, never these items.
  const { rows: archiveRows } = await sql<{ id: number; kind: string; source_id: number | null; budget_item_id: string | null; data: string }>`
    SELECT a.id, a.kind, a.source_id, a.row_data->>'budget_item_id' AS budget_item_id, a.row_data::text AS data
      FROM goal_history_archive a
     WHERE a.tenant_id = ${currentTenant}
       AND ((a.kind IN ('item_kind', 'item_goal_fields') AND a.source_id = ANY(${ids}::int[]))
            OR a.row_data->>'budget_item_id' = ANY(${ids.map(String)}::text[])
            OR (a.kind = 'event_link' AND a.source_id = ANY(${eventIds}::int[]))
            OR a.row_data::text ILIKE ANY(${itemUuidPatterns}::text[]))
     ORDER BY a.id`.execute(db);
  // And a goal's budget move with one of them, as the archive copied it: its record of the line
  // the money came from or went to, which is one of theirs (cleared; the row is the goal's).
  const lineTexts = lineIds.map(String);
  const { rows: archivePointerRows } = await sql<{ id: number; line: string }>`
    SELECT a.id, COALESCE(a.row_data->'metadata'->>'to_item_id', a.row_data->'metadata'->>'from_item_id') AS line
      FROM goal_history_archive a
     WHERE a.tenant_id = ${currentTenant} AND a.kind = 'event'
       AND (a.row_data->'metadata'->>'to_item_id' = ANY(${lineTexts}::text[])
            OR a.row_data->'metadata'->>'from_item_id' = ANY(${lineTexts}::text[]))
       AND NOT (a.id = ANY(${archiveRows.map((row) => row.id)}::int[]))
     ORDER BY a.id`.execute(db);
  const eventOwner = new Map(events.map((event) => [event.id, event.owner]));
  const archivePointers = countBy(archivePointerRows, (row) => lineOwner.get(Number(row.line)));
  const archive = countBy(archiveRows, (row) => {
    if ((row.kind === 'item_kind' || row.kind === 'item_goal_fields') && row.source_id !== null && idSet.has(row.source_id)) return row.source_id;
    if (row.budget_item_id !== null && idSet.has(Number(row.budget_item_id))) return Number(row.budget_item_id);
    if (row.kind === 'event_link' && row.source_id !== null && eventOwner.has(row.source_id)) return eventOwner.get(row.source_id);
    return ownerOfText(row.data);
  });

  // A note elsewhere whose recorded change or meta names one of them or one of their lines, in
  // any case: cleared. (Notes on them or on their lines go with them.)
  const notePatterns = [...items.map((item) => item.uuid), ...lineUuids].map(containsPattern);
  const { rows: appliedRows } = await sql<{ id: number; data: string }>`
    SELECT an.id, COALESCE(an.applied_ref::text, '') || ' ' || COALESCE(an.meta::text, '') AS data
      FROM annotations an
     WHERE an.tenant_id = ${currentTenant}
       AND (an.applied_ref::text ILIKE ANY(${notePatterns}::text[]) OR an.meta::text ILIKE ANY(${notePatterns}::text[]))
       AND NOT (an.subject_type = 'budget_item' AND an.subject_id = ANY(${ids}::int[]))
       AND NOT (an.subject_type = 'budget_period_item' AND an.subject_id = ANY(${lineIds}::int[]))
     ORDER BY an.id`.execute(db);
  const applied = countBy(appliedRows, (row) => ownerOfText(row.data));

  // An envelope's money left, and the period it is moved in: what the move-balance fix moves.
  const envelopes = new Map<number, EnvelopeMoney>();
  for (const item of items) if (item.rollover) envelopes.set(item.id, await envelopeMoney(item.id, periods));

  // The open months their events are in, with and without their lines.
  const uuids = new Set(items.map((item) => item.uuid));
  const plannedMonths: BudgetItemDeletionReport['planned_months'] = [];
  if (options.withMonths) {
    const openWithEvents = periods.filter((period) => !period.closed && events.some((event) => event.budget_period_id === period.id));
    for (const period of openWithEvents) {
      const all = await periodLines(period.uuid);
      const without = all.filter((line) => !uuids.has(line.budget_item_uuid));
      const before = monthTotals(all);
      const after = monthTotals(without);
      plannedMonths.push({
        period: periodRef(period),
        items: items.flatMap((item) => {
          const line = all.find((candidate) => candidate.budget_item_uuid === item.uuid);
          const own = events.filter((event) => event.owner === item.id && event.budget_period_id === period.id);
          if (!line && own.length === 0) return [];
          const startingCents = own
            .filter((event) => event.type === budgetEventType.enum.starting_balance)
            .reduce((sum, event) => sum + (event.transaction_type === budgetEventTransactionType.enum.remove || event.transaction_type === budgetEventTransactionType.enum.move_out ? -1 : 1) * numericToCents(event.amount), 0);
          return [{ uuid: item.uuid, planned: centsToNumber(line ? numericToCents(line.calculated_budget) : 0), starting_balance: centsToNumber(startingCents) }];
        }),
        planned_expenses: { before: centsToNumber(before.plannedExpensesCents), after: centsToNumber(after.plannedExpensesCents) },
        planned_income: { before: centsToNumber(before.plannedIncomeCents), after: centsToNumber(after.plannedIncomeCents) },
        left: { before: centsToNumber(before.leftCents), after: centsToNumber(after.leftCents) },
      });
    }
  }

  // Each item's blockers and what goes with it.
  const reportItems: BudgetItemDeletionReportItem[] = [];
  const holding = new Set<number>();
  for (const item of items) {
    const own = txns.filter((txn) => txn.owner === item.id);
    const monthIds = [...new Set(own.map((txn) => txn.budget_period_id))]
      .sort((a, b) => (a === null ? 1 : b === null ? -1 : (periodById.get(a)?.start_date ?? '').localeCompare(periodById.get(b)?.start_date ?? '') || a - b));
    const lockedCount = own.filter((txn) => locked.has(txn.id)).length;
    const transactions = own.length === 0 ? null : {
      count: own.length,
      movable: own.length - lockedCount,
      locked: lockedCount,
      months: monthIds.map((periodId) => {
        const inMonth = own.filter((txn) => txn.budget_period_id === periodId);
        const period = periodId === null ? undefined : periodById.get(periodId);
        return {
          period: period ? { ...periodRef(period), closed: period.closed } : null,
          count: inMonth.length,
          amount: centsToNumber(inMonth.reduce((sum, txn) => sum + numericToCents(txn.amount), 0)),
          locked: inMonth.filter((txn) => locked.has(txn.id)).length,
        };
      }),
    };

    const ownEvents = events.filter((event) => event.owner === item.id);
    const closedIds = new Set([
      ...ownEvents.filter((event) => periodById.get(event.budget_period_id)?.closed === true).map((event) => event.budget_period_id),
      ...(touchedClosed.get(item.id) ?? []),
    ]);
    for (const id of closedIds) holding.add(id);
    const closedMonths = periods.filter((period) => closedIds.has(period.id)).map((period) => ({
      period: periodRef(period),
      events: ownEvents.filter((event) => event.budget_period_id === period.id).length,
      transactions: own.filter((txn) => txn.budget_period_id === period.id).length,
    }));

    const money = envelopes.get(item.id);
    const envelope = money && money.cents !== 0 ? { balance: centsToNumber(money.cents), period: money.period ? periodRef(money.period) : null } : null;

    const ownAttachments = attachments.filter((attachment) => attachment.budget_item_id === item.id).map((attachment) => ({
      uuid: attachment.uuid,
      name: attachment.name,
      original_filename: attachment.original_filename,
      file_size: attachment.file_size === null ? null : Number(attachment.file_size),
      mime_type: attachment.mime_type,
      date_uploaded: attachment.date_uploaded === null ? null : attachment.date_uploaded.toISOString(),
      download_url: `/api/attachments/file/${attachment.uuid}`,
      also_linked: attachment.also_linked,
    }));

    const moves: BudgetItemDeletionReportItem['blockers']['moves'] = [];
    for (const event of ownEvents) {
      const outside = counterparts.filter((other) => linked(event, other) && !idSet.has(other.item_id));
      const period = periodById.get(event.budget_period_id);
      if (outside.length > 0 && period) {
        for (const other of outside) {
          moves.push({
            event_uuid: event.uuid,
            period: { ...periodRef(period), closed: period.closed },
            amount: centsToNumber(numericToCents(event.amount)),
            direction: event.transaction_type === budgetEventTransactionType.enum.move_in || event.transaction_type === budgetEventTransactionType.enum.add ? 'in' : 'out',
            other_item: { uuid: other.item_uuid, name: other.item_name },
            description: event.description,
            created_at: event.created_at.toISOString(),
          });
        }
      }
    }
    // A side of a move (a move recorded before moves carried their transfer's uuid is a pair of
    // budget_update events pointing at each other) is a move, never a planned amount.
    const moveSide = (event: Event) => events.some((other) => linked(event, other)) || counterparts.some((other) => linked(event, other));
    const plansInOpenMonths = ownEvents.filter((event) =>
      (event.type === budgetEventType.enum.budget_update || event.type === budgetEventType.enum.starting_balance)
      && periodById.get(event.budget_period_id)?.closed === false
      && !moveSide(event)).length;

    const ownLines = lines.filter((line) => line.budget_item_id === item.id);
    const upcoming = new Set(occurrences.filter((o) => o.budget_item_id === item.id && o.due_date >= today).map((o) => o.due_date));
    const active = (item.status ?? budgetItemStatus.enum.active) === budgetItemStatus.enum.active;
    if (item.isbill && active && item.recurring_next_payment_date && (item.recurring_payment_frequency ?? 0) >= 1) {
      for (let month = 0; month < 12; month += 1) {
        const due = dueDateIn(item.recurring_next_payment_date, item.recurring_payment_frequency ?? 0, addMonths(today.slice(0, 7), month));
        if (due !== null && due >= today) upcoming.add(due);
      }
    }
    const plans = spending.filter((row) => row.budget_item_id === item.id);

    const paid = loans.find((loan) => loan.budget_item_id === item.id);
    const loan = paid ? { uuid: paid.uuid, name: paid.name } : null;
    const blockers = { transactions, closed_months: closedMonths, envelope, attachments: ownAttachments, moves, loan };
    reportItems.push({
      uuid: item.uuid,
      name: item.name,
      archived: item.status === budgetItemStatus.enum.archived,
      kind: { expense_type: item.expense_type, type: item.type, rollover: item.rollover },
      safe: transactions === null && closedMonths.length === 0 && envelope === null && ownAttachments.length === 0 && moves.length === 0 && loan === null,
      blockers,
      warnings: {
        lines: { count: ownLines.length, in_closed_months: ownLines.filter((line) => periodById.get(line.budget_period_id)?.closed === true).length },
        plans_in_open_months: plansInOpenMonths,
        matching_rules: rules.get(item.id) ?? 0,
        rule_links: ruleLinks.get(item.id) ?? 0,
        bills: { occurrences: occurrences.filter((o) => o.budget_item_id === item.id).length, upcoming_due_dates: [...upcoming].sort() },
        retirement_spending: {
          rows: plans.length,
          plans: [...new Map(plans.map((row) => [row.uuid, { uuid: row.uuid, name: row.name }])).values()],
        },
        tag_rules: tagRules.filter((rule) => rule.budget_item_id === item.id).map((rule) => ({ uuid: rule.uuid, name: rule.name })),
        tags: tags.get(item.id) ?? 0,
        notes: notes.get(item.id) ?? 0,
        alerts: alerts.get(item.id) ?? 0,
        merchant_suggestions: usage.get(item.id) ?? 0,
        notifications: notifications.get(item.id) ?? 0,
        archive_rows: (archive.get(item.id) ?? 0) + (archivePointers.get(item.id) ?? 0),
        applied_refs: applied.get(item.id) ?? 0,
      },
    });
  }
  // In the order they were asked for.
  const order = new Map(items.map((item, index) => [item.uuid, index]));
  reportItems.sort((a, b) => (order.get(a.uuid) ?? 0) - (order.get(b.uuid) ?? 0));

  // The budget moves between two of them, each once: its two sides share a transfer's uuid, or
  // one side points at the other.
  const betweenThem = new Set<string>();
  const ownTransfers = new Map<string, number>();
  for (const event of events) {
    if (event.type === budgetEventType.enum.transfer && event.transfer_uuid !== null) {
      ownTransfers.set(event.transfer_uuid, (ownTransfers.get(event.transfer_uuid) ?? 0) + 1);
    }
  }
  for (const [transfer, sides] of ownTransfers) if (sides >= 2) betweenThem.add(`transfer:${transfer}`);
  const eventIdSet = new Set(eventIds);
  for (const event of events) {
    const other = event.related_transaction_id;
    if (other === null || !eventIdSet.has(other)) continue;
    const pair = events.find((candidate) => candidate.id === other);
    if (pair && pair.transfer_uuid !== null && pair.transfer_uuid === event.transfer_uuid && betweenThem.has(`transfer:${pair.transfer_uuid}`)) continue;
    betweenThem.add(`pair:${Math.min(event.id, other)}:${Math.max(event.id, other)}`);
  }

  // The closed months to reopen, newest first, down to the earliest holding their history.
  const earliest = periods.find((period) => holding.has(period.id));
  const reopen = earliest
    ? periods.filter((period) => period.closed && period.start_date >= earliest.start_date).reverse()
      .map((period) => ({ ...periodRef(period), holds_history: holding.has(period.id) }))
    : [];

  return {
    items: [...items],
    report: {
      items: reportItems,
      can_delete: reportItems.every((item) => item.safe),
      may_delete: options.mayDelete,
      reopen,
      planned_months: plannedMonths,
      moves_between_deleted: betweenThem.size,
    },
    targets: {
      itemIds: ids,
      lineIds,
      closedLineIds: lines.filter((line) => periodById.get(line.budget_period_id)?.closed === true).map((line) => line.id),
      eventIds,
      eventPeriodIds: [...new Set(events.map((event) => event.budget_period_id))],
      notificationIds: notificationRows.map((row) => row.id),
      deliveryIds: deliveryRows.map((row) => row.id),
      archiveIds: archiveRows.map((row) => row.id),
      archivePointerIds: archivePointerRows.map((row) => row.id),
      stalePointerIds: stalePointers.map((row) => row.id),
      appliedRefIds: appliedRows.map((row) => row.id),
      namedUuids: [...items.map((item) => item.uuid), ...lineUuids],
    },
  };
}

/** GET /api/budgets/item-deletion/report: the report on the items `uuids` name (404 for one that isn't the ledger's). */
export async function deletionReport(uuids: readonly string[], mayDelete: boolean): Promise<BudgetItemDeletionReport> {
  const items = await loadDeletionItems(uuids);
  const order = new Map(uuids.map((uuid, index) => [uuid, index]));
  items.sort((a, b) => (order.get(a.uuid) ?? 0) - (order.get(b.uuid) ?? 0));
  return (await deletionFacts(items, { mayDelete, withMonths: true })).report;
}
