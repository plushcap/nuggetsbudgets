import React from 'react';
import { Badge, Button, Checkbox, Flex, IconButton, Text } from '@radix-ui/themes';
import { MoreHorizontal, Pencil } from 'lucide-react';
import { Money } from '../LedgerMoneyFormat';
import { SMALL_TEXT, cx } from '../templateStyles';
import { isFlagged, isLockedByClosedPeriod, isReviewed, rowLabel, selectLabel, type TransactionRowViewProps } from './transactionRows';
import { CURRENT_ROW_MARK, useCurrentRowProps } from './currentRow';
import {
  AmountText,
  AssignChip,
  Assignee,
  BudgetItemLabel,
  CategoryLabel,
  LockMark,
  ChatChip,
  PayeeLink,
  ReviewToggle,
  RowDate,
  SplitOfLink,
  StatusBadge,
  TagBadges,
  TypeBadge,
} from './TransactionCells';
import { ActivityBadge } from './TransactionActivityField';
import { TaxTypeBadge } from './TransactionTaxTypeField';

/**
 * A transaction on a phone: a row of the list's card. The payee (a link to the transaction) and
 * the amount, the date and account, the budget item and period, then who has it and its
 * actions: "Mark reviewed" while it waits for a review (on a row a closed budget period locks,
 * a padlock and "Closed" by its review status instead), Edit, and More, which opens the quick
 * actions. There is intentionally no long-press gesture, which used to fire by accident while
 * scrolling.
 */
const TransactionCard: React.FC<TransactionRowViewProps> = ({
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
}) => {
  const href = hrefFor(transaction);
  const accountName = showAccount ? lookups.accountName(transaction) : null;
  const chat = chatFor(transaction);
  const hasTags = !!transaction.tags && transaction.tags.length > 0;
  // The row the page's keyboard is on (Tasks), if this is it.
  const current = useCurrentRowProps(transaction.uuid);
  return (
    <Flex
      direction="column"
      gap="6px"
      px="4"
      py="14px"
      className={cx('border-b border-[var(--hairline-soft)] last:border-b-0', selected && 'bg-[var(--accent-2)]', CURRENT_ROW_MARK)}
      data-transaction-row=""
      {...current}
    >
      {/* Payee and amount */}
      <Flex justify="between" align="center" gap="3">
        <Flex align="center" gap="2" minWidth="0">
          {showCheckboxes && (
            <Checkbox
              aria-label={selectLabel(transaction)}
              checked={selected}
              onCheckedChange={() => onSelect?.(transaction.uuid)}
            />
          )}
          <PayeeLink transaction={transaction} to={href} />
        </Flex>
        <Text as="span" size="2" weight="bold">
          <AmountText transaction={transaction} />
        </Text>
      </Flex>

      <SplitOfLink transaction={transaction} hrefFor={hrefFor} />

      {/* Date and account; type */}
      <Flex justify="between" align="center" gap="2">
        <Text as="span" color="gray" truncate className={SMALL_TEXT}>
          <RowDate date={transaction.transaction_date} />
          {accountName && ` · ${accountName}`}
        </Text>
        <Flex align="center" gap="1" flexShrink="0">
          {isFlagged(transaction) && (
            <Badge color="red" variant="soft" size="1">
              Flagged
            </Badge>
          )}
          <TypeBadge type={transaction.type} />
          <ActivityBadge transaction={transaction} />
          <TaxTypeBadge transaction={transaction} />
        </Flex>
      </Flex>

      {/* Budget item and period; the bank's status */}
      <Flex justify="between" align="center" gap="2">
        <BudgetItemLabel transaction={transaction} periodName={lookups.budgetPeriodShortName(transaction)} inline />
        <StatusBadge status={transaction.status} />
      </Flex>

      {/* Its category, by its path */}
      {!transaction.is_split_parent && transaction.category_name && <CategoryLabel transaction={transaction} inline />}

      {showBalance && (
        <Flex justify="between" align="center" gap="2">
          <Text as="span" color="gray" className={SMALL_TEXT}>
            Balance
          </Text>
          <Money amount={lookups.runningBalance(transaction)} tone="negative" className="note-text font-semibold" />
        </Flex>
      )}

      {hasTags && (
        <Flex gap="1" wrap="wrap" align="center">
          <TagBadges tags={transaction.tags ?? []} />
        </Flex>
      )}

      {/* Who has it; review, edit and more */}
      <Flex justify="between" align="center" gap="2">
        <Flex gap="6px" align="center">
          <Assignee user={lookups.assignedUser(transaction)} />
          {chat && <ChatChip transaction={transaction} chat={chat} />}
          {!transaction.assigned_to && !isReviewed(transaction) && (
            <AssignChip transaction={transaction} onAssign={(opener) => onOpenActions(transaction, opener, 'assignUser')} />
          )}
        </Flex>
        <Flex gap="1" align="center">
          <LockMark transaction={transaction} label />
          {isReviewed(transaction) || isLockedByClosedPeriod(transaction) ? (
            <ReviewToggle transaction={transaction} onToggle={onToggleReviewed} />
          ) : (
            <Button
              variant="soft"
              color="gold"
              size="3"
              onClick={(e) => {
                e.stopPropagation();
                onToggleReviewed(transaction);
              }}
              aria-label={`Mark reviewed: ${rowLabel(transaction)}`}
            >
              Mark reviewed
            </Button>
          )}
          {/* Each ghost button in a 40px box (a ghost button's own margins are negative). */}
          <Flex align="center" justify="center" width="40px" height="40px" flexShrink="0">
            <IconButton
              variant="ghost"
              color="gray"
              size="3"
              onClick={(e) => {
                e.stopPropagation();
                onEdit(transaction);
              }}
              aria-label={`Edit ${rowLabel(transaction)}`}
            >
              <Pencil size={16} aria-hidden="true" />
            </IconButton>
          </Flex>
          <Flex align="center" justify="center" width="40px" height="40px" flexShrink="0">
            <IconButton
              variant="ghost"
              color="gray"
              size="3"
              onClick={(e) => {
                e.stopPropagation();
                onOpenActions(transaction, e.currentTarget);
              }}
              aria-label={`Quick actions for ${rowLabel(transaction)}`}
              aria-haspopup="dialog"
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </IconButton>
          </Flex>
        </Flex>
      </Flex>
    </Flex>
  );
};

export default TransactionCard;
