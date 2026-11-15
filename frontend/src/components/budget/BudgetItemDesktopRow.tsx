import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Flex, Grid, IconButton, Link, Text } from '@radix-ui/themes';
import { Activity, ArrowRightLeft } from 'lucide-react';
import type { BudgetPeriodItem } from '../../services/api';
import { cx } from '../templateStyles';
import BudgetItemRowMenu from './BudgetItemRowMenu';
import { BUDGET_COLUMNS, BUDGET_COLUMN_GAP, BudgetAmountField, BudgetItemBar, BudgetItemNotes, BudgetStatusWord } from './BudgetItemParts';
import { centsOf } from '../../utils/currency';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { budgetStatus, goalFigures, plainAmount, remainingOf, rowKind, statusKind, styledAmount, type BudgetStatus } from './budgetFigures';
import { itemViewHref, type BudgetRowActions } from './budgetRowActions';

/**
 * What a row shows of an item, whichever list it is in: its budget (with an edit not saved
 * yet), its Actual and Remaining, and its status. A goal's Actual is what it set aside, as a
 * size, and it has a status only once it is Funded (until then its target date says where it
 * stands); every other item's Actual is pre-signed, as the ledger has it.
 */
export function rowFigures(item: BudgetPeriodItem, actions: BudgetRowActions): {
  budget: number;
  actual: string;
  /** The Actual as the phone's line words it, before the Planned figure: "$82.50 spent of". */
  actualOf: string;
  remaining: { text: string; className: string };
  status: BudgetStatus;
  showStatus: boolean;
} {
  const budget = actions.edit.budgetOf(item);
  if (rowKind(item) === 'goal') {
    const goal = goalFigures(item, budget);
    return {
      budget,
      actual: goal.actual.text,
      actualOf: `${goal.actual.text} saved of`,
      remaining: goal.remaining,
      status: goal.status,
      showStatus: goal.status === 'funded',
    };
  }
  const actualCents = centsOf(item.calculated_actual);
  // An expense's spending is negative: the line says its size, and a net refund with its plus.
  const actualOf =
    rowKind(item) === 'income' ? `${plainAmount(item.calculated_actual)} received of`
      : actualCents > 0 ? `${ledgerMoney(actualCents / 100, { plusSign: true })} of`
        : `${ledgerMoney(Math.abs(actualCents) / 100)} spent of`;
  return {
    budget,
    actual: plainAmount(item.calculated_actual),
    actualOf,
    remaining: styledAmount(remainingOf(item)),
    status: budgetStatus(item.calculated_actual, budget, item.calculated_remaining, statusKind(item)),
    showStatus: true,
  };
}

/** The line a row is, in either list: padded to the card's edge, a soft rule under it, tinted under the pointer. */
export const BUDGET_ROW = 'row-hover border-b border-[var(--hairline-soft)]';

/**
 * One item's row in the wide Budget list, for an income source, a goal or an expense: its name
 * (the link to its page) and status, its three figures under their headings, its actions, and
 * its bar. Every row has Activity (its budget changes and its transactions this period); Move
 * money is an expense's, the only kind budget moves between, and opens in a popover on its button; a goal's menu has no Archive (its
 * own page retires it).
 */
const BudgetItemDesktopRow: React.FC<{ item: BudgetPeriodItem; actions: BudgetRowActions }> = ({ item, actions }) => {
  const { budget, actual, remaining, status, showStatus } = rowFigures(item, actions);
  const kind = rowKind(item);
  const { transferPopover } = actions;
  // Move money opens in a popover on this button where the page has one, else the page's dialog.
  const transferButton = (
    <IconButton
      variant="ghost"
      color="gray"
      size="2"
      aria-label="Transfer money"
      title="Move money"
      {...(transferPopover ? {} : { onClick: () => actions.transfer(item) })}
    >
      <ArrowRightLeft size={15} />
    </IconButton>
  );
  return (
    <Flex direction="column" gap="2" px="20px" py="13px" className={BUDGET_ROW} data-budget-row={kind}>
      <Grid columns={BUDGET_COLUMNS} gap={BUDGET_COLUMN_GAP} align="center" minHeight="28px">
        <Flex align="center" wrap="wrap" gapX="10px" gapY="1" minWidth="0">
          <Link asChild size="2" weight="medium" underline="hover" color="gray" highContrast>
            <RouterLink to={itemViewHref(item)}>{item.budget_item_name}</RouterLink>
          </Link>
          {showStatus && <BudgetStatusWord status={status} item={item} />}
          <BudgetItemNotes item={item} />
        </Flex>
        <Flex justify="end" minWidth="0">
          <BudgetAmountField item={item} edit={actions.edit} fieldId={`budget-${item.uuid}`} readOnly={actions.readOnly === true} />
        </Flex>
        <Text as="p" size="2" align="right" className="tabular-nums">{actual}</Text>
        <Text as="p" size="2" weight="medium" align="right" className={cx('tabular-nums', remaining.className)}>{remaining.text}</Text>
        <Flex align="center" justify="end" gap="3">
          {kind === 'expense' && !actions.readOnly && (transferPopover ? transferPopover(item, transferButton) : transferButton)}
          <IconButton variant="ghost" color="gray" size="2" aria-label="View activity" title="Activity" onClick={() => actions.activity(item)}>
            <Activity size={15} />
          </IconButton>
          <BudgetItemRowMenu
            onView={() => actions.view(item)}
            onEdit={() => actions.editItem(item)}
            onRetire={kind === 'goal' || actions.readOnly ? undefined : () => actions.retire(item)}
          />
        </Flex>
      </Grid>
      <BudgetItemBar item={item} budget={budget} status={status} />
    </Flex>
  );
};

export default BudgetItemDesktopRow;
