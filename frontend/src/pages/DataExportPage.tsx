import React, { useState, useMemo } from 'react';
import { Box, Button, Flex, SegmentedControl, Select } from '@radix-ui/themes';
import { exportTransactions, exportAccountTransactions, exportBudgetItems, exportAccounts, getBudgetPeriodItems } from '../services/api';
import type { BudgetPeriodItem } from '../services/api';
import {
  useAccountsQuery,
  useBudgetItemsQuery,
  useBudgetPeriodItemsQuery,
  useBudgetPeriodsQuery,
  usePaginatedTransactionsQuery,
} from '../hooks/queries';
import { periodLabel } from '../hooks/useBudgetPeriodSelection';
import { toast } from 'react-hot-toast';
import { logger } from '../utils/logger';
import { formatCalendarDate, todayLocal } from '../utils/dateUtils';
import { periodChoices } from '../utils/budgetPeriods';
import { EMPTY_LIST } from '../utils/emptyList';
import { escapeCsvValue, isCalendarDay } from '@nuggets/shared';
import { saveBlob } from '../utils/saveBlob';
import PageContainer, { PageStack } from '../components/PageContainer';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SettingsSection from '../components/SettingsSection';
import FormSection, { FormField, fieldHintId } from '../components/FormSection';
import { fieldErrorDescribedBy } from '../components/forms/FieldError';
import RadixDatePicker from '../components/RadixDatePicker';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';

/** What the page can export: each is one of the app's exports. */
type ExportKind = 'transactions' | 'one-account' | 'budget-period' | 'budget-items' | 'accounts';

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
      'Last payment date', 'Next payment date', 'Recurring amount varies', 'Goal target amount', 'Goal target date',
      'Icon', 'Color', 'Status', 'Tags', 'Created at', 'Updated at',
    ],
  },
  {
    value: 'accounts',
    label: 'Accounts',
    about: 'Every account with its UUID, to match the account_uuid column of a transaction import.',
    columns: [
      'UUID', 'Name', 'Account type', 'Account group', 'Type', 'Subtype', 'Institution', 'Account number', 'Routing number',
      'Balance', 'Bank balance', 'Bank available balance', 'Bank balance date',
      'Excluded from balance', 'Hidden', 'Transactions hidden', 'Closed', 'Envelope account', 'Requires zero balance',
      'Sort order', 'Notes', 'Created at', 'Updated at',
    ],
  },
];

/** The account picker's value for every account: the whole ledger's transactions. */
const ALL_ACCOUNTS = 'all';

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const shownDay = (day: string) => formatCalendarDate(day, undefined, { year: 'numeric', month: 'short', day: 'numeric' });

const DataExportPage: React.FC = () => {
  const [kind, setKind] = useState<ExportKind>('transactions');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isExporting, setIsExporting] = useState(false);

  // One account's export: the accounts the ledger shows (not hidden, not closed).
  const { data: allAccounts = EMPTY_LIST } = useAccountsQuery();
  const accounts = useMemo(() => allAccounts.filter(a => !a.hide_account && !a.close_account), [allAccounts]);
  const [selectedAccountUuid, setSelectedAccountUuid] = useState<string>('');

  // Budget period export
  const { data: budgetPeriods = EMPTY_LIST } = useBudgetPeriodsQuery();
  const [selectedBudgetPeriodUuid, setSelectedBudgetPeriodUuid] = useState<string | null>(null);

  const chosen = KINDS.find((each) => each.value === kind) ?? KINDS[0]!;
  const dated = kind === 'transactions' || kind === 'one-account';
  const rangeBackwards = !!startDate && !!endDate && startDate > endDate;
  // A day the server takes.
  const rangeUsable = (!startDate || isCalendarDay(startDate)) && (!endDate || isCalendarDay(endDate)) && !rangeBackwards;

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

  const handleExportTransactions = async () => {
    if (rangeBackwards) {
      toast.error('Start date must be before or equal to end date');
      return;
    }

    setIsExporting(true);
    try {
      const blob = await exportTransactions(dateParams());
      saveBlob(blob, `transactions${dateRangeSuffix}_${todayLocal()}.csv`);

      toast.success('Transaction export completed successfully');
    } catch (error) {
      logger.error({ err: error, startDate, endDate }, 'Error exporting transactions');
      toast.error('Failed to export transactions');
    } finally {
      setIsExporting(false);
    }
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

    if (rangeBackwards) {
      toast.error('Start date must be before or equal to end date');
      return;
    }

    setIsExporting(true);
    try {
      const blob = await exportAccountTransactions(selectedAccountUuid, dateParams());
      const selectedAccount = accounts.find(a => a.uuid === selectedAccountUuid);
      const accountNameClean = selectedAccount?.name.replace(/[^a-zA-Z0-9]/g, '_') || 'account';
      saveBlob(blob, `${accountNameClean}_transactions${dateRangeSuffix}_${todayLocal()}.csv`);

      toast.success('Account transaction export completed successfully');
    } catch (error) {
      logger.error({ err: error, selectedAccountUuid, startDate, endDate }, 'Error exporting account transactions');
      toast.error('Failed to export account transactions');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportBudget = async () => {
    if (!selectedBudgetPeriodUuid) {
      toast.error('Please select a budget period');
      return;
    }

    setIsExporting(true);
    try {
      // Fetch budget period items using existing API
      const response = await getBudgetPeriodItems(selectedBudgetPeriodUuid);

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

      toast.success('Budget export completed successfully');
    } catch (error) {
      logger.error({ err: error, selectedBudgetPeriodUuid }, 'Error exporting budget');
      toast.error('Failed to export budget');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportBudgetItems = async () => {
    setIsExporting(true);
    try {
      saveBlob(await exportBudgetItems(), `budget_items_${todayLocal()}.csv`);

      toast.success('Budget items export completed successfully');
    } catch (error) {
      logger.error({ err: error }, 'Error exporting budget items');
      toast.error('Failed to export budget items');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportAccountsList = async () => {
    setIsExporting(true);
    try {
      saveBlob(await exportAccounts(), `accounts_${todayLocal()}.csv`);

      toast.success('Accounts list export completed successfully');
    } catch (error) {
      logger.error({ err: error }, 'Error exporting accounts list');
      toast.error('Failed to export accounts list');
    } finally {
      setIsExporting(false);
    }
  };

  const EXPORTS: Record<ExportKind, () => Promise<void>> = {
    transactions: handleExportTransactions,
    'one-account': handleExportAccountTransactions,
    'budget-period': handleExportBudget,
    'budget-items': handleExportBudgetItems,
    accounts: handleExportAccountsList,
  };

  // What the export still needs before it can be downloaded.
  const missing = kind === 'one-account' && !selectedAccountUuid ? 'Choose an account' : kind === 'budget-period' && !selectedBudgetPeriodUuid ? 'Choose a budget period' : null;

  /** How many rows the file will have, in words; a dash when the app couldn't say. */
  const rowsText = (): string => {
    if (missing) return missing;
    const counted = (query: { isLoading: boolean; isError: boolean }, count: number | undefined, one: string) =>
      query.isLoading ? 'Counting…' : query.isError || count === undefined ? '—' : plural(count, one);
    switch (kind) {
      case 'transactions':
      case 'one-account':
        if (rangeBackwards) return 'The range ends before it starts';
        if (!countable) return '—';
        return counted(transactionCount, transactionCount.data?.pagination.total, 'transaction');
      case 'budget-period':
        return counted(periodItems, periodItems.data?.data.length, 'budget item');
      case 'budget-items':
        return counted(budgetItems, budgetItems.data?.length, 'budget item');
      case 'accounts':
        return counted(everyAccount, everyAccount.data?.length, 'account');
    }
  };
  const rowsNote =
    dated && !missing && !rangeBackwards
      ? 'A split transaction’s parts are rows of their own, so the file can hold more.'
      : kind === 'accounts'
        ? 'Hidden and closed accounts too.'
        : undefined;

  const rangeText =
    startDate || endDate
      ? `${startDate ? shownDay(startDate) : 'The beginning'} to ${endDate ? shownDay(endDate) : 'the present'}`
      : 'All dates';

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
          actionsStart={
            dated ? (
              <Button size="3" variant="soft" color="gray" onClick={handleClearDates} disabled={!startDate && !endDate}>
                Clear dates
              </Button>
            ) : undefined
          }
          actions={
            <Button size="3" onClick={() => void EXPORTS[kind]()} disabled={isExporting || !!missing} loading={isExporting}>
              Download CSV
            </Button>
          }
        >
          <FormSection>
            <FormField label="Data" htmlFor="export-kind" labelId="export-kind-label" span="full" hint={chosen.about}>
              {/* Five choices side by side need a desktop's width; below it, the same choice as a list. */}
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
                          {account.name}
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
};

export default DataExportPage;
