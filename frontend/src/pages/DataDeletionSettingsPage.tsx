import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Checkbox, Flex, Text, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SettingsSection from '../components/SettingsSection';
import RadixDatePicker from '../components/RadixDatePicker';
import FormSection, { FormField, fieldHintId } from '../components/FormSection';
import { fieldErrorProps } from '../components/forms/FieldError';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import Notice from '../components/Notice';
import EmptyState from '../components/EmptyState';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { Money } from '../components/LedgerMoneyFormat';
import { useConfirmation } from '../hooks/useConfirmation';
import { logger } from '../utils/logger';
import { apiErrorMessage, errorCode, errorMessage } from '../utils/errors';
import { calendarDatePart, formatCalendarDate, todayLocal } from '../utils/dateUtils';
import {
  previewDeleteTransactions,
  deleteTransactions,
  type DeleteTransactionsCriteria,
  type DeleteTransactionsPreview,
} from '../services/api/data-management';
import { invalidateTransactionData } from '../hooks/queries/invalidation';
import { useAuth } from '../contexts/AuthContext';
import PageContainer, { PageStack } from '../components/PageContainer';
import { confirmsDeletion, typedConfirmationPhrase } from '../utils/deletionConfirmation';

/** What a preview counted: the criteria it sent, and what the server found for them. */
interface Preview {
  criteria: DeleteTransactionsCriteria;
  result: DeleteTransactionsPreview;
}

export default function DataDeletionSettingsPage() {
  const queryClient = useQueryClient();
  // A backup holds every ledger on the server, so only a deployment admin may have one
  // made first, as on the Backup page; the server refuses anyone else's.
  const { isDeploymentAdmin } = useAuth();
  // Form state
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [excludeBudgetPeriod, setExcludeBudgetPeriod] = useState(true);
  const [backupChosen, setCreateBackup] = useState(true);
  const createBackup = isDeploymentAdmin && backupChosen;

  // Preview state. Delete deletes what was previewed, and changing what to delete takes
  // the preview away, so nothing is deleted that wasn't previewed.
  const [preview, setPreview] = useState<Preview | null>(null);
  const previewData = preview?.result ?? null;
  const [previewing, setPreviewing] = useState(false);
  // The server refused a deletion: the range's transactions are no longer the ones the
  // preview found (a bank sync, another member), so it deleted nothing. Its text.
  const [outdated, setOutdated] = useState<string | null>(null);

  // Deletion state. The last step is typed: "DELETE" and the count the preview found.
  const [deleting, setDeleting] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  // Turning the backup off asks first.
  const backupConfirmation = useConfirmation();

  /** Change what to delete: the preview no longer counts it, and what was typed for it no longer confirms. */
  const changeCriteria = (change: () => void) => {
    change();
    setPreview(null);
    setOutdated(null);
    setConfirmation('');
  };

  /** Turn the backup on, or off once the member has said they mean it. */
  const chooseBackup = async (wanted: boolean) => {
    if (!wanted) {
      const sure = await backupConfirmation.confirmAsync({
        title: 'Delete without a backup?',
        message: 'A backup is the only way to bring deleted transactions back. Without one, what you delete here is gone for good.',
        confirmText: 'Skip the backup',
        cancelText: 'Keep the backup',
        variant: 'warning',
      });
      if (!sure) return;
    }
    setCreateBackup(wanted);
  };

  /**
   * Validate date range
   */
  const validateDates = (): string | null => {
    if (!dateFrom || !dateTo) {
      return 'Both start and end dates are required';
    }

    // Calendar days, compared as 'YYYY-MM-DD' strings (not UTC instants).
    const fromDate = calendarDatePart(dateFrom);
    const toDate = calendarDatePart(dateTo);
    const today = todayLocal();

    if (!fromDate || !toDate) {
      return 'Invalid date format';
    }

    if (fromDate > toDate) {
      return 'Start date must be before or equal to end date';
    }

    if (fromDate > today || toDate > today) {
      return 'Cannot delete transactions in the future';
    }

    return null;
  };

  /**
   * Handle preview button click
   */
  const handlePreview = async () => {
    const validationError = validateDates();
    if (validationError) {
      toast.error(validationError);
      return;
    }

    try {
      setPreviewing(true);
      setPreview(null);
      setOutdated(null);
      setConfirmation('');

      const criteria = { dateFrom, dateTo, excludeBudgetPeriod };
      const result = await previewDeleteTransactions(criteria);

      setPreview({ criteria, result });

      if (result.count === 0) {
        toast('No transactions found in the specified date range', {
          icon: '📭'
        });
      } else {
        toast.success(`Found ${result.count} transaction${result.count !== 1 ? 's' : ''} to delete`);
      }

      logger.info({ count: result.count, dateFrom, dateTo }, 'Preview completed');

    } catch (error) {
      logger.error({ err: error }, 'Failed to preview deletion');
      toast.error('Failed to preview deletion');
      setPreview(null);
    } finally {
      setPreviewing(false);
    }
  };

  /**
   * Execute actual deletion
   */
  const handleConfirmDelete = async () => {
    if (!preview?.result.selectionKey || preview.result.count === 0) {
      toast.error('Please preview the deletion first');
      return;
    }

    try {
      setDeleting(true);

      // Exactly what was previewed, not what the form says now: its criteria, and the key
      // of the set it found, which the server checks is still the range's.
      const result = await deleteTransactions({ ...preview.criteria, createBackup, selectionKey: preview.result.selectionKey });

      // Balances, budgets and every total built on the deleted transactions changed.
      invalidateTransactionData(queryClient);

      let successMessage = `Successfully deleted ${result.count} transaction${result.count !== 1 ? 's' : ''}`;
      if (result.backupCreated && result.backupFileName) {
        successMessage += `. Backup saved: ${result.backupFileName}`;
      }

      toast.success(successMessage, { duration: 5000 });

      logger.info({
        deletedCount: result.count,
        affectedAccounts: result.affectedAccounts,
        backupCreated: result.backupCreated,
        backupFileName: result.backupFileName
      }, 'Transactions deleted successfully');

      // Reset form
      setDateFrom('');
      setDateTo('');
      setPreview(null);
      setConfirmation('');

    } catch (error) {
      logger.error({ err: error }, 'Failed to delete transactions');

      if (errorCode(error) === 'BACKUP_REQUIRES_DEPLOYMENT_ADMIN') {
        // Nothing was deleted: a backup is for deployment admins (no longer one, say).
        toast.error(apiErrorMessage(error, 'Only a deployment admin can create a backup. Nothing was deleted.'), { duration: 6000 });
      } else if (errorCode(error) === 'PREVIEW_OUTDATED') {
        // Nothing was deleted. Its counts are out of date: take them away until a new preview.
        const text = apiErrorMessage(error, 'The transactions in this range have changed since the preview, so nothing was deleted.');
        setConfirmation('');
        setPreview(null);
        setOutdated(text);
        toast.error(text, { duration: 6000 });
      } else if (errorCode(error) === 'DELETION_CONFLICT') {
        // Nothing was deleted: another change to these transactions was saved at the same
        // time. The preview and what was typed stay, so the Delete button tries again.
        toast.error(apiErrorMessage(error, 'Another change to these transactions was being saved at the same time, so nothing was deleted. Try again.'), { duration: 6000 });
      // Check if error message mentions backup failure
      } else if (errorMessage(error, '').toLowerCase().includes('backup')) {
        toast.error('Backup creation failed. Deletion was blocked for safety.', { duration: 6000 });
      } else {
        toast.error('Failed to delete transactions');
      }
    } finally {
      setDeleting(false);
    }
  };

  /**
   * Reset form and preview
   */
  const resetForm = () => {
    setDateFrom('');
    setDateTo('');
    setPreview(null);
    setOutdated(null);
    setConfirmation('');
    setExcludeBudgetPeriod(true);
    setCreateBackup(true);
  };


  /**
   * Format a transaction date (a calendar day)
   */
  const formatDate = (dateStr: string | null, month: 'long' | 'short' = 'long'): string => {
    if (!dateStr) return 'N/A';
    return formatCalendarDate(dateStr, 'en-US', {
      year: 'numeric',
      month,
      day: 'numeric'
    });
  };

  const count = previewData?.count ?? 0;
  const canDelete = !!previewData && count > 0;
  const busy = previewing || deleting;
  const countWords = `${count.toLocaleString('en-US')} transaction${count !== 1 ? 's' : ''}`;
  // What to type: the word and the count, exactly as the preview shows it ("DELETE 1,204"):
  // capitals, one space, and the count with its thousands separators. Only whitespace around it is
  // let go (a paste may carry one). Anything else, another count included, leaves Delete off.
  const confirmationPhrase = typedConfirmationPhrase(count);
  const confirmationTyped = canDelete && confirmsDeletion(confirmation, count);

  return (
    <PageContainer width="form">
      <SettingsPageHeader
        eyebrow="Settings · This ledger"
        title="Data management"
        subtitle="Delete transactions in a date range, with a backup first."
      />

      <PageStack>
        <Notice tone="danger" title="Permanent">
          Deleted transactions can&apos;t be recovered from Nuggets, imported and manual ones alike.{' '}
          {createBackup
            ? 'A backup is made first so a deployment admin can restore.'
            : isDeploymentAdmin
              ? 'No backup is made first: turn “Back up first” on unless you already have one.'
              : 'Ask a deployment admin for a backup first.'}
        </Notice>

        {/* 1. Choose */}
        <SettingsSection
          title="Choose what to delete"
          description="Every transaction dated in the range is deleted, imported and manual alike."
          actionsStart={
            <Button size="3" variant="soft" color="gray" onClick={resetForm} disabled={busy}>
              Reset
            </Button>
          }
          actions={
            <Button size="3" onClick={() => void handlePreview()} disabled={busy} loading={previewing}>
              Preview
            </Button>
          }
        >
          <FormSection>
            <FormField label="Start date" htmlFor="delete-date-from" labelId="delete-date-from-label" required>
              <RadixDatePicker
                id="delete-date-from"
                aria-labelledby="delete-date-from-label"
                size="3"
                value={dateFrom}
                onChange={(day) => changeCriteria(() => setDateFrom(day))}
                disabled={busy}
                required
              />
            </FormField>

            <FormField label="End date" htmlFor="delete-date-to" labelId="delete-date-to-label" required>
              <RadixDatePicker
                id="delete-date-to"
                aria-labelledby="delete-date-to-label"
                size="3"
                value={dateTo}
                onChange={(day) => changeCriteria(() => setDateTo(day))}
                disabled={busy}
                required
              />
            </FormField>

            <Flex direction="column" gap="1" minWidth="0">
              <Text as="label" size="2">
                <Flex align="center" gap="2">
                  <Checkbox
                    checked={excludeBudgetPeriod}
                    onCheckedChange={(checked) => changeCriteria(() => setExcludeBudgetPeriod(checked === true))}
                    disabled={busy}
                    aria-describedby="exclude-budget-period-hint"
                  />
                  Skip transactions in budget periods
                </Flex>
              </Text>
              <Text as="p" id="exclude-budget-period-hint" size="1" color="gray">
                Keeps every transaction that has been assigned to a budget period.
              </Text>
            </Flex>

            {/* A backup first: deployment admins only */}
            {isDeploymentAdmin ? (
              <Flex direction="column" gap="1" minWidth="0">
                <Text as="label" size="2">
                  <Flex align="center" gap="2">
                    <Checkbox
                      checked={createBackup}
                      onCheckedChange={(checked) => void chooseBackup(checked === true)}
                      disabled={busy}
                      aria-describedby="create-backup-hint"
                    />
                    Back up first
                  </Flex>
                </Text>
                <Text as="p" id="create-backup-hint" size="1" color="gray">
                  Recommended. The backup is made before anything is deleted, and nothing is deleted if it fails.
                </Text>
              </Flex>
            ) : (
              <Text as="p" id="create-backup-unavailable" size="1" color="gray">
                No backup is made first: a backup holds every ledger on this server, so only a deployment admin can create one.
              </Text>
            )}
          </FormSection>

          {isDeploymentAdmin && !createBackup && (
            <Notice tone="warn" title="No backup will be made">
              Without one, what you delete here can&apos;t be brought back. This is not recommended.
            </Notice>
          )}
        </SettingsSection>

        {/* The transactions changed after the preview: nothing was deleted. */}
        {outdated && (
          <Notice tone="warn" title="Nothing was deleted">
            {outdated}
            <Flex pt="2">
              <Button size="2" variant="soft" color="amber" onClick={() => void handlePreview()} disabled={previewing} loading={previewing}>
                Preview again
              </Button>
            </Flex>
          </Notice>
        )}

        {/* 2. Preview */}
        {previewData && count > 0 && (
          <KeyValueList title="Preview">
            <KeyValueRow label="Transactions" value={count.toLocaleString('en-US')} total />
            <KeyValueRow label="Accounts affected" value={previewData.affectedAccounts.toLocaleString('en-US')} />
            {/* Both totals are sums of amounts as the server adds them: the expenses' a size, not a negative. */}
            <KeyValueRow label="Total income" tone="green" value={<Money amount={previewData.totalIncome} />} />
            <KeyValueRow label="Total expenses" tone="red" value={<Money amount={previewData.totalExpenses} />} />
            <KeyValueRow label="Oldest" value={formatDate(previewData.earliestDate, 'short')} />
            <KeyValueRow label="Newest" value={formatDate(previewData.latestDate, 'short')} />
          </KeyValueList>
        )}

        {/* No Transactions Found */}
        {previewData && count === 0 && (
          <EmptyState
            compact
            title="No transactions found"
            description="No transactions exist in the specified date range with the current filters."
          />
        )}

        {/* 3. Confirm */}
        <SettingsSection
          danger
          title="Delete"
          description={
            canDelete && preview ? (
              <>
                Permanently deletes <strong>{countWords}</strong> dated <strong>{formatDate(preview.criteria.dateFrom)}</strong> to{' '}
                <strong>{formatDate(preview.criteria.dateTo)}</strong>
                {preview.criteria.excludeBudgetPeriod ? ', except those assigned to a budget period' : ', including those assigned to a budget period'}
                , in <strong>{previewData.affectedAccounts.toLocaleString('en-US')} account{previewData.affectedAccounts !== 1 ? 's' : ''}</strong>.{' '}
                {createBackup
                  ? 'A backup is made first. '
                  : isDeploymentAdmin
                    ? 'No backup is made first. '
                    : 'No backup is made first: only a deployment admin can create one. '}
                Account balances are recalculated.
              </>
            ) : (
              'Preview a range first: only what a preview has counted can be deleted.'
            )
          }
          actions={
            <Button size="3" color="red" onClick={() => void handleConfirmDelete()} disabled={!confirmationTyped || busy} loading={deleting}>
              {canDelete ? `Delete ${countWords}` : 'Delete transactions'}
            </Button>
          }
        >
          {canDelete && (
            <FormSection>
              <FormField
                label={`Type ${confirmationPhrase} to confirm`}
                htmlFor="delete-confirmation"
                hint="This can’t be undone. Deleted transactions come back only from a backup."
              >
                <TextField.Root
                  id="delete-confirmation"
                  size="3"
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                  placeholder={confirmationPhrase}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={deleting}
                  {...fieldErrorProps('delete-confirmation', undefined, fieldHintId('delete-confirmation'))}
                />
              </FormField>
            </FormSection>
          )}
        </SettingsSection>
      </PageStack>

      <ConfirmationDialog {...backupConfirmation.dialogProps} />
    </PageContainer>
  );
}
