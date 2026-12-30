import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Checkbox, ContextMenu, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import { MoreHorizontal, Pencil } from 'lucide-react';
import { rowClick } from '../StretchedLink';
import { Money } from '../LedgerMoneyFormat';
import { SMALL_TEXT, cx } from '../templateStyles';
import { isLockedByClosedPeriod, isReviewed, rowLabel, selectLabel, type TransactionRowViewProps } from './transactionRows';
import { CURRENT_ROW_MARK, useCurrentRowProps } from './currentRow';
import {
  AmountText,
  AssignChip,
  Assignee,
  BudgetItemLabel,
  CategoryLabel,
  EmptyMark,
  LockMark,
  ChatChip,
  PayeeLink,
  ReviewToggle,
  RowDate,
  SplitOfLink,
  StatusBadge,
  TagIcons,
  TypeBadge,
} from './TransactionCells';
import { ActivityBadge } from './TransactionActivityField';
import { TaxTypeBadge } from './TransactionTaxTypeField';

interface TransactionTableRowProps extends TransactionRowViewProps {
  /** The row's right-click menu (a ContextMenu.Content). */
  menu: React.ReactNode;
  /** The class of the columns a narrow card leaves out (Type, Status). */
  optional: string;
}

/** A cell that takes the width its content needs, on one line. */
const TIGHT = 'whitespace-nowrap';
/** A cell that shares the spare width and cuts its text short (the `max-width: 0` of an auto-layout table). */
const FLUID = { maxWidth: '0px' } as const;

/**
 * A desktop row: select, review circle, date, payee over account, type, budget item over
 * period, category (its name over the categories above it), tags (and a padlock on a row a
 * closed budget period locks), assignee, status, amount, then Edit and More. A click on the row opens the
 * transaction, as the payee's link does for the keyboard; the right-click menu offers the same
 * quick actions as the More button.
 */
const TransactionTableRow: React.FC<TransactionTableRowProps> = ({
  transaction,
  lookups,
  showCheckboxes,
  showAccount,
  showBalance,
  selected,
  onSelect,
  onEdit,
  onOpenActions,
  onToggleReviewed,
  hrefFor,
  chatFor,
  menu,
  optional,
}) => {
  const navigate = useNavigate();
  const href = hrefFor(transaction);
  const accountName = showAccount ? lookups.accountName(transaction) : null;
  const chat = chatFor(transaction);
  const hasTags = !!transaction.tags && transaction.tags.length > 0;
  // A task nobody has taken: the row offers to assign it.
  const canAssign = !transaction.assigned_to && !isReviewed(transaction);
  const locked = isLockedByClosedPeriod(transaction);
  // The row the page's keyboard is on (Tasks), if this is it.
  const current = useCurrentRowProps(transaction.uuid);
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger>
        <Table.Row
          align="center"
          onClick={rowClick(() => navigate(href))}
          className={cx('row-hover transition-colors cursor-pointer data-[selected]:bg-[var(--accent-2)]', CURRENT_ROW_MARK)}
          {...(selected ? { 'data-selected': '' } : {})}
          {...current}
        >
          {showCheckboxes && (
            <Table.Cell className={TIGHT}>
              <Flex align="center">
                <Checkbox
                  aria-label={selectLabel(transaction)}
                  checked={selected}
                  onCheckedChange={() => onSelect?.(transaction.uuid)}
                />
              </Flex>
            </Table.Cell>
          )}
          <Table.Cell className={TIGHT}>
            <ReviewToggle transaction={transaction} onToggle={onToggleReviewed} />
          </Table.Cell>
          <Table.Cell className={TIGHT}>
            <Text size="2" color="gray">
              <RowDate date={transaction.transaction_date} />
            </Text>
          </Table.Cell>
          <Table.RowHeaderCell {...FLUID}>
            <Flex direction="column" minWidth="0">
              <PayeeLink transaction={transaction} to={href} />
              <SplitOfLink transaction={transaction} hrefFor={hrefFor} />
              {accountName && (
                <Text as="span" color="gray" truncate className={SMALL_TEXT}>
                  {accountName}
                </Text>
              )}
            </Flex>
          </Table.RowHeaderCell>
          <Table.Cell className={cx(TIGHT, optional)}>
            <Flex direction="column" align="start" gap="1">
              <TypeBadge type={transaction.type} />
              <ActivityBadge transaction={transaction} />
              <TaxTypeBadge transaction={transaction} />
            </Flex>
          </Table.Cell>
          <Table.Cell {...FLUID}>
            <BudgetItemLabel transaction={transaction} periodName={lookups.budgetPeriodShortName(transaction)} />
          </Table.Cell>
          <Table.Cell {...FLUID} className={optional}>
            <CategoryLabel transaction={transaction} />
          </Table.Cell>
          <Table.Cell className={TIGHT}>
            <Flex gap="6px" align="center">
              <LockMark transaction={transaction} />
              <TagIcons tags={transaction.tags} />
              {chat && <ChatChip transaction={transaction} chat={chat} />}
              {canAssign && <AssignChip transaction={transaction} onAssign={(opener) => onOpenActions(transaction, opener, 'assignUser')} />}
              {!hasTags && !chat && !canAssign && !locked && <EmptyMark />}
            </Flex>
          </Table.Cell>
          <Table.Cell className={TIGHT}>
            <Assignee user={lookups.assignedUser(transaction)} />
          </Table.Cell>
          <Table.Cell className={cx(TIGHT, optional)}>
            <StatusBadge status={transaction.status} />
          </Table.Cell>
          <Table.Cell justify="end" className={TIGHT}>
            <AmountText transaction={transaction} className="font-semibold" />
          </Table.Cell>
          {showBalance && (
            <Table.Cell justify="end" className={TIGHT}>
              <Money amount={lookups.runningBalance(transaction)} tone="negative" />
            </Table.Cell>
          )}
          <Table.Cell justify="end" className={TIGHT}>
            {/* Each ghost button in a 28px box: a ghost button's own margins are negative, and two would overlap. */}
            <Flex gap="2px" align="center" justify="end">
              <Flex align="center" justify="center" width="28px" height="28px" flexShrink="0">
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="2"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit(transaction);
                  }}
                  title="Edit transaction"
                  aria-label={`Edit ${rowLabel(transaction)}`}
                >
                  <Pencil size={15} aria-hidden="true" />
                </IconButton>
              </Flex>
              {/* The right-click menu's actions, for the keyboard (and anyone without a right button). */}
              <Flex align="center" justify="center" width="28px" height="28px" flexShrink="0">
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="2"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenActions(transaction, e.currentTarget);
                  }}
                  title="Quick actions"
                  aria-label={`Quick actions for ${rowLabel(transaction)}`}
                  aria-haspopup="dialog"
                >
                  <MoreHorizontal size={16} aria-hidden="true" />
                </IconButton>
              </Flex>
            </Flex>
          </Table.Cell>
        </Table.Row>
      </ContextMenu.Trigger>
      {menu}
    </ContextMenu.Root>
  );
};

export default TransactionTableRow;
