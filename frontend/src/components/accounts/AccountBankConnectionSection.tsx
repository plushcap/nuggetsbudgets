import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { type UseFormReturn, useWatch } from 'react-hook-form';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Flex, Link, Select, Text, TextField } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { connectAccountToBank, getImportAccounts, type Account, type DiscoveredBankAccount, type User } from '../../services/api';
import { useUpdateAccountImportSettingsMutation } from '../../hooks/queries';
import { accountKeys, importKeys } from '../../hooks/queries/keys';
import { formatInstantDate } from '../../utils/dateUtils';
import { logger } from '../../utils/logger';
import { BANK_CONNECTION_PATH, CONNECTION_LABEL, CONNECTION_TONE, accountConnectionHealth } from '../AccountConnectionPill';
import FormSection, { FormField, ToggleField, fieldHintId } from '../FormSection';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps } from '../forms/FieldError';
import type { AccountFormData } from '../forms/AccountFormFields';
import { ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import SettingsSection from '../SettingsSection';
import StatusDot from '../StatusDot';
import { apiErrorMessage } from '../../utils/errors';
import { EMPTY_LIST } from '../../utils/emptyList';

/** The import settings a member turns on or off here; each saves as it changes. */
type ImportSwitch =
  | 'import_enabled'
  | 'import_account_rebalance'
  | 'import_auto_match_merchants'
  | 'import_auto_assign_budget_period'
  | 'import_auto_assign_budget_item'
  | 'import_auto_review';

const AUTOMATION: readonly (readonly [ImportSwitch, string, string])[] = [
  ['import_auto_match_merchants', 'Match merchants', 'Run the merchant rules on imported transactions.'],
  ['import_auto_assign_budget_period', 'Assign the budget period', 'Put imported transactions in the current budget period.'],
  ['import_auto_assign_budget_item', 'Assign budget items', 'File imported transactions with the budget matching rules.'],
  ['import_auto_review', 'Mark as reviewed', 'Imported transactions arrive already reviewed.'],
];

/** When the bank last answered for this account: the day and the time. */
const importTime = (instant: string | null | undefined): string =>
  formatInstantDate(instant ?? null, undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

interface AccountBankConnectionSectionProps {
  account: Account;
  /** The edit form: it holds the account's import settings, which its Save sends too. */
  form: UseFormReturn<AccountFormData>;
  /** The people who can open this ledger: whom imported transactions can be assigned to. */
  users: User[];
  /**
   * Whether this person may link the account to a bank account: the bank accounts come from
   * the organization's SimpleFin connection, which covers every ledger in it, so only its
   * admins (and deployment admins) do.
   */
  canConnect: boolean;
  /** Unlinks the account (after the page's confirmation): the red Disconnect section under a linked account. */
  onDisconnect?: (() => void) | undefined;
  disconnecting?: boolean;
}

/**
 * The edit account page's "Bank connection" tab. Linked: the SimpleFin account, the bank's
 * balance, and the import switches, each saved as it changes, then Disconnect in red. Not linked:
 * an organization admin picks one of the organization's bank accounts and connects it; the hint
 * says statements work instead.
 */
const AccountBankConnectionSection: React.FC<AccountBankConnectionSectionProps> = ({ account, form, users, canConnect, onDisconnect, disconnecting = false }) => {
  const uuid = account.uuid;
  const queryClient = useQueryClient();
  const updateImportSettingsMutation = useUpdateAccountImportSettingsMutation();
  const { control, setValue } = form;
  const [importAccountId, importEnabled, importAccountRebalance, matchMerchants, assignPeriod, assignItem, autoReview, defaultAssignee] = useWatch({
    control,
    name: [
      'import_account_id',
      'import_enabled',
      'import_account_rebalance',
      'import_auto_match_merchants',
      'import_auto_assign_budget_period',
      'import_auto_assign_budget_item',
      'import_auto_review',
      'import_default_assigned_to',
    ],
  });
  const switches: Record<ImportSwitch, boolean> = {
    import_enabled: importEnabled === true,
    import_account_rebalance: importAccountRebalance === true,
    import_auto_match_merchants: matchMerchants === true,
    import_auto_assign_budget_period: assignPeriod === true,
    import_auto_assign_budget_item: assignItem === true,
    import_auto_review: autoReview === true,
  };

  // Finding and linking a bank account: the organization's bank accounts, a live SimpleFin call,
  // asked for when an admin chooses to find them; once, and a failure is said here, not toasted.
  const [finding, setFinding] = useState(false);
  const discovery = useQuery({
    queryKey: importKeys.bankAccounts(),
    queryFn: getImportAccounts,
    enabled: canConnect && !importAccountId && finding,
    staleTime: 60_000,
    retry: false,
    meta: { suppressErrorToast: true },
  });
  const discovered: DiscoveredBankAccount[] = discovery.data?.accounts ?? EMPTY_LIST;
  const discovering = discovery.isLoading;
  const discoveryFailed = discovery.isError;
  const [selected, setSelected] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const connect = async () => {
    if (!selected) {
      toast.error('Please select a bank account');
      return;
    }
    setConnecting(true);
    try {
      await connectAccountToBank(uuid, selected);
      setValue('import_account_id', selected);
      setValue('import_enabled', true);
      setSelected(null);
      // The account's import fields (provider, last import) are the server's to say.
      void queryClient.invalidateQueries({ queryKey: accountKeys.all });
      toast.success('Bank account connected successfully!');
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to connect bank account');
      // Surface the server message (e.g. the duplicate-mapping guard naming the
      // ledger/account the bank account is already mapped to).
      toast.error(apiErrorMessage(error, 'Failed to connect bank account'));
    } finally {
      setConnecting(false);
    }
  };

  // `null` clears the default assignee (left out of the body, as `undefined` is, it was
  // "No valid settings provided").
  const saveSetting = async (field: ImportSwitch | 'import_default_assigned_to', value: boolean | number | null) => {
    try {
      await updateImportSettingsMutation.mutateAsync({ uuid, settings: { [field]: value } });
      setValue(field, (value ?? undefined) as never);
      toast.success('Import settings updated');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to update import settings'));
    }
  };

  if (!importAccountId) {
    const choosable = discovered.filter((bankAccount) => !bankAccount.mappings?.some((m) => m.accountUuid !== uuid));
    return (
      <SettingsSection
        title="Bank connection"
        description="Not connected. The balance comes from statements you enter."
        headerAction={<StatusDot tone="gray">Not connected</StatusDot>}
        {...(canConnect && finding
          ? {
              actions: (
                <Button size="3" type="button" onClick={() => void connect()} disabled={connecting || !selected} loading={connecting}>
                  Connect
                </Button>
              ),
            }
          : {})}
      >
        {canConnect && !finding ? (
          <Flex direction="column" gap="2" align="start">
            <Button size="3" type="button" variant="soft" color="gray" onClick={() => setFinding(true)}>
              Find bank accounts
            </Button>
            <Text as="p" size="2" color="gray">
              Lists the organization’s bank accounts through SimpleFin. Workplace plans often aren’t offered by SimpleFin; typing the balance from
              statements works.
            </Text>
          </Flex>
        ) : canConnect ? (
          <FormSection>
            <FormField
              label="SimpleFin account"
              htmlFor="bank-account-choice"
              hint={
                discoveryFailed
                  ? apiErrorMessage(discovery.error, 'The organization’s bank connection didn’t answer. Check it under Settings, Bank connection.')
                  : 'Workplace plans often aren’t offered by SimpleFin; typing the balance from statements works.'
              }
            >
              <FormSelectRoot value={selected ?? ''} onValueChange={setSelected} size="3" disabled={discovering || discovered.length === 0}>
                <Select.Trigger id="bank-account-choice" placeholder={discovering ? 'Finding the bank accounts…' : discovered.length === 0 ? 'No bank accounts found' : 'Choose an account…'} />
                <Select.Content>
                  {discovered.map((bankAccount) => {
                    // Already mapped to a DIFFERENT Nuggets account (in any of the org's ledgers)?
                    // Mapping it again would import the same bank transactions twice, so it can't
                    // be chosen, and says where it's linked. The connect-bank route rejects it too.
                    const existingMapping = bankAccount.mappings?.find((m) => m.accountUuid !== uuid);
                    return (
                      <Select.Item key={bankAccount.id} value={bankAccount.id} disabled={!!existingMapping}>
                        {[bankAccount.org?.name, bankAccount.name].filter(Boolean).join(' · ')} · {ledgerMoney(bankAccount.balance)}
                        {existingMapping ? ` (already linked to ${existingMapping.accountName} in ${existingMapping.tenantName})` : ''}
                      </Select.Item>
                    );
                  })}
                </Select.Content>
              </FormSelectRoot>
            </FormField>
          </FormSection>
        ) : (
          // The bank accounts come from the organization's SimpleFin connection.
          <Text as="p" size="2" color="gray">
            An organization admin can connect this account to the bank.
          </Text>
        )}
        {canConnect && discovered.length > 0 && choosable.length === 0 && (
          <Text as="p" size="2" color="gray">
            Every bank account the connection lists is already linked to another account.
          </Text>
        )}
      </SettingsSection>
    );
  }

  // Linked. Its health is worked out from what the last sync stored; null while automatic
  // import is off (or until the account's import fields have been read again).
  const health = accountConnectionHealth({ ...account, import_enabled: switches.import_enabled });
  const lastImport = importTime(account.import_last_sync);
  const balanceNote = [
    account.import_balance_date ? `As of ${importTime(account.import_balance_date)}` : null,
    account.import_available_balance != null ? `${ledgerMoney(account.import_available_balance)} available` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
    <SettingsSection
      title="Bank connection"
      description={lastImport ? `Linked through SimpleFin · last import ${lastImport}` : 'Linked through SimpleFin · nothing imported yet'}
      headerAction={
        health ? (
          <StatusDot tone={CONNECTION_TONE[health.status]}>{CONNECTION_LABEL[health.status]}</StatusDot>
        ) : (
          <StatusDot tone="gray">{switches.import_enabled ? 'Linked' : 'Import off'}</StatusDot>
        )
      }
    >
      {health && health.status !== 'connected' && (
        <Notice tone={health.status === 'disconnected' ? 'danger' : 'warn'} title={CONNECTION_LABEL[health.status]}>
          {health.reason}
          {health.needsReconnect && (
            <>
              <br />
              <Link asChild underline="always">
                <RouterLink to={BANK_CONNECTION_PATH}>Reconnect on the Bank connection page</RouterLink>
              </Link>
            </>
          )}
        </Notice>
      )}

      <FormSection>
        <FormField label="SimpleFin account" htmlFor="import-account-id" hint="To link a different bank account, disconnect this one first.">
          <TextField.Root
            id="import-account-id"
            size="3"
            readOnly
            value={importAccountId}
            {...fieldErrorProps('import-account-id', undefined, fieldHintId('import-account-id'))}
          />
        </FormField>

        {account.import_balance != null && (
          <FormField label="Bank balance" htmlFor="import-balance" {...(balanceNote ? { hint: balanceNote } : {})}>
            <TextField.Root
              id="import-balance"
              size="3"
              readOnly
              value={ledgerMoney(account.import_balance)}
              {...fieldErrorProps('import-balance', undefined, balanceNote ? fieldHintId('import-balance') : undefined)}
            />
          </FormField>
        )}

        <ToggleField
          label="Import automatically"
          hint="New transactions and the bank’s balance arrive with each sync."
          checked={switches.import_enabled}
          onCheckedChange={(checked) => void saveSetting('import_enabled', checked)}
        />
        <ToggleField
          label="Adjust the balance automatically"
          hint="After a sync, a balance adjustment brings the account to the bank’s balance."
          checked={switches.import_account_rebalance}
          onCheckedChange={(checked) => void saveSetting('import_account_rebalance', checked)}
        />
      </FormSection>

      <FormSection title="Imported transactions">
        {AUTOMATION.map(([field, label, hint]) => (
          <ToggleField key={field} label={label} hint={hint} checked={switches[field]} onCheckedChange={(checked) => void saveSetting(field, checked)} />
        ))}

        <FormField label="Default assignee" htmlFor="edit-account-default-assignee" hint="Who imported transactions are assigned to.">
          <FormSelectRoot
            value={defaultAssignee?.toString() || 'none'}
            onValueChange={(value) => void saveSetting('import_default_assigned_to', value === 'none' ? null : parseInt(value))}
            size="3"
          >
            <Select.Trigger
              id="edit-account-default-assignee"
              placeholder="No one"
              {...fieldErrorProps('edit-account-default-assignee', undefined, fieldHintId('edit-account-default-assignee'))}
            />
            <Select.Content>
              <Select.Item value="none">No one</Select.Item>
              {users.map((user) => (
                <Select.Item key={user.id} value={user.id.toString()}>
                  {[user.first_name, user.last_name].filter(Boolean).join(' ')}
                </Select.Item>
              ))}
            </Select.Content>
          </FormSelectRoot>
        </FormField>
      </FormSection>
    </SettingsSection>
    {onDisconnect && (
      <SettingsSection
        danger
        title="Disconnect"
        description="Imports stop. The account and its transactions stay."
        actions={
          <Button size="3" type="button" color="red" onClick={onDisconnect} disabled={disconnecting} loading={disconnecting}>
            Disconnect bank
          </Button>
        }
      />
    )}
    </>
  );
};

export default AccountBankConnectionSection;
