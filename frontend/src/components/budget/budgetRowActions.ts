import type React from 'react';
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
  /** Move budget to or from it, in the page's dialog. */
  transfer: (item: BudgetPeriodItem) => void;
  /**
   * Move budget to or from it in a popover anchored to `trigger`, the wide row's own button for
   * it: `trigger` wrapped in that popover. Where a page provides none, the button calls `transfer`.
   */
  transferPopover?: (item: BudgetPeriodItem, trigger: React.ReactElement) => React.ReactNode;
  /** Show its budget changes. */
  activity: (item: BudgetPeriodItem) => void;
  /**
   * The period is closed: its plan is read-only (the server refuses a change), so a row shows
   * its budget as a figure, not a field, and offers no Move money and no Archive.
   */
  readOnly?: boolean;
}

/** A goal's page. */
export const goalHref = (item: BudgetPeriodItem): string => `/goals/${item.budget_item_uuid}/view`;

/** A goal's edit page. */
export const goalEditHref = (item: BudgetPeriodItem): string => `/goals/${item.budget_item_uuid}/edit`;

/** The page an item's name opens: a goal's goal page, any other item's own. */
export const itemViewHref = (item: BudgetPeriodItem): string =>
  rowKind(item) === 'goal' ? goalHref(item) : `/budget-items/${item.budget_item_uuid}/view`;
