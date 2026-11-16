import React, { useId, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { AlertDialog, Button, Flex, RadioGroup, Select, Text } from '@radix-ui/themes';
import type { Category } from '../../services/api';

/** Where the category's budget items go: another category, or none. */
type Destination = 'another' | 'none';

export interface DeleteCategoryDialogProps {
  /** The category to delete: budget items are in it. */
  category: Pick<Category, 'uuid' | 'name'>;
  /** How many budget items are in it, all of which move. */
  count: number;
  /** The ledger's other categories, which they may move to. */
  others: ReadonlyArray<Pick<Category, 'uuid' | 'name'>>;
  /** The delete is running: the buttons wait. */
  deleting: boolean;
  /** Delete it, its items moving to `moveTo`: another category's uuid, or 'none'. */
  onConfirm: (moveTo: string) => void;
  onCancel: () => void;
}

const itemsWords = (count: number): string => `${count.toLocaleString('en-US')} budget ${count === 1 ? 'item' : 'items'}`;

/**
 * Deleting a category budget items are in: the dialog asks where they go, another category
 * (one of the others, chosen from a list) or none, and says how many move. The move and the
 * delete are one request (DELETE /api/categories/:uuid?move_to=…), which does both or neither.
 * Mounted while it is open, so every opening starts with nothing chosen.
 */
const DeleteCategoryDialog: React.FC<DeleteCategoryDialogProps> = ({ category, count, others, deleting, onConfirm, onCancel }) => {
  const ids = { choice: useId(), target: useId() };
  const [destination, setDestination] = useState<Destination>(others.length > 0 ? 'another' : 'none');
  const [target, setTarget] = useState<string>('');
  const targetName = others.find((other) => other.uuid === target)?.name;
  const ready = destination === 'none' || targetName !== undefined;
  const items = itemsWords(count);

  return (
    <AlertDialog.Root open onOpenChange={(open) => !open && !deleting && onCancel()}>
      <AlertDialog.Content maxWidth="480px">
        <Flex gap="4" align="start">
          <Flex
            width="40px"
            height="40px"
            flexShrink="0"
            align="center"
            justify="center"
            className="rounded-full bg-[var(--red-3)] text-[var(--red-11)]"
            aria-hidden="true"
          >
            <Trash2 size={20} />
          </Flex>
          <Flex direction="column" gap="3" flexGrow="1" minWidth="0">
            <AlertDialog.Title size="4" mb="0">
              Delete “{category.name}”?
            </AlertDialog.Title>
            <AlertDialog.Description size="2" color="gray">
              {items} {count === 1 ? 'is' : 'are'} in “{category.name}”. Choose where {count === 1 ? 'it goes' : 'they go'}; then the
              category is deleted. This can’t be undone.
            </AlertDialog.Description>

            <Flex direction="column" gap="2">
              <Text as="div" id={ids.choice} size="2" weight="medium">
                Move {count === 1 ? 'it' : 'them'} to
              </Text>
              <RadioGroup.Root value={destination} onValueChange={(value) => setDestination(value as Destination)} aria-labelledby={ids.choice}>
                <RadioGroup.Item value="another" disabled={others.length === 0}>
                  Another category
                </RadioGroup.Item>
                <RadioGroup.Item value="none">No category</RadioGroup.Item>
              </RadioGroup.Root>
              {destination === 'another' && others.length > 0 && (
                <Select.Root value={target} onValueChange={setTarget} disabled={deleting}>
                  <Select.Trigger id={ids.target} placeholder="Choose a category" aria-label="Category to move them to" />
                  <Select.Content position="popper">
                    {others.map((other) => (
                      <Select.Item key={other.uuid} value={other.uuid}>
                        {other.name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              )}
              {others.length === 0 && (
                <Text size="1" color="gray">
                  This ledger has no other category: they are left without one.
                </Text>
              )}
            </Flex>
          </Flex>
        </Flex>

        <Flex gap="3" mt="5" justify="end" wrap="wrap">
          <AlertDialog.Cancel>
            <Button variant="soft" color="gray" disabled={deleting}>
              Cancel
            </Button>
          </AlertDialog.Cancel>
          <Button
            color="red"
            disabled={!ready || deleting}
            loading={deleting}
            onClick={() => onConfirm(destination === 'none' ? 'none' : target)}
          >
            {destination === 'none'
              ? `Delete and leave ${items} without a category`
              : targetName
                ? `Move ${items} to ${targetName} and delete`
                : `Move ${items} and delete`}
          </Button>
        </Flex>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
};

export default DeleteCategoryDialog;
