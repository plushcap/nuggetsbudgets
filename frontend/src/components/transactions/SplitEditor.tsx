import React, { useEffect, useRef } from 'react';
import { Badge, Box, Button, Dialog, Flex, IconButton, Text } from '@radix-ui/themes';
import { Pencil, Trash2 } from 'lucide-react';
import type { TransactionTag } from '@nuggets/shared';
import type { BudgetItem, Category } from '../../services/api';
import { useCategoriesQuery } from '../../hooks/queries';
import { EMPTY_LIST } from '../../utils/emptyList';
import { categoryPath } from '../../utils/categoryTree';
import CategoryPicker from '../CategoryPicker';
import { centsToAmount } from '../../utils/currency';
import { chosenColourProps } from '../../utils/textColor';
import CurrencyInput from '../CurrencyInput';
import { CapsLabel } from '../Eyebrow';
import FormActions from '../FormActions';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';
import TagSelector, { type Tag } from '../TagSelector';
import type { SplitEditor as SplitEditorState } from './useSplitEditor';

interface SplitEditorProps {
  editor: SplitEditorState;
  /** The transaction's amount, pre-signed. */
  amount: number;
  budgetItems: BudgetItem[];
  tags: Tag[];
  saving: boolean;
}

const AMOUNT_ID = 'new-split-amount';
const changeButtonId = (index: number): string => `change-split-${index}`;

/**
 * Keep the focus on the split being changed: in the form as it opens there, then on its Change
 * button. Each was lost with the button pressed, which is disabled by it.
 */
function useChangeFocus(changing: number | null): void {
  const last = useRef(changing);
  useEffect(() => {
    const id = changing !== null ? AMOUNT_ID : last.current !== null ? changeButtonId(last.current) : null;
    last.current = changing;
    if (id !== null) document.getElementById(id)?.focus();
  }, [changing]);
}

/** One split in the list being made: its budget item, tags and amount, Change and Remove. */
const PendingSplitRow: React.FC<{
  index: number;
  amount: number;
  share: string;
  budgetItemName: string | null;
  categoryName: string | null;
  tags: TransactionTag[];
  /** A split is being changed in the form: neither button does anything until that is done. */
  disabled: boolean;
  onChange: () => void;
  onRemove: () => void;
}> = ({ index, amount, share, budgetItemName, categoryName, tags, disabled, onChange, onRemove }) => (
  <Flex asChild align="center" justify="between" gap="3" py="3" className="border-b border-[var(--hairline-soft)] last:border-b-0">
    <li>
      <Flex direction="column" gap="1" minWidth="0">
        <Flex align="baseline" gap="2" wrap="wrap">
          <Text size="2" weight="bold">
            Split {index + 1}
          </Text>
          <Text size="2" color="gray">
            {budgetItemName ?? 'No budget item'}
          </Text>
        </Flex>
        {categoryName && (
          <Text size="1" color="gray">
            Category: {categoryName}
          </Text>
        )}
        {tags.length > 0 && (
          <Flex align="center" gap="1" wrap="wrap">
            {tags.map((tag) => (
              <Badge key={tag.id} size="1" {...chosenColourProps(tag.color)}>
                {tag.name}
              </Badge>
            ))}
          </Flex>
        )}
      </Flex>
      <Flex align="center" gap="3" flexShrink="0">
        <Flex direction="column" align="end">
          <Text size="2" weight="bold">
            <Money amount={amount} />
          </Text>
          <Text color="gray" className="note-text">
            {share}
          </Text>
        </Flex>
        <IconButton
          id={changeButtonId(index)}
          type="button"
          variant="ghost"
          color="gray"
          disabled={disabled}
          onClick={onChange}
          aria-label={`Change split ${index + 1}`}
        >
          <Pencil size={15} />
        </IconButton>
        <IconButton type="button" variant="ghost" color="gray" disabled={disabled} onClick={onRemove} aria-label={`Remove split ${index + 1}`}>
          <Trash2 size={15} />
        </IconButton>
      </Flex>
    </li>
  </Flex>
);

/** Why the splits can't be saved yet, in the words of what is left to do; null once they can. */
const whatIsLeft = (editor: SplitEditorState): string | null => {
  if (editor.canSave) return null;
  if (editor.changing !== null) return `Update split ${editor.changing + 1} or cancel its change before the splits can be saved.`;
  if (editor.remainingCents > 0) return `${ledgerMoney(centsToAmount(editor.remainingCents))} is left to assign before the splits can be saved.`;
  if (editor.remainingCents < 0) return `The splits are ${ledgerMoney(centsToAmount(-editor.remainingCents))} over the transaction. Remove one or enter less.`;
  return 'A split needs two parts or more.';
};

/**
 * The split editor (useSplitEditor): what the splits add up to and what's left, the splits so
 * far, a form for the next one (or to change a listed one), and Save splits once they add up to the transaction (the
 * database checks the sum again at commit). Amounts are entered and shown positive; they are
 * saved with the transaction's sign.
 */
export const SplitEditor: React.FC<SplitEditorProps> = ({ editor, amount, budgetItems, tags, saving }) => {
  const total = centsToAmount(editor.totalCents);
  const remaining = centsToAmount(editor.remainingCents);
  const { newSplit } = editor;
  const left = whatIsLeft(editor);
  useChangeFocus(editor.changing);
  const { data: categories = EMPTY_LIST as Category[] } = useCategoriesQuery();
  const pathOf = (uuid: string | null | undefined): string | null => {
    const category = uuid ? categories.find((each) => each.uuid === uuid) : undefined;
    return category ? categoryPath(category, categories) : null;
  };

  return (
    <Flex direction="column" gap="5">
      <Box p="4" className="rounded-[var(--radius-3)] border border-[var(--hairline)] bg-[var(--surface-subtle)]">
        <KeyValueList density="compact">
          <KeyValueRow label="Transaction amount" value={<Money amount={Math.abs(amount)} />} />
          <KeyValueRow label="In splits" value={<Money amount={total} />} rule="soft" />
          <KeyValueRow
            total
            label="Left to assign"
            tone={editor.remainingCents === 0 ? 'green' : editor.remainingCents < 0 ? 'red' : 'amber'}
            value={<Money amount={remaining} />}
          />
        </KeyValueList>
      </Box>

      {editor.pendingSplits.length > 0 && (
        <Flex direction="column" gap="1">
          <CapsLabel level={3}>Splits</CapsLabel>
          <Flex asChild direction="column">
            <ol>
              {editor.pendingSplits.map((split, index) => (
                <PendingSplitRow
                  key={index}
                  index={index}
                  amount={split.amount}
                  share={`${((Math.abs(split.amount) / Math.abs(amount)) * 100).toFixed(1)}%`}
                  budgetItemName={(split.budget_item_id && budgetItems.find((bi) => bi.id === split.budget_item_id)?.name) || null}
                  categoryName={pathOf(split.category_uuid)}
                  tags={split.tags}
                  disabled={editor.changing !== null}
                  onChange={() => editor.changeSplit(index)}
                  onRemove={() => editor.removeSplit(index)}
                />
              ))}
            </ol>
          </Flex>
        </Flex>
      )}

      <FormSection title={editor.changing === null ? 'Add a split' : `Change split ${editor.changing + 1}`}>
        <FormField label="Amount" htmlFor={AMOUNT_ID} required>
          {/* Entered positive; it reads `1,234.56` and `1.234,56`, and keeps text it can't read
              in the box, explained, rather than cut it (the editor holds it as text). */}
          <CurrencyInput
            id={AMOUNT_ID}
            size="3"
            value={newSplit.amount === '' ? null : Number(newSplit.amount)}
            // Text it can't read is "NaN" (Number reads it back as NaN), so a reset to empty is a
            // change the box sees; adding the split refuses it.
            onChange={(value, unreadable) => editor.editNewSplit({ amount: unreadable ? String(Number.NaN) : value === null ? '' : String(value) })}
          />
        </FormField>
        <FormField label="Budget item" htmlFor="new-split-budget-item-picker" labelId="new-split-budget-item">
          <RadixBudgetItemSelector
            aria-labelledby="new-split-budget-item"
            value={newSplit.budgetItem}
            onChange={(budgetItem) => editor.editNewSplit({ budgetItem })}
            budgetItems={budgetItems}
            placeholder="Select budget item..."
          />
        </FormField>
        <FormField
          label="Category"
          htmlFor="new-split-category-picker"
          labelId="new-split-category"
          hint="Leave it to choose itself: a category rule’s, or its budget item’s."
        >
          <CategoryPicker
            id="new-split-category-picker"
            aria-labelledby="new-split-category"
            aria-describedby={fieldHintId('new-split-category-picker')}
            categories={categories}
            value={categories.find((each) => each.uuid === newSplit.category)?.id ?? null}
            onChange={(id) => editor.editNewSplit({ category: categories.find((each) => each.id === id)?.uuid ?? null })}
            noneLabel="Automatic"
            placeholder="Automatic"
          />
        </FormField>
        <FormField label="Tags" htmlFor="new-split-tags-picker" labelId="new-split-tags" span="full">
          <TagSelector aria-labelledby="new-split-tags" selectedTags={newSplit.tags} tags={tags} onChange={(chosen) => editor.editNewSplit({ tags: chosen })} />
        </FormField>
        <Flex gridColumn="1 / -1" gap="3">
          <Button
            type="button"
            variant="soft"
            color="gray"
            size="3"
            onClick={editor.addSplit}
            disabled={newSplit.amount === '' || Number.isNaN(Number(newSplit.amount))}
          >
            {editor.changing === null ? 'Add split' : `Update split ${editor.changing + 1}`}
          </Button>
          {editor.changing !== null && (
            <Button type="button" variant="ghost" color="gray" size="3" onClick={editor.stopChanging} className="self-center">
              Cancel change
            </Button>
          )}
        </Flex>
      </FormSection>

      <FormActions
        start={
          left ? (
            <Text color="gray" className="note-text" role="status">
              {left}
            </Text>
          ) : undefined
        }
      >
        <Button type="button" variant="soft" color="gray" size="3" onClick={editor.cancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="button" size="3" onClick={() => void editor.save()} disabled={!editor.canSave || saving} loading={saving}>
          Save splits
        </Button>
      </FormActions>
    </Flex>
  );
};

interface SplitEditorDialogProps extends SplitEditorProps {
  /** The transaction is split already: its splits are being changed, not made. */
  resplit: boolean;
}

/** The split editor in its dialog, open while the splits are edited; closing it is Cancel. */
export const SplitEditorDialog: React.FC<SplitEditorDialogProps> = ({ resplit, ...props }) => (
  <Dialog.Root
    open={props.editor.isEditing}
    onOpenChange={(open) => {
      if (!open && !props.saving) props.editor.cancel();
    }}
  >
    <Dialog.Content maxWidth="560px">
      <Dialog.Title>{resplit ? 'Edit splits' : 'Split transaction'}</Dialog.Title>
      <Dialog.Description size="2" color="gray" mb="4">
        Divide it across budget items, one part at a time, until the parts add up to the transaction.
      </Dialog.Description>
      <SplitEditor {...props} />
    </Dialog.Content>
  </Dialog.Root>
);
