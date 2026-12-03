import React, { useId, useState } from 'react';
import { toast } from 'react-hot-toast';
import { Box, Button, Checkbox, Dialog, Flex, Heading, Link, Separator, Text } from '@radix-ui/themes';
import { useBudgetItemsQuery, useDeleteDeletionAttachmentsMutation, useMoveDeletionAttachmentsMutation } from '../../../hooks/queries';
import { useConfirmation } from '../../../hooks/useConfirmation';
import RadixBudgetItemSelector from '../../RadixBudgetItemSelector';
import ConfirmationDialog from '../../ConfirmationDialog';
import Notice from '../../Notice';
import FormActions from '../../FormActions';
import { eyebrowText } from '../../Eyebrow';
import { apiErrorMessage } from '../../../utils/errors';
import { formatInstantDate } from '../../../utils/dateUtils';
import { EMPTY_LIST } from '../../../utils/emptyList';
import { attachmentHref, attachmentTargets, type DeletionItem } from './deletionParts';
import { plural } from '@nuggets/shared';

type Attachment = DeletionItem['blockers']['attachments'][number];

interface AttachmentsFixDialogProps {
  item: DeletionItem;
  /** The other items being deleted: never a target. */
  excluded: readonly string[];
  onClose: () => void;
  /** A fix was refused: the report may be out of date. */
  onRefused: () => void;
}

/** A file's size in KB, or in MB from 1 MB up. */
const fileSize = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`;

const nameOf = (attachment: Attachment) => attachment.name || attachment.original_filename;

/**
 * Blocker 4's fixes: the item's attachments, each with a link to open it, moved to another
 * budget item or deleted. Those ticked are the ones a fix takes; a delete first lists them in a
 * confirmation and sends exactly those. One that is on something else too (a transaction, a
 * merchant) is only taken off this item, and stays there.
 */
const AttachmentsFixDialog: React.FC<AttachmentsFixDialogProps> = ({ item, excluded, onClose, onRefused }) => {
  const attachments = item.blockers.attachments;
  const pickerLabel = useId();
  const { data: budgetItems = EMPTY_LIST, isSuccess: itemsLoaded } = useBudgetItemsQuery();
  const targets = attachmentTargets(budgetItems, item, excluded);
  const [intoId, setIntoId] = useState<number | null>(null);
  const into = targets.find((candidate) => candidate.id === intoId) ?? null;
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(attachments.map((attachment) => attachment.uuid)));
  const chosen = attachments.filter((attachment) => ticked.has(attachment.uuid));
  const move = useMoveDeletionAttachmentsMutation();
  const remove = useDeleteDeletionAttachmentsMutation();
  const confirmation = useConfirmation();
  const busy = move.isPending || remove.isPending;

  const toggle = (uuid: string) =>
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(uuid)) next.delete(uuid);
      else next.add(uuid);
      return next;
    });

  const moveChosen = async () => {
    if (!into) return;
    const uuids = chosen.map((attachment) => attachment.uuid);
    try {
      const answer = await move.mutateAsync({ uuid: item.uuid, intoUuid: into.uuid, attachmentUuids: uuids });
      toast.success(`${plural(answer.moved, 'attachment', 'attachments')} moved to ${into.name}`);
      onClose();
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t move the attachments. Nothing was changed.'));
      onRefused();
    }
  };

  const deleteChosen = async () => {
    // The ones listed in the confirmation are the ones sent, whatever changes meanwhile.
    const confirmed = [...chosen];
    const sure = await confirmation.confirmAsync({
      title: `Delete ${plural(confirmed.length, 'attachment', 'attachments')}?`,
      message: confirmed.every((attachment) => attachment.also_linked)
        ? `The files below are on other records too, so they are only taken off ${item.name} and stay there.`
        : confirmed.some((attachment) => attachment.also_linked)
          ? `The files below are deleted for good, but one that is on another record too is only taken off ${item.name} and stays there.`
          : 'The files below are deleted for good. Open one first if you want to keep a copy.',
      details: confirmed.map((attachment) => `${nameOf(attachment)}${attachment.also_linked ? ' (stays on the other record)' : ''}`),
      confirmText: 'Delete',
      variant: 'danger',
    });
    if (!sure) return;
    try {
      const answer = await remove.mutateAsync({ uuid: item.uuid, attachmentUuids: confirmed.map((attachment) => attachment.uuid) });
      toast.success(
        [answer.deleted > 0 && `${plural(answer.deleted, 'attachment', 'attachments')} deleted`, answer.detached > 0 && `${plural(answer.detached, 'attachment', 'attachments')} taken off ${item.name}`]
          .filter(Boolean)
          .join('; '),
      );
      onClose();
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t delete the attachments. Nothing was changed.'));
      onRefused();
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && !confirmation.isOpen && onClose()}>
      <Dialog.Content maxWidth="600px">
        <Dialog.Title>{item.name}’s attachments</Dialog.Title>
        <Flex direction="column" gap="4">
          <Dialog.Description size="2" color="gray">
            A budget item with attachments can’t be deleted. Move them to another budget item, or delete them. The ones ticked are the ones moved or deleted.
          </Dialog.Description>

          <Flex asChild direction="column">
            <ul aria-label="Attachments">
              {attachments.map((attachment) => {
                const name = nameOf(attachment);
                return (
                  <Flex asChild key={attachment.uuid} align="start" gap="3" py="2" className="border-b border-[var(--hairline-soft)] last:border-b-0">
                    <li>
                      <Box pt="1">
                        <Checkbox aria-label={`Choose ${name}`} checked={ticked.has(attachment.uuid)} onCheckedChange={() => toggle(attachment.uuid)} />
                      </Box>
                      <Flex direction="column" minWidth="0">
                        <Link size="2" weight="medium" href={attachmentHref(attachment.uuid)} target="_blank" rel="noopener noreferrer" className="break-all">
                          {name}
                        </Link>
                        <Text as="div" color="gray" className="note-text">
                          {eyebrowText(
                            name !== attachment.original_filename && attachment.original_filename,
                            attachment.date_uploaded && formatInstantDate(attachment.date_uploaded, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
                            attachment.file_size !== null && fileSize(attachment.file_size),
                          )}
                        </Text>
                        {attachment.also_linked && (
                          <Text as="div" color="gray" className="note-text">Also on another record: deleting it here only takes it off {item.name}.</Text>
                        )}
                      </Flex>
                    </li>
                  </Flex>
                );
              })}
            </ul>
          </Flex>

          <Flex direction="column" gap="2">
            <Heading as="h3" size="3" id={pickerLabel}>Move them to another budget item</Heading>
            {itemsLoaded && targets.length === 0 ? (
              <Notice tone="neutral">There is no other budget item to move them to.</Notice>
            ) : (
              <RadixBudgetItemSelector aria-labelledby={pickerLabel} value={intoId} onChange={setIntoId} budgetItems={targets} placeholder="Choose the item to move them to…" />
            )}
            <Box>
              <Button disabled={!into || chosen.length === 0 || busy} loading={move.isPending} onClick={() => void moveChosen()}>
                Move {plural(chosen.length, 'attachment', 'attachments')}
              </Button>
            </Box>
          </Flex>

          <Separator size="4" />

          <Flex direction="column" gap="2">
            <Heading as="h3" size="3">Or delete them</Heading>
            <Text size="2" color="gray">Deleted for good: open one first to keep a copy.</Text>
            <Box>
              <Button color="red" variant="soft" disabled={chosen.length === 0 || busy} loading={remove.isPending} onClick={() => void deleteChosen()}>
                Delete {plural(chosen.length, 'attachment', 'attachments')}…
              </Button>
            </Box>
          </Flex>

          <FormActions>
            <Dialog.Close><Button size="3" variant="soft" color="gray" disabled={busy}>Close</Button></Dialog.Close>
          </FormActions>
        </Flex>
        <ConfirmationDialog {...confirmation.dialogProps} />
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default AttachmentsFixDialog;
