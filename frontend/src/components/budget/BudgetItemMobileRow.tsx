import React from 'react';
import { Checkbox, Flex, Grid, Text } from '@radix-ui/themes';
import type { BudgetPeriodItem } from '../../services/api';
import StretchedLink, { ABOVE_STRETCHED_LINK } from '../StretchedLink';
import { cx } from '../templateStyles';
import BudgetItemRowMenu from './BudgetItemRowMenu';
import { BUDGET_PHONE_COLUMNS, BudgetAmountField, BudgetItemBar, BudgetItemNotes, BudgetStatusWord, NoLongerMatches } from './BudgetItemParts';
import { BUDGET_ROW, rowFigures } from './BudgetItemDesktopRow';
import { rowKind } from './budgetFigures';
import { itemViewHref, type BudgetRowActions } from './budgetRowActions';

/**
 * One item's row in the phone's Budget list: its name and status, what it has left, its bar,
 * then its Actual of its Planned (the Planned figure opens for editing in place). Its name is a
 * link stretched over the row, so a tap anywhere on it, and the keyboard, open the item, while
 * its budget and its menu stay above the link. The menu also holds Activity and, for an
 * expense, Move money, which the wide list has as buttons.
 */
const BudgetItemMobileRow: React.FC<{ item: BudgetPeriodItem; actions: BudgetRowActions }> = ({ item, actions }) => {
  const { budget, actualOf, remaining, status } = rowFigures(item, actions);
  const kind = rowKind(item);
  const expense = kind === 'expense';
  return (
    <Flex direction="column" gap="2" px="4" py="13px" position="relative" className={BUDGET_ROW} data-budget-row={kind}>
      <Grid columns={BUDGET_PHONE_COLUMNS} gap="3" align="center">
        <Flex align="center" wrap="wrap" gapX="10px" gapY="1" minWidth="0">
          {actions.select && (
            <Flex className={ABOVE_STRETCHED_LINK}>
              <Checkbox aria-label={`Select ${item.budget_item_name}`} checked={actions.select.isSelected(item)} onCheckedChange={() => actions.select?.toggle(item)} />
            </Flex>
          )}
          <StretchedLink to={itemViewHref(item)} className="text-[length:var(--font-size-2)] leading-[var(--line-height-2)] font-semibold text-[var(--gray-12)]">
            {item.budget_item_name}
          </StretchedLink>
          <BudgetStatusWord status={status} item={item} />
          <BudgetItemNotes item={item} />
          {actions.noLongerMatches?.(item) && <NoLongerMatches />}
        </Flex>
        <Flex align="center" gap="3">
          <Text size="2" weight="medium" className={cx('tabular-nums', remaining.className)}>{remaining.text}</Text>
          <Flex className={ABOVE_STRETCHED_LINK}>
            <BudgetItemRowMenu
              onView={() => actions.view(item)}
              onEdit={() => actions.editItem(item)}
              onRetire={actions.readOnly ? undefined : () => actions.retire(item)}
              onTransfer={expense && !actions.readOnly ? () => actions.transfer(item) : undefined}
              onActivity={() => actions.activity(item)}
            />
          </Flex>
        </Flex>
      </Grid>
      <BudgetItemBar item={item} budget={budget} status={status} />
      <Flex align="center" gap="1" wrap="wrap">
        <Text color="gray" className="note-text tabular-nums">{actualOf}</Text>
        {/* A flex box, so the ghost button sits on the text's line (a block's line box would raise it). */}
        <Flex align="center" className={ABOVE_STRETCHED_LINK}>
          <BudgetAmountField item={item} edit={actions.edit} fieldId={`budget-mobile-${item.uuid}`} inline readOnly={actions.readOnly === true} />
        </Flex>
      </Flex>
    </Flex>
  );
};

export default BudgetItemMobileRow;
