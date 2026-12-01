import type React from 'react';
import type { BudgetPeriodItem } from '../../services/api';
import type { InlineBudgetEdit } from './useInlineBudgetEdit';

/** What a budget-item row can do, which the Budget page provides once for them all. */
export interface BudgetRowActions {
  edit: InlineBudgetEdit;
  /** Open the item's page. */
  view: (item: BudgetPeriodItem) => void;
  /** Open the item's edit page. */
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
   * Choosing items to delete together (the Budget page's "Select to delete"): a checkbox before
   * each row's name. Left out, the rows have none.
   */
  select?: { isSelected: (item: BudgetPeriodItem) => boolean; toggle: (item: BudgetPeriodItem) => void } | undefined;
  /**
   * The period is closed: its plan is read-only (the server refuses a change), so a row shows
   * its budget as a figure, not a field, and offers no Move money and no Archive.
   */
  readOnly?: boolean;
  /**
   * While the list is filtered: whether the item no longer matches the filters, kept in the list
   * since a change made here (an edit, a move of money). Its row says so.
   */
  noLongerMatches?: ((item: BudgetPeriodItem) => boolean) | undefined;
}

/** The page an item's name opens: its own. */
export const itemViewHref = (item: BudgetPeriodItem): string => `/budget-items/${item.budget_item_uuid}/view`;
