import React from 'react';
import { useLocation } from 'react-router-dom';
import { Box, Flex } from '@radix-ui/themes';
import type { Transaction, BudgetPeriod, User as UserType, Account, BudgetItem } from '../services/api';
import { useTransactionQuickActions } from '../hooks/useTransactionQuickActions';
import { useTransactionActionsSheet } from '../hooks/useTransactionActionsSheet';
import { useTransactionTableReferenceData } from '../hooks/useTransactionTableReferenceData';
import { useOpenTransactionEdit } from '../hooks/useOpenTransactionEdit';
import { transactionRowLookups, type TransactionChatMark, type TransactionRowViewProps } from './transactions/transactionRows';
import TransactionTableDesktop from './transactions/TransactionTableDesktop';
import TransactionRowContextMenu from './transactions/TransactionRowContextMenu';
import TransactionCard from './transactions/TransactionCard';
import TransactionActionsDialog from './transactions/TransactionActionsDialog';
import TransactionBulkBar from './transactions/TransactionBulkBar';
import TableCard from './TableCard';
import EmptyState from './EmptyState';
import { cx } from './templateStyles';

export type { TransactionChatMark } from './transactions/transactionRows';

export interface RadixTransactionTableProps {
  transactions: Transaction[];
  loading?: boolean | undefined;
  selectedTransactions?: Set<string> | undefined;
  onTransactionSelect?: ((uuid: string) => void) | undefined;
  onSelectAll?: (() => void) | undefined;
  /** Opens a transaction to edit it (the row's Edit button); the transaction's edit page without one. */
  onTransactionClick?: ((transaction: Transaction) => void) | undefined;
  budgetPeriods?: BudgetPeriod[] | undefined;
  users?: UserType[] | undefined;
  accounts?: Account[] | undefined; // For showing account names on transaction pages
  budgetItems?: BudgetItem[] | undefined; // For budget item context menu
  showCheckboxes?: boolean | undefined;
  showAccount?: boolean | undefined; // Show the account under the payee (for transaction pages with multiple accounts)
  showBalance?: boolean | undefined; // Show running balance column (for account detail pages)
  accountBalance?: number | undefined; // Current account balance for running balance calculation
  /** Called after a quick action saves. The lists that use React Query refresh on their own. */
  onTransactionUpdated?: (() => void) | undefined;
  /**
   * Rows of filters inside the card, above the column headings (`SharedTransactionFilter`).
   * As a function it is given the bulk-action bar (null while nothing is
   * selected) to place itself, at the end of its filter row; otherwise the bar gets a row of its own.
   */
  toolbar?: React.ReactNode | ((bulkActions: React.ReactNode) => React.ReactNode) | undefined;
  /** Under the rows, inside the card: `<SharedPagination variant="footer" … />`. */
  footer?: React.ReactNode | undefined;
  /** The card's name for a screen reader ("Transactions" without one). */
  label?: string | undefined;
  /** Shown in place of "No transactions found" when there are none (an `EmptyState bare`). */
  emptyState?: React.ReactNode | undefined;
  /** The open conversations about the transactions shown, by transaction uuid: a row with any gets a link to the latest. */
  openChats?: ReadonlyMap<string, TransactionChatMark> | undefined;
  /** Called to clear the selection after a bulk action; without it each selected row is toggled off. */
  onClearSelection?: (() => void) | undefined;
}

// Nothing selected (never changed: the page passes its own set to select)
const NO_SELECTION = new Set<string>();
const NO_CHATS: ReadonlyMap<string, TransactionChatMark> = new Map();

/**
 * Which of the two lists shows: the table from the width of its narrowest form
 * (TransactionTableDesktop's: 752px, 852px with a balance column), the phone rows under it.
 */
const FIT = {
  plain: { table: 'hidden @min-[752px]:block', rows: '@min-[752px]:hidden' },
  balance: { table: 'hidden @min-[852px]:block', rows: '@min-[852px]:hidden' },
} as const;

/** A placeholder row while the list loads: the height of a row, pulsing. */
const SKELETON_ROWS = ['a', 'b', 'c', 'd', 'e', 'f'] as const;

/**
 * A list of transactions in one card: a table on a desktop (with a right-click menu of quick
 * actions and a button that opens them), compact rows on a phone, the bar of bulk actions while
 * any row is selected, and the quick-actions sheet both open. A page may put its filters above
 * the rows (`toolbar`) and its pager under them (`footer`). Its parts are in
 * components/transactions/; the quick actions are useTransactionQuickActions', the same on every
 * page.
 */
const RadixTransactionTable: React.FC<RadixTransactionTableProps> = ({
  transactions,
  loading = false,
  selectedTransactions = NO_SELECTION,
  onTransactionSelect,
  onSelectAll,
  onTransactionClick,
  budgetPeriods: budgetPeriodsProps = [],
  users: usersProps = [],
  accounts = [],
  budgetItems: budgetItemsProps = [],
  showCheckboxes = true,
  showAccount = false,
  showBalance = false,
  onTransactionUpdated,
  toolbar,
  footer,
  label = 'Transactions',
  emptyState,
  openChats = NO_CHATS,
  onClearSelection,
}) => {
  const location = useLocation();
  const openEdit = useOpenTransactionEdit();
  // Reference data, fetched only when the page didn't pass it.
  const { budgetPeriods, users, budgetItems, allTags, activeTags } = useTransactionTableReferenceData({
    budgetPeriods: budgetPeriodsProps,
    users: usersProps,
    budgetItems: budgetItemsProps,
  });
  const actions = useTransactionQuickActions({ budgetPeriods, budgetItems, users, tags: allTags }, onTransactionUpdated);
  const sheet = useTransactionActionsSheet(actions);

  const selectedRows = showCheckboxes ? transactions.filter((transaction) => selectedTransactions.has(transaction.uuid)) : [];
  const clearSelection = () => {
    if (onClearSelection) onClearSelection();
    else selectedRows.forEach((transaction) => onTransactionSelect?.(transaction.uuid));
  };
  const lists = { budgetPeriods, budgetItems, users, tags: activeTags };
  const bulkActions =
    !loading && selectedRows.length > 0 ? (
      <TransactionBulkBar
        selected={selectedRows}
        budgetPeriods={budgetPeriods}
        budgetItems={budgetItems}
        users={users}
        tags={activeTags}
        onDone={clearSelection}
        onUpdated={onTransactionUpdated}
      />
    ) : null;
  const toolbarRows =
    typeof toolbar === 'function' ? (
      toolbar(bulkActions)
    ) : (
      <>
        {toolbar}
        {bulkActions && (
          <Box px="4" py="10px" className="border-b border-[var(--hairline)] bg-[var(--surface-subtle)]" data-bulk-row="">
            {bulkActions}
          </Box>
        )}
      </>
    );

  // Back from the transaction's page to this list, as it is now (its filters and page are in the address).
  const returnTo = encodeURIComponent(location.pathname + location.search);
  const rowProps: Omit<TransactionRowViewProps, 'transaction' | 'selected'> = {
    lookups: transactionRowLookups({ users, budgetPeriods, accounts, showBalance }),
    showCheckboxes,
    showAccount,
    showBalance,
    onSelect: onTransactionSelect,
    onEdit: (transaction: Transaction) => (onTransactionClick ? onTransactionClick(transaction) : openEdit(transaction)),
    onOpenActions: sheet.openFor,
    onToggleReviewed: (transaction: Transaction) => void actions.toggleReviewed(transaction),
    hrefFor: (transaction: { uuid: string }) => `/transactions/${transaction.uuid}?returnTo=${returnTo}`,
    chatFor: (transaction: Transaction) => openChats.get(transaction.uuid) ?? null,
  };

  const fit = FIT[showBalance ? 'balance' : 'plain'];
  const body = loading ? (
    <Flex direction="column" className="animate-pulse" aria-busy="true" aria-label="Loading transactions">
      {SKELETON_ROWS.map((row) => (
        <Flex key={row} align="center" gap="3" px="4" height="67px" className="border-b border-[var(--hairline-soft)]">
          <Box width="26px" height="26px" flexShrink="0" className="rounded-full bg-[var(--gray-3)]" />
          <Box flexGrow="1" height="14px" className="rounded-[var(--radius-2)] bg-[var(--gray-3)]" />
          <Box width="84px" height="14px" flexShrink="0" className="rounded-[var(--radius-2)] bg-[var(--gray-3)]" />
        </Flex>
      ))}
    </Flex>
  ) : transactions.length === 0 ? (
    (emptyState ?? <EmptyState bare level="none" title="No transactions found" />)
  ) : (
    // The card's own width decides between the table and the phone rows, not the window's: a
    // tablet, or a window beside the sidebar, gets the rows rather than a table cut off at its amount.
    <Box className="@container">
      {/* The table, where the card holds its narrowest form */}
      <Box className={fit.table}>
        <TransactionTableDesktop
          {...rowProps}
          transactions={transactions}
          selectedTransactions={selectedTransactions}
          onSelectAll={onSelectAll}
          hasFooter={!!footer}
          menuFor={(transaction) => <TransactionRowContextMenu transaction={transaction} actions={actions} {...lists} />}
        />
      </Box>

      {/* Phone rows, in a narrower card */}
      <Flex direction="column" className={cx(fit.rows, !!footer && 'border-b border-[var(--hairline-soft)]')}>
        {transactions.map((transaction) => (
          <TransactionCard
            key={transaction.id}
            {...rowProps}
            transaction={transaction}
            selected={selectedTransactions.has(transaction.uuid)}
          />
        ))}
      </Flex>
    </Box>
  );

  return (
    <>
      <TableCard label={label} toolbar={toolbarRows} footer={footer} empty={body} />
      <TransactionActionsDialog sheet={sheet} actions={actions} {...lists} onEdit={rowProps.onEdit} />
    </>
  );
};

export default RadixTransactionTable;
