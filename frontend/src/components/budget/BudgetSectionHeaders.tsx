import React from 'react';
import { Button, Flex, Grid, Text } from '@radix-ui/themes';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cx } from '../templateStyles';
import { BUDGET_COLUMNS, BUDGET_COLUMN_GAP, BUDGET_PHONE_COLUMNS } from './BudgetItemParts';
import { plainAmount, styledAmount } from './budgetFigures';
import type { BudgetGroup } from './budgetGroups';

/** The wide list's column names, over every row's Planned, Actual and Remaining. */
export const BudgetColumnHeaders: React.FC = () => (
  // Each name is its column's own element, in this row: the e2e journey finds the columns as
  // the children of the element around "Planned".
  <Grid columns={BUDGET_COLUMNS} gap={BUDGET_COLUMN_GAP} px="20px" py="10px" className="caps-label border-b border-[var(--hairline)] bg-[var(--surface-subtle)] text-[var(--gray-11)]">
    <Text as="div">Item</Text>
    <Text as="div" align="right">Planned</Text>
    <Text as="div" align="right">Actual</Text>
    <Text as="div" align="right">Remaining</Text>
    <Text as="div" />
  </Grid>
);

/** A group's line: a band across the card, on the page's own colour. */
const GROUP_BAND = 'border-b border-[var(--hairline)] bg-[var(--color-background)]';

/**
 * The button that folds a group, named by the group. The name comes first, so it starts where
 * the items' names under it do; the chevron that says which way it is folded follows it. While
 * the list is filtered and leaves some of the group's items out, how many it shows follows
 * ("2 of 15"), so its totals aren't taken for the whole group's.
 */
const GroupToggle: React.FC<{ group: BudgetGroup }> = ({ group }) => {
  const Chevron = group.collapsed ? ChevronRight : ChevronDown;
  const partly = group.of !== undefined && group.items.length < group.of;
  return (
    <Flex minWidth="0" align="center" gap="3" wrap="wrap">
      <Button variant="ghost" highContrast color="gray" size="2" aria-expanded={!group.collapsed} onClick={group.toggle} className="font-bold tracking-[0.02em]">
        {group.title}
        <Chevron size={14} aria-hidden="true" className="text-[var(--gray-10)]" />
      </Button>
      {partly && (
        <Text color="gray" className="note-text whitespace-nowrap tabular-nums" data-budget-group-shown="">
          {`${group.items.length} of ${group.of}`}
        </Text>
      )}
    </Flex>
  );
};

/**
 * A group's header in the wide list: the button that folds it and its three totals, in the
 * rows' own columns. The button and the totals share one row, which is what a screen reader and
 * the tests read as the header's line.
 */
export const DesktopGroupHeader: React.FC<{ group: BudgetGroup }> = ({ group }) => {
  const remaining = styledAmount(group.totals.remaining);
  return (
    <Grid columns={BUDGET_COLUMNS} gap={BUDGET_COLUMN_GAP} align="center" px="20px" py="14px" className={GROUP_BAND} data-budget-group={group.key}>
      <GroupToggle group={group} />
      <Text as="p" size="2" weight="bold" align="right" className="tabular-nums">{plainAmount(group.totals.budget)}</Text>
      <Text as="p" size="2" weight="bold" align="right" className="tabular-nums">{plainAmount(group.totals.actual)}</Text>
      <Text as="p" size="2" weight="bold" align="right" className={cx('tabular-nums', remaining.className)}>{remaining.text}</Text>
      <span />
    </Grid>
  );
};

/** A group's header in the phone's list: the button that folds it, and what the group has left. */
export const MobileGroupHeader: React.FC<{ group: BudgetGroup }> = ({ group }) => {
  const remaining = styledAmount(group.totals.remaining);
  return (
    <Grid columns={BUDGET_PHONE_COLUMNS} gap="3" align="center" px="4" py="14px" className={GROUP_BAND} data-budget-group={group.key}>
      <GroupToggle group={group} />
      <Text as="p" size="2" weight="bold" align="right" className={cx('tabular-nums', remaining.className)}>{remaining.text}</Text>
    </Grid>
  );
};
