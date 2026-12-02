import React, { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { History, Link2Off, MoreHorizontal } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { Box, Button, Dialog, DropdownMenu, Flex, IconButton, Select, Table, Text } from '@radix-ui/themes';
import { useAccountsQuery, useSimpleFinAccountsQuery } from '../hooks/queries';
import { accountKeys } from '../hooks/queries/keys';
import { connectAccountToBank, disconnectBankAccount } from '../services/api';
import type { Account, SimpleFinAccountInfo } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useConfirmation } from '../hooks/useConfirmation';
import { logger } from '../utils/logger';
import { apiErrorMessage, errorCode } from '../utils/errors';
import { formatInstantDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SimpleFinAccountDetailDialog, {
  DEFAULT_HISTORY_WINDOW,
  HISTORY_WINDOWS,
  type HistoryWindow,
} from '../components/SimpleFinAccountDetailDialog';
import ConfirmationDialog from '../components/ConfirmationDialog';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import BankConnectionTabs from '../components/BankConnectionTabs';
import FilterBar, { FilterChoice } from '../components/FilterBar';
import TableCard, { ActionsCell, ActionsHeaderCell, RowLink, TableRow } from '../components/TableCard';
import StatusDot, { type StatusTone } from '../components/StatusDot';
import { FormField } from '../components/FormSection';
import FormActions from '../components/FormActions';
import { SMALL_TEXT } from '../components/templateStyles';
import { accountEditPath } from '../utils/accountPaths';
import { withAccountNumber } from '../utils/accountNumber';

// How fresh the bank's balance is (the API's three words): the stalest first, so what needs
// attention is at the top.
const STATUS_ORDER: Record<SimpleFinAccountInfo['status'], number> = { Disconnected: 0, Stale: 1, Connected: 2 };
const STATUS_TONE: Record<SimpleFinAccountInfo['status'], StatusTone> = { Disconnected: 'red', Stale: 'amber', Connected: 'green' };

const formatDate = (dateStr: string | null) =>
  dateStr ? formatInstantDate(dateStr, undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';

const countOf = (accounts: SimpleFinAccountInfo[], status: SimpleFinAccountInfo['status']) =>
  accounts.filter((account) => account.status === status).length;

const SimpleFinAccountsPage: React.FC = () => {
  // The organization's SimpleFin connection covers every ledger in it, so only its
  // admins may list its bank accounts.
  const { orgRole, isDeploymentAdmin } = useAuth();
  const canView = orgRole === 'admin' || isDeploymentAdmin;
  // Inline error UI below, so suppress the global error toast.
  const accountsQuery = useSimpleFinAccountsQuery({ enabled: canView, meta: { suppressErrorToast: true } });
  const bankAccounts: SimpleFinAccountInfo[] = accountsQuery.data?.accounts ?? EMPTY_LIST;
  const errors = accountsQuery.data?.errors ?? [];
  const loading = accountsQuery.isLoading;
  // No connection yet is a state of its own, in the page's words (the server's name an old menu).
  const notConnected = accountsQuery.isError && errorCode(accountsQuery.error) === 'NO_SIMPLEFIN_CONNECTION';
  const fetchError = !accountsQuery.isError
    ? null
    : notConnected
      ? 'No bank is connected for this organization yet. Connect one on the Connection tab.'
      : apiErrorMessage(accountsQuery.error, 'Failed to load SimpleFin accounts');
  const fetchAccounts = () => { void accountsQuery.refetch(); };

  // This ledger's accounts (hidden ones too): which of them each bank account feeds, and what
  // an unmapped one can be mapped to.
  const { data: ledgerAccounts = EMPTY_LIST as Account[] } = useAccountsQuery(true, { enabled: canView, meta: { suppressErrorToast: true } });
  const mappedTo = useMemo(() => {
    const byBankId = new Map<string, Account>();
    for (const account of ledgerAccounts) {
      if (account.import_account_id) byBankId.set(account.import_account_id, account);
    }
    return byBankId;
  }, [ledgerAccounts]);

  const sorted = useMemo(
    () =>
      [...bankAccounts].sort(
        (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.simplefin_name.localeCompare(b.simplefin_name),
      ),
    [bankAccounts],
  );

  // Live, read-only drill-down modal (research; not stored), over the chosen window.
  const [detailAccount, setDetailAccount] = useState<{ id: string; name: string } | null>(null);
  const [historyWindow, setHistoryWindow] = useState<HistoryWindow>(DEFAULT_HISTORY_WINDOW);
  const showHistory = (account: SimpleFinAccountInfo) => setDetailAccount({ id: account.simplefin_account_id, name: account.simplefin_name });

  // Mapping a bank account to one of this ledger's accounts, and taking the mapping away.
  const queryClient = useQueryClient();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [mapping, setMapping] = useState<SimpleFinAccountInfo | null>(null);
  const [mapTarget, setMapTarget] = useState('');
  const [saving, setSaving] = useState(false);
  const afterMappingChange = () => {
    void queryClient.invalidateQueries({ queryKey: accountKeys.all });
    void accountsQuery.refetch();
  };
  const openMapping = (account: SimpleFinAccountInfo) => {
    // The account the page was opened for (`?account=`), while it can still be mapped.
    setMapTarget(wanted?.uuid ?? '');
    setMapping(account);
  };
  const saveMapping = async () => {
    if (!mapping || !mapTarget) return;
    setSaving(true);
    try {
      await connectAccountToBank(mapTarget, mapping.simplefin_account_id);
      toast.success(`"${mapping.simplefin_name}" now feeds ${ledgerAccounts.find((account) => account.uuid === mapTarget)?.name ?? 'the account'}`);
      setMapping(null);
      afterMappingChange();
    } catch (error) {
      logger.error({ err: error }, 'Failed to map a bank account');
      // The server's reason: e.g. the ledger and account the bank account is mapped to already.
      toast.error(apiErrorMessage(error, 'Failed to map the bank account'));
    } finally {
      setSaving(false);
    }
  };
  const unmap = async (bankAccount: SimpleFinAccountInfo, account: Account) => {
    const confirmed = await confirmAsync({
      title: 'Unmap this bank account?',
      message: `"${bankAccount.simplefin_name}" will stop feeding "${account.name}".`,
      variant: 'warning',
      confirmText: 'Unmap',
      cancelText: 'Keep mapping',
      icon: <Link2Off size={24} />,
      details: ['Transactions already imported stay where they are', 'Nothing more is imported into the account until it is mapped again'],
    });
    if (!confirmed) return;
    try {
      await disconnectBankAccount(account.uuid);
      toast.success(`"${bankAccount.simplefin_name}" is no longer mapped`);
      afterMappingChange();
    } catch (error) {
      logger.error({ err: error }, 'Failed to unmap a bank account');
      toast.error(apiErrorMessage(error, 'Failed to unmap the bank account'));
    }
  };
  // What a bank account can be mapped to: an open account of this ledger no bank account feeds yet.
  const mappable = useMemo(
    () => ledgerAccounts.filter((account) => !account.import_account_id && !account.close_account).sort((a, b) => a.name.localeCompare(b.name)),
    [ledgerAccounts],
  );

  // `?account=<uuid>`: the Nuggets account someone came here to map (the step offered after
  // creating one). It is chosen already in the "Map to…" dialog, and named above the table,
  // while it is one of this ledger's accounts that can be mapped; any other value is ignored.
  const [searchParams] = useSearchParams();
  const wantedUuid = searchParams.get('account');
  const wanted = wantedUuid ? mappable.find((account) => account.uuid === wantedUuid) : undefined;

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · Bank connection"
      title="Bank accounts"
      subtitle="Accounts SimpleFin sees, and which Nuggets account each one feeds."
    />
  );

  if (!canView) {
    return (
      <PageContainer>
        {header}
        <PageStack>
          <BankConnectionTabs />
          <Notice tone="neutral" title="For organization admins">
            The bank accounts on your organization&apos;s SimpleFin connection belong to all of its
            ledgers, so only an organization admin can see them here.
          </Notice>
        </PageStack>
      </PageContainer>
    );
  }

  const mapped = bankAccounts.filter((account) => account.nuggets_account_name).length;

  return (
    <PageContainer>
      {header}
      <PageStack>
        <BankConnectionTabs />

        {errors.length > 0 && (
          <Notice tone="warn" title="SimpleFin connection issues">
            {errors.map((err, i) => (
              <Text as="span" key={i} className="block">
                {err.msg}
                {err.code ? ` (${err.code})` : null}
              </Text>
            ))}
          </Notice>
        )}

        {fetchError && <Notice tone={notConnected ? 'warn' : 'danger'}>{fetchError}</Notice>}

        {wanted && !fetchError && (
          <Notice title={`Choose the bank account that feeds ${wanted.name}`}>
            Find it below and choose “Map to…”: {wanted.name} is filled in for you.
          </Notice>
        )}

        <FilterBar
          label="Bank history window"
          actions={
            <>
              {bankAccounts.length > 0 && (
                <Text color="gray" className={SMALL_TEXT}>
                  {mapped} of {bankAccounts.length} mapped
                  {` · ${countOf(bankAccounts, 'Connected')} connected`}
                  {countOf(bankAccounts, 'Stale') > 0 && ` · ${countOf(bankAccounts, 'Stale')} stale`}
                  {countOf(bankAccounts, 'Disconnected') > 0 && ` · ${countOf(bankAccounts, 'Disconnected')} disconnected`}
                </Text>
              )}
              <Button size="2" variant="soft" color="gray" onClick={fetchAccounts} loading={accountsQuery.isFetching}>
                Refresh
              </Button>
            </>
          }
        >
          <Text color="gray" className={SMALL_TEXT}>
            Bank history
          </Text>
          <FilterChoice label="Days of bank history shown" value={historyWindow} onValueChange={setHistoryWindow} options={HISTORY_WINDOWS} />
        </FilterBar>

        {loading ? (
          <PageLoader label="Loading bank accounts" />
        ) : (
          <TableCard
            label="Bank accounts"
            minWidth="0"
            empty={
              bankAccounts.length > 0 ? undefined : fetchError ? (
                <EmptyState
                  bare
                  title="No bank accounts to show"
                  description="Check the organization's SimpleFin connection, then try again."
                  action={
                    <>
                      <Button variant="soft" color="gray" asChild>
                        <Link to="/settings/import-settings">Open the connection</Link>
                      </Button>
                      <Button onClick={fetchAccounts}>Try again</Button>
                    </>
                  }
                />
              ) : (
                <EmptyState
                  bare
                  title="No bank accounts found"
                  description="SimpleFin returned no accounts. Check the connection."
                  action={
                    <Button variant="soft" color="gray" asChild>
                      <Link to="/settings/import-settings">Open the connection</Link>
                    </Button>
                  }
                />
              )
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Bank account</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className="max-sm:hidden whitespace-nowrap">Nuggets account</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className="max-md:hidden whitespace-nowrap">Last transaction</Table.ColumnHeaderCell>
                <ActionsHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {sorted.map((bankAccount) => {
                const account = mappedTo.get(bankAccount.simplefin_account_id);
                const nuggetsAccount = account ? (
                  <RowLink to={`/accounts/${account.uuid}`}>{withAccountNumber(account.name, account.account_number)}</RowLink>
                ) : bankAccount.nuggets_account_name ? (
                  <Text weight="medium">{bankAccount.nuggets_account_name}</Text>
                ) : (
                  <Flex align="center" gap="2" wrap="wrap">
                    <Text color="gray">Not mapped</Text>
                    <Button size="1" variant="soft" color="gray" onClick={() => openMapping(bankAccount)}>
                      Map to…
                    </Button>
                  </Flex>
                );
                return (
                  <TableRow key={bankAccount.simplefin_account_id} align="center">
                    <Table.RowHeaderCell>
                      <Flex direction="column" minWidth="0" gap="1">
                        <Box>
                          <Button
                            type="button"
                            variant="ghost"
                            className="max-w-full underline decoration-[var(--gray-7)] decoration-1 underline-offset-[3px] text-left"
                            onClick={() => showHistory(bankAccount)}
                          >
                            <Text weight="medium">{bankAccount.simplefin_name}</Text>
                          </Button>
                        </Box>
                        <Text color="gray" weight="regular" className={SMALL_TEXT}>
                          {bankAccount.simplefin_org ? `${bankAccount.simplefin_org} · ` : ''}
                          {/* The whole id on a phone, which has no hover to read a cut one's title. */}
                          <Text className="font-mono break-all sm:hidden">{bankAccount.simplefin_account_id}</Text>
                          <Text className="font-mono break-all max-sm:hidden" title={bankAccount.simplefin_account_id}>
                            {bankAccount.simplefin_account_id.length > 30
                              ? `${bankAccount.simplefin_account_id.substring(0, 30)}…`
                              : bankAccount.simplefin_account_id}
                          </Text>
                        </Text>
                        <Flex align="center" gap="1" wrap="wrap" className="sm:hidden">
                          {account && (
                            <Text color="gray" weight="regular" className={SMALL_TEXT}>
                              Feeds
                            </Text>
                          )}
                          {nuggetsAccount}
                        </Flex>
                      </Flex>
                    </Table.RowHeaderCell>
                    <Table.Cell className="max-sm:hidden">{nuggetsAccount}</Table.Cell>
                    <Table.Cell className="whitespace-nowrap">
                      <StatusDot tone={STATUS_TONE[bankAccount.status]}>{bankAccount.status}</StatusDot>
                    </Table.Cell>
                    <Table.Cell className="max-md:hidden whitespace-nowrap">
                      <Text color="gray">{formatDate(bankAccount.last_transaction_date)}</Text>
                    </Table.Cell>
                    <ActionsCell>
                      <IconButton variant="ghost" color="gray" aria-label={`Show bank history for ${bankAccount.simplefin_name}`} onClick={() => showHistory(bankAccount)}>
                        <History size={15} />
                      </IconButton>
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          <IconButton variant="ghost" color="gray" aria-label={`More for ${bankAccount.simplefin_name}`}>
                            <MoreHorizontal size={16} />
                          </IconButton>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          <DropdownMenu.Item onSelect={() => showHistory(bankAccount)}>Show bank history</DropdownMenu.Item>
                          {account ? (
                            <>
                              <DropdownMenu.Item asChild>
                                <Link to={`/accounts/${account.uuid}`}>Open {account.name}</Link>
                              </DropdownMenu.Item>
                              <DropdownMenu.Item asChild>
                                <Link to={accountEditPath(account.uuid, 'bank')}>Import settings</Link>
                              </DropdownMenu.Item>
                              <DropdownMenu.Separator />
                              <DropdownMenu.Item color="red" onSelect={() => void unmap(bankAccount, account)}>
                                Unmap…
                              </DropdownMenu.Item>
                            </>
                          ) : (
                            !bankAccount.nuggets_account_name && (
                              <DropdownMenu.Item onSelect={() => openMapping(bankAccount)}>Map to…</DropdownMenu.Item>
                            )
                          )}
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
                    </ActionsCell>
                  </TableRow>
                );
              })}
            </Table.Body>
          </TableCard>
        )}
      </PageStack>

      <SimpleFinAccountDetailDialog
        accountId={detailAccount?.id ?? null}
        accountName={detailAccount?.name ?? ''}
        open={detailAccount !== null}
        onOpenChange={(open) => { if (!open) setDetailAccount(null); }}
        window={historyWindow}
        onWindowChange={setHistoryWindow}
      />

      <Dialog.Root open={mapping !== null} onOpenChange={(open) => { if (!open) setMapping(null); }}>
        <Dialog.Content maxWidth="480px">
          <Dialog.Title>Map to a Nuggets account</Dialog.Title>
          <Dialog.Description size="2" color="gray" mb="4">
            Choose the account in this ledger that &ldquo;{mapping?.simplefin_name}&rdquo; feeds. Its transactions are
            imported into that account from the next sync.
          </Dialog.Description>
          <Flex direction="column" gap="4">
            {mappable.length === 0 ? (
              <Notice tone="neutral">Every open account in this ledger is mapped to a bank account already.</Notice>
            ) : (
              <FormField label="Nuggets account" htmlFor="map-target">
                <Select.Root size="3" value={mapTarget} onValueChange={setMapTarget}>
                  <Select.Trigger id="map-target" placeholder="Choose an account" />
                  <Select.Content>
                    {mappable.map((account) => (
                      <Select.Item key={account.uuid} value={account.uuid}>
                        {withAccountNumber(account.name, account.account_number)}
                        {account.institution_name ? ` · ${account.institution_name}` : ''}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FormField>
            )}
            <FormActions>
              <Button size="3" type="button" variant="soft" color="gray" onClick={() => setMapping(null)}>
                Cancel
              </Button>
              <Button size="3" type="button" disabled={!mapTarget} loading={saving} onClick={() => void saveMapping()}>
                Map account
              </Button>
            </FormActions>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default SimpleFinAccountsPage;
