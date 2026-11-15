import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { type UseFormReturn, useWatch } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import { Box, Button, Flex, Link, RadioGroup, Select, Text, TextField } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { connectAccountToBank, getImportAccounts, type Account, type DiscoveredBankAccount, type User } from '../../services/api';
import { useUpdateAccountImportSettingsMutation } from '../../hooks/queries';
import { accountKeys } from '../../hooks/queries/keys';
import { formatInstantDate } from '../../utils/dateUtils';
import { logger } from '../../utils/logger';
import { BANK_CONNECTION_PATH, CONNECTION_LABEL, CONNECTION_TONE, accountConnectionHealth } from '../AccountConnectionPill';
import FormActions from '../FormActions';
import FormSection, { FormField, ToggleField, fieldHintId } from '../FormSection';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps } from '../forms/FieldError';
import type { AccountFormData } from '../forms/AccountFormFields';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import SettingsSection from '../SettingsSection';
import StatusDot from '../StatusDot';
import { SMALL_TEXT, cx } from '../templateStyles';
import { apiErrorMessage } from '../../utils/errors';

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
}

/**
 * The edit account page's "Bank connection" section. Linked: the SimpleFin account, the bank's
 * balance, and the import switches, each saved as it changes. Not linked: an organization
 * admin finds the organization's bank accounts and links one. Unlinking is in the page's
 * "Hide or close" section.
 */
const AccountBankConnectionSection: React.FC<AccountBankConnectionSectionProps> = ({ account, form, users, canConnect }) => {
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

  // Finding and linking a bank account.
  const [choosing, setChoosing] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredBankAccount[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const stopChoosing = () => {
    setChoosing(false);
    setDiscovered([]);
    setSelected(null);
  };

  const discover = async () => {
    setConnecting(true);
    try {
      // The organization's SimpleFin connection lists its accounts.
      const { accounts } = await getImportAccounts();
      setDiscovered(accounts);
      setChoosing(true);
      toast.success(`Found ${accounts.length} bank accounts`);
    } catch (error) {
      logger.error({ err: error }, 'Failed to discover bank accounts');
      toast.error('Failed to discover bank accounts. Check the SimpleFin connection under Settings, Bank connection.');
    } finally {
      setConnecting(false);
    }
  };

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
      stopChoosing();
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
    return (
      <SettingsSection
        title="Bank connection"
        description={
          canConnect
            ? 'Connect this account to your bank for automatic balance updates and transaction sync.'
            : // The bank accounts come from the organization's SimpleFin connection.
              'An organization admin can connect this account to the bank.'
        }
        headerAction={<StatusDot tone="gray">Not connected</StatusDot>}
      >
        {canConnect && !choosing && (
          <FormActions divider={false} align="start">
            <Button size="3" type="button" variant="soft" color="gray" onClick={discover} disabled={connecting} loading={connecting}>
              Discover bank accounts
            </Button>
          </FormActions>
        )}

        {canConnect && choosing && (
          <>
            <Flex direction="column" gap="2">
              <Text as="div" id="bank-account-choice" weight="medium" className={SMALL_TEXT}>
                Choose the bank account to connect
              </Text>
              {discovered.length === 0 ? (
                <Text as="p" size="2" color="gray">
                  The bank connection lists no accounts.
                </Text>
              ) : (
                <Box maxHeight="264px" overflowY="auto" className="border border-[var(--hairline)] rounded-[var(--radius-2)]">
                  <RadioGroup.Root value={selected ?? ''} onValueChange={setSelected} aria-labelledby="bank-account-choice">
                    {discovered.map((bankAccount) => {
                      // Already mapped to a DIFFERENT Nuggets account (in any of the
                      // org's ledgers)? Mapping it again would import the same bank
                      // transactions twice, so it can't be chosen, and says where it's
                      // linked. The connect-bank route rejects it too.
                      const existingMapping = bankAccount.mappings?.find((m) => m.accountUuid !== uuid);
                      return (
                        <Flex
                          key={bankAccount.id}
                          asChild
                          align="center"
                          gap="3"
                          px="3"
                          py="2"
                          className={cx(
                            'border-b border-[var(--hairline-soft)] last:border-b-0',
                            existingMapping ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-[var(--surface-subtle)]',
                          )}
                        >
                          <label>
                            <RadioGroup.Item value={bankAccount.id} disabled={!!existingMapping} />
                            <Flex direction="column" flexGrow="1" minWidth="0">
                              <Text size="2" weight="medium" {...(existingMapping ? { color: 'gray' as const } : {})}>
                                {bankAccount.name}
                              </Text>
                              {bankAccount.org?.name && (
                                <Text size="1" color="gray">
                                  {bankAccount.org.name}
                                </Text>
                              )}
                              {existingMapping && (
                                <Text size="1" color="amber">
                                  Already linked to {existingMapping.accountName} in {existingMapping.tenantName}
                                </Text>
                              )}
                            </Flex>
                            <Text size="2" weight="medium" {...(existingMapping ? { color: 'gray' as const } : {})}>
                              <Money amount={bankAccount.balance} />
                            </Text>
                          </label>
                        </Flex>
                      );
                    })}
                  </RadioGroup.Root>
                </Box>
              )}
            </Flex>
            <FormActions>
              <Button size="3" type="button" variant="soft" color="gray" onClick={stopChoosing}>
                Cancel
              </Button>
              <Button size="3" type="button" onClick={connect} disabled={connecting || !selected} loading={connecting}>
                Connect selected account
              </Button>
            </FormActions>
          </>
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
  );
};

export default AccountBankConnectionSection;
