import React, { useEffect, useRef } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Flex, Kbd, Text } from '@radix-ui/themes';
import { PartyPopper } from 'lucide-react';
import { transactionReviewStatus } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import TransactionListCard from '../components/transactions/TransactionListCard';
import TransactionPageActions from '../components/transactions/TransactionPageActions';
import { CurrentRowProvider } from '../components/transactions/currentRow';
import type { TransactionAssigneeFilter, TransactionFilters, TransactionFilterViews } from '../components/SharedTransactionFilter';
import { usePaginatedTransactionsQuery } from '../hooks/queries';
import { useOpenTransactionEdit } from '../hooks/useOpenTransactionEdit';
import { useTransactionListPage } from '../hooks/useTransactionListPage';
import { useTransactionListKeys } from '../hooks/useTransactionListKeys';
import { useTransactionQuickActions } from '../hooks/useTransactionQuickActions';
import { parseAssigneeFilter } from '../utils/transactionFilterParams';
import { readStored, writeStored } from '../utils/storage';
import { EMPTY_LIST } from '../utils/emptyList';

/** A task is a transaction that needs review: the one filter this page always has. */
const TASK_FILTERS: TransactionFilters = { reviewStatus: transactionReviewStatus.enum['needs review'] };
const TASK_PARAMS = { review_status: transactionReviewStatus.enum['needs review'] };
/** Retirement deposits to tag (their tax source): reviewed or not. */
const BASIS_TO_TAG_PARAMS = { basis_to_tag: 'true' };

/** Whose tasks the page opens on: the person's own, and the ones nobody has taken. */
const START: TransactionFilters = { assignee: 'mine-or-unassigned' };

/** Where the view last chosen is kept for the session, so coming back to Tasks opens the same one. */
const VIEW_STORAGE_KEY = 'tasksPage_assignee';

/** The views before the search box: whose tasks. */
const VIEWS = [
  { value: 'mine-or-unassigned', label: 'Mine and unassigned' },
  { value: 'mine', label: 'Assigned to me' },
  { value: 'unassigned', label: 'Unassigned' },
  { value: 'all', label: 'Everyone' },
] as const satisfies readonly { value: TransactionAssigneeFilter; label: string }[];

/**
 * The view an address without `assignee` opens: the two switches older links carry
 * (`showMyTasks`, `includeUnassigned`), else the view last chosen this session.
 */
const startingView = (searchParams: URLSearchParams): TransactionFilters => {
  const mine = searchParams.get('showMyTasks');
  const unassigned = searchParams.get('includeUnassigned');
  if (mine !== null || unassigned !== null) {
    const showMine = mine === null ? true : mine === 'true';
    const showUnassigned = unassigned === 'true';
    return { assignee: showMine ? (showUnassigned ? 'mine-or-unassigned' : 'mine') : showUnassigned ? 'all' : 'assigned' };
  }
  const stored = parseAssigneeFilter(readStored('session', VIEW_STORAGE_KEY));
  return stored ? { assignee: stored } : {};
};

const showFilters = {
  search: true,
  // Every task needs review: the page's own filter.
  reviewStatus: false,
  dateRange: true,
  transactionType: true,
  budgetPeriod: true,
  budgetItem: true,
  amountRange: true,
};

/**
 * Tasks: the transactions waiting for a review, as the Transactions page lists them, opened
 * on the person's own and the unassigned ones. The view, the filters and the page are in the address.
 * With a keyboard, J and K step through the rows, R marks the current one reviewed and O opens
 * it (useTransactionListKeys).
 */
const TasksPage: React.FC = () => {
  const openEdit = useOpenTransactionEdit();
  const list = useTransactionListPage({
    fixedFilters: TASK_FILTERS,
    defaultFilters: START,
    initialFilters: startingView,
  });
  const assignee = list.filters.assignee ?? 'all';

  // The keyboard's row. R is the review circle's action: the same save, the same messages.
  const listRef = useRef<HTMLDivElement>(null);
  const { toggleReviewed } = useTransactionQuickActions({
    budgetPeriods: list.budgetPeriods,
    budgetItems: list.budgetItems,
    users: list.users,
    tags: EMPTY_LIST,
  });
  const currentUuid = useTransactionListKeys(list, listRef, toggleReviewed);

  // The view chosen is kept for the session.
  useEffect(() => {
    writeStored('session', VIEW_STORAGE_KEY, assignee);
  }, [assignee]);

  // How many transactions wait for a review, whoever has them (Home counts the same).
  const openQuery = usePaginatedTransactionsQuery(1, 1, TASK_PARAMS, { meta: { suppressErrorToast: true } });
  const open = openQuery.data?.pagination.total;
  // Retirement deposits with no tax source said, or a tax year to confirm: listed on Transactions.
  const basisQuery = usePaginatedTransactionsQuery(1, 1, BASIS_TO_TAG_PARAMS, { meta: { suppressErrorToast: true } });
  const toTag = basisQuery.data?.pagination.total ?? 0;

  const views: TransactionFilterViews = {
    label: 'Tasks',
    options: VIEWS,
    value: VIEWS.some((view) => view.value === assignee) ? assignee : null,
    filtersFor: (value) => ({ assignee: VIEWS.find((view) => view.value === value)?.value ?? 'all' }),
  };

  // The filters set beyond the view: with any, an empty list is a search that found nothing.
  const narrowed =
    !!list.filters.search || !!list.filters.accountId || !!list.filters.budgetPeriodId || !!list.filters.budgetItemId ||
    (list.filters.transactionType ?? 'all') !== 'all' || !!list.filters.dateFrom || !!list.filters.dateTo ||
    list.filters.amountMin !== undefined || list.filters.amountMax !== undefined || !!list.filters.closedPeriod;
  const elsewhere = open !== undefined && open > 0;

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Overview', open === undefined ? null : `${open.toLocaleString()} open`)}
        title="Tasks"
        subtitle="Transactions waiting for someone in the family to review."
        actions={<TransactionPageActions accounts={list.accounts} accountId={list.filters.accountId} from="/tasks" />}
      />
      <PageStack roomy>
        {list.filters.closedPeriod && (
          <Notice
            tone="info"
            title="Tasks in a closed month"
            actions={
              <Button
                variant="soft"
                color="gray"
                onClick={() => {
                  const next = { ...list.filters };
                  delete next.closedPeriod;
                  list.setFilters(next);
                }}
              >
                Show all tasks
              </Button>
            }
          >
            These transactions are dated in a budget period that is closed, or filed under one. A closed period takes no transaction: file each
            under an open period and review it, or have an admin of this ledger reopen the month from Close-out.
          </Notice>
        )}
        {toTag > 0 && (
          <Notice
            tone="info"
            title="Retirement deposits to tag"
            actions={
              <Button variant="soft" color="gray" asChild>
                <RouterLink to="/transactions?basisToTag=true">Show them</RouterLink>
              </Button>
            }
          >
            {toTag.toLocaleString()} {toTag === 1 ? 'deposit into a retirement account has' : 'deposits into retirement accounts have'} no tax source said
            (pre-tax, Roth, the employer’s), or a tax year to confirm. The retirement plan needs it to tax Roth withdrawals.
          </Notice>
        )}
        {/* Takes the focus when the keyboard's last task is reviewed and no row is left to hold it. */}
        <Box ref={listRef} tabIndex={-1} className="outline-hidden">
          <CurrentRowProvider value={currentUuid}>
            <TransactionListCard
              list={list}
              views={views}
              showFilters={showFilters}
              label="Tasks"
              itemLabel="tasks"
              onTransactionClick={openEdit}
              emptyState={
                narrowed ? (
                  <EmptyState
                    bare
                    level="none"
                    title="No tasks match these filters"
                    description="Try another view, a wider period, or fewer filters."
                    action={
                      <Button variant="soft" color="gray" onClick={() => list.setFilters({ ...list.defaultFilters, assignee })}>
                        Clear filters
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    bare
                    level="none"
                    icon={<PartyPopper size={32} />}
                    title="Nothing to review"
                    description={
                      elsewhere && assignee !== 'all'
                        ? `Nicely done: nothing is waiting in this view. ${open.toLocaleString()} ${open === 1 ? 'task is' : 'tasks are'} waiting under Everyone.`
                        : 'Nicely done. Every transaction has been reviewed.'
                    }
                    {...(elsewhere && assignee !== 'all'
                      ? {
                          action: (
                            <Button variant="soft" color="gray" onClick={() => list.setFilters({ ...list.filters, assignee: 'all' })}>
                              Show everyone’s
                            </Button>
                          ),
                        }
                      : {})}
                  />
                )
              }
            />
          </CurrentRowProvider>
        </Box>
        {/* The keys, for someone at a keyboard: not shown on a phone, nor over an empty list. */}
        {list.transactions.length > 0 && (
          <Flex display={{ initial: 'none', md: 'flex' }} align="center" gapX="4" gapY="1" wrap="wrap" px="1" aria-label="Keyboard shortcuts" role="note">
            <Text size="1" color="gray">
              <Kbd>J</Kbd> <Kbd>K</Kbd> next and previous task
            </Text>
            <Text size="1" color="gray">
              <Kbd>R</Kbd> mark reviewed
            </Text>
            <Text size="1" color="gray">
              <Kbd>O</Kbd> open
            </Text>
          </Flex>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default TasksPage;
