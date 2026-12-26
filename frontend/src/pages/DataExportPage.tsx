import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, Flex, Progress, SegmentedControl, Select, Text } from '@radix-ui/themes';
import { exportTransactions, exportAccountTransactions, exportBudgetItems, exportGoals, exportLoans, exportAccounts, getBudgetPeriodItems } from '../services/api';
import type { BudgetPeriodItem, ExportDownloadOptions, ExportProgress } from '../services/api';
import {
  useAccountsQuery,
  useBudgetItemsQuery,
  useBudgetPeriodItemsQuery,
  useBudgetPeriodsQuery,
  useGoalsQuery,
  useLoansQuery,
  usePaginatedTransactionsQuery,
} from '../hooks/queries';
import { periodLabel } from '../hooks/useBudgetPeriodSelection';
import { toast } from 'react-hot-toast';
import { logger } from '../utils/logger';
import { formatInstantDate, todayLocal, localMediumDate } from '../utils/dateUtils';
import { periodChoices } from '../utils/budgetPeriods';
import { EMPTY_LIST } from '../utils/emptyList';
import { escapeCsvValue, isCalendarDay, counted } from '@nuggets/shared';
import { saveBlob } from '../utils/saveBlob';
import PageContainer, { PageStack } from '../components/PageContainer';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SettingsSection from '../components/SettingsSection';
import FormSection, { FormField, fieldHintId } from '../components/FormSection';
import { fieldErrorDescribedBy } from '../components/forms/FieldError';
import RadixDatePicker, { INVALID_TYPED_DATE_MESSAGE, isTypedDateValid } from '../components/RadixDatePicker';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import Notice from '../components/Notice';
import { useAuth } from '../contexts/AuthContext';
import { apiErrorMessage } from '../utils/errors';
import { personName } from '../utils/personName';
import { readLastExport, writeLastExport, type ExportKind, type LastExport } from '../utils/lastExport';
import { withAccountNumber } from '../utils/accountNumber';

/** The transaction exports' columns that follow the amount and its balance: the same in both. */
const TRANSACTION_DETAIL_COLUMNS = [
  'Budget period', 'Budget item', 'Assigned to', 'Tags', 'Status', 'Review status', 'Notes', 'Pending',
  'Import description', 'Import posted date', 'Import transaction time', 'Import provider', 'Import transaction ID', 'Import date',
  'Created at', 'Updated at',
];

/**
 * Each export: its name in the picker, a line about it, and its columns in the file's order.
 * The transaction and list exports are the server's (ExportService's headers, one name each
 * here); the budget period's file is built on this page from the period's items.
 */
const KINDS: readonly { value: ExportKind; label: string; about: string; columns: readonly string[] }[] = [
  {
    value: 'transactions',
    label: 'Transactions',
    about: 'Every transaction, newest first, with merchant names, budget items, tags and more.',
    columns: ['UUID', 'Date', 'Description', 'Merchant', 'Amount', 'Type', 'Account', ...TRANSACTION_DETAIL_COLUMNS],
  },
  {
    value: 'one-account',
    label: 'One account',
    about: 'One account’s transactions, newest first, with the running balance after each.',
    columns: ['UUID', 'Date', 'Description', 'Merchant', 'Amount', 'Running balance', 'Type', ...TRANSACTION_DETAIL_COLUMNS],
  },
  {
    value: 'budget-period',
    label: 'Budget period',
    about: 'One budget period’s items, with their budget, actual and remaining amounts.',
    columns: ['Budget item', 'Type', 'Subtype', 'Priority', 'Expense type', 'Starting', 'Budget', 'Actual', 'Transfers', 'Remaining', 'Percentage'],
  },
  {
    value: 'budget-items',
    label: 'Budget items',
    about: 'Every budget item with its UUID, to match the budget_item_uuid column of a transaction import.',
    columns: [
      'UUID', 'Name', 'Expense type', 'Priority', 'Type', 'Subtype', 'Description', 'Category', 'Merchant',
      'Rollover', 'Rollover target amount', 'Rollover target date', 'Rollover starting balance', 'Rollover starting balance date',
      'Default budget amount', 'Is bill', 'Recurring payment', 'Recurring payment amount', 'Recurring payment frequency',
      'Last payment date', 'Next payment date', 'Recurring amount varies',
      'Icon', 'Color', 'Status', 'Tags', 'Created at', 'Updated at',
    ],
  },
  {
    value: 'goals',
    label: 'Goals',
    about: 'Every savings goal, archived ones too, with its target, its date, its monthly plan and the accounts it counts.',
    columns: ['UUID', 'Name', 'Description', 'Status', 'Target amount', 'Target date', 'Monthly amount', 'Accounts', 'Created at', 'Updated at'],
  },
  {
    value: 'loans',
    label: 'Loans',
    about: 'Every loan, archived ones too, with its rate, its payment, what is owed today and the account and bill it uses.',
    columns: [
      'UUID', 'Name', 'Kind', 'Status', 'Owed', 'Rate', 'Monthly payment', 'Escrow amount', 'Payoff date', 'Original amount',
      'Start date', 'Term months', 'Account', 'Account UUID', 'Bill', 'Bill UUID', 'Website', 'Notes', 'Created at', 'Updated at',
    ],
  },
  {
    value: 'accounts',
    label: 'Accounts',
    about: 'Every account with its UUID, to match the account_uuid column of a transaction import.',
    columns: [
      'UUID', 'Name', 'Account type', 'Account group', 'Type', 'Subtype', 'Institution', 'Account number', 'Routing number', 'Statements page',
      'Balance', 'Bank balance', 'Bank available balance', 'Bank balance date',
      'Excluded from balance', 'Hidden', 'Transactions hidden', 'Closed', 'Envelope account', 'Requires zero balance',
      'Sort order', 'Notes', 'Created at', 'Updated at',
    ],
  },
];

/** The account picker's value for every account: the whole ledger's transactions. */
const ALL_ACCOUNTS = 'all';

const shownInstant = (at: string) =>
  formatInstantDate(at, undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** A size in bytes, in the units a person reads: "512 KB", "3.4 MB". */
function shownBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes.toLocaleString()} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString(undefined, { maximumFractionDigits: 0 })} KB`;
  return `${(bytes / (1024 * 1024)).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
}

/** The range of an export, in words. */
const shownRange = (start: string | null, end: string | null) =>
  start || end ? `${start ? localMediumDate(start) : 'The beginning'} to ${end ? localMediumDate(end) : 'the present'}` : 'All dates';

/** How often the progress line is redrawn while a download streams, at most. */
const PROGRESS_EVERY_MS = 100;

const isCancel = (error: unknown): boolean => (error as { name?: unknown } | null)?.name === 'AbortError';

/**
 * The Export page: one form that chooses what to export, its range and its account or period,
 * and one Download button. A download streams in with its progress and can be cancelled; the
 * file is saved only once all of it has arrived. The page starts from the ledger's last export
 * from this browser, and says what that was.
 */
const DataExportPage: React.FC = () => {
  const { activeTenant, user } = useAuth();
  // A ledger of its own: switching ledgers starts again from that ledger's last export.
  return <ExportBuilder key={activeTenant?.uuid ?? ''} tenantUuid={activeTenant?.uuid ?? null} person={user} />;
};

function ExportBuilder({ tenantUuid, person }: { tenantUuid: string | null; person: { uuid: string; first_name: string | null; last_name: string | null } | null }) {
  const [last, setLast] = useState<LastExport | null>(() => readLastExport(tenantUuid));
  const [kind, setKind] = useState<ExportKind>(last?.kind ?? 'transactions');
  const [startDate, setStartDate] = useState(last?.start ?? '');
  const [endDate, setEndDate] = useState(last?.end ?? '');
  // What is being exported (the choice at the time it started), or null.
  const [runningKind, setRunningKind] = useState<ExportKind | null>(null);
  const isExporting = runningKind !== null;
  // While a download streams: how far it has got (null until its answer starts).
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  // Why the last download failed: nothing was saved.
  const [failure, setFailure] = useState<string | null>(null);
  const running = useRef<AbortController | null>(null);
  // Leaving the page stops an export under way, saving nothing and saying nothing.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      running.current?.abort();
    };
  }, []);

  /** Start an export: what it is, and the controller that cancels it (any other is cancelled). */
  const begin = (what: ExportKind): AbortController => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setRunningKind(what);
    setFailure(null);
    setProgress(null);
    return controller;
  };

  /** An export over, whatever its outcome. */
  const end = (controller: AbortController) => {
    if (running.current !== controller) return;
    running.current = null;
    setRunningKind(null);
    setProgress(null);
  };

  // One account's export: the accounts the ledger shows (not hidden, not closed).
  const accountsQuery = useAccountsQuery();
  const allAccounts = accountsQuery.data ?? EMPTY_LIST;
  const accounts = useMemo(() => allAccounts.filter(a => !a.hide_account && !a.close_account), [allAccounts]);
  const [chosenAccountUuid, setSelectedAccountUuid] = useState<string>(last?.kind === 'one-account' ? last.account ?? '' : '');

  // Budget period export
  const periodsQuery = useBudgetPeriodsQuery();
  const budgetPeriods = periodsQuery.data ?? EMPTY_LIST;
  const [chosenBudgetPeriodUuid, setSelectedBudgetPeriodUuid] = useState<string | null>(last?.kind === 'budget-period' ? last.period : null);

  // The last export's account or period, once the lists say it is gone (or hidden, closed or
  // archived since), isn't chosen: the export would name one the picker can't show.
  const selectedAccountUuid =
    accountsQuery.isSuccess && chosenAccountUuid && !accounts.some((a) => a.uuid === chosenAccountUuid) ? '' : chosenAccountUuid;
  const selectedBudgetPeriodUuid =
    periodsQuery.isSuccess && chosenBudgetPeriodUuid && !periodChoices(budgetPeriods).some((p) => p.uuid === chosenBudgetPeriodUuid)
      ? null
      : chosenBudgetPeriodUuid;

  const chosen = KINDS.find((each) => each.value === kind) ?? KINDS[0]!;
  const dated = kind === 'transactions' || kind === 'one-account';
  // A date the picker couldn't read (its placeholder value): refused here, never sent or shown.
  const typedProblem = !isTypedDateValid(startDate) || !isTypedDateValid(endDate);
  const rangeBackwards = isCalendarDay(startDate) && isCalendarDay(endDate) && startDate > endDate;
  // A day the server takes.
  const rangeUsable = !typedProblem && (!startDate || isCalendarDay(startDate)) && (!endDate || isCalendarDay(endDate)) && !rangeBackwards;

  // How much the export holds, from what the app already answers. None of it is needed to download.
  const quiet = { meta: { suppressErrorToast: true } };
  const countable = dated && rangeUsable && (kind === 'transactions' || !!selectedAccountUuid);
  // The transaction list's own count for the range: it leaves a split's parts out, which the file lists.
  const transactionCount = usePaginatedTransactionsQuery(
    1,
    1,
    {
      ...(startDate && { date_from: startDate }),
      ...(endDate && { date_to: endDate }),
      ...(kind === 'one-account' && selectedAccountUuid && { account_uuid: selectedAccountUuid }),
    },
    { ...quiet, enabled: countable },
  );
  const periodItems = useBudgetPeriodItemsQuery(kind === 'budget-period' ? selectedBudgetPeriodUuid ?? undefined : undefined, undefined, quiet);
  const budgetItems = useBudgetItemsQuery({ ...quiet, enabled: kind === 'budget-items' });
  // The goals list leaves archived goals out, which the goals export lists too: its count is the
  // file's rows less the archived goals, and says so.
  const goals = useGoalsQuery({ ...quiet, enabled: kind === 'goals' });
  const loans = useLoansQuery({ ...quiet, enabled: kind === 'loans' });
  // The accounts export lists hidden and closed accounts too.
  const everyAccount = useAccountsQuery(true, { ...quiet, enabled: kind === 'accounts' });

  /** Choose what to export. The whole ledger's transactions name no account. */
  const chooseKind = (next: ExportKind) => {
    setKind(next);
    if (next === 'transactions') setSelectedAccountUuid('');
  };

  /** Choose the account: every account is the Transactions export, one is that account's. */
  const chooseAccount = (value: string) => {
    if (value === ALL_ACCOUNTS) {
      setSelectedAccountUuid('');
      setKind('transactions');
    } else {
      setSelectedAccountUuid(value);
      setKind('one-account');
    }
  };

  const dateRangeSuffix = startDate || endDate ? `_${startDate || 'all'}_to_${endDate || 'all'}` : '_all';
  const dateParams = () => ({
    ...(startDate && { start_date: startDate }),
    ...(endDate && { end_date: endDate }),
  });

  /** What the form has chosen, as an export records it: taken when a download starts. */
  const choices = (): Pick<LastExport, 'kind' | 'start' | 'end' | 'account' | 'period'> => ({
    kind,
    start: dated && startDate ? startDate : null,
    end: dated && endDate ? endDate : null,
    account: kind === 'one-account' && selectedAccountUuid ? selectedAccountUuid : null,
    period: kind === 'budget-period' ? selectedBudgetPeriodUuid : null,
  });

  /** Remember an export that was saved, as this ledger's last export from this browser. */
  const remember = (chosen: ReturnType<typeof choices>, rows: number | null) => {
    if (!person) return;
    const next: LastExport = { at: new Date().toISOString(), ...chosen, rows, by: { uuid: person.uuid, name: personName(person, 'Someone') } };
    writeLastExport(tenantUuid, next);
    setLast(next);
  };

  /**
   * Download one of the server's exports and save it as `fileName`. The file is saved only once
   * the whole body has arrived: a cancel, or a body that breaks off, saves nothing and says so.
   */
  const runDownload = async (
    fetchFile: (options: ExportDownloadOptions) => Promise<Blob>,
    fileName: string,
    messages: { done: string; failed: string },
    logContext: Record<string, unknown>,
  ) => {
    const chosen = choices();
    const controller = begin(chosen.kind);
    let received: number | null = null;
    let shownAt = Number.NEGATIVE_INFINITY;
    try {
      const blob = await fetchFile({
        signal: controller.signal,
        onProgress: (next) => {
          received = next.rows;
          const now = performance.now();
          if (now - shownAt >= PROGRESS_EVERY_MS) {
            shownAt = now;
            setProgress(next);
          }
        },
      });
      if (controller.signal.aborted) throw new DOMException('The export was cancelled.', 'AbortError');
      saveBlob(blob, fileName);
      remember(chosen, received);
      toast.success(messages.done);
    } catch (error) {
      if (left.current) return;
      if (isCancel(error)) {
        toast('Export cancelled. Nothing was saved.');
      } else {
        logger.error({ err: error, ...logContext }, 'Export failed');
        toast.error(messages.failed);
        setFailure(`${apiErrorMessage(error, 'The download stopped before it finished.')} Nothing was saved: try again.`);
      }
    } finally {
      end(controller);
    }
  };

  const cancelDownload = () => running.current?.abort();

  const handleExportTransactions = async () => {
    if (typedProblem) {
      toast.error(INVALID_TYPED_DATE_MESSAGE);
      return;
    }
    if (rangeBackwards) {
      toast.error('Start date must be before or equal to end date');
      return;
    }
    await runDownload(
      (options) => exportTransactions(dateParams(), options),
      `transactions${dateRangeSuffix}_${todayLocal()}.csv`,
      { done: 'Transaction export completed successfully', failed: 'Failed to export transactions' },
      { startDate, endDate },
    );
  };

  const handleClearDates = () => {
    setStartDate('');
    setEndDate('');
  };

  const handleExportAccountTransactions = async () => {
    if (!selectedAccountUuid) {
      toast.error('Please select an account');
      return;
    }

    if (typedProblem) {
      toast.error(INVALID_TYPED_DATE_MESSAGE);
      return;
    }
    if (rangeBackwards) {
      toast.error('Start date must be before or equal to end date');
      return;
    }

    const selectedAccount = accounts.find(a => a.uuid === selectedAccountUuid);
    const accountNameClean = selectedAccount?.name.replace(/[^a-zA-Z0-9]/g, '_') || 'account';
    await runDownload(
      (options) => exportAccountTransactions(selectedAccountUuid, dateParams(), options),
      `${accountNameClean}_transactions${dateRangeSuffix}_${todayLocal()}.csv`,
      { done: 'Account transaction export completed successfully', failed: 'Failed to export account transactions' },
      { selectedAccountUuid, startDate, endDate },
    );
  };

  const handleExportBudget = async () => {
    if (!selectedBudgetPeriodUuid) {
      toast.error('Please select a budget period');
      return;
    }

    const chosen = choices();
    const controller = begin(chosen.kind);
    try {
      // Fetch budget period items using existing API
      const response = await getBudgetPeriodItems(selectedBudgetPeriodUuid);
      // Cancelled, or the page left, while the items were read: no file.
      if (controller.signal.aborted) {
        if (!left.current) toast('Export cancelled. Nothing was saved.');
        return;
      }

      if (!response || !response.success || !Array.isArray(response.data)) {
        toast.error('Failed to load budget data');
        return;
      }

      const items: BudgetPeriodItem[] = response.data;

      // Find the selected period for filename
      const selectedPeriod = budgetPeriods.find(p => p.uuid === selectedBudgetPeriodUuid);
      const periodName = selectedPeriod
        ? `${selectedPeriod.year}-${selectedPeriod.month_number.toString().padStart(2, '0')}`
        : 'budget';

      // Create CSV with all budget items
      const headers = ['Budget Item', 'Type', 'Subtype', 'Priority', 'Expense Type', 'Starting', 'Budget', 'Actual', 'Transfers', 'Remaining', 'Percentage'];
      const rows: string[][] = [];

      // Sort items by budget item name
      items.sort((a, b) => a.budget_item_name.localeCompare(b.budget_item_name)).forEach(item => {
        const starting = Number(item.starting) || 0;
        const budget = Number(item.calculated_budget) || 0;
        const actual = Number(item.calculated_actual) || 0;
        const transfers = Number(item.calculated_transfers) || 0;
        const remaining = Number(item.calculated_remaining) || 0;

        const percentage = budget > 0
          ? ((actual / budget) * 100).toFixed(1)
          : '0.0';
        rows.push([
          item.budget_item_name || '',
          item.type || '',
          item.subtype || '',
          item.priority || '',
          item.expense_type || '',
          starting.toFixed(2),
          budget.toFixed(2),
          actual.toFixed(2),
          transfers.toFixed(2),
          remaining.toFixed(2),
          percentage + '%'
        ]);
      });

      const csvContent = [
        headers.join(','),
        ...rows.map(row => row.map(escapeCsvValue).join(','))
      ].join('\n');

      saveBlob(new Blob([csvContent], { type: 'text/csv;charset=utf-8;' }), `budget_${periodName}_${todayLocal()}.csv`);
      remember(chosen, rows.length);

      toast.success('Budget export completed successfully');
    } catch (error) {
      if (left.current) return;
      logger.error({ err: error, selectedBudgetPeriodUuid }, 'Error exporting budget');
      toast.error('Failed to export budget');
    } finally {
      end(controller);
    }
  };

  const handleExportBudgetItems = async () => {
    await runDownload(
      (options) => exportBudgetItems(options),
      `budget_items_${todayLocal()}.csv`,
      { done: 'Budget items export completed successfully', failed: 'Failed to export budget items' },
      {},
    );
  };

  const handleExportGoals = async () => {
    await runDownload(
      (options) => exportGoals(options),
      `goals_${todayLocal()}.csv`,
      { done: 'Goals export completed successfully', failed: 'Failed to export goals' },
      {},
    );
  };

  const handleExportLoans = async () => {
    await runDownload(
      (options) => exportLoans(options),
      `loans_${todayLocal()}.csv`,
      { done: 'Loans export completed successfully', failed: 'Failed to export loans' },
      {},
    );
  };

  const handleExportAccountsList = async () => {
    await runDownload(
      (options) => exportAccounts(options),
      `accounts_${todayLocal()}.csv`,
      { done: 'Accounts list export completed successfully', failed: 'Failed to export accounts list' },
      {},
    );
  };

  const EXPORTS: Record<ExportKind, () => Promise<void>> = {
    transactions: handleExportTransactions,
    'one-account': handleExportAccountTransactions,
    'budget-period': handleExportBudget,
    'budget-items': handleExportBudgetItems,
    goals: handleExportGoals,
    loans: handleExportLoans,
    accounts: handleExportAccountsList,
  };

  // What the export still needs before it can be downloaded.
  const missing = kind === 'one-account' && !selectedAccountUuid ? 'Choose an account' : kind === 'budget-period' && !selectedBudgetPeriodUuid ? 'Choose a budget period' : null;

  /** How many rows the file will have, in words; a dash when the app couldn't say. */
  const rowsText = (): string => {
    if (missing) return missing;
    const countText = (query: { isLoading: boolean; isError: boolean }, count: number | undefined, one: string) =>
      query.isLoading ? 'Counting…' : query.isError || count === undefined ? '—' : counted(count, one, `${one}s`);
    switch (kind) {
      case 'transactions':
      case 'one-account':
        if (typedProblem) return INVALID_TYPED_DATE_MESSAGE;
        if (rangeBackwards) return 'The range ends before it starts';
        if (!countable) return '—';
        return countText(transactionCount, transactionCount.data?.pagination.total, 'transaction');
      case 'budget-period':
        return countText(periodItems, periodItems.data?.data.length, 'budget item');
      case 'budget-items':
        return countText(budgetItems, budgetItems.data?.length, 'budget item');
      case 'goals': {
        const count = countText(goals, goals.data?.goals.length, 'goal');
        return goals.data ? `${count}, plus any archived` : count;
      }
      case 'loans':
        return countText(loans, loans.data?.loans.length, 'loan');
      case 'accounts':
        return countText(everyAccount, everyAccount.data?.length, 'account');
    }
  };
  const rowsNote =
    dated && !missing && !rangeBackwards && !typedProblem
      ? 'A split transaction’s parts are rows of their own, so the file can hold more.'
      : kind === 'accounts'
        ? 'Hidden and closed accounts too.'
        : kind === 'goals'
          ? 'Archived goals too.'
          : undefined;

  const rangeText = typedProblem ? INVALID_TYPED_DATE_MESSAGE : shownRange(startDate || null, endDate || null);

  /** The last export, in words: what, when and by whom. */
  const lastText = (() => {
    if (!last) return null;
    const what = KINDS.find((each) => each.value === last.kind)?.label ?? 'Export';
    const of =
      last.kind === 'one-account'
        ? allAccounts.find((a) => a.uuid === last.account)?.name ?? 'an account'
        : last.kind === 'budget-period'
          ? (() => {
              const period = budgetPeriods.find((p) => p.uuid === last.period);
              return period ? periodLabel(period) : 'a budget period';
            })()
          : null;
    const range = last.kind === 'transactions' || last.kind === 'one-account' ? shownRange(last.start, last.end) : null;
    const rows = last.rows === null ? null : counted(last.rows, 'row', 'rows');
    const by = person && last.by.uuid === person.uuid ? 'you' : last.by.name;
    return `${shownInstant(last.at)}: ${[of ? `${what}, ${of}` : what, range, rows, 'CSV'].filter(Boolean).join(' · ')}, by ${by}`;
  })();

  /** How far the download has got, in words. */
  const progressText = (() => {
    if (!progress) return runningKind === 'budget-period' ? 'Building the file…' : 'Starting the download…';
    const size = shownBytes(progress.bytes);
    return progress.total === null
      ? `${counted(progress.rows, 'row', 'rows')} received · ${size}`
      : `${progress.rows.toLocaleString()} of ${counted(progress.total, 'row', 'rows')} received · ${size}`;
  })();
  const progressValue =
    progress && progress.total !== null ? (progress.total === 0 ? 100 : Math.min(100, (progress.rows / progress.total) * 100)) : undefined;

  return (
    <PageContainer width="form">
      <SettingsPageHeader
        eyebrow="Settings · This ledger"
        title="Export"
        subtitle="Download your data as CSV, with names in place of internal ids."
      />

      <PageStack>
        <SettingsSection
          title="What to export"
          description={lastText ? `Last export: ${lastText}.` : undefined}
          actionsStart={
            dated ? (
              <Button size="3" variant="soft" color="gray" onClick={handleClearDates} disabled={!startDate && !endDate}>
                Clear dates
              </Button>
            ) : undefined
          }
          actions={
            <>
              {isExporting && (
                <Button size="3" variant="soft" color="gray" onClick={cancelDownload}>
                  Cancel
                </Button>
              )}
              <Button size="3" onClick={() => void EXPORTS[kind]()} disabled={isExporting || !!missing} loading={isExporting}>
                Download CSV
              </Button>
            </>
          }
        >
          <FormSection>
            <FormField label="Data" htmlFor="export-kind" labelId="export-kind-label" span="full" hint={chosen.about}>
              {/* Six choices side by side need a desktop's width; below it, the same choice as a list. */}
              <Box display={{ initial: 'none', lg: 'block' }}>
                <Flex>
                  <SegmentedControl.Root
                    size="3"
                    aria-labelledby="export-kind-label"
                    aria-describedby={fieldHintId('export-kind')}
                    value={kind}
                    onValueChange={(value) => chooseKind(value as ExportKind)}
                  >
                    {KINDS.map((each) => (
                      <SegmentedControl.Item key={each.value} value={each.value}>
                        {each.label}
                      </SegmentedControl.Item>
                    ))}
                  </SegmentedControl.Root>
                </Flex>
              </Box>
              <Box display={{ initial: 'block', lg: 'none' }}>
                <Select.Root size="3" value={kind} onValueChange={(value) => chooseKind(value as ExportKind)}>
                  <Select.Trigger id="export-kind" aria-labelledby="export-kind-label" className="w-full" />
                  <Select.Content>
                    {KINDS.map((each) => (
                      <Select.Item key={each.value} value={each.value}>
                        {each.label}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </Box>
            </FormField>

            {dated && (
              <>
                <FormField label="From" htmlFor="export-start" labelId="export-start-label" hint="Optional: leave empty to start at the first transaction.">
                  <RadixDatePicker
                    id="export-start"
                    aria-labelledby="export-start-label"
                    aria-describedby={fieldErrorDescribedBy('export-start', undefined, fieldHintId('export-start'))}
                    value={startDate}
                    onChange={setStartDate}
                    placeholder="Any date"
                    clearable
                    size="3"
                  />
                </FormField>

                <FormField
                  label="To"
                  htmlFor="export-end"
                  labelId="export-end-label"
                  hint="Optional: leave empty to go up to the latest."
                  error={rangeBackwards ? 'The end date is before the start date.' : undefined}
                >
                  <RadixDatePicker
                    id="export-end"
                    aria-labelledby="export-end-label"
                    aria-describedby={fieldErrorDescribedBy('export-end', rangeBackwards ? 'The end date is before the start date.' : undefined, fieldHintId('export-end'))}
                    value={endDate}
                    onChange={setEndDate}
                    placeholder="Any date"
                    clearable
                    size="3"
                  />
                </FormField>

                <FormField label="Account" htmlFor="export-account">
                  <Select.Root size="3" value={selectedAccountUuid || (kind === 'transactions' ? ALL_ACCOUNTS : '')} onValueChange={chooseAccount}>
                    <Select.Trigger id="export-account" placeholder="Choose an account" />
                    <Select.Content>
                      <Select.Item value={ALL_ACCOUNTS}>All accounts</Select.Item>
                      {accounts.map(account => (
                        <Select.Item key={account.uuid} value={account.uuid}>
                          {withAccountNumber(account.name, account.account_number)}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </FormField>
              </>
            )}

            {kind === 'budget-period' && (
              <FormField label="Budget period" htmlFor="export-budget-period">
                <Select.Root size="3" value={selectedBudgetPeriodUuid ?? ''} onValueChange={(value) => setSelectedBudgetPeriodUuid(value || null)}>
                  <Select.Trigger id="export-budget-period" placeholder="Choose a budget period" />
                  <Select.Content>
                    {periodChoices(budgetPeriods, selectedBudgetPeriodUuid).map(period => (
                      <Select.Item key={period.uuid} value={period.uuid}>
                        {periodLabel(period)} ({period.closed_at ? 'closed' : period.status})
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FormField>
            )}
          </FormSection>

          {isExporting && (
            <Flex direction="column" gap="2" mt="4">
              <Progress
                size="2"
                aria-label="Export progress"
                {...(progressValue === undefined ? {} : { value: progressValue })}
              />
              <Text as="p" size="2" color="gray" role="status" aria-live="polite">
                {progressText}
              </Text>
            </Flex>
          )}
          {failure && !isExporting && (
            <Box mt="4">
              <Notice tone="danger" title="The export didn’t finish">
                {failure}
              </Notice>
            </Box>
          )}
        </SettingsSection>

        <KeyValueList title="This export includes">
          <KeyValueRow label="Rows" value={rowsText()} note={rowsNote} />
          {dated && <KeyValueRow label="Range" value={rangeText} />}
          <KeyValueRow label="Columns" value={chosen.columns.length} note={chosen.columns.join(', ')} />
          <KeyValueRow label="Format" value="CSV, UTF-8" />
        </KeyValueList>
      </PageStack>
    </PageContainer>
  );
}

export default DataExportPage;
