import React, { useMemo, useState } from 'react';
import { useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { withUnreadableAmounts } from '../components/forms/optionalAmount';
import { ACCOUNT_TYPE_LABELS, accountUpdateSchemaFor, assetType } from '@nuggets/shared';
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
import { config } from '../config/environment';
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
import AccountFormFields, { ACCOUNT_FIELD_LABELS, type AccountFormData } from '../components/forms/AccountFormFields';
import { accountFormData, accountFormValues } from '../utils/accountFormData';
import AccountImageField, { useAccountImage } from '../components/forms/AccountImageField';
import AccountBankConnectionSection from '../components/accounts/AccountBankConnectionSection';
import PageContainer, { PageStack } from '../components/PageContainer';

/** Whether "More" has anything in it already, so the form opens it. */
const hasMoreValues = (account: Account): boolean =>
  !!(
    account.account_number ||
    account.routing_number ||
    account.notes ||
    account.instructions ||
    account.account_image ||
    account.default_pay_from_account_id != null ||
    account.is_envelope_account ||
    account.exclude_account_balance ||
    account.hide_transactions ||
    account.require_zero_balance ||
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

/**
 * The edit page's three sections, each with its own save: the account's fields (Save), its
 * bank connection (each switch as it changes) and hiding, closing or unlinking it (each
 * button, after a confirmation).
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

  // The photo is a File, kept outside react-hook-form.
  const image = useAccountImage();
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Which of the "Hide or close" buttons is saving.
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
  const [importAccountId, hidden, closed] = useWatch({ control, name: ['import_account_id', 'hide_account', 'close_account'] });

  // Surface validation failures: without this, react-hook-form silently swallows
  // a blocked submit (no onSubmit, no toast), so clicking Save appears to do
  // nothing. This happens when a required Select holds a value the schema rejects
  // (e.g. a legacy account whose stored type/icon drifted out of the option set).
  const onInvalid = (formErrors: FieldErrors<AccountFormData>) => {
    const invalid = Object.keys(formErrors)
      .map((key) => ACCOUNT_FIELD_LABELS[key as keyof AccountFormData] || key)
      .join(', ');
    // Log only field→message; the raw RHF error objects carry DOM/fiber refs.
    const messages = Object.fromEntries(
      Object.entries(formErrors).map(([key, e]) => [key, (e as { message?: string })?.message])
    );
    logger.warn({ invalidFields: messages }, 'Account update blocked by validation');
    toast.error(invalid ? `Please fix: ${invalid}` : 'Please fix the highlighted fields before saving.');
  };

  const onSubmit = async () => {
    setIsSubmitting(true);

    try {
      await updateAccountWithImageMutation.mutateAsync({ uuid, formData: accountFormData(getValues(), image.file) });
      toast.success('Account updated');
      navigate('/accounts');
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to update account');
      // The server's reason when it refuses the change (an asset account with incomes made a
      // liability, 409 ACCOUNT_HAS_INCOME), and the request's reference on a failure.
      toast.error(apiErrorMessage(error, 'Failed to update account. Please try again.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  /**
   * Hide or show, close or reopen: the account as it is stored with that one flag changed,
   * so edits not yet saved in the form above aren't sent with it. Closing sets a flag; the
   * account and its history stay.
   */
  const changeFlag = async (flag: 'hide_account' | 'close_account', value: boolean) => {
    if (value) {
      const confirmed = await confirmAsync(
        flag === 'hide_account'
          ? {
              title: `Hide ${account.name}?`,
              message: 'It leaves the account lists and net worth. Its transactions stay, and you can show it again from this page.',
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
      const stored = { ...accountFormValues(account), hide_account: !!hidden, close_account: !!closed, [flag]: value };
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
        backPath={accountPath}
        backLabel="Back to the account"
      />

      <PageStack>
        <FormCard onSubmit={handleSubmit(onSubmit, onInvalid)} label="Account">
          <AccountFormFields
            form={form}
            mode="edit"
            institutions={institutions}
            accounts={otherAccounts}
            accountPath={accountPath}
            moreOpen={hasMoreValues(account)}
            imageSlot={
              <AccountImageField image={image} savedUrl={account.account_image ? `${config.backendBaseUrl}${account.account_image}` : null} />
            }
          />
          <FormActions>
            <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(accountPath)}>
              Cancel
            </Button>
            <Button size="3" type="submit" disabled={isSubmitting} loading={isSubmitting}>
              Save
            </Button>
          </FormActions>
        </FormCard>

        <AccountBankConnectionSection account={account} form={form} users={users} canConnect={canConnectBank} />

        <SettingsSection
          danger
          title="Hide or close"
          description="A hidden account leaves the account lists and net worth. A closed account keeps its history and still counts in net worth. Neither deletes anything."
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
              {importAccountId && (
                <Button
                  size="3"
                  type="button"
                  color="red"
                  onClick={() => void handleDisconnectBank()}
                  disabled={changing !== null}
                  loading={changing === 'disconnect'}
                >
                  Disconnect bank
                </Button>
              )}
            </>
          }
        />
      </PageStack>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default EditAccountPage;
