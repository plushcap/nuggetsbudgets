import React from 'react';
import { Button } from '@radix-ui/themes';
import { transactionReviewStatus, transactionType } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import EmptyState from '../components/EmptyState';
import TransactionListCard from '../components/transactions/TransactionListCard';
import TransactionPageActions from '../components/transactions/TransactionPageActions';
import type { TransactionFilters, TransactionFilterViews } from '../components/SharedTransactionFilter';
import { useOpenTransactionEdit } from '../hooks/useOpenTransactionEdit';
import { useTransactionListPage } from '../hooks/useTransactionListPage';

/** The views before the search box: presets of the review-status and type filters. */
const VIEWS = [
  { value: 'all', label: 'All', filters: { reviewStatus: 'all', transactionType: 'all' } },
  { value: 'unreviewed', label: 'Needs review', filters: { reviewStatus: transactionReviewStatus.enum['needs review'], transactionType: 'all' } },
  { value: 'expenses', label: 'Expenses', filters: { reviewStatus: 'all', transactionType: transactionType.enum.expense } },
  { value: 'transfers', label: 'Transfers', filters: { reviewStatus: 'all', transactionType: transactionType.enum.transfer } },
] as const satisfies readonly { value: string; label: string; filters: TransactionFilters }[];

/** The view the filters make, or null when they make none of them (a flagged review status, an income type). */
const viewOf = (filters: TransactionFilters): string | null =>
  VIEWS.find(
    (view) =>
      view.filters.reviewStatus === (filters.reviewStatus || 'all') && view.filters.transactionType === (filters.transactionType || 'all'),
  )?.value ?? null;

/**
 * Transactions: every transaction of the ledger, with its filters always in sight. The filters,
 * the page and the page size are in the address, so a reload or a shared link opens the same list.
 */
const TransactionsPage: React.FC = () => {
  const openEdit = useOpenTransactionEdit();
  const list = useTransactionListPage({ pageSizeStorageKey: 'transactionsPage_pageSize' });

  const views: TransactionFilterViews = {
    label: 'View',
    options: VIEWS,
    value: viewOf(list.filters),
    filtersFor: (value) => VIEWS.find((view) => view.value === value)?.filters ?? {},
  };

  const counted = list.loading ? null : `${list.total.toLocaleString()} ${list.filtered ? 'matching' : list.total === 1 ? 'transaction' : 'transactions'}`;
  const accountCount = list.accounts.length;

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', counted)}
        title="Transactions"
        subtitle={
          accountCount > 1 ? `Every transaction across all ${accountCount} accounts.` : 'Every transaction in the ledger.'
        }
        actions={<TransactionPageActions accounts={list.accounts} accountId={list.filters.accountId} from="/transactions" />}
      />
      <PageStack roomy>
        <TransactionListCard
          list={list}
          views={views}
          label="Transactions"
          itemLabel="transactions"
          onTransactionClick={openEdit}
          emptyState={
            list.filtered ? (
              <EmptyState
                bare
                level="none"
                title="No transactions match these filters"
                description="Try another view, a wider period, or fewer filters."
                action={
                  <Button variant="soft" color="gray" onClick={() => list.setFilters(list.defaultFilters)}>
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <EmptyState bare level="none" title="No transactions yet" description="Add one to an account, or connect a bank to bring them in." />
            )
          }
        />
      </PageStack>
    </PageContainer>
  );
};

export default TransactionsPage;
