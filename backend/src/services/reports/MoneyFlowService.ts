import { sql } from 'kysely';
import {
  budgetExpenseType,
  categoryDesignation,
  tagReportFlowMeasure,
  type CategoryDesignation,
  type MoneyFlowResponse,
  type SankeyDrilldownItem,
  type SankeyNode,
  type TagReportFlowMeasure,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { CategoryService, type CategoryRow } from '../categories/CategoryService.js';
import { reportPeriodNotFound } from './reportErrors.js';

const logger = createLogger({ service: 'MoneyFlowService' });

/** What a money flow is over, as GET /api/reports/money-flow's query gives it. */
export interface MoneyFlowInput {
  startDate?: string | undefined;
  endDate?: string | undefined;
  budgetPeriodUuid?: string | undefined;
  flowMeasure: TagReportFlowMeasure;
  includeUncategorized: boolean;
  includeTransfers: boolean;
}

/** A group of the window's money: one category's (or none's) under one budget item (or none). */
export interface MoneyRow {
  category_id: number | null;
  budget_item_id: number | null;
  budget_item_uuid: string | null;
  budget_item_name: string | null;
  budget_item_type: string | null;
  total: string;
  money_in: string;
  money_out: string;
  count: string;
}

const ROOT_ID = 'root';
const UNCATEGORIZED_COLOR = '#9ca3af';
const BALANCE_COLOR = '#64748b';

/**
 * The money flow by category (the main Sankey): the window's money, each transaction once under
 * its category (COALESCE(transaction_categories.category_id, budget item's), which a person, the
 * category rules or its budget item gave it), on the side its top-level category's designation
 * says: income on the left, expense on the right; `other` (transfers, say) left out.
 *
 * - Actual: the transactions of the window, as the tag Sankey counts them (a period's are filed
 *   under it, a range's dated in it; income and expense, a savings move's filed side, transfers
 *   and payments filed under a budget item when asked; never a split's parent).
 * - Planned (`allocated`): the budget items' planned amounts, by the items' categories (an item
 *   with none by its kind: Income in, a Transfer left out, else out). A range: the budget
 *   periods wholly inside it.
 *
 * A category's own money is netted across its transactions on its side (a refund lowers what
 * Groceries spent, filed under a budget item or not); one whose money went the other way stands
 * on the other side. A parent sums the categories under it on each side. An income category that
 * "goes to" an expense category also counts its money (net, when it came in) there, and so do
 * the categories under it that name none of their own, so pass-through money (interest a goal's
 * account earns, going to its saving) shows on both sides. Money in no category stands on its side, netted per budget item (unfiled money by its
 * sign). The balance (`saved`, or `from_savings`) makes the sides equal. Every query runs on
 * getDb(), the request's tenant transaction.
 */
export class MoneyFlowService {
  async getReport(input: MoneyFlowInput): Promise<MoneyFlowResponse> {
    let startDate = input.startDate ?? null;
    let endDate = input.endDate ?? null;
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
    const categories = await new CategoryService().list();
    let money: MoneyRow[];
    let plannedPeriods: number | null = null;
    if (input.flowMeasure === tagReportFlowMeasure.enum.actual) {
      money = await actualMoney(periodId, startDate, endDate, input.includeTransfers);
    } else {
      const planned = await plannedMoney(periodId, startDate, endDate, input.includeTransfers);
      money = planned.rows;
      plannedPeriods = periodId === null ? planned.periods : null;
    }
    const report = buildMoneyFlow(categories, money, input.includeUncategorized, input.flowMeasure);
    logger.info({ flowMeasure: input.flowMeasure, nodeCount: report.nodes.length, linkCount: report.links.length }, 'Money flow computed');
    return {
      flow_measure: input.flowMeasure,
      max_depth: report.maxDepth,
      period: {
        start_date: startDate,
        end_date: endDate,
        budget_period_uuid: input.budgetPeriodUuid ?? null,
        budget_period_name: periodName,
        basis: periodId !== null ? 'budget_period' : 'dates',
        planned_periods: plannedPeriods,
      },
      nodes: report.nodes,
      links: report.links,
      totals: report.totals,
      _drilldown: report.drilldown,
    };
  }
}

async function actualMoney(periodId: number | null, startDate: string | null, endDate: string | null, includeTransfers: boolean) {
  const window =
    periodId !== null
      ? sql`t.budget_period_id = ${periodId}`
      : sql`(${startDate}::date IS NULL OR t.transaction_date >= ${startDate}::date)
            AND (${endDate}::date IS NULL OR t.transaction_date <= ${endDate}::date)`;
  const result = await sql<MoneyRow>`
    SELECT COALESCE(tc.category_id, bi.category_id) AS category_id,
           t.budget_item_id, bi.uuid AS budget_item_uuid, bi.name AS budget_item_name, bi.expense_type AS budget_item_type,
           SUM(t.amount)::text AS total,
           COALESCE(SUM(t.amount) FILTER (WHERE t.amount > 0), 0)::text AS money_in,
           COALESCE(SUM(t.amount) FILTER (WHERE t.amount < 0), 0)::text AS money_out,
           COUNT(*)::text AS count
      FROM transactions t
      LEFT JOIN transaction_categories tc ON tc.transaction_id = t.id
      LEFT JOIN budget_items bi ON bi.id = t.budget_item_id
     WHERE ${window}
       AND NOT t.is_split_parent
       AND (t.type IN ('income', 'expense')
            OR (t.type = 'savings move' AND t.budget_item_id IS NOT NULL)
            OR (${includeTransfers}::boolean AND t.type IN ('transfer', 'payment') AND t.budget_item_id IS NOT NULL))
     GROUP BY 1, t.budget_item_id, bi.uuid, bi.name, bi.expense_type
  `.execute(getDb());
  return result.rows;
}

async function plannedMoney(periodId: number | null, startDate: string | null, endDate: string | null, includeTransfers: boolean) {
  const window =
    periodId !== null
      ? sql`bp.id = ${periodId}`
      : sql`(${startDate}::date IS NULL OR bp.start_date >= ${startDate}::date)
            AND (${endDate}::date IS NULL OR bp.end_date <= ${endDate}::date)`;
  // Planned amounts are written positive; the item's category (or kind) gives the side, here
  // as the sign an actual of that side has.
  const result = await sql<MoneyRow>`
    WITH planned AS (
      SELECT bpi.budget_item_id, calculate_budget_for_period_item(bpi.id) AS amount
        FROM budget_period_items bpi
        JOIN budget_period bp ON bp.id = bpi.budget_period_id
        JOIN budget_items bi ON bi.id = bpi.budget_item_id
       WHERE ${window}
         AND (${includeTransfers}::boolean OR COALESCE(bi.expense_type, 'Expense') NOT IN ('Transfer', 'Transfer: Payment'))
    )
    SELECT bi.category_id, p.budget_item_id, bi.uuid AS budget_item_uuid, bi.name AS budget_item_name, bi.expense_type AS budget_item_type,
           SUM(p.amount)::text AS total, SUM(p.amount)::text AS money_in, '0'::text AS money_out,
           COUNT(*) FILTER (WHERE p.amount <> 0)::text AS count
      FROM planned p
      JOIN budget_items bi ON bi.id = p.budget_item_id
     GROUP BY bi.category_id, p.budget_item_id, bi.uuid, bi.name, bi.expense_type
  `.execute(getDb());
  const periods =
    periodId !== null
      ? 1
      : Number((await sql<{ n: string }>`SELECT COUNT(*)::text AS n FROM budget_period bp WHERE ${window}`.execute(getDb())).rows[0]?.n ?? 0);
  // Each planned amount as the sign of its side: in for an income category (or an Income item
  // with none), else out.
  return { rows: result.rows, periods };
}

interface BuiltFlow {
  nodes: SankeyNode[];
  links: Array<{ source: string; target: string; value: number }>;
  totals: MoneyFlowResponse['totals'];
  drilldown: Record<string, SankeyDrilldownItem[]>;
  maxDepth: number;
}

type Side = 'in' | 'out';

/** The blocks, flows, totals and each block's own money, in cents until the answer. */
export function buildMoneyFlow(
  categories: readonly CategoryRow[],
  money: readonly MoneyRow[],
  includeUncategorized: boolean,
  flowMeasure: TagReportFlowMeasure
): BuiltFlow {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const byUuid = new Map(categories.map((c) => [c.uuid, c]));
  const sideOf = (designation: CategoryDesignation): Side | null =>
    designation === categoryDesignation.enum.income ? 'in' : designation === categoryDesignation.enum.expense ? 'out' : null;
  const isTransferItem = (type: string | null) => type === budgetExpenseType.enum.Transfer || type === budgetExpenseType.enum['Transfer: Payment'];
  const planned = flowMeasure === tagReportFlowMeasure.enum.allocated;

  // Each category's money, netted across its rows in its side's terms (positive: money in for an
  // income category, out for an expense one), with its lines; the uncategorized by side.
  const net = new Map<number, number>();
  const netLines = new Map<number, SankeyDrilldownItem[]>();
  const addNet = (categoryId: number, cents: number, entry: SankeyDrilldownItem) => {
    net.set(categoryId, (net.get(categoryId) ?? 0) + cents);
    const list = netLines.get(categoryId) ?? [];
    list.push(entry);
    netLines.set(categoryId, list);
  };
  const uncategorized: Record<Side, number> = { in: 0, out: 0 };
  const uncategorizedLines: Record<Side, SankeyDrilldownItem[]> = { in: [], out: [] };
  const line = (row: MoneyRow, cents: number, label?: string): SankeyDrilldownItem => ({
    label: label ?? row.budget_item_name ?? 'Not filed under a budget item',
    budget_item_uuid: row.budget_item_uuid,
    amount: centsToNumber(cents),
    count: Number(row.count),
  });

  for (const row of money) {
    const category = row.category_id !== null ? byId.get(row.category_id) : undefined;
    let total = numericToCents(row.total);
    if (planned) {
      // A planned amount is positive: its side's sign.
      const side = category
        ? sideOf(category.side)
        : row.budget_item_type === budgetExpenseType.enum.Income
          ? 'in'
          : isTransferItem(row.budget_item_type)
            ? null
            : 'out';
      if (side === null) continue;
      total = side === 'in' ? Math.abs(total) : -Math.abs(total);
    }
    if (category) {
      const designated = sideOf(category.side);
      if (designated === null || total === 0) continue;
      addNet(category.id, designated === 'in' ? total : -total, line(row, total));
      continue;
    }
    if (row.budget_item_id === null && !planned) {
      const inCents = numericToCents(row.money_in);
      const outCents = numericToCents(row.money_out);
      if (inCents !== 0) {
        uncategorized.in += inCents;
        uncategorizedLines.in.push(line(row, inCents));
      }
      if (outCents !== 0) {
        uncategorized.out += -outCents;
        uncategorizedLines.out.push(line(row, outCents));
      }
    } else if (total > 0) {
      uncategorized.in += total;
      uncategorizedLines.in.push(line(row, total));
    } else if (total < 0) {
      uncategorized.out += -total;
      uncategorizedLines.out.push(line(row, total));
    }
  }

  // An income category whose money came in (net) and goes to an expense category counts there
  // too, as money out of it: pass-through money (interest a goal's account earns, going to its
  // saving) shows on both sides. A category that names none goes where the nearest category
  // above it that names one goes. Netted with the expense category's own money.
  const goesToOf = (category: CategoryRow): CategoryRow | undefined => {
    for (let at: CategoryRow | undefined = category; at; at = at.parent_uuid ? byUuid.get(at.parent_uuid) : undefined) {
      if (at.goes_to_uuid) return byUuid.get(at.goes_to_uuid);
    }
    return undefined;
  };
  for (const [categoryId, cents] of [...net]) {
    const category = byId.get(categoryId);
    if (!category || cents <= 0 || category.side !== categoryDesignation.enum.income) continue;
    const goesTo = goesToOf(category);
    if (!goesTo || goesTo.side !== categoryDesignation.enum.expense) continue;
    addNet(goesTo.id, cents, { label: `${category.name} (goes here)`, budget_item_uuid: null, amount: centsToNumber(-cents), count: 0 });
  }

  // Each category's own money stands on its side, or, when it went the other way, on the other.
  const own: Record<Side, Map<number, number>> = { in: new Map(), out: new Map() };
  const lines: Record<Side, Map<number, SankeyDrilldownItem[]>> = { in: new Map(), out: new Map() };
  for (const [categoryId, cents] of net) {
    const category = byId.get(categoryId);
    const designated = category ? sideOf(category.side) : null;
    if (designated === null || cents === 0) continue;
    const side: Side = cents > 0 ? designated : designated === 'in' ? 'out' : 'in';
    own[side].set(categoryId, Math.abs(cents));
    lines[side].set(categoryId, netLines.get(categoryId) ?? []);
  }

  // Each side's value of each category: its own and the categories' under it.
  const value: Record<Side, Map<number, number>> = { in: new Map(), out: new Map() };
  for (const side of ['in', 'out'] as const) {
    for (const [categoryId, cents] of own[side]) {
      for (let at = byId.get(categoryId); at; at = at.parent_uuid ? byUuid.get(at.parent_uuid) : undefined) {
        value[side].set(at.id, (value[side].get(at.id) ?? 0) + cents);
      }
    }
  }

  const nodes: SankeyNode[] = [{ id: ROOT_ID, label: 'Money flow', level: 0, color: BALANCE_COLOR, side: 'root', kind: 'root', tag_uuid: null, value: 0 }];
  const links: BuiltFlow['links'] = [];
  const drilldown: Record<string, SankeyDrilldownItem[]> = {};
  let maxDepth = 0;
  const totals: Record<Side, number> = { in: 0, out: 0 };
  for (const side of ['in', 'out'] as const) {
    for (const category of categories) {
      const cents = value[side].get(category.id) ?? 0;
      if (cents === 0) continue;
      const id = `${side}:${category.uuid}`;
      nodes.push({ id, label: category.name, level: category.level, color: '', side, kind: 'category', tag_uuid: category.uuid, value: centsToNumber(cents) });
      maxDepth = Math.max(maxDepth, category.level);
      const parentId = category.parent_uuid ? `${side}:${category.parent_uuid}` : ROOT_ID;
      links.push(side === 'in' ? { source: id, target: parentId, value: centsToNumber(cents) } : { source: parentId, target: id, value: centsToNumber(cents) });
      if (category.level === 1) totals[side] += cents;
      const ownLines = lines[side].get(category.id);
      if (ownLines && ownLines.length > 0) drilldown[id] = ownLines;
    }
  }
  if (includeUncategorized) {
    for (const side of ['in', 'out'] as const) {
      if (uncategorized[side] === 0) continue;
      const id = `${side}:uncategorized`;
      nodes.push({ id, label: 'Uncategorized', level: 1, color: UNCATEGORIZED_COLOR, side, kind: 'uncategorized', tag_uuid: null, value: centsToNumber(uncategorized[side]) });
      links.push(side === 'in' ? { source: id, target: ROOT_ID, value: centsToNumber(uncategorized[side]) } : { source: ROOT_ID, target: id, value: centsToNumber(uncategorized[side]) });
      drilldown[id] = uncategorizedLines[side];
      totals[side] += uncategorized[side];
      maxDepth = Math.max(maxDepth, 1);
    }
  }
  const saved = totals.in - totals.out;
  if (saved > 0) {
    nodes.push({ id: 'saved', label: planned ? 'Left unplanned' : 'Saved', level: 1, color: BALANCE_COLOR, side: 'out', kind: 'balance', tag_uuid: null, value: centsToNumber(saved) });
    links.push({ source: ROOT_ID, target: 'saved', value: centsToNumber(saved) });
  } else if (saved < 0) {
    nodes.push({ id: 'from_savings', label: planned ? 'Planned beyond income' : 'From savings', level: 1, color: BALANCE_COLOR, side: 'in', kind: 'balance', tag_uuid: null, value: centsToNumber(-saved) });
    links.push({ source: 'from_savings', target: ROOT_ID, value: centsToNumber(-saved) });
  }
  const root = nodes[0];
  if (root) root.value = centsToNumber(Math.max(totals.in, totals.out));
  return {
    nodes,
    links,
    totals: {
      money_in: centsToNumber(totals.in),
      money_out: centsToNumber(totals.out),
      saved: centsToNumber(saved),
      untagged_in: centsToNumber(includeUncategorized ? uncategorized.in : 0),
      untagged_out: centsToNumber(includeUncategorized ? uncategorized.out : 0),
    },
    drilldown,
    maxDepth,
  };
}
