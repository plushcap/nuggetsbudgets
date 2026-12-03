import React, { useId, useState } from 'react';
import { toast } from 'react-hot-toast';
import { Box, Button, Dialog, Flex, Heading, Separator, Text } from '@radix-ui/themes';
import { useBudgetItemsQuery, useReassignDeletionTransactionsMutation, useUnfileDeletionTransactionsMutation } from '../../../hooks/queries';
import type { DeletionTransactionsFixAnswer } from '../../../services/api';
import RadixBudgetItemSelector from '../../RadixBudgetItemSelector';
import KeyValueList, { KeyValueRow } from '../../KeyValueList';
import Notice from '../../Notice';
import FormActions from '../../FormActions';
import { ledgerMoney } from '../../LedgerMoneyFormat';
import { apiErrorMessage } from '../../../utils/errors';
import { EMPTY_LIST } from '../../../utils/emptyList';
import { kindWords, sameKindTargets, type DeletionItem } from './deletionParts';
import { plural } from '@nuggets/shared';

interface TransactionsFixDialogProps {
  item: DeletionItem;
  /** The other items being deleted: never a target. */
  excluded: readonly string[];
  onClose: () => void;
  /** A fix was refused: the report may be out of date. */
  onRefused: () => void;
}

/** What a fix did, for its toast: "8 transactions moved to Food", with the ones a closed month kept. */
const doneMessage = (answer: DeletionTransactionsFixAnswer, done: string): string =>
  `${plural(answer.moved, 'transaction', 'transactions')} ${done}`
  + (answer.left_in_closed_months > 0 ? `; ${plural(answer.left_in_closed_months, 'stays', 'stay')} in closed months` : '');

/**
 * Blocker 1's fixes: move the transactions filed under the item to another item of its kind
 * (each keeps its budget period), or unfile them (no budget item, back to review). The ones a
 * closed month keeps are left as they are; reopening the month frees them.
 */
const TransactionsFixDialog: React.FC<TransactionsFixDialogProps> = ({ item, excluded, onClose, onRefused }) => {
  const blocker = item.blockers.transactions;
  const pickerLabel = useId();
  const { data: budgetItems = EMPTY_LIST, isSuccess: itemsLoaded } = useBudgetItemsQuery();
  const targets = sameKindTargets(budgetItems, item, excluded);
  const [intoId, setIntoId] = useState<number | null>(null);
  const into = targets.find((candidate) => candidate.id === intoId) ?? null;
  const reassign = useReassignDeletionTransactionsMutation();
  const unfile = useUnfileDeletionTransactionsMutation();
  const busy = reassign.isPending || unfile.isPending;
  const movable = blocker?.movable ?? 0;

  const run = async (work: () => Promise<DeletionTransactionsFixAnswer>, done: string, failure: string) => {
    try {
      const answer = await work();
      toast.success(doneMessage(answer, done));
      onClose();
    } catch (error) {
      toast.error(apiErrorMessage(error, failure));
      onRefused();
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog.Content maxWidth="600px">
        <Dialog.Title>{item.name}’s transactions</Dialog.Title>
        <Flex direction="column" gap="4">
          <Dialog.Description size="2" color="gray">
            {plural(blocker?.count ?? 0, 'transaction is', 'transactions are')} filed under it, split parts and the sides of transfers and savings moves included.
            {blocker && blocker.locked > 0 && (blocker.locked === 1
              ? ' 1 is in a closed month and stays as it is until that month is reopened.'
              : ` ${blocker.locked} are in closed months and stay as they are until those months are reopened.`)}
          </Dialog.Description>

          {blocker && blocker.months.length > 0 && (
            <KeyValueList density="compact">
              {blocker.months.map((month) => (
                <KeyValueRow
                  key={month.period?.uuid ?? 'none'}
                  label={month.period ? `${month.period.name}${month.period.closed ? ' (closed)' : ''}` : 'No budget period'}
                  value={`${plural(month.count, 'transaction', 'transactions')} · ${ledgerMoney(month.amount)}`}
                  {...(month.locked > 0 ? { valueNote: `${month.locked} kept by a closed month` } : {})}
                />
              ))}
            </KeyValueList>
          )}

          {movable === 0 ? (
            <Notice tone="warn">Every one of them is in a closed month. Reopen those months first, from Close-out.</Notice>
          ) : (
            <>
              <Flex direction="column" gap="2">
                <Heading as="h3" size="3" id={pickerLabel}>Move them to another item</Heading>
                <Text size="2" color="gray">
                  Only to an item of the same kind ({kindWords(item.kind)}), so the months they’re in keep their figures. Each keeps its budget period.
                </Text>
                {itemsLoaded && targets.length === 0 ? (
                  <Notice tone="neutral">No other budget item is the same kind as {item.name}. Unfile them instead, or make an item of its kind first.</Notice>
                ) : (
                  <RadixBudgetItemSelector aria-labelledby={pickerLabel} value={intoId} onChange={setIntoId} budgetItems={targets} placeholder="Choose the item to move them to…" />
                )}
                <Box>
                  <Button
                    disabled={!into || busy}
                    loading={reassign.isPending}
                    onClick={() => into && void run(
                      () => reassign.mutateAsync({ uuid: item.uuid, intoUuid: into.uuid }),
                      `moved to ${into.name}`,
                      'Couldn’t move the transactions. Nothing was changed.',
                    )}
                  >
                    Move {plural(movable, 'transaction', 'transactions')}
                  </Button>
                </Box>
              </Flex>

              <Separator size="4" />

              <Flex direction="column" gap="2">
                <Heading as="h3" size="3">Or unfile them</Heading>
                <Text size="2" color="gray">
                  They keep their budget period, lose their budget item and go back to Tasks for review. A split part’s whole transaction goes back for review too.
                </Text>
                <Box>
                  <Button
                    variant="soft"
                    color="gray"
                    disabled={busy}
                    loading={unfile.isPending}
                    onClick={() => void run(() => unfile.mutateAsync(item.uuid), 'unfiled, for review', 'Couldn’t unfile the transactions. Nothing was changed.')}
                  >
                    Unfile {plural(movable, 'transaction', 'transactions')}
                  </Button>
                </Box>
              </Flex>
            </>
          )}

          <FormActions>
            <Dialog.Close><Button size="3" variant="soft" color="gray" disabled={busy}>Close</Button></Dialog.Close>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default TransactionsFixDialog;
