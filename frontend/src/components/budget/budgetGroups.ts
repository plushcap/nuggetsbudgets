import type { BudgetSections as SharedBudgetSections, BudgetSubtotals, ExpenseGrouped as SharedExpenseGrouped, Subtotal } from '@nuggets/shared';
import type { BudgetPeriodItem } from '../../services/api';
import { BUDGET_SUBTYPE_ORDER, BUDGET_TYPE_ORDER } from './budgetFigures';
import type { BudgetCollapse } from './useBudgetCollapse';

/**
 * The Budget page's sections (`@nuggets/shared`'s deriveBudgetSections, so the MCP server and the
 * backend work out the same figures), of its items: expense items grouped by type -> subtype, each
 * subtype's items sorted by name.
 */
export type ExpenseGrouped = SharedExpenseGrouped<BudgetPeriodItem>;
export type BudgetSections = SharedBudgetSections<BudgetPeriodItem>;

/** One of the Budget list's groups: a header with one line of totals, and its items. */
export interface BudgetGroup {
  key: string;
  /** "Income", "Monthly · Flexible". */
  title: string;
  items: BudgetPeriodItem[];
  /** Its items' Planned, Actual and Remaining. */
  totals: Pick<Subtotal, 'budget' | 'actual' | 'remaining'>;
  collapsed: boolean;
  toggle: () => void;
  /** While the list is filtered: how many items the group has in all, of which `items` are shown. */
  of?: number;
}

/** An expense type's name in a group's title: several envelopes, one month's expenses. */
const TYPE_TITLE: Record<string, string> = { Monthly: 'Monthly', Envelope: 'Envelopes' };

/**
 * The Budget page's list as groups, each with one line of totals: Income, then the expenses
 * by type and subtype (Monthly · Flexible, Monthly · Fixed, Envelopes · Flexible…),
 * in the order the page has always listed them, then any expense of a type or subtype the page
 * has no name for (it was counted in the totals and listed nowhere). A group with no items is
 * left out. The totals
 * are `subtotals`' (@nuggets/shared, whole cents, pending edits counted): nothing is added here.
 */
export function budgetGroups(
  sections: BudgetSections,
  subtotals: BudgetSubtotals,
  collapse: BudgetCollapse,
  /** While the list is filtered, all the period's items: each group says how many it has in all. */
  all?: BudgetSections,
): BudgetGroup[] {
  const sizes = all ? new Map(groupEntries(all).map((entry) => [entry.key, entry.items.length])) : null;
  const groups: BudgetGroup[] = [];
  for (const entry of groupEntries(sections)) {
    const totals = entry.subtype === null ? subtotals.income : subtotals.bySubtype[`${entry.type}::${entry.subtype}`];
    if (!totals) continue;
    const of = sizes?.get(entry.key);
    groups.push({
      key: entry.key,
      title: entry.title,
      items: entry.items,
      totals,
      collapsed: entry.subtype === null ? collapse.section('Income') : collapse.subtype('Expense', entry.type, entry.subtype),
      toggle: entry.subtype === null ? () => collapse.toggleSection('Income') : () => collapse.toggleSubtype('Expense', entry.type, entry.subtype ?? ''),
      ...(of !== undefined ? { of } : {}),
    });
  }
  return groups;
}

/** A group before its totals: Income (no type or subtype), or an expense type and subtype. */
interface GroupEntry {
  key: string;
  title: string;
  items: BudgetPeriodItem[];
  type: string;
  /** null for Income. */
  subtype: string | null;
}

/** The groups the sections make, in the page's order, each with items. */
function groupEntries(sections: BudgetSections): GroupEntry[] {
  const entries: GroupEntry[] = [];
  if (sections.income.length > 0) entries.push({ key: 'Income', title: 'Income', items: sections.income, type: '', subtype: null });
  // The known types and subtypes in the page's order, then any other the ledger has, so no
  // expense is counted in the plan without a row to show it.
  const inOrder = (known: readonly string[], present: string[]) => [...known.filter((name) => present.includes(name)), ...present.filter((name) => !known.includes(name)).sort()];
  for (const type of inOrder(BUDGET_TYPE_ORDER, Object.keys(sections.expenseGrouped))) {
    const subtypes = sections.expenseGrouped[type] ?? {};
    for (const subtype of inOrder(BUDGET_SUBTYPE_ORDER, Object.keys(subtypes))) {
      const items = subtypes[subtype];
      if (!items || items.length === 0) continue;
      entries.push({ key: `Expense-${type}-${subtype}`, title: `${TYPE_TITLE[type] ?? (type || 'Other')} · ${subtype || 'Other'}`, items, type, subtype });
    }
  }
  return entries;
}
