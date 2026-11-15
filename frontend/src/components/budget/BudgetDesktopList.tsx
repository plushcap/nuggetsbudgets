import React from 'react';
import { Box } from '@radix-ui/themes';
import BudgetItemDesktopRow from './BudgetItemDesktopRow';
import { BudgetColumnHeaders, DesktopGroupHeader } from './BudgetSectionHeaders';
import type { BudgetGroup } from './budgetGroups';
import type { BudgetRowActions } from './budgetRowActions';

export { BudgetColumnHeaders };

/**
 * The Budget page's items on a wide screen: the column headings, then each group (Income, Goals,
 * each kind of expense) as a header with its totals and, unless it is folded, its rows.
 */
const BudgetDesktopList: React.FC<{
  groups: BudgetGroup[];
  actions: BudgetRowActions;
  /** A goal's actions: its page and its edit page are the goal's own. */
  goalActions: BudgetRowActions;
}> = ({ groups, actions, goalActions }) => (
  <Box>
    <BudgetColumnHeaders />
    {groups.map((group) => (
      <Box key={group.key}>
        <DesktopGroupHeader group={group} />
        {!group.collapsed &&
          group.items.map((item) => (
            <BudgetItemDesktopRow key={item.uuid} item={item} actions={group.key === 'Savings' ? goalActions : actions} />
          ))}
      </Box>
    ))}
  </Box>
);

export default BudgetDesktopList;
