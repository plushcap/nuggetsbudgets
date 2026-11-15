import React from 'react';
import { Button, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import ConfirmationDialog from './ConfirmationDialog';
import SettingsSection from './SettingsSection';
import StatusDot from './StatusDot';
import { SMALL_TEXT } from './templateStyles';
import { useConfirmation } from '../hooks/useConfirmation';
import { useUnusedPassThroughQuery, useDeleteUnusedPassThroughMutation } from '../hooks/queries/investments';
import { logger } from '../utils/logger';

/**
 * Bulk-remove pass-through (fund) securities in the current ledger that were
 * imported but are unused — not held in any position and not an underlying of
 * another fund. Held securities and individual positions are never affected.
 */
const SecuritiesCleanupCard: React.FC = () => {
  const confirmation = useConfirmation();
  const { data, isLoading } = useUnusedPassThroughQuery();
  const del = useDeleteUnusedPassThroughMutation();
  const count = data?.count ?? 0;
  const samples = data?.samples ?? [];

  const handleDelete = async () => {
    const confirmed = await confirmation.confirmAsync({
      title: 'Remove unused funds',
      message:
        `This permanently removes ${count} pass-through (fund) securit${count === 1 ? 'y' : 'ies'} in this ledger that ` +
        "aren't held in any position and aren't part of another fund, along with their prices and saved classifications. " +
        "This can't be undone.",
      confirmText: `Remove ${count}`,
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      const res = await del.mutateAsync();
      toast.success(`Removed ${res.deleted} unused fund${res.deleted === 1 ? '' : 's'}`);
    } catch (err) {
      logger.error({ err }, 'Failed to remove unused pass-through securities');
      toast.error('Failed to remove unused funds');
    }
  };

  return (
    <>
      <SettingsSection
        title="Clean up imported funds"
        description="Remove funds in this ledger that were imported but that no position holds and no other fund is made of. Your positions and any held securities are never touched."
        actionsStart={
          isLoading ? (
            <Text color="gray" className={SMALL_TEXT}>
              Checking…
            </Text>
          ) : (
            <>
              <StatusDot tone={count > 0 ? 'amber' : 'green'} variant="plain" size="2">
                {count} unused
              </StatusDot>
              {samples.length > 0 && (
                <Text color="gray" className={SMALL_TEXT}>
                  e.g. {samples.slice(0, 8).map((s) => s.ticker).join(', ')}
                  {count > 8 ? '…' : ''}
                </Text>
              )}
            </>
          )
        }
        actions={
          <Button size="3" variant="soft" color="gray" disabled={isLoading || count === 0 || del.isPending} loading={del.isPending} onClick={() => void handleDelete()}>
            Remove unused funds
          </Button>
        }
      />
      <ConfirmationDialog {...confirmation.dialogProps} />
    </>
  );
};

export default SecuritiesCleanupCard;
