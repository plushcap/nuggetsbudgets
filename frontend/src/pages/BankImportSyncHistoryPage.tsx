import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import toast from 'react-hot-toast';
import { Box, Button, Flex, IconButton, Select, Table, Text, Tooltip, VisuallyHidden } from '@radix-ui/themes';
import { SYNC_LOG_SEARCH_MAX, type SyncLog } from '@nuggets/shared';
import {
  useImportSettingsQuery,
  useImportSyncLogQuery,
  useImportSyncRunningQuery,
  useRunManualSyncMutation,
  useSyncAccountMutation,
} from '../hooks/queries/imports';
import { syncFailureMessage, syncOutcomeNotice } from '../utils/importSyncMessages';
import { logger } from '../utils/logger';
import { useAccountsQuery } from '../hooks/queries';
import { useInstitutionsQuery } from '../hooks/queries/referenceData';
import { formatInstantDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import BankConnectionTabs from '../components/BankConnectionTabs';
import FilterBar, { FilterField, FilterSearch } from '../components/FilterBar';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import StatusDot, { statusTone } from '../components/StatusDot';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import { useHideGlobalSearch } from '../components/shell/pageChrome';
import { SMALL_TEXT, cx } from '../components/templateStyles';

/** A page of the table until another size is chosen, and the sizes its footer offers. */
const DEFAULT_PAGE_SIZE = 25;
const PAGE_SIZES = [25, 50, 100] as const;
/** How long the search waits after the last keystroke before it asks the server. */
export const SYNC_SEARCH_DEBOUNCE_MS = 300;
const ALL = 'all';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The URL's `page`: a whole number from 1, else 1. */
const pageOf = (param: string | null): number => {
  const page = Number(param);
  return Number.isInteger(page) && page >= 1 ? page : 1;
};
/** A status or trigger from the URL: the log's word (at most its column's 50 characters), else every one. */
const wordOf = (param: string | null): string => (param && param.length <= 50 ? param : ALL);

// A sync's outcome and what started it are the sync log's own words (not a list's): the ones
// the importer writes get a plainer word, any other is shown as it is.
const STATUS_WORDS: Record<string, string> = { completed: 'Completed', partial: 'Partial', failed: 'Failed', started: 'Running' };
const TRIGGER_WORDS: Record<string, string> = { user: 'Manual', schedule: 'Scheduled', api: 'API' };
const capitalize = (word: string): string => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word);
const statusWord = (log: SyncLog): string => STATUS_WORDS[log.sync_status] ?? capitalize(log.sync_status);
const triggerWord = (trigger: string): string => TRIGGER_WORDS[trigger] ?? capitalize(trigger);

const formatDuration = (startTime: string | null, endTime: string | null): string => {
  if (!endTime) return 'In progress…';
  if (!startTime) return '—';
  const duration = new Date(endTime).getTime() - new Date(startTime).getTime();
  if (duration < 1000) return `${duration} ms`;
  if (duration < 60000) return `${(duration / 1000).toFixed(1)} s`;
  return `${(duration / 60000).toFixed(1)} min`;
};

const formatStarted = (startTime: string | null): string =>
  startTime ? formatInstantDate(startTime, undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';

const counted = (count: number | null, one: string, many: string): string | null =>
  count && count > 0 ? `${count} ${count === 1 ? one : many}` : null;

/** What a sync did, in words: its counts that aren't zero, or that it brought nothing new. */
const resultWords = (log: SyncLog): string => {
  const parts = [
    counted(log.accounts_synced, 'account', 'accounts'),
    counted(log.transactions_imported, 'imported', 'imported'),
    counted(log.transactions_updated, 'updated', 'updated'),
    counted(log.balance_adjustments_created, 'balance adjustment', 'balance adjustments'),
  ].filter((part): part is string => part !== null);
  if (parts.length > 0) return parts.join(' · ');
  if (log.sync_status === 'started') return 'Still running';
  return log.sync_status === 'failed' ? 'Nothing was imported' : 'Nothing new';
};

/**
 * The ledger's bank syncs, newest first. The server filters, counts and pages them: the page
 * asks for one page of the syncs its filters leave, and shows the whole log's counts beside
 * them. The filters and the page are in the address (`?q=&status=&trigger=&account=&page=`,
 * each left out at its default), so a filtered view can be linked to and survives a reload.
 */
const BankImportSyncHistoryPage: React.FC = () => {
  const [params, setSearchParams] = useSearchParams();
  const search = (params.get('q') ?? '').trim().slice(0, SYNC_LOG_SEARCH_MAX);
  const status = wordOf(params.get('status'));
  const trigger = wordOf(params.get('trigger'));
  const accountParam = params.get('account');
  const account = accountParam && UUID.test(accountParam) ? accountParam : ALL;
  const page = pageOf(params.get('page'));
  // The search box's text as typed; the address (and the request) gets it once the typing settles.
  const [searchTerm, setSearchTerm] = useState(search);
  /** The search the box last agreed with: what it wrote to the address, or what it was last filled from. */
  const settled = useRef(search);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  /** The failed sync whose Retry is running now. */
  const [retrying, setRetrying] = useState<string | null>(null);
  useHideGlobalSearch();

  /** Sets (or, with null, removes) URL params; the list's own changes replace the URL, so Back leaves the list. */
  const setParams = useCallback(
    (changes: Record<string, string | null>) =>
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          for (const [name, value] of Object.entries(changes)) {
            if (value === null) next.delete(name);
            else next.set(name, value);
          }
          return next;
        },
        { replace: true },
      ),
    [setSearchParams],
  );
  const setPage = (next: number) => setParams({ page: next > 1 ? String(next) : null });
  /** A filter's new choice, from the first page of what it leaves. */
  const setFilter = (name: 'status' | 'trigger' | 'account') => (value: string) =>
    setParams({ [name]: value === ALL ? null : value, page: null });

  // A search the box didn't write (a link to the list followed while it is open, such as its
  // own tab): the box shows it. Compared with the address alone, the box wrote its old text back.
  useEffect(() => {
    if (search === settled.current) return;
    settled.current = search;
    setSearchTerm(search);
  }, [search]);

  const typed = searchTerm.trim().slice(0, SYNC_LOG_SEARCH_MAX);
  useEffect(() => {
    if (typed === settled.current) return undefined;
    const timer = setTimeout(() => {
      settled.current = typed;
      setParams({ q: typed === '' ? null : typed, page: null });
    }, SYNC_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed, setParams]);

  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = useImportSyncLogQuery(pageSize, (page - 1) * pageSize, {
    ...(status === ALL ? {} : { status }),
    ...(trigger === ALL ? {} : { trigger }),
    ...(account === ALL ? {} : { account }),
    ...(search === '' ? {} : { search }),
  });
  const rows: SyncLog[] = data?.syncLogs ?? EMPTY_LIST;
  const counts = data?.counts ?? { total: 0, completed: 0, failed: 0 };
  const matching = data?.pagination.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(matching / pageSize));

  // A page past the last (a link to one, or syncs deleted since): the last page there is.
  const pastTheEnd = data !== undefined && !isPlaceholderData && page > totalPages;
  useEffect(() => {
    if (pastTheEnd) setParams({ page: totalPages > 1 ? String(totalPages) : null });
  }, [pastTheEnd, totalPages, setParams]);

  // A log names its account and institution by id: their names, for the row's detail.
  const { data: accounts } = useAccountsQuery(true, { meta: { suppressErrorToast: true } });
  const { data: institutions } = useInstitutionsQuery({ meta: { suppressErrorToast: true } });
  const accountName = (id: number | null) => (id === null ? null : accounts?.find((item) => item.id === id)?.name ?? null);
  const institutionName = (id: number | null) => (id === null ? null : institutions?.find((institution) => institution.id === id)?.name ?? null);
  // Retry starts the sync again through Sync now's routes, so it is offered as Sync now is: while
  // the ledger allows a manual sync, and no other sync of it is running (the server refuses a
  // second one, 409). Both are read quietly: without them, Retry says why it's off.
  const { data: importSettings } = useImportSettingsQuery({ meta: { suppressErrorToast: true } });
  const manualSyncAllowed = importSettings?.settings.import_manual_sync_enabled?.value === 'true';
  const runFullSync = useRunManualSyncMutation();
  const runAccountSync = useSyncAccountMutation();
  // A sync running now (anyone's, or the scheduler's), read again every few seconds until it
  // ends; one a stopped server left 'started' hours ago doesn't count.
  const { running: otherSyncRunning, refetch: refetchNewest } = useImportSyncRunningQuery();
  // When a sync someone else started ends, the list shows how it went.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !otherSyncRunning) void refetch();
    wasRunning.current = otherSyncRunning;
  }, [otherSyncRunning, refetch]);
  const syncing = runFullSync.isPending || runAccountSync.isPending || otherSyncRunning;

  /** Why a failed sync can't be retried now, or null when it can. */
  const retryBlocked = (log: SyncLog): string | null => {
    if (!manualSyncAllowed) return importSettings ? "Manual sync is turned off for this ledger" : 'Checking whether a sync may run…';
    if (syncing) return 'A sync is running: try again when it ends';
    if (log.account_id !== null) {
      const synced = accounts?.find((item) => item.id === log.account_id);
      if (!synced || synced.import_account_id === null) return 'This account is no longer linked to the bank';
    }
    return null;
  };

  /** Start the sync a failed row was again: the one account it was for, else the whole ledger. */
  const retry = async (log: SyncLog) => {
    const accountUuid = log.account_id === null ? null : accounts?.find((item) => item.id === log.account_id)?.uuid ?? null;
    setRetrying(log.uuid);
    try {
      const result = accountUuid ? await runAccountSync.mutateAsync([accountUuid]) : await runFullSync.mutateAsync([]);
      const notice = syncOutcomeNotice(result, accountUuid ? 'Account sync completed successfully' : 'Sync completed successfully');
      if (notice.tone === 'success') toast.success(notice.text);
      else if (notice.tone === 'warning') toast(notice.text, { duration: 8000 });
      else toast.error(notice.text);
    } catch (error) {
      logger.error({ err: error }, 'Failed to retry a bank sync');
      // e.g. 409: another sync of this Ledger started meanwhile.
      const message = syncFailureMessage(error, 'The sync could not be started');
      if (message) toast.error(message);
      // The list and the running sync as they are now, whatever the refusal was.
      void refetch();
      void refetchNewest();
    } finally {
      setRetrying(null);
    }
  };

  /** A failed row's Retry: off, with why, while it can't run (the reason in a tooltip, and read with the button). */
  const retryButton = (log: SyncLog, started: string) => {
    const blocked = retrying === log.uuid ? null : retryBlocked(log);
    const reasonId = `sync-retry-${log.uuid}`;
    const button = (
      <Button
        size="1"
        variant="soft"
        color="gray"
        loading={retrying === log.uuid}
        // Off while its own sync runs too: an explicit `disabled` overrides the one `loading` implies.
        disabled={blocked !== null || retrying !== null}
        onClick={() => void retry(log)}
        aria-label={`Retry the sync started ${started}`}
        {...(blocked ? { 'aria-describedby': reasonId } : {})}
      >
        Retry
      </Button>
    );
    if (!blocked) return button;
    return (
      <>
        {/* A disabled button takes no pointer: the tooltip is on what holds it. */}
        <Tooltip content={blocked}>
          <span>{button}</span>
        </Tooltip>
        <VisuallyHidden id={reasonId}>{blocked}</VisuallyHidden>
      </>
    );
  };

  // The accounts a sync can be for: those linked to the bank, and the one the address names.
  const syncedAccounts = (accounts ?? EMPTY_LIST).filter((item) => item.import_account_id !== null || item.uuid === account);

  // The statuses and triggers there are in the log (the server's lists), and the one chosen.
  const withChosen = (values: readonly string[], chosen: string) =>
    chosen === ALL || values.includes(chosen) ? values : [...values, chosen].sort();
  const statuses = withChosen(data?.statuses ?? EMPTY_LIST, status);
  const triggers = withChosen(data?.triggers ?? EMPTY_LIST, trigger);

  const filtered = search !== '' || status !== ALL || trigger !== ALL || account !== ALL;
  // How the ledger's syncs ended, said beside the filters: a failure shows without filtering for it.
  const summary = [
    `${counts.total.toLocaleString()} ${counts.total === 1 ? 'sync' : 'syncs'}`,
    `${counts.completed.toLocaleString()} completed`,
    `${counts.failed.toLocaleString()} failed`,
    ...(filtered ? [`${matching.toLocaleString()} matching`] : []),
  ].join(' · ');

  const clearFilters = () => {
    settled.current = '';
    setSearchTerm('');
    setParams({ q: null, status: null, trigger: null, account: null, page: null });
  };
  const toggle = (uuid: string) =>
    setExpanded((open) => {
      const next = new Set(open);
      if (!next.delete(uuid)) next.add(uuid);
      return next;
    });

  if (error && !data) {
    return (
      <LoadError
        title="The sync history didn't load"
        message="The server couldn't be reached, or it failed. Nothing about your bank connection changed."
        error={error}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · Bank connection"
      title="Sync history"
      subtitle="Every SimpleFin sync, what it brought in, and what failed."
    />
  );

  if (isLoading) {
    return (
      <PageContainer>
        {header}
        <PageStack>
          <BankConnectionTabs />
          <PageLoader label="Loading sync history" />
        </PageStack>
      </PageContainer>
    );
  }

  const empty =
    matching > 0 ? undefined : filtered ? (
      <EmptyState
        bare
        title="No syncs match"
        description="Try other words, or another status, trigger or account."
        action={
          <Button variant="soft" color="gray" onClick={clearFilters}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState bare title="No sync history yet" description="Each bank sync is listed here once it has run. Syncs are kept for a year." />
    );

  return (
    <PageContainer>
      {header}
      <PageStack>
        <BankConnectionTabs />

        <FilterBar
          label="Filter syncs"
          actions={
            <>
              {counts.total > 0 && (
                <Text color="gray" className={SMALL_TEXT}>
                  {summary}
                </Text>
              )}
              <Button size="2" variant="soft" color="gray" onClick={() => void refetch()} loading={isFetching}>
                Refresh
              </Button>
            </>
          }
        >
          <FilterSearch label="Search sync logs" value={searchTerm} onChange={setSearchTerm} />
          <FilterField label="Status" htmlFor="sync-status">
            <Select.Root size="2" value={status} onValueChange={setFilter('status')}>
              <Select.Trigger id="sync-status" />
              <Select.Content>
                <Select.Item value={ALL}>All</Select.Item>
                {statuses.map((value) => (
                  <Select.Item key={value} value={value}>
                    {STATUS_WORDS[value] ?? capitalize(value)}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
          <FilterField label="Trigger" htmlFor="sync-trigger">
            <Select.Root size="2" value={trigger} onValueChange={setFilter('trigger')}>
              <Select.Trigger id="sync-trigger" />
              <Select.Content>
                <Select.Item value={ALL}>All</Select.Item>
                {triggers.map((value) => (
                  <Select.Item key={value} value={value}>
                    {triggerWord(value)}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
          {syncedAccounts.length > 0 && (
            <FilterField label="Account" htmlFor="sync-account">
              <Select.Root size="2" value={account} onValueChange={setFilter('account')}>
                <Select.Trigger id="sync-account" />
                <Select.Content>
                  <Select.Item value={ALL}>All</Select.Item>
                  {syncedAccounts.map((item) => (
                    <Select.Item key={item.uuid} value={item.uuid}>
                      {item.name}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </FilterField>
          )}
        </FilterBar>

        <TableCard
          label="Sync history"
          minWidth="0"
          empty={empty}
          footer={
            matching > 0 ? (
              <SharedPagination
                variant="footer"
                className={isFetching ? 'opacity-60' : ''}
                currentPage={Math.min(page, totalPages)}
                totalPages={totalPages}
                totalItems={matching}
                itemsPerPage={pageSize}
                onPageChange={setPage}
                {...(matching > PAGE_SIZES[0] ? { pageSizeOptions: PAGE_SIZES, onItemsPerPageChange: setPageSize } : {})}
                itemLabel="syncs"
              />
            ) : undefined
          }
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Started</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-md:hidden">Trigger</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-md:hidden">Duration</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-sm:hidden" width="45%">Results</Table.ColumnHeaderCell>
              <ActionsHeaderCell label="Retry and details" />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((log) => {
              const word = statusWord(log);
              const open = expanded.has(log.uuid);
              const detailId = `sync-${log.uuid}`;
              const account = accountName(log.account_id);
              const institution = institutionName(log.institution_id);
              const started = formatStarted(log.sync_start_time);
              return (
                <React.Fragment key={log.uuid}>
                  <TableRow align="center" className={cx(open && '[--table-row-box-shadow:none]')}>
                    <Table.RowHeaderCell className="whitespace-nowrap">
                      <StatusDot tone={statusTone(word)}>{word}</StatusDot>
                    </Table.RowHeaderCell>
                    <Table.Cell>
                      <Flex direction="column" minWidth="0">
                        <Text className="whitespace-nowrap">{started}</Text>
                        <Text color="gray" className={`${SMALL_TEXT} sm:hidden`}>
                          {resultWords(log)}
                        </Text>
                        {/* A phone has no Results column: why a sync failed is said here, whole. */}
                        {log.error_message && !open && (
                          <Text color="red" className={`${SMALL_TEXT} sm:hidden`}>
                            {log.error_message}
                          </Text>
                        )}
                      </Flex>
                    </Table.Cell>
                    <Table.Cell className="max-md:hidden">
                      <Text color="gray">{triggerWord(log.sync_trigger)}</Text>
                    </Table.Cell>
                    <Table.Cell className="max-md:hidden whitespace-nowrap">
                      <Text color="gray">{formatDuration(log.sync_start_time, log.sync_end_time)}</Text>
                    </Table.Cell>
                    <Table.Cell className="max-sm:hidden">
                      <Flex direction="column" minWidth="0">
                        <Text>{resultWords(log)}</Text>
                        {log.error_message && !open && (
                          <Text color="red" className={`${SMALL_TEXT} line-clamp-1`}>
                            {log.error_message}
                          </Text>
                        )}
                      </Flex>
                    </Table.Cell>
                    <ActionsCell>
                      {log.sync_status === 'failed' && retryButton(log, started)}
                      <IconButton
                        variant="ghost"
                        color="gray"
                        aria-expanded={open}
                        aria-controls={detailId}
                        aria-label={`${open ? 'Hide' : 'Show'} details of the ${word.toLowerCase()} sync started ${started}`}
                        onClick={() => toggle(log.uuid)}
                      >
                        <ChevronDown size={16} className={cx('transition-transform', open && 'rotate-180')} />
                      </IconButton>
                    </ActionsCell>
                  </TableRow>
                  {open && (
                    <Table.Row id={detailId} className="[--table-row-background-color:var(--surface-subtle)]">
                      <Table.Cell colSpan={6}>
                        <Flex direction="column" gap="3" py="1">
                          {log.error_message && (
                            <Box>
                              <Text as="div" color="gray" className="caps-label">
                                What went wrong
                              </Text>
                              <Text as="p" color="red">
                                {log.error_message}
                              </Text>
                            </Box>
                          )}
                          <Box maxWidth="560px">
                            <KeyValueList density="compact">
                              {account && <KeyValueRow label="Account" value={account} />}
                              {institution && <KeyValueRow label="Institution" value={institution} />}
                              <KeyValueRow label="Type" value={capitalize(log.sync_type)} />
                              <KeyValueRow label="Provider" value={capitalize(log.import_provider)} />
                              <KeyValueRow label="Trigger" value={triggerWord(log.sync_trigger)} />
                              <KeyValueRow label="Duration" value={formatDuration(log.sync_start_time, log.sync_end_time)} />
                              <KeyValueRow label="Results" value={resultWords(log)} />
                              {log.records_processed !== null && <KeyValueRow label="Records processed" value={log.records_processed} />}
                              {log.api_response_time_ms !== null && <KeyValueRow label="Bank answered in" value={`${log.api_response_time_ms} ms`} />}
                            </KeyValueList>
                          </Box>
                        </Flex>
                      </Table.Cell>
                    </Table.Row>
                  )}
                </React.Fragment>
              );
            })}
          </Table.Body>
        </TableCard>
      </PageStack>
    </PageContainer>
  );
};

export default BankImportSyncHistoryPage;
