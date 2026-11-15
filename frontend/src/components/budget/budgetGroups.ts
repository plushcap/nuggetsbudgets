import type { BudgetPeriodItem } from '../../services/api';
import type { BudgetSections, BudgetSubtotals, Subtotal } from '../../pages/budgetPageCalcs';
import { BUDGET_SUBTYPE_ORDER, BUDGET_TYPE_ORDER } from './budgetFigures';
import type { BudgetCollapse } from './useBudgetCollapse';

/** One of the Budget list's groups: a header with one line of totals, and its items. */
export interface BudgetGroup {
  key: string;
  /** "Income", "Goals", "Monthly · Flexible". */
  title: string;
  items: BudgetPeriodItem[];
  /** Its items' Planned, Actual and Remaining. A goal's Actual is what was set aside, as a size, as each goal's row shows it. */
  totals: Pick<Subtotal, 'budget' | 'actual' | 'remaining'>;
  collapsed: boolean;
  toggle: () => void;
}

/** An expense type's name in a group's title: several envelopes, one month's expenses. */
const TYPE_TITLE: Record<string, string> = { Monthly: 'Monthly', Envelope: 'Envelopes' };

/**
 * The Budget page's list as groups, each with one line of totals: Income, Goals, then the
 * expenses by type and subtype (Monthly · Flexible, Monthly · Fixed, Envelopes · Flexible…),
 * in the order the page has always listed them, then any expense of a type or subtype the page
 * has no name for (it was counted in the totals and listed nowhere). A group with no items is
 * left out. The totals
 * are `subtotals`' (@nuggets/shared, whole cents, pending edits counted): nothing is added here.
 */
export function budgetGroups(sections: BudgetSections, subtotals: BudgetSubtotals, collapse: BudgetCollapse): BudgetGroup[] {
  const groups: BudgetGroup[] = [];
  if (sections.income.length > 0) {
    groups.push({
      key: 'Income',
      title: 'Income',
      items: sections.income,
      totals: subtotals.income,
      collapsed: collapse.section('Income'),
      toggle: () => collapse.toggleSection('Income'),
    });
  }
  if (sections.savings.length > 0) {
    groups.push({
      key: 'Savings',
      title: 'Goals',
      items: sections.savings,
      totals: { ...subtotals.savings, actual: Math.abs(subtotals.savings.actual) },
      collapsed: collapse.section('Savings'),
      toggle: () => collapse.toggleSection('Savings'),
    });
  }
  // The known types and subtypes in the page's order, then any other the ledger has, so no
  // expense is counted in the plan without a row to show it.
  const inOrder = (known: readonly string[], present: string[]) => [...known.filter((name) => present.includes(name)), ...present.filter((name) => !known.includes(name)).sort()];
  for (const type of inOrder(BUDGET_TYPE_ORDER, Object.keys(sections.expenseGrouped))) {
    const subtypes = sections.expenseGrouped[type] ?? {};
    for (const subtype of inOrder(BUDGET_SUBTYPE_ORDER, Object.keys(subtypes))) {
      const items = subtypes[subtype];
      const totals = subtotals.bySubtype[`${type}::${subtype}`];
      if (!items || items.length === 0 || !totals) continue;
      groups.push({
        key: `Expense-${type}-${subtype}`,
        title: `${TYPE_TITLE[type] ?? (type || 'Other')} · ${subtype || 'Other'}`,
        items,
        totals,
        collapsed: collapse.subtype('Expense', type, subtype),
        toggle: () => collapse.toggleSubtype('Expense', type, subtype),
      });
    }
  }
  return groups;
}
