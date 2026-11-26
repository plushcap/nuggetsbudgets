import { describe, it, expect } from 'vitest';
import { categoryDesignation, tagReportFlowMeasure, type CategoryDesignation } from '@nuggets/shared';
import { buildMoneyFlow, type MoneyRow } from '../../services/reports/MoneyFlowService.js';
import type { CategoryRow } from '../../services/categories/CategoryService.js';

/*
 * The money flow by category, built from the window's money (buildMoneyFlow): each top-level
 * category's designation gives its side, each category is netted across its rows, a "goes to"
 * counts on both sides, and the balance makes the sides equal. Made-up figures.
 */

let nextId = 1;
function category(name: string, side: CategoryDesignation, parent: CategoryRow | null = null, goesTo: CategoryRow | null = null): CategoryRow {
  const id = nextId++;
  return {
    id,
    uuid: `00000000-0000-7000-8000-${String(id).padStart(12, '0')}`,
    name,
    description: null,
    notes: null,
    icon: null,
    parent_uuid: parent?.uuid ?? null,
    level: parent ? parent.level + 1 : 1,
    designation: parent ? null : side,
    side,
    goes_to_uuid: goesTo?.uuid ?? null,
    budget_item_count: 0,
    created_at: new Date(0),
  };
}

function money(categoryId: number | null, total: string, item: { id: number; name: string; type?: string } | null = null, count = 1): MoneyRow {
  const cents = Number(total);
  return {
    category_id: categoryId,
    budget_item_id: item?.id ?? null,
    budget_item_uuid: item ? `00000000-0000-7000-9000-${String(item.id).padStart(12, '0')}` : null,
    budget_item_name: item?.name ?? null,
    budget_item_type: item?.type ?? null,
    total,
    money_in: cents > 0 ? total : '0',
    money_out: cents < 0 ? total : '0',
    count: String(count),
  };
}

const valueOf = (flow: ReturnType<typeof buildMoneyFlow>, id: string) => flow.nodes.find((node) => node.id === id)?.value;
const actual = tagReportFlowMeasure.enum.actual;

describe('buildMoneyFlow', () => {
  const income = category('Income', categoryDesignation.enum.income);
  const salary = category('Salary', categoryDesignation.enum.income, income);
  const expense = category('Expense', categoryDesignation.enum.expense);
  const budget = category('Budget', categoryDesignation.enum.expense, expense);
  const food = category('Food', categoryDesignation.enum.expense, budget);
  const goal = category('Goal saving', categoryDesignation.enum.expense, expense);
  const interest = category('Interest', categoryDesignation.enum.income, income, goal);
  const transfers = category('Transfers', categoryDesignation.enum.other);
  const all = [income, salary, interest, expense, budget, food, goal, transfers];

  it('puts each top-level side on its own side, sums parents and leaves Other out', () => {
    const flow = buildMoneyFlow(all, [money(salary.id, '1000.00'), money(food.id, '-250.10'), money(transfers.id, '-500.00')], true, actual);
    expect(valueOf(flow, `in:${salary.uuid}`)).toBe(1000);
    expect(valueOf(flow, `in:${income.uuid}`)).toBe(1000);
    expect(valueOf(flow, `out:${food.uuid}`)).toBe(250.1);
    expect(valueOf(flow, `out:${budget.uuid}`)).toBe(250.1);
    expect(valueOf(flow, `out:${expense.uuid}`)).toBe(250.1);
    expect(flow.nodes.some((node) => node.id.endsWith(transfers.uuid))).toBe(false);
    expect(flow.totals).toMatchObject({ money_in: 1000, money_out: 250.1, saved: 749.9 });
    expect(valueOf(flow, 'saved')).toBe(749.9);
    expect(flow.links).toContainEqual({ source: `out:${budget.uuid}`, target: `out:${food.uuid}`, value: 250.1 });
    expect(flow.links).toContainEqual({ source: `in:${salary.uuid}`, target: `in:${income.uuid}`, value: 1000 });
  });

  it('nets a category across its rows, filed under a budget item or not, before it picks a side', () => {
    const groceries = { id: 1, name: 'Groceries' };
    const flow = buildMoneyFlow(all, [money(food.id, '-100.00', groceries), money(food.id, '30.00')], true, actual);
    expect(valueOf(flow, `out:${food.uuid}`)).toBe(70);
    expect(flow.nodes.some((node) => node.id === `in:${food.uuid}`)).toBe(false);
    expect(flow.drilldown[`out:${food.uuid}`]).toHaveLength(2);
    expect(valueOf(flow, 'from_savings')).toBe(70);
  });

  it('puts a category whose money went the other way on the other side', () => {
    const flow = buildMoneyFlow(all, [money(food.id, '40.00')], true, actual);
    expect(valueOf(flow, `in:${food.uuid}`)).toBe(40);
    expect(flow.nodes.some((node) => node.id === `out:${food.uuid}`)).toBe(false);
    expect(flow.links).toContainEqual({ source: `in:${food.uuid}`, target: `in:${budget.uuid}`, value: 40 });
  });

  it("counts an income category's money on both sides when it goes to an expense category", () => {
    const flow = buildMoneyFlow(all, [money(interest.id, '12.34'), money(goal.id, '-100.00')], true, actual);
    expect(valueOf(flow, `in:${interest.uuid}`)).toBe(12.34);
    expect(valueOf(flow, `out:${goal.uuid}`)).toBe(112.34);
    expect(flow.drilldown[`out:${goal.uuid}`]).toContainEqual(expect.objectContaining({ label: 'Interest (goes here)', amount: -12.34 }));
    expect(flow.totals).toMatchObject({ money_in: 12.34, money_out: 112.34, saved: -100 });
  });

  it('passes on the money of the categories under one that goes somewhere, unless they name their own', () => {
    const investing = category('Investment income', categoryDesignation.enum.income, null, goal);
    const dividends = category('Dividends', categoryDesignation.enum.income, investing);
    const kept = category('Kept', categoryDesignation.enum.expense);
    const rental = category('Rental', categoryDesignation.enum.income, investing, kept);
    const flow = buildMoneyFlow([...all, investing, dividends, kept, rental], [money(investing.id, '1.00'), money(dividends.id, '12.34'), money(rental.id, '50.00')], true, actual);
    expect(valueOf(flow, `in:${investing.uuid}`)).toBe(63.34);
    expect(valueOf(flow, `out:${goal.uuid}`)).toBe(13.34);
    expect(valueOf(flow, `out:${kept.uuid}`)).toBe(50);
  });

  it("doesn't pass on an income category's money that went out", () => {
    const flow = buildMoneyFlow(all, [money(interest.id, '-5.00')], true, actual);
    expect(valueOf(flow, `out:${interest.uuid}`)).toBe(5);
    expect(flow.nodes.some((node) => node.id === `out:${goal.uuid}`)).toBe(false);
  });

  it('shows money in no category on its side, per budget item, and only when asked', () => {
    const rows = [money(null, '-20.00', { id: 2, name: 'Fun' }), money(null, '-5.00'), money(null, '3.00')];
    const shown = buildMoneyFlow(all, rows, true, actual);
    expect(valueOf(shown, 'out:uncategorized')).toBe(25);
    expect(valueOf(shown, 'in:uncategorized')).toBe(3);
    expect(shown.totals).toMatchObject({ untagged_in: 3, untagged_out: 25 });
    const hidden = buildMoneyFlow(all, rows, false, actual);
    expect(hidden.nodes.some((node) => node.kind === 'uncategorized')).toBe(false);
    expect(hidden.totals).toMatchObject({ money_in: 0, money_out: 0, untagged_in: 0, untagged_out: 0 });
  });

  it('adds cents exactly', () => {
    const flow = buildMoneyFlow(all, [money(food.id, '-0.10'), money(food.id, '-0.20')], true, actual);
    expect(valueOf(flow, `out:${food.uuid}`)).toBe(0.3);
  });

  it("plans by the items' categories, and by kind for an item with none", () => {
    const planned = tagReportFlowMeasure.enum.allocated;
    const rows = [
      money(salary.id, '900.00', { id: 3, name: 'Pay', type: 'Income' }),
      money(food.id, '300.00', { id: 4, name: 'Groceries', type: 'Expense' }),
      money(null, '50.00', { id: 5, name: 'Gifts', type: 'Expense' }),
      money(null, '400.00', { id: 6, name: 'To savings', type: 'Transfer' }),
    ];
    const flow = buildMoneyFlow(all, rows, true, planned);
    expect(valueOf(flow, `in:${salary.uuid}`)).toBe(900);
    expect(valueOf(flow, `out:${food.uuid}`)).toBe(300);
    expect(valueOf(flow, 'out:uncategorized')).toBe(50);
    expect(flow.nodes.find((node) => node.id === 'saved')).toMatchObject({ label: 'Left unplanned', value: 550 });
  });
});
