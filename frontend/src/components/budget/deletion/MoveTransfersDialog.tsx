import React, { useId, useState } from 'react';
import { toast } from 'react-hot-toast';
import { Box, Button, Checkbox, Dialog, Flex, Heading, Text } from '@radix-ui/themes';
import { useBudgetItemsQuery, useMoveDeletionTransfersMutation, usePreviewDeletionTransfersMutation } from '../../../hooks/queries';
import type { BudgetItemDeletionReport } from '../../../services/api';
import RadixBudgetItemSelector from '../../RadixBudgetItemSelector';
import KeyValueList, { KeyValueRow } from '../../KeyValueList';
import Notice from '../../Notice';
import PageLoader from '../../PageLoader';
import FormActions from '../../FormActions';
import { apiErrorMessage } from '../../../utils/errors';
import { EMPTY_LIST } from '../../../utils/emptyList';
import { BeforeAfter, kindWords, moveWords, sameKindTargets, type DeletionItem } from './deletionParts';
import { plural } from '@nuggets/shared';

interface MoveTransfersDialogProps {
  item: DeletionItem;
  /** The other items being deleted: never a target. */
  excluded: readonly string[];
  onClose: () => void;
  /** A fix was refused: ask for the report again, and get it as it is now. */
  onRefused: () => Promise<BudgetItemDeletionReport | undefined>;
}

type BudgetMove = DeletionItem['blockers']['moves'][number];

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((uuid) => b.includes(uuid));

/**
 * Blocker 5's fix: move this item's side of budget moves with items outside the delete to
 * another item of its kind, in the same month; the other item keeps its side. Never to the item
 * on a move's other side (that would be a move from an item to itself), so the picker leaves
 * out the other items of the moves ticked. A move in a closed month isn't offered: it waits for
 * the month to be reopened. The dialog asks the server what the receiving item's planned amount
 * and "Left" become in each month first (a preview, which changes nothing).
 */
const MoveTransfersDialog: React.FC<MoveTransfersDialogProps> = ({ item, excluded, onClose, onRefused }) => {
  const open = item.blockers.moves.filter((move) => !move.period.closed);
  const closedCount = item.blockers.moves.length - open.length;
  const pickerLabel = useId();
  const { data: budgetItems = EMPTY_LIST, isSuccess: itemsLoaded } = useBudgetItemsQuery();
  const [ticked, setTicked] = useState<readonly string[]>(() => open.map((move) => move.event_uuid));
  const chosen = open.filter((move) => ticked.includes(move.event_uuid));
  const chosenUuids = chosen.map((move) => move.event_uuid);
  const otherSides = [...new Set(chosen.map((move) => move.other_item.uuid))];
  const targets = sameKindTargets(budgetItems, item, [...excluded, ...otherSides]);
  const [intoId, setIntoId] = useState<number | null>(null);
  const into = targets.find((candidate) => candidate.id === intoId) ?? null;
  const preview = usePreviewDeletionTransfersMutation();
  const move = useMoveDeletionTransfersMutation();
  // Only the preview for the target and the moves chosen now is shown.
  const shown = into && preview.variables?.intoUuid === into.uuid && sameSet(preview.variables.eventUuids, chosenUuids) ? preview : null;

  // A refused move: why, and that what is left is worked out again.
  const [refused, setRefused] = useState<string | null>(null);
  // The report and the preview are being asked for again: nothing can be ticked, chosen or
  // applied meanwhile, so what is worked out is what is shown.
  const [reworking, setReworking] = useState(false);
  const reasonId = useId();

  // A new choice of target or moves asks for its preview; a target the moves now ticked leave
  // out (it is one's other side) is cleared. `moves`: the item's open moves (a refreshed
  // report's, after a refusal).
  const ask = (nextInto: number | null, nextTicked: readonly string[], moves: readonly BudgetMove[] = open) => {
    const nextChosen = moves.filter((m) => nextTicked.includes(m.event_uuid));
    const nextOthers = nextChosen.map((m) => m.other_item.uuid);
    const target = sameKindTargets(budgetItems, item, [...excluded, ...nextOthers]).find((candidate) => candidate.id === nextInto);
    if (!target) setIntoId(null);
    if (target && nextChosen.length > 0) preview.mutate({ uuid: item.uuid, intoUuid: target.uuid, eventUuids: nextChosen.map((m) => m.event_uuid) });
    else preview.reset();
  };
  const choose = (id: number | null) => {
    setIntoId(id);
    setRefused(null);
    ask(id, ticked);
  };
  const toggle = (uuid: string) => {
    const next = ticked.includes(uuid) ? ticked.filter((one) => one !== uuid) : [...ticked, uuid];
    setTicked(next);
    setRefused(null);
    ask(intoId, next);
  };

  const apply = async () => {
    if (!into) return;
    setRefused(null);
    try {
      const answer = await move.mutateAsync({ uuid: item.uuid, intoUuid: into.uuid, eventUuids: chosenUuids });
      toast.success(`${plural(answer.moved, 'budget move', 'budget moves')} moved to ${into.name}`);
      onClose();
    } catch (error) {
      const message = apiErrorMessage(error, 'Couldn’t move the budget moves. Nothing was changed.');
      toast.error(message);
      setRefused(`${message} The moves still to move stay ticked, and the change is worked out again.`);
      // The report again, then the preview again for the ticked moves it still has, to the same item.
      setReworking(true);
      try {
        const fresh = await onRefused();
        const moves = fresh?.items.find((one) => one.uuid === item.uuid)?.blockers.moves.filter((m) => !m.period.closed) ?? [];
        const still = ticked.filter((uuid) => moves.some((m) => m.event_uuid === uuid));
        setTicked(still);
        ask(intoId, still, moves);
      } finally {
        setReworking(false);
      }
    }
  };

  // Why Apply can't be pressed, whenever it can't.
  const reason = reworking
    ? 'Working the change out again…'
    : chosen.length === 0
    ? 'Tick at least one budget move.'
    : !into
      ? 'Choose the item to move them to.'
      : !shown || shown.isPending
        ? 'Working out the change…'
        : shown.isError
          ? 'The change couldn’t be worked out: see the message above.'
          : null;

  return (
    <Dialog.Root open onOpenChange={(isOpen) => !isOpen && !move.isPending && onClose()}>
      <Dialog.Content maxWidth="600px">
        <Dialog.Title>Move {item.name}’s side of its budget moves</Dialog.Title>
        <Flex direction="column" gap="4">
          <Dialog.Description size="2" color="gray">
            The other item keeps its side. {item.name}’s side goes to another item of the same kind ({kindWords(item.kind)}), in the same month, so each move is then between that item and the other one.
            {closedCount > 0 && ` ${plural(closedCount, 'move is in a closed month and stays', 'moves are in closed months and stay')} until reopened.`}
          </Dialog.Description>

          {open.length === 0 ? (
            <Notice tone="warn">Every one of its budget moves is in a closed month. Reopen those months first, from Close-out.</Notice>
          ) : (
            <>
              <Flex asChild direction="column">
                <ul aria-label="Budget moves">
                  {open.map((one) => (
                    <Flex asChild key={one.event_uuid} align="start" gap="3" py="2" className="border-b border-[var(--hairline-soft)] last:border-b-0">
                      <li>
                        <Text as="label" size="2">
                          <Flex gap="3" align="start">
                            <Box pt="1"><Checkbox checked={ticked.includes(one.event_uuid)} disabled={reworking} onCheckedChange={() => toggle(one.event_uuid)} /></Box>
                            <Flex direction="column" minWidth="0">
                              <Text weight="medium">{one.period.name}: {moveWords(one)}</Text>
                              {one.description && <Text color="gray" className="note-text">{one.description}</Text>}
                            </Flex>
                          </Flex>
                        </Text>
                      </li>
                    </Flex>
                  ))}
                </ul>
              </Flex>

              <Flex direction="column" gap="2">
                <Heading as="h3" size="3" id={pickerLabel}>Move {chosen.length === 1 ? 'its side' : 'their sides'} to</Heading>
                {itemsLoaded && targets.length === 0 ? (
                  <Notice tone="neutral">
                    No other budget item of {item.name}’s kind can take them: the items on their other sides can’t. Delete the other item too, or make an item of its kind first.
                  </Notice>
                ) : (
                  <RadixBudgetItemSelector aria-labelledby={pickerLabel} value={intoId} onChange={choose} budgetItems={targets} disabled={reworking} placeholder="Choose the item to move them to…" />
                )}
              </Flex>

              {refused && <Notice tone="warn">{refused}</Notice>}
              {shown?.isPending && <PageLoader label="Working out the change…" minHeight="6rem" />}
              {shown?.isError && <Notice tone="danger">{apiErrorMessage(shown.error, 'Couldn’t work out the change. Nothing was changed.')}</Notice>}
              {shown?.data && (
                <Flex direction="column" gap="3" role="group" aria-label="Before and after">
                  <Text size="2">{shown.data.months[0]?.into.name ?? into?.name}, before and after, in each month:</Text>
                  {shown.data.months.map((month) => (
                    <Flex key={month.period.uuid} direction="column" gap="1">
                      <Heading as="h4" size="2">{month.period.name}</Heading>
                      <KeyValueList density="compact">
                        <KeyValueRow label="Planned" value={<BeforeAfter value={month.into.planned} />} />
                        <KeyValueRow label="Left" value={<BeforeAfter value={month.into.left} />} />
                      </KeyValueList>
                    </Flex>
                  ))}
                </Flex>
              )}
            </>
          )}

          {open.length > 0 && reason && <Text as="p" size="2" color="gray" id={reasonId} aria-live="polite">{reason}</Text>}
          <FormActions>
            <Dialog.Close><Button size="3" variant="soft" color="gray" disabled={move.isPending}>Cancel</Button></Dialog.Close>
            {open.length > 0 && (
              <Button
                size="3"
                disabled={!shown?.data || chosen.length === 0 || move.isPending || reworking}
                loading={move.isPending}
                onClick={() => void apply()}
                {...(reason ? { 'aria-describedby': reasonId } : {})}
              >
                Move {plural(chosen.length, 'budget move', 'budget moves')}
              </Button>
            )}
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default MoveTransfersDialog;
