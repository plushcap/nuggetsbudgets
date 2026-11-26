import { sql } from 'kysely';
import { tagReportFlowMeasure, type SankeyDirection, type SankeyDrilldownItem, type SankeyNode, type SankeyResponse, type TagReportFlowMeasure } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { notAReportRoot, reportPeriodNotFound, reportRootNotFound } from './reportErrors.js';

const logger = createLogger({ service: 'SankeyReportService' });

/** What a Sankey report is about and over, as GET /api/reports/sankey/:rootTagUuid's query gives it. */
export interface SankeyReportInput {
  rootTagUuid: string;
  /** A range of days (either end open: what is dated in it), or a budget period (what is filed under it). */
  startDate?: string | undefined;
  endDate?: string | undefined;
  budgetPeriodUuid?: string | undefined;
  /** Echoed for the chart. */
  direction: SankeyDirection;
  includeUntagged: boolean;
  includeTransfers: boolean;
  /** The namespace's own flow measure when not given. */
  flowMeasureOverride?: TagReportFlowMeasure | undefined;
}

interface NamespaceTag {
  id: number;
  uuid: string;
  name: string;
  color: string | null;
  parent_id: number | null;
  level: number;
}

/** A group of the window's money: one tag's (or none's) under one budget item (or none). */
interface MoneyRow {
  tag_id: number | null;
  budget_item_id: number | null;
  budget_item_uuid: string | null;
  budget_item_name: string | null;
  total: string;
  money_in: string;
  money_out: string;
  count: string;
}

const UNTAGGED_COLOR = '#9ca3af';
const BALANCE_COLOR = '#64748b';

/** The block id of a tag on a side. */
const tagNode = (side: 'in' | 'out', uuid: string) => `${side}:${uuid}`;

/**
 * The cash-flow Sankey of a tag namespace (a report root and its descendants), from saved tags:
 * the tag rules (and people) give each transaction and budget item at most one tag of a root,
 * and the report adds up the window's money by it.
 *
 * - Actual: every transaction of the window, by its sign. A budget period's are the ones filed
 *   under it (a split under its own); a range's the ones dated in it. Income and expenses; a
 *   savings move's side filed under a budget item (it counts in the item's actual); transfers and
 *   payments filed under a budget item only when asked. Never a split's parent.
 * - Planned (`allocated`): each budget item's planned amount in the window (a range: the budget
 *   periods wholly inside it), income in, everything else out; Transfer lines only when asked.
 *
 * A tag's own money is netted (a refund lowers what it spent) and its block stands on the side
 * its net is on; a parent stands on each side its children (or its own money) are, with what
 * they add up to. Untagged money is netted per budget item (money filed under none, by its
 * sign) and stands on its side. Then the balance: what came in less what went out, `saved` on
 * the out side, or `from_savings` on the in side, so both sides add up to the same. Every query
 * runs on getDb(), the request's tenant transaction: RLS keeps it to the active ledger.
 */
export class SankeyReportService {
  async getReport(input: SankeyReportInput): Promise<SankeyResponse> {
    const root = await getDb()
      .selectFrom('tags')
      .select(['id', 'uuid', 'name', 'color', 'report_flow_measure', 'is_report_root'])
      .where('uuid', '=', input.rootTagUuid)
      .executeTakeFirst();
    if (!root) throw reportRootNotFound();
    if (!root.is_report_root) throw notAReportRoot();

    const flowMeasure: TagReportFlowMeasure =
      input.flowMeasureOverride ?? (root.report_flow_measure === tagReportFlowMeasure.enum.allocated ? tagReportFlowMeasure.enum.allocated : tagReportFlowMeasure.enum.actual);

    let startDate: string | null = input.startDate ?? null;
    let endDate: string | null = input.endDate ?? null;
    let periodId: number | null = null;
    let periodName: string | null = null;
    if (input.budgetPeriodUuid) {
      const period = await getDb()
        .selectFrom('budget_period')
        .select(['id', 'name', sql<string>`start_date::text`.as('start_date'), sql<string>`end_date::text`.as('end_date')])
        .where('uuid', '=', input.budgetPeriodUuid)
        .executeTakeFirst();
      if (!period) throw reportPeriodNotFound();
      periodId = period.id;
      periodName = period.name;
      startDate = period.start_date;
      endDate = period.end_date;
    }

    const tagRows = await sql<NamespaceTag>`
      SELECT t.id, t.uuid, t.name, t.color, t.parent_id, t.level
        FROM tags t
       WHERE t.id IN (SELECT tag_id FROM get_child_tag_ids(${root.id}))
       ORDER BY t.level, t.name, t.id
    `.execute(getDb());
    const tags = new Map(tagRows.rows.map((t) => [t.id, t]));

    let money: MoneyRow[];
    let plannedPeriods: number | null = null;
    if (flowMeasure === 'actual') {
      money = await this.actualMoney(root.id, periodId, startDate, endDate, input.includeTransfers);
    } else {
      const planned = await this.plannedMoney(root.id, periodId, startDate, endDate, input.includeTransfers);
      money = planned.rows;
      plannedPeriods = periodId === null ? planned.periods : null;
    }

    const report = buildReport(root, tags, money, input.includeUntagged, flowMeasure);
    logger.info(
      { rootTagUuid: input.rootTagUuid, flowMeasure, nodeCount: report.nodes.length, linkCount: report.links.length },
      'Sankey report computed'
    );
    return {
      namespace: { uuid: root.uuid, name: root.name, flow_measure: flowMeasure, max_depth: report.maxDepth },
      period: {
        start_date: startDate,
        end_date: endDate,
        budget_period_uuid: input.budgetPeriodUuid ?? null,
        budget_period_name: periodName,
        basis: periodId !== null ? 'budget_period' : 'dates',
        planned_periods: plannedPeriods,
      },
      direction: input.direction,
      nodes: report.nodes,
      links: report.links,
      totals: report.totals,
      _drilldown: report.drilldown,
    };
  }

  /** The window's transactions, by their tag in the root and their budget item. */
  private async actualMoney(rootId: number, periodId: number | null, startDate: string | null, endDate: string | null, includeTransfers: boolean) {
    const window =
      periodId !== null
        ? sql`t.budget_period_id = ${periodId}`
        : sql`(${startDate}::date IS NULL OR t.transaction_date >= ${startDate}::date)
              AND (${endDate}::date IS NULL OR t.transaction_date <= ${endDate}::date)`;
    const result = await sql<MoneyRow>`
      SELECT CASE WHEN tg.tag_id = ${rootId} THEN NULL ELSE tg.tag_id END AS tag_id,
             t.budget_item_id, bi.uuid AS budget_item_uuid, bi.name AS budget_item_name,
             SUM(t.amount)::text AS total,
             COALESCE(SUM(t.amount) FILTER (WHERE t.amount > 0), 0)::text AS money_in,
             COALESCE(SUM(t.amount) FILTER (WHERE t.amount < 0), 0)::text AS money_out,
             COUNT(*)::text AS count
        FROM transactions t
        LEFT JOIN taggings tg
          ON tg.taggable_type = 'transaction' AND tg.taggable_id = t.id AND tg.report_root_id = ${rootId}
        LEFT JOIN budget_items bi ON bi.id = t.budget_item_id
       WHERE ${window}
         AND NOT t.is_split_parent
         AND (t.type IN ('income', 'expense')
              OR (t.type = 'savings move' AND t.budget_item_id IS NOT NULL)
              OR (${includeTransfers}::boolean AND t.type IN ('transfer', 'payment') AND t.budget_item_id IS NOT NULL))
       GROUP BY 1, t.budget_item_id, bi.uuid, bi.name
    `.execute(getDb());
    return result.rows;
  }

  /** The window's planned amounts, by each budget item's tag in the root; and how many periods. */
  private async plannedMoney(rootId: number, periodId: number | null, startDate: string | null, endDate: string | null, includeTransfers: boolean) {
    const window =
      periodId !== null
        ? sql`bp.id = ${periodId}`
        : sql`(${startDate}::date IS NULL OR bp.start_date >= ${startDate}::date)
              AND (${endDate}::date IS NULL OR bp.end_date <= ${endDate}::date)`;
    const result = await sql<MoneyRow>`
      WITH planned AS (
        SELECT bpi.budget_item_id,
               CASE WHEN bi.expense_type = 'Income' THEN 1 ELSE -1 END * calculate_budget_for_period_item(bpi.id) AS amount
          FROM budget_period_items bpi
          JOIN budget_period bp ON bp.id = bpi.budget_period_id
          JOIN budget_items bi ON bi.id = bpi.budget_item_id
         WHERE ${window}
           AND (${includeTransfers}::boolean OR COALESCE(bi.expense_type, 'Expense') NOT IN ('Transfer', 'Transfer: Payment'))
      )
      SELECT CASE WHEN tg.tag_id = ${rootId} THEN NULL ELSE tg.tag_id END AS tag_id,
             p.budget_item_id, bi.uuid AS budget_item_uuid, bi.name AS budget_item_name,
             SUM(p.amount)::text AS total,
             COALESCE(SUM(p.amount) FILTER (WHERE p.amount > 0), 0)::text AS money_in,
             COALESCE(SUM(p.amount) FILTER (WHERE p.amount < 0), 0)::text AS money_out,
             COUNT(*) FILTER (WHERE p.amount <> 0)::text AS count
        FROM planned p
        JOIN budget_items bi ON bi.id = p.budget_item_id
        LEFT JOIN taggings tg
          ON tg.taggable_type = 'budget_item' AND tg.taggable_id = p.budget_item_id AND tg.report_root_id = ${rootId}
       GROUP BY 1, p.budget_item_id, bi.uuid, bi.name
    `.execute(getDb());
    const periods =
      periodId !== null
        ? 1
        : Number(
            (
              await sql<{ n: string }>`
                SELECT COUNT(*)::text AS n FROM budget_period bp WHERE ${window}
              `.execute(getDb())
            ).rows[0]?.n ?? 0
          );
    return { rows: result.rows, periods };
  }
}

interface BuiltReport {
  nodes: SankeyNode[];
  links: Array<{ source: string; target: string; value: number }>;
  totals: SankeyResponse['totals'];
  drilldown: Record<string, SankeyDrilldownItem[]>;
  maxDepth: number;
}

/** The blocks, flows, totals and each block's own money, in cents until the answer. */
export function buildReport(
  root: { id: number; uuid: string; name: string; color: string | null },
  tags: ReadonlyMap<number, NamespaceTag>,
  money: readonly MoneyRow[],
  includeUntagged: boolean,
  flowMeasure: TagReportFlowMeasure
): BuiltReport {
  const rootId = `tag:${root.uuid}`;
  const line = (row: MoneyRow, cents: number): SankeyDrilldownItem => ({
    label: row.budget_item_name ?? 'Not filed under a budget item',
    budget_item_uuid: row.budget_item_uuid,
    amount: centsToNumber(cents),
    count: Number(row.count),
  });

  // Each tag's own net and its lines; the untagged money by side.
  const ownNet = new Map<number, number>();
  const ownLines = new Map<number, SankeyDrilldownItem[]>();
  let untaggedIn = 0;
  let untaggedOut = 0;
  const untaggedLines: Record<'in' | 'out', SankeyDrilldownItem[]> = { in: [], out: [] };
  for (const row of money) {
    const total = numericToCents(row.total);
    const tag = row.tag_id !== null ? tags.get(row.tag_id) : undefined;
    if (tag && tag.id !== root.id) {
      ownNet.set(tag.id, (ownNet.get(tag.id) ?? 0) + total);
      const lines = ownLines.get(tag.id) ?? [];
      if (total !== 0) lines.push(line(row, total));
      ownLines.set(tag.id, lines);
      continue;
    }
    if (row.budget_item_id === null) {
      // Filed under no budget item: each side's money stands alone.
      const inCents = numericToCents(row.money_in);
      const outCents = numericToCents(row.money_out);
      if (inCents !== 0) {
        untaggedIn += inCents;
        untaggedLines.in.push(line(row, inCents));
      }
      if (outCents !== 0) {
        untaggedOut += -outCents;
        untaggedLines.out.push(line(row, outCents));
      }
    } else if (total > 0) {
      untaggedIn += total;
      untaggedLines.in.push(line(row, total));
    } else if (total < 0) {
      untaggedOut += -total;
      untaggedLines.out.push(line(row, total));
    }
  }

  // Each side's value of each tag: its own net on its side, and its descendants'.
  const sideValue: Record<'in' | 'out', Map<number, number>> = { in: new Map(), out: new Map() };
  for (const [tagId, net] of ownNet) {
    if (net === 0) continue;
    const side = net > 0 ? 'in' : 'out';
    for (let at: number | null = tagId; at !== null && at !== root.id; at = tags.get(at)?.parent_id ?? null) {
      sideValue[side].set(at, (sideValue[side].get(at) ?? 0) + Math.abs(net));
    }
  }

  const nodes: SankeyNode[] = [
    { id: rootId, label: root.name, level: 0, color: root.color ?? BALANCE_COLOR, side: 'root', kind: 'root', tag_uuid: root.uuid, value: 0 },
  ];
  const links: BuiltReport['links'] = [];
  const drilldown: Record<string, SankeyDrilldownItem[]> = {};
  let maxDepth = 0;
  for (const side of ['in', 'out'] as const) {
    for (const tag of tags.values()) {
      if (tag.id === root.id) continue;
      const value = sideValue[side].get(tag.id) ?? 0;
      if (value === 0) continue;
      const id = tagNode(side, tag.uuid);
      nodes.push({ id, label: tag.name, level: tag.level, color: tag.color ?? BALANCE_COLOR, side, kind: 'tag', tag_uuid: tag.uuid, value: centsToNumber(value) });
      maxDepth = Math.max(maxDepth, tag.level);
      const parent = tag.parent_id === null || tag.parent_id === root.id ? undefined : tags.get(tag.parent_id);
      const parentId = parent ? tagNode(side, parent.uuid) : rootId;
      links.push(side === 'in' ? { source: id, target: parentId, value: centsToNumber(value) } : { source: parentId, target: id, value: centsToNumber(value) });
      const net = ownNet.get(tag.id) ?? 0;
      if ((side === 'in' && net > 0) || (side === 'out' && net < 0)) drilldown[id] = ownLines.get(tag.id) ?? [];
    }
  }

  const topValue = (side: 'in' | 'out') =>
    [...tags.values()].filter((t) => t.parent_id === root.id).reduce((sum, t) => sum + (sideValue[side].get(t.id) ?? 0), 0);
  let moneyIn = topValue('in');
  let moneyOut = topValue('out');
  if (includeUntagged) {
    for (const side of ['in', 'out'] as const) {
      const value = side === 'in' ? untaggedIn : untaggedOut;
      if (value === 0) continue;
      const id = `${side}:untagged`;
      nodes.push({ id, label: 'Untagged', level: 1, color: UNTAGGED_COLOR, side, kind: 'untagged', tag_uuid: null, value: centsToNumber(value) });
      links.push(side === 'in' ? { source: id, target: rootId, value: centsToNumber(value) } : { source: rootId, target: id, value: centsToNumber(value) });
      drilldown[id] = untaggedLines[side];
    }
    moneyIn += untaggedIn;
    moneyOut += untaggedOut;
  }

  const saved = moneyIn - moneyOut;
  if (saved > 0) {
    const label = flowMeasure === 'actual' ? 'Saved' : 'Left unplanned';
    nodes.push({ id: 'saved', label, level: 1, color: BALANCE_COLOR, side: 'out', kind: 'balance', tag_uuid: null, value: centsToNumber(saved) });
    links.push({ source: rootId, target: 'saved', value: centsToNumber(saved) });
  } else if (saved < 0) {
    const label = flowMeasure === 'actual' ? 'From savings' : 'Planned beyond income';
    nodes.push({ id: 'from_savings', label, level: 1, color: BALANCE_COLOR, side: 'in', kind: 'balance', tag_uuid: null, value: centsToNumber(-saved) });
    links.push({ source: 'from_savings', target: rootId, value: centsToNumber(-saved) });
  }
  const rootNode = nodes[0];
  if (rootNode) rootNode.value = centsToNumber(Math.max(moneyIn, moneyOut));

  return {
    nodes,
    links,
    totals: {
      money_in: centsToNumber(moneyIn),
      money_out: centsToNumber(moneyOut),
      saved: centsToNumber(saved),
      untagged_in: centsToNumber(untaggedIn),
      untagged_out: centsToNumber(untaggedOut),
    },
    drilldown,
    maxDepth: Math.max(maxDepth, includeUntagged && (untaggedIn > 0 || untaggedOut > 0) ? 1 : 0),
  };
}
