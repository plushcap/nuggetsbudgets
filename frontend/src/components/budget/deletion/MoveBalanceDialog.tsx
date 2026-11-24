import React, { useId, useState } from 'react';
import { toast } from 'react-hot-toast';
import { Button, Dialog, Flex, Heading, Text } from '@radix-ui/themes';
import { useBudgetItemsQuery, useMoveDeletionBalanceMutation, usePreviewDeletionBalanceMutation } from '../../../hooks/queries';
import type { BudgetItemDeletionReport, DeletionMoveBalanceAnswer } from '../../../services/api';
import RadixBudgetItemSelector from '../../RadixBudgetItemSelector';
import KeyValueList, { KeyValueRow } from '../../KeyValueList';
import Notice from '../../Notice';
import PageLoader from '../../PageLoader';
import FormActions from '../../FormActions';
import { ledgerMoney } from '../../LedgerMoneyFormat';
import { apiErrorMessage, errorCode } from '../../../utils/errors';
import { EMPTY_LIST } from '../../../utils/emptyList';
import { BeforeAfter, kindWords, sameKindTargets, type DeletionItem } from './deletionParts';

interface MoveBalanceDialogProps {
  item: DeletionItem;
  /** The other items being deleted: never a target. */
  excluded: readonly string[];
  onClose: () => void;
  /** Ask for the report again (a fix was refused, or the figures are to be worked out again): the report as it is now. */
  onRefused: () => Promise<BudgetItemDeletionReport | undefined>;
}

/** One envelope's planned amount and balance in the month, before and after the move. */
const EnvelopeFigures: React.FC<{ envelope: DeletionMoveBalanceAnswer['from'] }> = ({ envelope }) => (
  <Flex direction="column" gap="1">
    <Heading as="h4" size="2">{envelope.name}</Heading>
    <KeyValueList density="compact">
      <KeyValueRow label="Planned" value={<BeforeAfter value={envelope.planned} />} />
      <KeyValueRow label="Balance" value={<BeforeAfter value={envelope.balance} />} />
    </KeyValueList>
  </Flex>
);

/**
 * Blocker 3's fix: move an envelope's money left to another envelope of its kind, in the
 * current open month. Both planned amounts change by it there, as two ordinary budget changes;
 * nothing links them afterwards. The dialog asks the server what it would do first (a preview,
 * which changes nothing) and shows both envelopes before and after.
 */
const MoveBalanceDialog: React.FC<MoveBalanceDialogProps> = ({ item, excluded, onClose, onRefused }) => {
  const envelope = item.blockers.envelope;
  const pickerLabel = useId();
  const { data: budgetItems = EMPTY_LIST, isSuccess: itemsLoaded } = useBudgetItemsQuery();
  const targets = sameKindTargets(budgetItems, item, excluded);
  const [intoId, setIntoId] = useState<number | null>(null);
  const into = targets.find((candidate) => candidate.id === intoId) ?? null;
  const preview = usePreviewDeletionBalanceMutation();
  const move = useMoveDeletionBalanceMutation();
  // Only the preview for the envelope chosen now is shown (an answer for an earlier choice isn't).
  const shown = into && preview.variables?.intoUuid === into.uuid ? preview : null;
  // The server's preview is what a move does: the report and the fix read the balance one way,
  // and the fix reads it again under its locks (409 RECORD_BUSY if it changed meanwhile). So
  // the dialog shows and moves what the preview says, and only notes a report that differs.
  const amount = shown?.data?.amount ?? envelope?.balance ?? 0;
  const differs = !!shown?.data && !!envelope && shown.data.amount !== envelope.balance;
  const overspent = amount < 0;
  const size = ledgerMoney(Math.abs(amount));
  // A refused move: why, and that the figures shown are worked out again.
  const [refused, setRefused] = useState<string | null>(null);
  // The report and the preview are being asked for again: nothing can be chosen or applied meanwhile.
  const [reworking, setReworking] = useState(false);
  const reasonId = useId();

  const ask = (target: { uuid: string } | null) => {
    if (target) preview.mutate({ uuid: item.uuid, intoUuid: target.uuid });
    else preview.reset();
  };
  const choose = (id: number | null) => {
    setIntoId(id);
    setRefused(null);
    ask(targets.find((candidate) => candidate.id === id) ?? null);
  };
  // The report again, then the preview again: the figures as they are now.
  const rework = async () => {
    setReworking(true);
    try {
      const fresh = await onRefused();
      const still = fresh?.items.find((one) => one.uuid === item.uuid)?.blockers.envelope;
      if (still && into) ask(into);
    } finally {
      setReworking(false);
    }
  };

  const apply = async () => {
    if (!into) return;
    setRefused(null);
    try {
      const answer = await move.mutateAsync({ uuid: item.uuid, intoUuid: into.uuid });
      toast.success(answer.amount < 0
        ? `${answer.to.name} covers ${answer.from.name}’s ${ledgerMoney(-answer.amount)} overspend in ${answer.period.name}`
        : `${ledgerMoney(answer.amount)} moved from ${answer.from.name} to ${answer.to.name} in ${answer.period.name}`);
      onClose();
    } catch (error) {
      const message = apiErrorMessage(error, 'Couldn’t move the money. Nothing was changed.');
      toast.error(message);
      setRefused(errorCode(error) === 'RECORD_BUSY'
        ? 'Its balance changed at the same moment, so nothing was moved. The figures below are worked out again: check them, then try again.'
        : `${message} The figures below are worked out again.`);
      await rework();
    }
  };

  // Why Apply can't be pressed, whenever it can't.
  const reason = reworking
    ? 'Working the change out again…'
    : !into
    ? 'Choose the envelope to move it to.'
    : shown?.isPending || !shown
      ? 'Working out the change…'
      : shown.isError
        ? 'The change couldn’t be worked out: see the message above.'
        : null;
  // Said where there is something to choose (with none, the notice above says why).
  const showReason = !!envelope?.period && reason !== null && targets.length > 0;
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !move.isPending && onClose()}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>Move {item.name}’s balance</Dialog.Title>
        <Flex direction="column" gap="4">
          {!envelope?.period ? (
            <Notice tone="danger">
              There is no open budget period after the closed ones to move its {overspent ? `${size} overspend` : size} in. Create this month’s budget period, or ask a ledger admin to reopen the latest closed month from Close-out.
            </Notice>
          ) : (
            <>
              <Dialog.Description size="2" color="gray">
                {overspent
                  ? `It is ${size} overspent. Another envelope of the same kind (${kindWords(item.kind)}) covers it, in ${envelope.period.name}’s budget: both planned amounts change by ${size}, as two ordinary budget changes.`
                  : `Its ${size} goes to another envelope of the same kind (${kindWords(item.kind)}), in ${envelope.period.name}’s budget: both planned amounts change by it, as two ordinary budget changes.`}
                {' '}Nothing links the two afterwards.
              </Dialog.Description>
              <Flex direction="column" gap="2">
                <Heading as="h3" size="3" id={pickerLabel}>Move it to</Heading>
                {itemsLoaded && targets.length === 0 ? (
                  <Notice tone="neutral">No other envelope is the same kind as {item.name}. Make one first, then move the money to it.</Notice>
                ) : (
                  <RadixBudgetItemSelector aria-labelledby={pickerLabel} value={intoId} onChange={choose} budgetItems={targets} disabled={reworking} placeholder="Choose the envelope to move it to…" />
                )}
              </Flex>

              {shown?.isPending && <PageLoader label="Working out the change…" minHeight="6rem" />}
              {shown?.isError && <Notice tone="danger">{apiErrorMessage(shown.error, 'Couldn’t work out the move. Nothing was changed.')}</Notice>}
              {refused && <Notice tone="warn">{refused}</Notice>}
              {differs && shown?.data && (
                <Notice
                  tone="info"
                  actions={<Button size="1" variant="soft" color="gray" loading={preview.isPending} onClick={() => void rework()}>Work it out again</Button>}
                >
                  Its balance is {ledgerMoney(shown.data.amount)} now, not the {ledgerMoney(envelope?.balance ?? 0)} this page loaded with: the figures below are the server’s, worked out just now.
                </Notice>
              )}
              {shown?.data && (
                <Flex direction="column" gap="3" aria-label="Before and after" role="group">
                  <Text size="2">
                    In {shown.data.period.name}, before and after moving {overspent ? `the ${ledgerMoney(Math.abs(shown.data.amount))} overspend` : ledgerMoney(shown.data.amount)}:
                  </Text>
                  <EnvelopeFigures envelope={shown.data.from} />
                  <EnvelopeFigures envelope={shown.data.to} />
                </Flex>
              )}
            </>
          )}

          {showReason && <Text as="p" size="2" color="gray" id={reasonId} aria-live="polite">{reason}</Text>}
          <FormActions>
            <Dialog.Close><Button size="3" variant="soft" color="gray" disabled={move.isPending}>Cancel</Button></Dialog.Close>
            {envelope?.period && (
              <Button
                size="3"
                disabled={!shown?.data || move.isPending || reworking}
                loading={move.isPending}
                onClick={() => void apply()}
                {...(showReason ? { 'aria-describedby': reasonId } : {})}
              >
                {overspent ? `Cover the ${size} overspend` : `Move ${size}`}
              </Button>
            )}
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default MoveBalanceDialog;
