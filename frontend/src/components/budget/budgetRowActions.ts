import type { BudgetPeriodItem } from '../../services/api';
import { rowKind } from './budgetFigures';
import type { InlineBudgetEdit } from './useInlineBudgetEdit';

/** What a budget-item row can do, which the Budget page provides once for them all. */
export interface BudgetRowActions {
  edit: InlineBudgetEdit;
  /** Open the item's page (a goal's is its goal page). */
  view: (item: BudgetPeriodItem) => void;
  /** Open the item's edit page (a goal's is its goal's). */
  editItem: (item: BudgetPeriodItem) => void;
  /** Archive, merge or delete it. */
  retire: (item: BudgetPeriodItem) => void;
  /** Move budget to or from it. */
  transfer: (item: BudgetPeriodItem) => void;
  /** Show its budget changes. */
  activity: (item: BudgetPeriodItem) => void;
}

/** A goal's page. */
export const goalHref = (item: BudgetPeriodItem): string => `/goals/${item.budget_item_uuid}/view`;

/** A goal's edit page. */
export const goalEditHref = (item: BudgetPeriodItem): string => `/goals/${item.budget_item_uuid}/edit`;

/** The page an item's name opens: a goal's goal page, any other item's own. */
export const itemViewHref = (item: BudgetPeriodItem): string =>
  rowKind(item) === 'goal' ? goalHref(item) : `/budget-items/${item.budget_item_uuid}/view`;
