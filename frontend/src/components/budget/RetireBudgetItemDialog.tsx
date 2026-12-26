import React, { useId, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { Box, Button, Checkbox, Dialog, Flex, Heading, Separator, Text } from '@radix-ui/themes';
import {
  useArchiveBudgetItemMutation,
  useBudgetItemUsageQuery,
  useBudgetItemsQuery,
  useDeleteBudgetItemMutation,
  useMergeBudgetItemMutation,
  useRestoreBudgetItemMutation,
} from '../../hooks/queries';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';
import PageLoader from '../PageLoader';
import Notice from '../Notice';
import FormActions from '../FormActions';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { DateUtils } from '../../utils/dateUtils';
import { useSeededState } from '../../hooks/useSeededState';
import { sameBudgetItemKind, plural } from '@nuggets/shared';
import { deletePageHref } from './deletion/deletionParts';
import { errorMessage } from '../../utils/errors';

export interface RetiringItem {
  uuid: string;
  name: string;
  income: boolean;
}

/** What happened, so the caller can leave a page about an item that's gone. */
export type RetireOutcome = 'archived' | 'merged' | 'deleted' | 'restored';

interface RetireBudgetItemDialogProps {
  item: RetiringItem | null;
  onClose: () => void;
  onDone?: (outcome: RetireOutcome) => void;
}

/**
 * Retiring a budget item: archive it (hidden from new work, history kept),
 * merge it into another item, or delete it when nothing uses it. An archived
 * item gets Restore instead.
 */
const RetireBudgetItemDialog: React.FC<RetireBudgetItemDialogProps> = ({ item, onClose, onDone }) => {
  const usage = useBudgetItemUsageQuery(item?.uuid ?? null);
  const mergeHeadingId = useId();
  const { data: budgetItems = [], isSuccess: itemsLoaded } = useBudgetItemsQuery();
  const archive = useArchiveBudgetItemMutation();
  const restore = useRestoreBudgetItemMutation();
  const merge = useMergeBudgetItemMutation();
  const remove = useDeleteBudgetItemMutation();
  // Another item starts over: no merge target, rules moving with the merge.
  const [intoId, setIntoId] = useSeededState<number | null>(() => null, [item?.uuid]);
  const [moveRules, setMoveRules] = useSeededState(() => true, [item?.uuid]);

  // Merge targets: the items of the same kind (the same expense_type, type and rollover as
  // the server says this one holds, `usage.kind`), not itself. The server refuses any other
  // (409 BUDGET_ITEM_KIND_MISMATCH): the merged history would be counted the target's way.
  const kind = usage.data?.kind;
  const targets = useMemo(
    () => (kind ? budgetItems.filter((candidate) => candidate.uuid !== item?.uuid && sameBudgetItemKind(kind, candidate)) : []),
    [budgetItems, item, kind],
  );
  const into = targets.find((candidate) => candidate.id === intoId) ?? null;

  const finish = (outcome: RetireOutcome, message: string) => {
    toast.success(message);
    onClose();
    onDone?.(outcome);
  };

  const run = async (work: () => Promise<unknown>, outcome: RetireOutcome, message: string, failure: string) => {
    try {
      await work();
      finish(outcome, message);
    } catch (error) {
      toast.error(errorMessage(error, failure));
    }
  };

  const data = usage.data;
  const funded = !!data && data.balance !== 0;
  const busy = archive.isPending || restore.isPending || merge.isPending || remove.isPending;

  // Delete: at once when nothing uses it; otherwise the delete page, which lists what has to be
  // fixed first (each with its fix) and what goes with it.
  const deleteSection = data && item && (
    <Flex direction="column" gap="2">
      <Heading as="h3" size="3">Delete</Heading>
      {data.can_delete ? (
        <>
          <Text size="2" color="gray">Nothing uses it, so it can be deleted for good.</Text>
          <Box>
            <Button color="red" variant="soft" disabled={busy} loading={remove.isPending} onClick={() => run(() => remove.mutateAsync(item.uuid), 'deleted', `${item.name} deleted`, 'Couldn’t delete it')}>
              Delete for good
            </Button>
          </Box>
        </>
      ) : (
        <>
          <Text size="2" color="gray">
            It has transactions, budget history, attachments or a loan it pays. The delete page lists what has to be fixed first, each with its fix, and what goes with it; a ledger admin makes the delete.
          </Text>
          <Box>
            <Button color="red" variant="soft" asChild>
              <Link to={deletePageHref([item.uuid])} onClick={onClose}>Review the delete…</Link>
            </Button>
          </Box>
        </>
      )}
    </Flex>
  );

  return (
    <Dialog.Root open={!!item} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>{data?.archived ? 'Restore or delete' : 'Archive or delete'} {item?.name}</Dialog.Title>
        {!data ? (
          usage.isError
            ? <Notice tone="danger">{errorMessage(usage.error, 'Couldn’t load this budget item.')}</Notice>
            : <PageLoader minHeight="8rem" />
        ) : (
          <Flex direction="column" gap="4">
            <Dialog.Description size="2" color="gray">
              {data.transactions > 0
                ? `${plural(data.transactions, 'transaction', 'transactions')}, ${DateUtils.formatForDisplay(data.first_transaction_date as string)} to ${DateUtils.formatForDisplay(data.last_transaction_date as string)}`
                : 'No transactions'}
              {` · ${plural(data.rules, 'matching rule', 'matching rules')}`}
              {data.budget_periods > 0 && ` · budgets in ${plural(data.budget_periods, 'period', 'periods')}`}
              {data.attachments > 0 && ` · ${plural(data.attachments, 'attachment', 'attachments')}`}
              {data.balance !== 0 && ` · holds ${ledgerMoney(data.balance)}`}
            </Dialog.Description>

            {data.archived ? (
              <Flex direction="column" gap="2">
                <Text size="2">It’s archived: hidden from the budget page, new periods and the budget-item pickers. Restoring brings it back, including in periods created since.</Text>
                <Box>
                  <Button loading={restore.isPending} disabled={busy} onClick={() => item && run(() => restore.mutateAsync(item.uuid), 'restored', `${item.name} restored`, 'Couldn’t restore it')}>
                    Restore
                  </Button>
                </Box>
                <Separator size="4" my="2" />
                {deleteSection}
              </Flex>
            ) : (
              <>
                {data.loan && (
                  <Notice tone="info">
                    It pays the loan <Link to={`/loans/${data.loan.uuid}`} onClick={onClose}>{data.loan.name}</Link>. It can’t be archived while the loan is owed on, or deleted. Merged, the other item pays the loan.
                  </Notice>
                )}
                {funded && (
                  <Notice tone="warn">
                    It holds {ledgerMoney(data.balance)}. Transfer that to another budget item from the Budget page first; an envelope with money in it can’t be archived or merged.
                  </Notice>
                )}

                <Flex direction="column" gap="2">
                  <Heading as="h3" size="3">Archive</Heading>
                  <Text size="2" color="gray">
                    Hides it from the budget page, new periods and the budget-item pickers, and stops new transactions matching to it. Its transactions, budget history and reports stay, and you can restore it.
                  </Text>
                  <Box>
                    <Button variant="soft" color="gray" disabled={funded || busy} loading={archive.isPending} onClick={() => item && run(() => archive.mutateAsync(item.uuid), 'archived', `${item.name} archived`, 'Couldn’t archive it')}>
                      Archive
                    </Button>
                  </Box>
                </Flex>

                <Separator size="4" />

                <Flex direction="column" gap="2">
                  <Heading as="h3" size="3" id={mergeHeadingId}>Merge into another item</Heading>
                  <Text size="2" color="gray">
                    Moves its transactions and budget history to another {item?.income ? 'income' : 'expense'} item of the same kind, then archives it. Each past period’s budget and spending are added to that item’s.
                  </Text>
                  {itemsLoaded && targets.length === 0 ? (
                    <Notice tone="neutral">
                      No other budget item is the same kind as {item?.name}. An item can only be merged into one of the same kind (income or expense, the same type, and rolling over or not), so past months keep their figures.
                    </Notice>
                  ) : (
                    <RadixBudgetItemSelector aria-labelledby={mergeHeadingId} value={intoId} onChange={setIntoId} budgetItems={targets} placeholder="Choose the item to merge into…" />
                  )}
                  {data.rules > 0 && (
                    <Text as="label" size="2">
                      <Flex gap="2" align="center">
                        <Checkbox checked={moveRules} onCheckedChange={(checked) => setMoveRules(checked === true)} />
                        Also move its {plural(data.rules, 'matching rule', 'matching rules')}
                      </Flex>
                    </Text>
                  )}
                  {into && (
                    <Text size="2">
                      Moves {plural(data.transactions, 'transaction', 'transactions')}{moveRules && data.rules > 0 ? ` and ${plural(data.rules, 'rule', 'rules')}` : ''} to {into.name}.
                      {data.attachments > 0 && ` Its ${plural(data.attachments, 'document goes', 'documents go')} there too.`}
                    </Text>
                  )}
                  <Box>
                    <Button
                      variant="soft"
                      color="gray"
                      disabled={!into || funded || busy}
                      loading={merge.isPending}
                      onClick={() => item && into && run(
                        () => merge.mutateAsync({ uuid: item.uuid, intoUuid: into.uuid, moveRules }),
                        'merged',
                        `${item.name} merged into ${into.name}`,
                        'Couldn’t merge it',
                      )}
                    >
                      Merge and archive
                    </Button>
                  </Box>
                </Flex>

                <Separator size="4" />

                {deleteSection}
              </>
            )}

            <FormActions>
              <Dialog.Close><Button size="3" variant="soft" color="gray">Close</Button></Dialog.Close>
            </FormActions>
          </Flex>
        )}
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default RetireBudgetItemDialog;
