import React, { useId, useMemo } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button, Flex, IconButton, Text, TextField, Tooltip } from '@radix-ui/themes';
import { ArrowUpDown } from 'lucide-react';
import { type BudgetPeriodItem, transferBetweenBudgetItems } from '../../services/api';
import { toast } from 'react-hot-toast';
import RadixBudgetItemSelector, { type BudgetItemChoice } from '../RadixBudgetItemSelector';
import CurrencyInput from '../CurrencyInput';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { nullableAmountInput } from '../forms/optionalAmount';
import FieldError, { fieldErrorProps, fieldErrorDescribedBy } from '../forms/FieldError';
import { logger } from '../../utils/logger';
import { errorMessage } from '../../utils/errors';
import { focusFirstError } from '../../utils/focusFirstError';
import { useFormReset } from '../../hooks/useFormReset';
import { FormField } from '../FormSection';
import FormActions from '../FormActions';
import { LABEL_INK, SMALL_TEXT, cx } from '../templateStyles';
import { formatMoney, budgetExpenseType } from '@nuggets/shared';

interface BudgetTransferFormData {
  fromId: number | null;
  toId: number | null;
  /** null until an amount is entered. */
  amount: number | null;
  description: string;
}

const remainingOf = (item: BudgetPeriodItem | undefined) => parseFloat(String(item?.calculated_remaining || 0));

/**
 * Two different budget items, and an amount above zero that the source has left
 * (the money moved comes out of what it has).
 */
export const budgetTransferSchema = (items: BudgetPeriodItem[]) =>
  z
    .object({
      fromId: z.number().nullable().refine((id) => id !== null, 'Choose the budget item the money comes from.'),
      toId: z.number().nullable().refine((id) => id !== null, 'Choose the budget item the money goes to.'),
      // NaN is text the box can't read (nullableAmountInput): refused as no amount is.
      amount: z.number({ error: 'Enter an amount greater than zero.' }).nullable().refine((amount) => amount !== null && amount > 0, 'Enter an amount greater than zero.'),
      description: z.string(),
    })
    .superRefine((data, ctx) => {
      if (data.fromId !== null && data.fromId === data.toId) {
        ctx.addIssue({ code: 'custom', path: ['toId'], message: 'Choose a different budget item from the one the money comes from.' });
      }
      const from = items.find((item) => item.id === data.fromId);
      if (from && data.amount !== null && data.amount > remainingOf(from)) {
        ctx.addIssue({ code: 'custom', path: ['amount'], message: `Insufficient funds. Available: ${ledgerMoney(remainingOf(from))}` });
      }
    });

const EMPTY_FORM: BudgetTransferFormData = { fromId: null, toId: null, amount: null, description: '' };

/**
 * What the form starts from: on an overspent item, cover its overage (it is the destination,
 * the amount is the overage); on any other, move money out of it; with no item, or while it
 * is closed, nothing.
 */
function transferStart(open: boolean, selectedItemId: number | undefined, selectedRemaining: number | null): { seed: BudgetTransferFormData; isCoverOverage: boolean } {
  if (!open || !selectedItemId || selectedRemaining === null) return { seed: EMPTY_FORM, isCoverOverage: false };
  return selectedRemaining < 0
    ? { seed: { ...EMPTY_FORM, toId: selectedItemId, amount: Math.round(Math.abs(selectedRemaining) * 100) / 100 }, isCoverOverage: true }
    : { seed: { ...EMPTY_FORM, fromId: selectedItemId }, isCoverOverage: false };
}

const fieldIds = (fieldId: string) => ({ from: `${fieldId}-from`, to: `${fieldId}-to`, amount: `${fieldId}-amount`, description: `${fieldId}-description` });

/** What a surface that holds the form (the dialog, the row's popover) knows about the move it is open for. */
export interface BudgetTransferTarget {
  /** Whether the surface is open: the form starts over each time it opens or closes. */
  open: boolean;
  budgetPeriodItems: BudgetPeriodItem[];
  /** The budget period item it was opened on, if any. */
  selectedItemId?: number | undefined;
}

/**
 * The parts of a move-money surface outside its form: its title and description (a cover of
 * an overspent item's overage reads differently), the `fieldId` its form takes, and the
 * handler for the surface's `onOpenAutoFocus`. It opens on the first field still to fill (the
 * picker the form didn't seed), not on the swap button before them, whose tooltip then covered
 * the description.
 */
export function useBudgetTransferSurface({ open, budgetPeriodItems, selectedItemId }: BudgetTransferTarget) {
  const fieldId = useId();
  const selectedItem = open && selectedItemId ? budgetPeriodItems.find((item) => item.id === selectedItemId) : undefined;
  const { seed, isCoverOverage } = transferStart(open, selectedItemId, selectedItem ? remainingOf(selectedItem) : null);
  const ids = fieldIds(fieldId);
  const firstEmptyId = seed.fromId === null ? ids.from : seed.toId === null ? ids.to : ids.amount;
  return {
    fieldId,
    title: isCoverOverage ? 'Cover budget overage' : 'Move money',
    description: isCoverOverage
      ? 'Move money from another budget item to cover this overspent one.'
      : 'Move money from one budget item to another in this period.',
    focusFirstEmptyField: (event: Event) => {
      const first = document.getElementById(firstEmptyId);
      if (!first) return;
      event.preventDefault();
      first.focus();
    },
  };
}

interface BudgetTransferFormProps extends BudgetTransferTarget {
  /** From `useBudgetTransferSurface`: the prefix of the fields' ids. */
  fieldId: string;
  /** The period's uuid, which the transfer route is named by. */
  periodUuid: string;
  /** After a move is saved, before the surface closes: refresh what shows the figures. */
  onSuccess: () => void;
  /** Close the surface: after a move, and by Cancel. */
  onClose: () => void;
  /** Smaller controls, for the popover on a budget row; the dialog's are the forms' usual size. */
  compact?: boolean;
}

/**
 * The move-money form: money from one expense budget item to another within a period, which
 * the dialog (BudgetTransferModal) and a budget row's popover (BudgetTransferPopover) both
 * hold. Supports the "cover overage" workflow for an overspent item.
 *
 * react-hook-form with budgetTransferSchema; the amount is a CurrencyInput. Opening it on an
 * item prefills the form (again if the item or what it has left changes while it is open),
 * and closing it clears it.
 */
const BudgetTransferForm: React.FC<BudgetTransferFormProps> = ({
  open,
  budgetPeriodItems,
  selectedItemId,
  fieldId,
  periodUuid,
  onSuccess,
  onClose,
  compact = false,
}) => {
  const ids = fieldIds(fieldId);
  const size = compact ? '2' : '3';
  const itemsArray = useMemo(() => (Array.isArray(budgetPeriodItems) ? budgetPeriodItems : []), [budgetPeriodItems]);

  // It starts over when the surface opens or closes, or the item or what it has left
  // changes; a refetch that changes neither keeps what was typed.
  const selectedItem = open && selectedItemId ? itemsArray.find((item) => item.id === selectedItemId) : undefined;
  const selectedRemaining = selectedItem ? remainingOf(selectedItem) : null;
  const { seed, isCoverOverage } = useMemo(() => transferStart(open, selectedItemId, selectedRemaining), [open, selectedItemId, selectedRemaining]);
  const schema = useMemo(() => budgetTransferSchema(itemsArray), [itemsArray]);

  const {
    control,
    register,
    handleSubmit,
    getValues,
    setValue,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<BudgetTransferFormData>({
    defaultValues: seed,
    resolver: zodResolver(schema) as never,
    shouldFocusError: false,
  });
  useFormReset(reset, seed, [seed]);
  const [fromBudgetPeriodItemId, toBudgetPeriodItemId, amount] = useWatch({ control, name: ['fromId', 'toId', 'amount'] });

  // Filter budget items to only show expense items
  let expenseBudgetItems: BudgetItemChoice[] = [];

  try {
    expenseBudgetItems = itemsArray
      .filter(item => item && item.expense_type === budgetExpenseType.enum.Expense && item.budget_item_name)
      .map(item => ({
        id: item.id,
        name: item.budget_item_name,
        type: item.type,
        icon: item.icon || 'Tag',
        status: item.status,
      }));
  } catch (error) {
    logger.error({ err: error }, 'Error mapping expense budget items');
  }

  // Get selected item details for display
  const fromItem = itemsArray.find(item => item.id === fromBudgetPeriodItemId);
  const toItem = itemsArray.find(item => item.id === toBudgetPeriodItemId);

  // Calculate available balance for FROM item
  const fromItemAvailable = remainingOf(fromItem);
  const overdrawn = !!fromItem && amount !== null && amount > fromItemAvailable;

  const onSubmit = async (data: BudgetTransferFormData) => {
    const transferAmount = data.amount as number;
    try {
      await transferBetweenBudgetItems(
        periodUuid,
        data.fromId as number,
        data.toId as number,
        transferAmount,
        data.description || undefined
      );

      toast.success(
        isCoverOverage
          ? `Overage covered: ${formatMoney(transferAmount)} moved to ${toItem?.budget_item_name}`
          : `Transfer complete: ${formatMoney(transferAmount)} from ${fromItem?.budget_item_name} to ${toItem?.budget_item_name}`
      );

      onSuccess(); // The surface's owner refreshes its figures
      onClose();
    } catch (error) {
      logger.error({ err: error }, 'Budget transfer failed');
      toast.error(errorMessage(error, 'Failed to transfer funds'));
    }
  };

  const onInvalid = (formErrors: typeof errors) =>
    focusFirstError(formErrors, [
      ['fromId', `[id="${ids.from}"]`],
      ['toId', `[id="${ids.to}"]`],
      ['amount', `[id="${ids.amount}"]`],
    ]);

  const handleSwap = () => {
    // Swap FROM and TO budget items
    const [from, to] = getValues(['fromId', 'toId']);
    setValue('fromId', to);
    setValue('toId', from);
  };

  return (
    <form onSubmit={handleSubmit(onSubmit, onInvalid)} noValidate>
      <Flex direction="column" gap={compact ? '3' : '4'}>
        {/* From: its label carries the swap button, so it is laid out here as FormField lays out its own. */}
        <Flex direction="column" gap="6px" minWidth="0">
          <Flex align="center" gap="2">
            <Text as="div" id={`${ids.from}-label`} weight="medium" className={cx(SMALL_TEXT, LABEL_INK)}>
              From budget item
            </Text>
            <Tooltip content="Swap From and To">
              <IconButton type="button" size="1" variant="ghost" color="gray" onClick={handleSwap} aria-label="Swap From and To">
                <ArrowUpDown size={14} />
              </IconButton>
            </Tooltip>
          </Flex>
          <Controller
            control={control}
            name="fromId"
            render={({ field }) => (
              <RadixBudgetItemSelector
                id={ids.from}
                aria-labelledby={`${ids.from}-label`}
                aria-describedby={fieldErrorDescribedBy(ids.from, errors.fromId, fromItem && `${ids.from}-available`)}
                value={field.value}
                onChange={field.onChange}
                budgetItems={expenseBudgetItems}
                placeholder="Select source budget item..."
                disabled={false} // Always allow selecting FROM category
              />
            )}
          />
          {fromItem && (
            <Text as="p" id={`${ids.from}-available`} size="1" color="gray">
              Available: {ledgerMoney(fromItemAvailable)}
            </Text>
          )}
          <FieldError fieldId={ids.from} message={errors.fromId?.message} />
        </Flex>

        <FormField label="To budget item" htmlFor={ids.to} labelId={`${ids.to}-label`} error={errors.toId?.message}>
          <Controller
            control={control}
            name="toId"
            render={({ field }) => (
              <RadixBudgetItemSelector
                id={ids.to}
                aria-labelledby={`${ids.to}-label`}
                aria-describedby={fieldErrorDescribedBy(ids.to, errors.toId)}
                value={field.value}
                onChange={field.onChange}
                budgetItems={expenseBudgetItems}
                placeholder="Select destination budget item..."
                disabled={isCoverOverage} // Disabled in cover overage mode
              />
            )}
          />
        </FormField>

        <FormField label="Amount" htmlFor={ids.amount} error={errors.amount?.message}>
          <Controller
            control={control}
            name="amount"
            render={({ field }) => (
              <CurrencyInput
                id={ids.amount}
                {...nullableAmountInput(field.value, field.onChange)}
                onBlur={field.onBlur}
                size={size}
                {...fieldErrorProps(ids.amount, errors.amount, !errors.amount && overdrawn && `${ids.amount}-over`)}
              />
            )}
          />
          {!errors.amount && overdrawn && (
            <Text as="p" id={`${ids.amount}-over`} size="1" color="red">
              Amount exceeds available balance
            </Text>
          )}
        </FormField>

        <FormField label="Description (optional)" htmlFor={ids.description}>
          <TextField.Root
            id={ids.description}
            size={size}
            {...register('description')}
            placeholder="e.g., Adjusted for unexpected expense"
          />
        </FormField>

        <FormActions>
          <Button size={size} type="button" variant="soft" color="gray" onClick={onClose}>
            Cancel
          </Button>
          <Button size={size} type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Moving money…' : 'Move money'}
          </Button>
        </FormActions>
      </Flex>
    </form>
  );
};

export default BudgetTransferForm;
