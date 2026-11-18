import React, { useEffect, useMemo, useState } from 'react';
import { Button } from '@radix-ui/themes';
import { transactionReviewStatus, transactionType } from '@nuggets/shared';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import { ViewTabs, type ParamTab } from '../components/TabNav';
import TransactionListCard from '../components/transactions/TransactionListCard';
import TransactionPageActions from '../components/transactions/TransactionPageActions';
import type { TransactionFilters } from '../components/SharedTransactionFilter';
import { useOpenTransactionEdit } from '../hooks/useOpenTransactionEdit';
import { useTransactionListPage } from '../hooks/useTransactionListPage';
import { readStored, writeStored } from '../utils/storage';

/** The filters a view is made of. Every view sets all of them; the others (search, period, dates, …) stay as they are. */
const VIEW_KEYS = ['reviewStatus', 'transactionType', 'uncategorized', 'accountId'] as const satisfies readonly (keyof TransactionFilters)[];
interface ViewFilters {
  reviewStatus: NonNullable<TransactionFilters['reviewStatus']>;
  transactionType: NonNullable<TransactionFilters['transactionType']>;
  uncategorized: boolean;
  accountId: number | null;
}

const NO_VIEW: ViewFilters = { reviewStatus: 'all', transactionType: 'all', uncategorized: false, accountId: null };

interface View extends ParamTab {
  filters: ViewFilters;
}

/** The views every ledger has: presets of the list's own filters, nothing stored. */
const VIEWS: readonly View[] = [
  { value: 'all', label: 'All', filters: NO_VIEW },
  { value: 'unreviewed', label: 'Needs review', filters: { ...NO_VIEW, reviewStatus: transactionReviewStatus.enum['needs review'] } },
  { value: 'uncategorized', label: 'Uncategorized', filters: { ...NO_VIEW, uncategorized: true } },
  { value: 'expenses', label: 'Expenses', filters: { ...NO_VIEW, transactionType: transactionType.enum.expense } },
  { value: 'transfers', label: 'Transfers', filters: { ...NO_VIEW, transactionType: transactionType.enum.transfer } },
];

/** The view of one account, named for it: the last tab, while there is an account to show. */
const ACCOUNT_VIEW = 'account';

/** The filters' own values for a view's keys, with nothing set read as the view's "all". */
const viewFiltersOf = (filters: TransactionFilters): ViewFilters => ({
  reviewStatus: filters.reviewStatus || 'all',
  transactionType: filters.transactionType || 'all',
  uncategorized: filters.uncategorized === true,
  accountId: filters.accountId ?? null,
});

/** The view the filters make, or null when they make none (a flagged review status, an account's unreviewed). */
const viewOf = (filters: TransactionFilters, views: readonly View[]): string | null => {
  const own = viewFiltersOf(filters);
  return views.find((view) => VIEW_KEYS.every((key) => view.filters[key] === own[key]))?.value ?? null;
};

/**
 * The account the last tab is for, remembered for the session: the one the list was last
 * filtered to, so its tab stays to come back to after another view is chosen.
 */
const ACCOUNT_VIEW_STORAGE_KEY = 'nuggets-transactions-account-view';

const storedAccountId = (): number | null => {
  const stored = readStored('session', ACCOUNT_VIEW_STORAGE_KEY);
  return stored !== null && /^\d{1,10}$/.test(stored) ? parseInt(stored, 10) : null;
};

/**
 * Transactions: every transaction of the ledger, with its filters always in sight. The filters,
 * the page and the page size are in the address, so a reload or a shared link opens the same list.
 *
 * Its views are tabs above the list: All, Needs review, Uncategorized, Expenses, Transfers, and
 * one account's transactions under the account's name, once the list has been filtered to an
 * account. A view is a set of the list's own filters, so the address says it; the tab is
 * current while the filters are exactly its own.
 */
const TransactionsPage: React.FC = () => {
  const openEdit = useOpenTransactionEdit();
  const list = useTransactionListPage({ offersUncategorized: true });

  // The account view's account: the one filtered to now, else the last one this session.
  const filteredAccountId = list.filters.accountId ?? null;
  const [viewAccountId, setViewAccountId] = useState<number | null>(storedAccountId);
  if (filteredAccountId !== null && filteredAccountId !== viewAccountId) setViewAccountId(filteredAccountId);
  useEffect(() => {
    if (viewAccountId !== null) writeStored('session', ACCOUNT_VIEW_STORAGE_KEY, String(viewAccountId));
  }, [viewAccountId]);
  // An account of another ledger (a session that changed ledgers) is no account here: no tab.
  const viewAccount = viewAccountId === null ? undefined : list.accounts.find((account) => account.id === viewAccountId);

  const views = useMemo<readonly View[]>(
    () => (viewAccount ? [...VIEWS, { value: ACCOUNT_VIEW, label: viewAccount.name, filters: { ...NO_VIEW, accountId: viewAccount.id } }] : VIEWS),
    [viewAccount],
  );
  const view = viewOf(list.filters, views);

  const chooseView = (value: string) => {
    const chosen = views.find((candidate) => candidate.value === value);
    if (!chosen) return;
    list.setFilters({
      ...list.filters,
      ...chosen.filters,
      // "No budget item" and a budget item chosen can't both hold: the view takes the item's place.
      ...(chosen.filters.uncategorized ? { budgetItemId: null } : {}),
    });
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
      {list.filters.basisToTag && (
        <Notice
          tone="info"
          title="Retirement deposits to tag"
          actions={
            <Button
              variant="soft"
              color="gray"
              onClick={() => {
                const next = { ...list.filters };
                delete next.basisToTag;
                list.setFilters(next);
              }}
            >
              Show all transactions
            </Button>
          }
        >
          Deposits into a Roth or mixed retirement account with no tax source said yet, or whose tax year a rule asks you to confirm. Open one and
          say what it was in its Tax source card: the retirement plan reads it to tax the account’s withdrawals.
        </Notice>
      )}
      <ViewTabs label="Views" tabs={views} value={view} onValueChange={chooseView}>
        <TransactionListCard
          list={list}
          viewKeys={view === null ? undefined : VIEW_KEYS}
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
      </ViewTabs>
    </PageContainer>
  );
};

export default TransactionsPage;
