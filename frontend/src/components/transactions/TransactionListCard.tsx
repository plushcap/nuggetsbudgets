import React from 'react';
import { Button } from '@radix-ui/themes';
import type { Transaction } from '../../services/api';
import type { TransactionListPage } from '../../hooks/useTransactionListPage';
import { TRANSACTION_PAGE_SIZES } from '../../hooks/useTransactionPageSize';
import RadixTransactionTable from '../RadixTransactionTable';
import SharedTransactionFilter, {
  type SharedTransactionFilterProps,
  type TransactionFilters,
  type TransactionFilterViews,
} from '../SharedTransactionFilter';
import SharedPagination from '../SharedPagination';
import EmptyState from '../EmptyState';

interface TransactionListCardProps {
  /** The page's list (useTransactionListPage). */
  list: TransactionListPage;
  /** The views before the search box (Tasks: Mine and unassigned · Unassigned · Everyone); none for a page with its views above the card. */
  views?: TransactionFilterViews | undefined;
  /** The filters a view chosen above the card stands for (SharedTransactionFilter's `viewKeys`). */
  viewKeys?: readonly (keyof TransactionFilters)[] | undefined;
  /** Which filters the bar offers; all of them unless given. */
  showFilters?: NonNullable<SharedTransactionFilterProps['showFilters']>;
  /** What the pager counts ("transactions", "tasks"). */
  itemLabel: string;
  /** The card's name for a screen reader. */
  label: string;
  /** What the list says when it has nothing to show (an `EmptyState bare`). */
  emptyState: React.ReactNode;
  /** Opens a transaction to edit it (the row's Edit button). */
  onTransactionClick: (transaction: Transaction) => void;
}

const EVERY_FILTER = {
  search: true,
  reviewStatus: true,
  dateRange: true,
  transactionType: true,
  budgetPeriod: true,
  budgetItem: true,
  amountRange: true,
  uncategorized: true,
};

/**
 * The card the Transactions and Tasks pages share: the views and the search box, the row of
 * filters (with the bulk actions at its end while rows are selected), the transactions, and
 * the pager with its page size.
 */
const TransactionListCard: React.FC<TransactionListCardProps> = ({
  list,
  views,
  viewKeys,
  showFilters = EVERY_FILTER,
  itemLabel,
  label,
  emptyState,
  onTransactionClick,
}) => (
  <RadixTransactionTable
    label={label}
    transactions={list.transactions}
    loading={list.loading}
    selectedTransactions={list.selected}
    onTransactionSelect={list.toggleSelected}
    onSelectAll={list.toggleAll}
    onClearSelection={list.clearSelection}
    onTransactionClick={onTransactionClick}
    budgetPeriods={list.budgetPeriods}
    users={list.users}
    accounts={list.accounts}
    budgetItems={list.budgetItems}
    showCheckboxes={true}
    showAccount={true}
    showBalance={false}
    openNotes={list.openNotes}
    toolbar={(bulkActions) => (
      <SharedTransactionFilter
        variant="toolbar"
        filters={list.filters}
        onFiltersChange={list.setFilters}
        defaultFilters={list.defaultFilters}
        budgetPeriods={list.budgetPeriods}
        budgetItems={list.budgetItems}
        accounts={list.accounts}
        users={list.users}
        currentUserId={list.currentUserId}
        loading={list.loading}
        showFilters={showFilters}
        {...(views ? { views } : {})}
        {...(viewKeys ? { viewKeys } : {})}
        actions={bulkActions}
      />
    )}
    footer={
      !list.loading && list.transactions.length > 0 ? (
        <SharedPagination
          variant="footer"
          currentPage={list.page}
          totalPages={list.totalPages}
          totalItems={list.total}
          itemsPerPage={list.pageSize}
          onPageChange={list.setPage}
          onItemsPerPageChange={list.setPageSize}
          pageSizeOptions={TRANSACTION_PAGE_SIZES}
          itemLabel={itemLabel}
        />
      ) : undefined
    }
    emptyState={
      list.failed ? (
        <EmptyState
          bare
          level="none"
          title={`The ${itemLabel} couldn’t be loaded`}
          description="Check your connection and try again."
          action={
            <Button variant="soft" color="gray" onClick={list.retry}>
              Try again
            </Button>
          }
        />
      ) : (
        emptyState
      )
    }
  />
);

export default TransactionListCard;
