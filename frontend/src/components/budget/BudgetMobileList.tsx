import React from 'react';
import { Box } from '@radix-ui/themes';
import BudgetItemMobileRow from './BudgetItemMobileRow';
import { MobileGroupHeader } from './BudgetSectionHeaders';
import type { BudgetGroup } from './budgetGroups';
import type { BudgetRowActions } from './budgetRowActions';

/**
 * The Budget page's items on a narrow screen: the same groups as the wide list, each a header
 * with what the group has left and, unless it is folded, its rows.
 */
const BudgetMobileList: React.FC<{
  groups: BudgetGroup[];
  actions: BudgetRowActions;
  goalActions: BudgetRowActions;
}> = ({ groups, actions, goalActions }) => (
  <Box>
    {groups.map((group) => (
      <Box key={group.key}>
        <MobileGroupHeader group={group} />
        {!group.collapsed &&
          group.items.map((item) => (
            <BudgetItemMobileRow key={item.uuid} item={item} actions={group.key === 'Savings' ? goalActions : actions} />
          ))}
      </Box>
    ))}
  </Box>
);

export default BudgetMobileList;
