import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Archive, ArchiveRestore, MoreHorizontal, Trash2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { Badge, Button, DropdownMenu, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import { logger } from '../utils/logger';
import { apiErrorMessage } from '../utils/errors';
import { EMPTY_LIST } from '../utils/emptyList';
import { calendarMonthKey, compareCalendarDates, formatCalendarDate, isCalendarDateInRange } from '../utils/dateUtils';
import { periodKey } from '../utils/budgetPeriods';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { useConfirmation } from '../hooks/useConfirmation';
import {
  useArchiveBudgetPeriodMutation,
  useBudgetPeriodsManagementQuery,
  useDeleteBudgetPeriodMutation,
  useRestoreBudgetPeriodMutation,
} from '../hooks/queries';
import type { BudgetPeriodManagement } from '../services/api';
import ConfirmationDialog from '../components/ConfirmationDialog';
import PageHeader from '../components/PageHeader';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import FilterBar, { FilterSearch } from '../components/FilterBar';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import StatusDot, { type StatusTone } from '../components/StatusDot';
import { rowClick } from '../components/StretchedLink';
import { CLOSED_UNCHECKED_LABEL } from '../components/closeout/ClosedPeriodNotice';
import { CLOSE_EARLIER_LABEL, useCloseEarlierMonths } from '../components/closeout/closeEarlier';
import { useHideGlobalSearch } from '../components/shell/pageChrome';
import { SMALL_TEXT } from '../components/templateStyles';

/** A page of the table: under this many periods there is no pager. */
const PAGE_SIZE = 25;
const ADD_PATH = '/settings/budget-periods/add';

/** The Budget page, and the close-out, on a period's month. */
const budgetPath = (period: BudgetPeriodManagement) => `/budgets?period=${periodKey(period)}`;
const closeOutPath = (period: { year: number; month_number: number }) => `/close-out?period=${periodKey(period)}`;

/**
 * Where a period stands, in words: archived, closed (read-only since someone closed it), the
 * current month, or, from its dates and the household's today, a month that has ended and is
 * still open, or one to come.
 */
export function periodStatus(
  period: Pick<BudgetPeriodManagement, 'start_date' | 'end_date' | 'archived_at' | 'closed_at'>,
  today: string,
): { word: string; tone: StatusTone } {
  if (period.archived_at) return { word: 'Archived', tone: 'gray' };
  if (period.closed_at) return { word: 'Closed', tone: 'gray' };
  if (isCalendarDateInRange(today, period.start_date, period.end_date)) return { word: 'Current', tone: 'green' };
  return compareCalendarDates(period.end_date, today) < 0 ? { word: 'Open', tone: 'amber' } : { word: 'Upcoming', tone: 'gold' };
}

// A period's first and last days are calendar dates, not UTC instants.
const formatDateRange = (startDate: string, endDate: string) =>
  `${formatCalendarDate(startDate, undefined, { month: 'short', day: 'numeric' })} – ${formatCalendarDate(endDate, undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;

const countWords = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const BudgetPeriodsPage: React.FC = () => {
  const navigate = useNavigate();
  const { confirmAsync, dialogProps } = useConfirmation();
  const { closeEarlier } = useCloseEarlierMonths(confirmAsync);
  const { data, isLoading: loading } = useBudgetPeriodsManagementQuery();
  // Closing earlier months as they are is an admin's, as the server says.
  const mayCloseEarlier = data?.may_close_earlier === true;
  const budgetPeriods: BudgetPeriodManagement[] = data?.periods ?? EMPTY_LIST;
  const stats = data?.stats ?? null;
  const deletePeriodMutation = useDeleteBudgetPeriodMutation();
  const archivePeriodMutation = useArchiveBudgetPeriodMutation();
  const restorePeriodMutation = useRestoreBudgetPeriodMutation();
  const [searchTerm, setSearchTerm] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [page, setPage] = useState(1);
  useHideGlobalSearch();
  const { today } = useHouseholdToday({ meta: { suppressErrorToast: true } });
  const archivedCount = budgetPeriods.filter((period) => period.archived_at).length;

  const archivePeriod = async (period: BudgetPeriodManagement) => {
    try {
      await archivePeriodMutation.mutateAsync(period.uuid);
      toast.success(`"${period.name}" archived: it no longer shows in the period pickers`);
    } catch (error) {
      logger.error({ err: error, periodUuid: period.uuid }, 'Failed to archive budget period');
      toast.error(apiErrorMessage(error, 'Failed to archive budget period'));
    }
  };

  const restorePeriod = async (period: BudgetPeriodManagement) => {
    try {
      await restorePeriodMutation.mutateAsync(period.uuid);
      toast.success(`"${period.name}" restored to the period pickers`);
    } catch (error) {
      logger.error({ err: error, periodUuid: period.uuid }, 'Failed to restore budget period');
      toast.error(apiErrorMessage(error, 'Failed to restore budget period'));
    }
  };

  // A period with transactions can't be deleted (the server refuses it): it can be archived,
  // which hides it and keeps its transactions and budget.
  const offerArchive = async (period: BudgetPeriodManagement) => {
    const count = Number(period.transaction_count);
    const confirmed = await confirmAsync({
      title: "This period can't be deleted",
      message: `"${period.name}" has ${count} ${count === 1 ? 'transaction' : 'transactions'}, so it can't be deleted.${
        period.archived_at ? '' : ' Archive it to hide it from the period pickers instead.'
      }`,
      variant: 'warning',
      confirmText: period.archived_at ? 'OK' : 'Archive period',
      cancelText: period.archived_at ? 'Close' : 'Keep period',
      icon: <Archive size={24} />,
      details: period.archived_at
        ? ['It is archived already: it doesn\'t show in the period pickers']
        : ['Its transactions stay in it', 'Its budget and every envelope balance stay as they are', 'You can restore it at any time'],
    });
    if (confirmed && !period.archived_at) await archivePeriod(period);
  };

  const handleDeletePeriod = async (period: BudgetPeriodManagement) => {
    if (Number(period.transaction_count) > 0) {
      await offerArchive(period);
      return;
    }
    // An envelope's balance is a running total over the periods up to each one, so a
    // later period's balance includes this one's budgets.
    const hasActivity = Number(period.budget_transaction_count) > 0;
    const monthOf = (p: BudgetPeriodManagement) => calendarMonthKey(p.start_date) ?? '';
    const laterPeriod = budgetPeriods.some((other) => monthOf(other) > monthOf(period));
    const confirmed = await confirmAsync({
      title: 'Delete budget period',
      message: `Delete "${period.name}"?\n\nThis will permanently remove the budget period and all associated budget data.`,
      variant: 'danger',
      confirmText: 'Delete period',
      cancelText: 'Keep period',
      icon: <Trash2 size={24} />,
      details: [
        `${period.budget_item_count} budget period items will be removed`,
        `${period.budget_transaction_count} budget period transactions will be deleted`,
        ...(hasActivity && laterPeriod
          ? ["Envelope balances in later periods include this period's budgets, so they will change"]
          : []),
        'This action cannot be undone'
      ]
    });

    if (!confirmed) return;

    try {
      await deletePeriodMutation.mutateAsync(period.uuid);
      toast.success(`Budget period "${period.name}" deleted successfully`);
    } catch (error) {
      logger.error({ err: error, periodUuid: period.uuid }, 'Failed to delete budget period');
      toast.error(apiErrorMessage(error, 'Failed to delete budget period'));
    }
  };

  // Periods there are, all of them archived and hidden: not "no periods yet".
  const allArchived = !showArchived && budgetPeriods.length > 0 && archivedCount === budgetPeriods.length;
  // Newest first, by first day (never by id: a backfilled month has a later id).
  const filteredPeriods = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return budgetPeriods
      .filter(
        (period) =>
          (showArchived || !period.archived_at) &&
          (!term || period.name.toLowerCase().includes(term) || period.year.toString().includes(term)),
      )
      .sort((a, b) => compareCalendarDates(b.start_date, a.start_date));
  }, [budgetPeriods, showArchived, searchTerm]);

  const totalPages = Math.max(1, Math.ceil(filteredPeriods.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const rows = filteredPeriods.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const search = (text: string) => {
    setSearchTerm(text);
    setPage(1);
  };

  const header = (
    <PageHeader
      eyebrow="Settings · This ledger"
      title="Budget periods"
      subtitle="Each month of the budget, and what is recorded in it."
      actions={
        <>
          {archivedCount > 0 && (
            <Button
              size="3"
              variant="soft"
              color="gray"
              aria-pressed={showArchived}
              onClick={() => {
                setShowArchived((shown) => !shown);
                setPage(1);
              }}
            >
              {showArchived ? 'Hide archived' : `Show archived (${archivedCount})`}
            </Button>
          )}
          <Button size="3" asChild>
            <Link to={ADD_PATH}>Create period</Link>
          </Button>
        </>
      }
    />
  );

  if (loading) {
    return (
      <PageContainer>
        {header}
        <PageLoader label="Loading budget periods" />
      </PageContainer>
    );
  }

  const empty =
    filteredPeriods.length > 0 ? undefined : searchTerm.trim() ? (
      <EmptyState
        bare
        title="No matching periods found"
        description="Try another month or year, or clear the search to see them all."
        action={
          <Button variant="soft" color="gray" onClick={() => search('')}>
            Clear search
          </Button>
        }
      />
    ) : allArchived ? (
      <EmptyState
        bare
        title="Every budget period is archived"
        description="Show archived to see them and restore one, or create a new budget period."
        action={
          <Button asChild>
            <Link to={ADD_PATH}>Create period</Link>
          </Button>
        }
      />
    ) : (
      <EmptyState
        bare
        title="No budget periods yet"
        description="Create the first month of the budget to start planning."
        action={
          <Button asChild>
            <Link to={ADD_PATH}>Create period</Link>
          </Button>
        }
      />
    );

  const span =
    stats && stats.earliest_year !== null && stats.latest_year !== null
      ? stats.earliest_year === stats.latest_year
        ? String(stats.earliest_year)
        : `${stats.earliest_year}–${stats.latest_year}`
      : null;

  return (
    <PageContainer>
      {header}
      <PageStack>
        <FilterBar
          label="Filter budget periods"
          actions={
            <Text color="gray" className={SMALL_TEXT}>
              {countWords(filteredPeriods.length, 'period', 'periods')}
              {span && ` · ${span}`}
            </Text>
          }
        >
          <FilterSearch label="Search budget periods" value={searchTerm} onChange={search} />
        </FilterBar>

        <TableCard
          label="Budget periods"
          minWidth="0"
          empty={empty}
          footer={
            totalPages > 1 ? (
              <SharedPagination
                variant="footer"
                currentPage={currentPage}
                totalPages={totalPages}
                totalItems={filteredPeriods.length}
                itemsPerPage={PAGE_SIZE}
                onPageChange={setPage}
                itemLabel="periods"
              />
            ) : undefined
          }
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Period</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-md:hidden">Dates</Table.ColumnHeaderCell>
              <MoneyHeaderCell className="max-md:hidden">Transactions</MoneyHeaderCell>
              <MoneyHeaderCell className="max-md:hidden">Items</MoneyHeaderCell>
              <MoneyHeaderCell className="max-md:hidden">Events</MoneyHeaderCell>
              <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((period) => {
              const status = periodStatus(period, today);
              const transactions = Number(period.transaction_count);
              const items = Number(period.budget_item_count);
              const events = Number(period.budget_transaction_count);
              const dates = formatDateRange(period.start_date, period.end_date);
              // Its place in the closing order, as the server works it out: the open period to
              // close before it, the closed one to reopen before it, the earlier months an
              // admin may close as they are.
              const closeFirst = period.closed_at ? null : (period.close_first ?? null);
              const reopenFirst = period.closed_at ? (period.reopen_first ?? null) : null;
              const earlierClosable = period.closed_at ? 0 : (period.earlier_closable ?? 0);
              const figure = (count: number) => (
                <Text {...(count === 0 ? { color: 'gray' as const, weight: 'regular' as const } : {})}>{count}</Text>
              );
              return (
                <TableRow key={period.uuid} align="center" onClick={rowClick(() => navigate(budgetPath(period)))}>
                  <Table.RowHeaderCell>
                    <Flex direction="column" minWidth="0">
                      <Flex align="center" gap="2" wrap="wrap">
                        <RowLink to={budgetPath(period)}>{period.name}</RowLink>
                        {period.archived_at && <Badge color="gray">Archived</Badge>}
                        {period.archived_at && period.closed_at && <Badge color="gray">Closed</Badge>}
                        {period.closed_at && period.closed_unchecked && <Badge color="gray">{CLOSED_UNCHECKED_LABEL}</Badge>}
                      </Flex>
                      <Text color="gray" weight="regular" className={`${SMALL_TEXT} md:hidden`}>
                        {dates} · {countWords(transactions, 'transaction', 'transactions')} · {countWords(items, 'item', 'items')} ·{' '}
                        {countWords(events, 'event', 'events')}
                      </Text>
                    </Flex>
                  </Table.RowHeaderCell>
                  <Table.Cell className="max-md:hidden whitespace-nowrap">
                    <Text color="gray">{dates}</Text>
                  </Table.Cell>
                  <MoneyCell className="max-md:hidden">{figure(transactions)}</MoneyCell>
                  <MoneyCell className="max-md:hidden">{figure(items)}</MoneyCell>
                  <MoneyCell className="max-md:hidden">{figure(events)}</MoneyCell>
                  <Table.Cell className="whitespace-nowrap">
                    <Flex direction="column">
                      <StatusDot tone={status.tone}>{status.word}</StatusDot>
                      {/* Periods are closed in order: an ended month that waits for an earlier one says which. */}
                      {closeFirst && period.ended && (
                        <Text color="gray" className={SMALL_TEXT}>
                          Close {closeFirst.name} first
                        </Text>
                      )}
                    </Flex>
                  </Table.Cell>
                  <ActionsCell>
                    {period.archived_at ? (
                      <IconButton onClick={() => void restorePeriod(period)} color="gray" variant="ghost" aria-label={`Restore ${period.name}`}>
                        <ArchiveRestore size={15} />
                      </IconButton>
                    ) : (
                      <IconButton onClick={() => void archivePeriod(period)} color="gray" variant="ghost" aria-label={`Archive ${period.name}`}>
                        <Archive size={15} />
                      </IconButton>
                    )}
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger>
                        <IconButton variant="ghost" color="gray" aria-label={`More for ${period.name}`}>
                          <MoreHorizontal size={16} />
                        </IconButton>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Content align="end">
                        <DropdownMenu.Item asChild>
                          <Link to={budgetPath(period)}>Open its budget</Link>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item asChild>
                          <Link to={closeOutPath(period)}>Open its close-out</Link>
                        </DropdownMenu.Item>
                        {closeFirst && (
                          <DropdownMenu.Item asChild>
                            <Link to={closeOutPath(closeFirst)}>Close {closeFirst.name} first</Link>
                          </DropdownMenu.Item>
                        )}
                        {reopenFirst && (
                          <DropdownMenu.Item asChild>
                            <Link to={closeOutPath(reopenFirst)}>To reopen it, reopen {reopenFirst.name} first</Link>
                          </DropdownMenu.Item>
                        )}
                        {mayCloseEarlier && earlierClosable > 0 && (
                          <DropdownMenu.Item onSelect={() => void closeEarlier(period, earlierClosable)}>{CLOSE_EARLIER_LABEL}…</DropdownMenu.Item>
                        )}
                        {period.archived_at ? (
                          <DropdownMenu.Item onSelect={() => void restorePeriod(period)}>Restore</DropdownMenu.Item>
                        ) : (
                          <DropdownMenu.Item onSelect={() => void archivePeriod(period)}>Archive</DropdownMenu.Item>
                        )}
                        <DropdownMenu.Separator />
                        {/* A closed period is kept (the server refuses the delete): reopen it first, from its close-out. */}
                        <DropdownMenu.Item color="red" disabled={!!period.closed_at} onSelect={() => void handleDeletePeriod(period)}>
                          {period.closed_at ? 'Delete… (reopen it first)' : 'Delete…'}
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Root>
                  </ActionsCell>
                </TableRow>
              );
            })}
          </Table.Body>
        </TableCard>
      </PageStack>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default BudgetPeriodsPage;
