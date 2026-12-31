import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { withUnreadableAmounts } from '../components/forms/optionalAmount';
import { ACCOUNT_TYPE_LABELS, accountGroup, accountUpdateSchemaFor, assetType } from '@nuggets/shared';
import { groupFollowsKind } from '../utils/accountKinds';
import { logger } from '../utils/logger';
import { apiErrorMessage } from '../utils/errors';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { disconnectBankAccount, type Account, type Institution, type User } from '../services/api';
import {
  useAccountQuery,
  useAccountsQuery,
  useInstitutionsQuery,
  useUsersQuery,
  useUpdateAccountWithImageMutation,
} from '../hooks/queries';
import { accountKeys } from '../hooks/queries/keys';
import { ownImageSrc } from '../utils/safeUrls';
import { Button } from '@radix-ui/themes';
import { EMPTY_LIST } from '../utils/emptyList';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { useAuth } from '../contexts/AuthContext';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import SettingsSection from '../components/SettingsSection';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { useConfirmation } from '../hooks/useConfirmation';
import AccountFormFields, { type AccountFormData } from '../components/forms/AccountFormFields';
import { accountFormData, accountFormInvalid, accountFormValues } from '../utils/accountFormData';
import AccountImageField, { useAccountImage } from '../components/forms/AccountImageField';
import AccountBankConnectionSection from '../components/accounts/AccountBankConnectionSection';
import PageContainer, { PageStack } from '../components/PageContainer';
import { ParamTabPanel, ParamTabs, useParamTab, type ParamTab } from '../components/TabNav';
import AccountBudgetingFields from '../components/accounts/AccountBudgetingFields';
import AccountInvestmentsTab, { useInvestmentsDraft } from '../components/accounts/AccountInvestmentsTab';
import AccountTaxesTab, { useTaxesDraft } from '../components/accounts/AccountTaxesTab';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { useLeaveGuard } from '../hooks/useLeaveGuard';
import { holdsInvestments } from '../utils/accountKinds';
import type { AccountEditTab } from '../utils/accountPaths';

/** Whether "More" has anything in it already, so the form opens it. */
const hasMoreValues = (account: Account): boolean =>
  !!(
    account.account_number ||
    account.routing_number ||
    account.notes ||
    account.instructions ||
    account.account_image ||
    account.exclude_account_balance ||
    account.hide_transactions ||
    // A group someone chose (another than its type's own), or one from before today's lists.
    !groupFollowsKind(account.type || assetType.enum.Asset, account.account_type, account.account_group)
  );

const EditAccountPage: React.FC = () => {
  const navigate = useNavigate();
  const { uuid } = useParams<{ uuid: string }>();
  const { data: account, isLoading: loadingAccount } = useAccountQuery(uuid);
  const { data: institutions = EMPTY_LIST, isLoading: loadingInstitutions } = useInstitutionsQuery();
  const { data: allAccounts = EMPTY_LIST, isLoading: loadingAccounts } = useAccountsQuery(false);
  // The people who can open this ledger: whom imported transactions can be assigned to.
  const { data: users = EMPTY_LIST, isLoading: loadingUsers } = useUsersQuery();
  // … / Accounts / <the account> / Edit
  useBreadcrumb(account ? [{ label: account.name, to: `/accounts/${account.uuid}` }] : [], 'Edit');

  // The form mounts once the account and its option lists have loaded, seeded with the
  // account, so every Select holds its value from its first render.
  if (loadingAccount || loadingInstitutions || loadingAccounts || loadingUsers) {
    return (
      <PageContainer width="form">
        <PageLoader label="Loading account..." />
      </PageContainer>
    );
  }

  if (!account) {
    return (
      <PageContainer width="form">
        <PageHeader eyebrow="Ledger · Accounts" title="Edit account" backPath="/accounts" backLabel="Back to accounts" />
        <EmptyState
          title="Account not found"
          description="It may have been deleted, or the link is out of date."
          action={
            <Button variant="soft" color="gray" onClick={() => navigate('/accounts')}>
              Back to accounts
            </Button>
          }
        />
      </PageContainer>
    );
  }

  return (
    // Keyed on the account: opening another one starts a fresh form.
    <EditAccountForm
      key={account.uuid}
      account={account}
      institutions={institutions}
      otherAccounts={allAccounts.filter((a) => a.id !== account.id)}
      users={users}
    />
  );
};

interface EditAccountFormProps {
  account: Account;
  institutions: Institution[];
  /** The ledger's other accounts: the default pay-from / transfer choices. */
  otherAccounts: Account[];
  users: User[];
}

/** The Details tab's fields: sent from the form by its Save, and as saved by any other write. */
const DETAILS_FIELDS = [
  'name',
  'type',
  'account_type',
  'account_group',
  'subtype',
  'institution_id',
  'account_number',
  'routing_number',
  'statements_url',
  'statement_instructions',
  'notes',
  'instructions',
  'icon',
  'custom_sort',
  'exclude_account_balance',
  'hide_transactions',
  'is_envelope_account',
  'require_zero_balance',
  'default_pay_from_account_id',
] as const satisfies readonly (keyof AccountFormData)[];

/** What an agent can write while the page is open: sent only when changed here, so its newer text stays. */
const AGENT_WRITTEN_FIELDS = ['statements_url', 'statement_instructions'] as const satisfies readonly (keyof AccountFormData)[];

type TabFields = readonly (keyof AccountFormData)[];
const pick = (values: AccountFormData, keys: TabFields): Partial<AccountFormData> => Object.fromEntries(keys.map((key) => [key, values[key]]));
/** Whether the fields differ from what was saved ('' and no value are the same). */
const differs = (a: AccountFormData, b: AccountFormData, keys: TabFields) => keys.some((key) => (a[key] ?? '') !== (b[key] ?? ''));

const TAB_LABELS: Record<AccountEditTab, string> = {
  details: 'Details',
  bank: 'Bank connection',
  investments: 'Investments',
  taxes: 'Taxes & retirement',
};
/** The tabs an account has, by its group: an investment account has all four, any other the first two. */
const tabsFor = (investments: boolean): readonly AccountEditTab[] => (investments ? ['details', 'bank', 'investments', 'taxes'] : ['details', 'bank']);

/** The groups whose accounts take the Budgeting group (envelope account, zero balance at month-end): cash and credit. */
const BUDGETING_GROUPS: ReadonlySet<string> = new Set([accountGroup.enum.cash, accountGroup.enum['credit cards'], accountGroup.enum.credit_cards]);

/** What the unsaved-changes dialog is asking about: leaving a tab for another, or leaving the page. */
type Leaving = { kind: 'switch'; from: AccountEditTab; go: () => void } | { kind: 'leave'; from: AccountEditTab; to: string };

/**
 * The edit page, in tabs by the account's group (`?tab=`), each saving on its own: Details (the
 * account's fields, a Budgeting group for cash and credit accounts, and Hide or close in red at the
 * foot), Bank connection (each switch as it changes, Disconnect in red), and for an investment
 * account Investments (selling, allocation, per-security overrides) and Taxes & retirement. A tab
 * with unsaved changes shows an amber dot; leaving it, or the page, asks Stay, Discard or Save.
 */
const EditAccountForm: React.FC<EditAccountFormProps> = ({ account, institutions, otherAccounts, users }) => {
  const { orgRole, isDeploymentAdmin } = useAuth();
  const canConnectBank = orgRole === 'admin' || isDeploymentAdmin;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const updateAccountWithImageMutation = useUpdateAccountWithImageMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const uuid = account.uuid;
  const accountPath = `/accounts/${uuid}`;
  const investments = holdsInvestments(account);

  // The photo is a File, kept outside react-hook-form; the one last sent isn't sent again.
  const image = useAccountImage();
  const [sentImage, setSentImage] = useState<File | null>(null);
  const [savingDetails, setSavingDetails] = useState(false);
  // Which of the danger buttons is saving.
  const [changing, setChanging] = useState<'hide_account' | 'close_account' | 'disconnect' | null>(null);

  // react-hook-form drives form state + validation: the shared update schema for this
  // account, which also accepts its stored classification when that is a legacy value
  // outside today's options. Seeded at mount: no reset() after the Selects mount.
  const resolver = useMemo(() => withUnreadableAmounts(zodResolver(accountUpdateSchemaFor(account))) as never, [account]);
  const form = useForm<AccountFormData>({
    defaultValues: accountFormValues(account),
    resolver,
  });
  const { handleSubmit, setValue, getValues, control } = form;
  const [importAccountId, hidden, closed, formType] = useWatch({ control, name: ['import_account_id', 'hide_account', 'close_account', 'type'] });
  // The account's fields as the server has them: a flag's Save sends them with the flag changed,
  // so it never sends the Details tab's unsaved edits.
  const [saved, setSaved] = useState<AccountFormData>(() => accountFormValues(account));
  const watched = useWatch({ control }) as AccountFormData;
  const detailsDirty = differs(watched, saved, DETAILS_FIELDS) || (image.file !== null && image.file !== sentImage);
  /** The form's values with the Details tab's unsaved edits put back as saved, and `keep`'s as they are. */
  const valuesToSend = (keep: TabFields): AccountFormData => ({ ...getValues(), ...pick(saved, DETAILS_FIELDS), ...pick(getValues(), keep) });

  // The page opens on the account as it was last read, then reads it again: what an agent wrote in
  // between shows here. A field being edited keeps the edit, and Cancel goes back to the newer text.
  const lastRead = useRef(account);
  useEffect(() => {
    if (lastRead.current === account) return;
    const before = accountFormValues(lastRead.current);
    const now = accountFormValues(account);
    lastRead.current = account;
    const newer = AGENT_WRITTEN_FIELDS.filter((key) => now[key] !== before[key]);
    if (newer.length === 0) return;
    for (const key of newer) if (getValues(key) === saved[key]) setValue(key, now[key]);
    setSaved((was) => ({ ...was, ...pick(now, newer) }));
  }, [account, saved, getValues, setValue]);
  const withoutUnchanged = (values: AccountFormData): AccountFormData => ({
    ...values,
    ...Object.fromEntries(AGENT_WRITTEN_FIELDS.filter((key) => values[key] === saved[key]).map((key) => [key, undefined])),
  });

  // A tab's data is asked for once it has been opened, and kept from then on.
  const [tab, setTab] = useParamTab(tabsFor(investments).map((value) => ({ value, label: TAB_LABELS[value] })));
  const [opened, setOpened] = useState<ReadonlySet<AccountEditTab>>(() => new Set([tab]));
  if (!opened.has(tab)) setOpened(new Set([...opened, tab]));
  const investmentsDraft = useInvestmentsDraft(account, investments && opened.has('investments'));
  const taxesDraft = useTaxesDraft(account, investments && opened.has('taxes'));

  const dirtyOf: Record<AccountEditTab, boolean> = {
    details: detailsDirty,
    bank: false,
    investments: investments && investmentsDraft.dirty,
    taxes: investments && taxesDraft.dirty,
  };
  const tabs: ParamTab<AccountEditTab>[] = tabsFor(investments).map((value) => ({ value, label: TAB_LABELS[value], dot: dirtyOf[value] }));
  // The Budgeting group: its switches for cash and credit accounts, and wherever one is on (so it can
  // be turned off); the default pay-from account for every liability.
  const budgetingSwitches = BUDGETING_GROUPS.has(saved.account_group) || saved.is_envelope_account || saved.require_zero_balance;
  const liability = formType === assetType.enum.Liability;
  const budgeting = budgetingSwitches || liability || watched.is_envelope_account;

  // Surface validation failures so a blocked submit isn't silent (no onSubmit, no toast).
  const onInvalid = accountFormInvalid('update');

  /** Details' Save: its fields from the form, the rest as saved. True when it saved. */
  const saveDetails = async (): Promise<boolean> => {
    const values = valuesToSend(DETAILS_FIELDS);
    const sent = withoutUnchanged(values);
    // A field left out may be read again, newer, while this saves: only what was sent is saved as sent.
    const sentFields = DETAILS_FIELDS.filter((key) => sent[key] !== undefined || values[key] === undefined);
    const photo = image.file !== sentImage ? image.file : null;
    setSavingDetails(true);
    try {
      await updateAccountWithImageMutation.mutateAsync({ uuid, formData: accountFormData(sent, photo) });
      setSaved((was) => ({ ...was, ...pick(values, sentFields) }));
      if (photo) setSentImage(photo);
      toast.success('Account updated');
      return true;
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to update account');
      // The server's reason when it refuses the change (an asset account with incomes made a
      // liability, 409 ACCOUNT_HAS_INCOME), and the request's reference on a failure.
      toast.error(apiErrorMessage(error, 'Failed to update account. Please try again.'));
      return false;
    } finally {
      setSavingDetails(false);
    }
  };
  /** Details' Save through the form's checks: true when it saved. */
  const submitDetails = () =>
    new Promise<boolean>((resolve) => {
      void handleSubmit(
        async () => resolve(await saveDetails()),
        (errors) => {
          onInvalid(errors);
          resolve(false);
        },
      )();
    });
  const discardDetails = () => {
    for (const key of DETAILS_FIELDS) setValue(key, saved[key] as never);
    image.remove();
  };

  const tabActions: Record<AccountEditTab, { save: () => Promise<boolean>; discard: () => void; summary?: string | undefined }> = {
    details: { save: submitDetails, discard: discardDetails, summary: undefined },
    bank: { save: async () => true, discard: () => undefined },
    investments: { save: investmentsDraft.save, discard: investmentsDraft.discard, summary: investmentsDraft.summary },
    taxes: { save: taxesDraft.save, discard: taxesDraft.discard, summary: taxesDraft.summary },
  };

  // Leaving a tab, or the page, with unsaved changes asks first.
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const [savingToLeave, setSavingToLeave] = useState(false);
  const dirtyTab = tabsFor(investments).find((value) => dirtyOf[value]);
  useLeaveGuard(dirtyTab !== undefined, (to) => dirtyTab && setLeaving({ kind: 'leave', from: dirtyTab, to }));
  const go = (next: Leaving) => (next.kind === 'switch' ? next.go() : navigate(next.to));
  const leaveTo = (to: string) => (dirtyTab ? setLeaving({ kind: 'leave', from: dirtyTab, to }) : navigate(to));
  const answer = async (choice: 'discard' | 'save') => {
    if (!leaving) return;
    const actions = tabActions[leaving.from];
    if (choice === 'save') {
      setSavingToLeave(true);
      const ok = await actions.save();
      setSavingToLeave(false);
      if (!ok) {
        // Stay, on the tab with the problem.
        setLeaving(null);
        if (tab !== leaving.from) setTab(leaving.from);
        return;
      }
    } else {
      actions.discard();
    }
    setLeaving(null);
    go(leaving);
  };

  /**
   * Hide or show, close or reopen: the account as it is stored with that one flag changed,
   * so edits not yet saved on Details aren't sent with it. Closing sets a flag; the
   * account and its history stay.
   */
  const changeFlag = async (flag: 'hide_account' | 'close_account', value: boolean) => {
    if (value) {
      const confirmed = await confirmAsync(
        flag === 'hide_account'
          ? {
              title: `Hide ${account.name}?`,
              message: 'It leaves the account lists. Its transactions stay, it still counts in net worth, and you can show it again from this page.',
              confirmText: 'Hide account',
              variant: 'warning',
            }
          : {
              title: `Close ${account.name}?`,
              message: 'It is marked closed. Its history stays, it still counts in net worth, and you can reopen it from this page.',
              confirmText: 'Close account',
              variant: 'warning',
            },
      );
      if (!confirmed) return;
    }
    setChanging(flag);
    try {
      const stored = { ...withoutUnchanged(valuesToSend([])), hide_account: !!hidden, close_account: !!closed, [flag]: value };
      await updateAccountWithImageMutation.mutateAsync({ uuid, formData: accountFormData(stored, null) });
      setValue(flag, value);
      toast.success(
        flag === 'hide_account' ? (value ? 'Account hidden' : 'Account shown again') : value ? 'Account closed' : 'Account reopened',
      );
    } catch (error) {
      logger.error({ err: error, uuid, flag }, 'Failed to change account flag');
      toast.error(apiErrorMessage(error, 'Failed to update account. Please try again.'));
    } finally {
      setChanging(null);
    }
  };

  const handleDisconnectBank = async () => {
    const confirmed = await confirmAsync({
      title: `Disconnect ${account.name} from the bank?`,
      message: 'Imports stop for this account. Its transactions and balance stay as they are, and it can be connected again.',
      confirmText: 'Disconnect bank',
      variant: 'warning',
    });
    if (!confirmed) return;
    setChanging('disconnect');
    try {
      await disconnectBankAccount(uuid);

      setValue('import_account_id', undefined);
      setValue('import_enabled', false);
      setValue('import_account_rebalance', false);
      void queryClient.invalidateQueries({ queryKey: accountKeys.all });

      toast.success('Bank account disconnected');
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to disconnect bank account');
      toast.error('Failed to disconnect bank account');
    } finally {
      setChanging(null);
    }
  };

  const typeLabel = (ACCOUNT_TYPE_LABELS as Readonly<Record<string, string>>)[account.account_type ?? ''] ?? account.account_type;

  return (
    <PageContainer width="form">
      <PageHeader
        eyebrow="Ledger · Accounts"
        title={`Edit ${account.name}`}
        subtitle={eyebrowText(account.institution_name, typeLabel, closed && 'Closed', hidden && 'Hidden')}
        onBack={() => leaveTo(accountPath)}
        backLabel="Back to the account"
        actions={
          <Button size="3" variant="soft" color="gray" onClick={() => leaveTo(accountPath)}>
            View account
          </Button>
        }
      />

      <PageStack>
        <ParamTabs
          label="Account settings"
          tabs={tabs}
          onBeforeChange={(next, change) => (dirtyOf[tab] && next !== tab ? setLeaving({ kind: 'switch', from: tab, go: change }) : change())}
        >
          <ParamTabPanel value="details">
            <PageStack>
              <FormCard onSubmit={handleSubmit(() => void saveDetails(), onInvalid)} label="Account">
                <AccountFormFields
                  form={form}
                  mode="edit"
                  institutions={institutions}
                  accountPath={accountPath}
                  moreOpen={hasMoreValues(account)}
                  {...(budgeting ? { afterAccount: <AccountBudgetingFields form={form} accounts={otherAccounts} liability={liability} switches={budgetingSwitches} /> } : {})}
                  imageSlot={
                    <AccountImageField image={image} savedUrl={ownImageSrc(account.account_image) ?? null} />
                  }
                />
                <FormActions>
                  <Button size="3" type="button" variant="soft" color="gray" onClick={discardDetails} disabled={!detailsDirty || savingDetails}>
                    Cancel
                  </Button>
                  <Button size="3" type="submit" disabled={savingDetails} loading={savingDetails}>
                    Save details
                  </Button>
                </FormActions>
              </FormCard>

              <SettingsSection
                danger
                title="Hide or close"
                description="A hidden account leaves the account lists and still counts in net worth. A closed account keeps its history and stops importing. Neither deletes anything."
                actions={
                  <>
                    <Button
                      size="3"
                      type="button"
                      variant="soft"
                      color="gray"
                      onClick={() => void changeFlag('hide_account', !hidden)}
                      disabled={changing !== null}
                      loading={changing === 'hide_account'}
                    >
                      {hidden ? 'Show account' : 'Hide account'}
                    </Button>
                    {closed ? (
                      <Button
                        size="3"
                        type="button"
                        variant="soft"
                        color="gray"
                        onClick={() => void changeFlag('close_account', false)}
                        disabled={changing !== null}
                        loading={changing === 'close_account'}
                      >
                        Reopen account
                      </Button>
                    ) : (
                      <Button
                        size="3"
                        type="button"
                        color="red"
                        onClick={() => void changeFlag('close_account', true)}
                        disabled={changing !== null}
                        loading={changing === 'close_account'}
                      >
                        Close account
                      </Button>
                    )}
                  </>
                }
              />
            </PageStack>
          </ParamTabPanel>

          <ParamTabPanel value="bank">
            <AccountBankConnectionSection
              account={account}
              form={form}
              users={users}
              canConnect={canConnectBank}
              {...(importAccountId ? { onDisconnect: () => void handleDisconnectBank(), disconnecting: changing === 'disconnect' } : {})}
            />
          </ParamTabPanel>

          {investments && (
            <ParamTabPanel value="investments">
              <AccountInvestmentsTab account={account} draft={investmentsDraft} />
            </ParamTabPanel>
          )}

          {investments && (
            <ParamTabPanel value="taxes">
              <AccountTaxesTab account={account} draft={taxesDraft} />
            </ParamTabPanel>
          )}
        </ParamTabs>
      </PageStack>

      <UnsavedChangesDialog
        open={leaving !== null}
        name={leaving ? TAB_LABELS[leaving.from] : ''}
        summary={leaving ? tabActions[leaving.from].summary : undefined}
        action={leaving?.kind ?? 'switch'}
        saving={savingToLeave}
        onStay={() => setLeaving(null)}
        onDiscard={() => void answer('discard')}
        onSave={() => void answer('save')}
      />
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default EditAccountPage;
