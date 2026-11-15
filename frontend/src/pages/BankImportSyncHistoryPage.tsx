import React, { useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Box, Button, Flex, IconButton, Select, Table, Text } from '@radix-ui/themes';
import type { SyncLog } from '@nuggets/shared';
import { useImportSyncLogQuery } from '../hooks/queries/imports';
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

/** How many of the latest syncs the page reads (the API's most in one answer), and a page of the table. */
const LOADED = 500;
const PAGE_SIZE = 25;
const ALL = 'all';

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

const BankImportSyncHistoryPage: React.FC = () => {
  const [searchTerm, setSearchTerm] = useState('');
  const [status, setStatus] = useState(ALL);
  const [trigger, setTrigger] = useState(ALL);
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  useHideGlobalSearch();

  const { data, isLoading, isFetching, error, refetch } = useImportSyncLogQuery(LOADED, 0);
  const syncLogs: SyncLog[] = data?.syncLogs ?? EMPTY_LIST;
  const total = data?.pagination.total ?? syncLogs.length;

  // A log names its account and institution by id: their names, for the row's detail.
  const { data: accounts } = useAccountsQuery(true, { meta: { suppressErrorToast: true } });
  const { data: institutions } = useInstitutionsQuery({ meta: { suppressErrorToast: true } });
  const accountName = (id: number | null) => (id === null ? null : accounts?.find((account) => account.id === id)?.name ?? null);
  const institutionName = (id: number | null) => (id === null ? null : institutions?.find((institution) => institution.id === id)?.name ?? null);

  // The statuses and triggers there are in the log, for the two selects.
  const statuses = useMemo(() => [...new Set(syncLogs.map((log) => log.sync_status))].sort(), [syncLogs]);
  const triggers = useMemo(() => [...new Set(syncLogs.map((log) => log.sync_trigger))].sort(), [syncLogs]);

  const filteredSyncLogs = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return syncLogs.filter((log) => {
      if (status !== ALL && log.sync_status !== status) return false;
      if (trigger !== ALL && log.sync_trigger !== trigger) return false;
      if (!term) return true;
      return [log.sync_type, log.sync_status, statusWord(log), log.sync_trigger, triggerWord(log.sync_trigger), log.import_provider, log.error_message]
        .some((text) => text?.toLowerCase().includes(term));
    });
  }, [syncLogs, searchTerm, status, trigger]);

  const filtered = searchTerm.trim() !== '' || status !== ALL || trigger !== ALL;
  // How the listed syncs ended, said beside the filters: a failure shows without filtering for it.
  const withStatus = (wanted: string) => syncLogs.filter((log) => log.sync_status === wanted).length;
  const summary = [
    `${syncLogs.length} ${syncLogs.length === 1 ? 'sync' : 'syncs'}`,
    `${withStatus('completed')} completed`,
    `${withStatus('failed')} failed`,
    ...(filtered ? [`${filteredSyncLogs.length} shown`] : []),
  ].join(' · ');
  const totalPages = Math.max(1, Math.ceil(filteredSyncLogs.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const rows = filteredSyncLogs.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const firstPage = <Value,>(set: (value: Value) => void) => (value: Value) => {
    set(value);
    setPage(1);
  };
  const clearFilters = () => {
    setSearchTerm('');
    setStatus(ALL);
    setTrigger(ALL);
    setPage(1);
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
    filteredSyncLogs.length > 0 ? undefined : filtered ? (
      <EmptyState
        bare
        title="No syncs match"
        description="Try other words, or another status or trigger."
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
              {syncLogs.length > 0 && (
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
          <FilterSearch label="Search sync logs" value={searchTerm} onChange={firstPage(setSearchTerm)} />
          <FilterField label="Status" htmlFor="sync-status">
            <Select.Root size="2" value={status} onValueChange={firstPage(setStatus)}>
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
            <Select.Root size="2" value={trigger} onValueChange={firstPage(setTrigger)}>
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
        </FilterBar>

        <TableCard
          label="Sync history"
          minWidth="0"
          empty={empty}
          footer={
            totalPages > 1 || total > syncLogs.length ? (
              <Flex direction="column" gap="2">
                {totalPages > 1 && (
                  <SharedPagination
                    variant="footer"
                    currentPage={currentPage}
                    totalPages={totalPages}
                    totalItems={filteredSyncLogs.length}
                    itemsPerPage={PAGE_SIZE}
                    onPageChange={setPage}
                    itemLabel="syncs"
                  />
                )}
                {total > syncLogs.length && (
                  <Text color="gray" className={SMALL_TEXT}>
                    The latest {syncLogs.length} of {total} syncs are listed.
                  </Text>
                )}
              </Flex>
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
              <ActionsHeaderCell label="Details" />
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
