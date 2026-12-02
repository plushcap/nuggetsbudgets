import React, { useEffect, useMemo, useId } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withTypedDates } from '../forms/typedDates';
import { z } from 'zod';
import {
  pairTransactionType,
  savingsMoveTakesItemType,
  transferCreateSchema,
  type TransferBudgetSide,
  type TransferCreateInput,
} from '@nuggets/shared';
import { Box, Button, Flex, IconButton, SegmentedControl, Select, TextField } from '@radix-ui/themes';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps, fieldErrorDescribedBy } from '../forms/FieldError';
import { LARGE_AMOUNT, SEGMENTS } from '../forms/entryFormStyles';
import { ArrowLeftRight, ArrowUpDown } from 'lucide-react';
import toast from 'react-hot-toast';
import { logger } from '../../utils/logger';
import type { Account, BudgetItem, BudgetPeriod } from '../../services/api';
import type { TransferPayload } from '../../services/api/transactions';
import { useBudgetItemsQuery, useCreateTransferMutation } from '../../hooks/queries';
import { useConfirmation } from '../../hooks/useConfirmation';
import ConfirmationDialog from '../ConfirmationDialog';
import CurrencyInput from '../CurrencyInput';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import FormActions from '../FormActions';
import { ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';
import RadixDatePicker from '../RadixDatePicker';
import { scaled } from '../templateStyles';
import { nullableAmountInput, refuseAmountPastColumn } from '../forms/optionalAmount';
import { assignablePeriods, periodOptionLabel } from '../../utils/budgetPeriods';
import { isCalendarDateInRange, todayLocal } from '../../utils/dateUtils';
import { apiErrorMessage, errorCode, errorResponseData } from '../../utils/errors';
import { EMPTY_LIST } from '../../utils/emptyList';
import { focusFirstError } from '../../utils/focusFirstError';
import { PAIR_TRANSACTION_TYPE_OPTIONS, transactionTypeSentence } from '../../utils/vocabularyOptions';
import { savingsMoveConfirmation, savingsMoveMismatch, savingsMoveSideHint } from './savingsMoveWords';
import { withAccountNumber } from '../../utils/accountNumber';

export interface TransferFormData {
  source_account_id: number | null;
  destination_account_id: number | null;
  /** null until an amount is entered. */
  amount: number | null;
  transaction_date: string;
  type: TransferCreateInput['type'];
  description: string;
  budget_period_id: number | null;
  /**
   * A savings move's budget item on the From side (the money out) or the To side (the money
   * in), one side at most: that side counts in the budget. Not sent for a transfer or a payment.
   */
  from_budget_item_id?: number | null;
  to_budget_item_id?: number | null;
}

const SAVINGS_MOVE = pairTransactionType.enum['savings move'];

/** Why the budget period is needed: the budget counts a budget item's side by the period it is filed under. */
const PERIOD_NEEDED = 'Choose the budget period the savings move counts in.';
/** Why the other side's picker is off. */
const ONE_SIDE = 'Only one side counts in the budget.';

/**
 * What a transfer needs: two different accounts, an amount above zero, a date and a
 * type (the type's values and the amount rule as POST /api/transfer checks them,
 * transferCreateSchema in @nuggets/shared).
 */
export const transferFormSchema = z
  .object({
    source_account_id: z.number().nullable().refine((id) => id !== null, 'Source account is required'),
    destination_account_id: z.number().nullable().refine((id) => id !== null, 'Destination account is required'),
    // NaN is text the box can't read (nullableAmountInput): refused as no amount is.
    amount: z.number({ error: 'Amount must be greater than zero' }).nullable().refine((amount) => amount !== null && amount > 0, 'Amount must be greater than zero').superRefine(refuseAmountPastColumn),
    transaction_date: z.string().min(1, 'Date is required'),
    type: transferCreateSchema.shape.type,
    description: z.string(),
    budget_period_id: z.number().nullable(),
    from_budget_item_id: z.number().nullish(),
    to_budget_item_id: z.number().nullish(),
  })
  .refine((data) => data.source_account_id === null || data.source_account_id !== data.destination_account_id, {
    path: ['destination_account_id'],
    message: 'Cannot transfer to the same account',
  })
  // A savings move's budget item is on one side at most, and counts under a budget period
  // (POST /transfer: 400 otherwise, BUDGET_PERIOD_REQUIRED for the period). A transfer's or a
  // payment's items aren't sent, so they aren't checked.
  .superRefine((data, context) => {
    if (data.type !== SAVINGS_MOVE) return;
    const from = data.from_budget_item_id != null;
    const to = data.to_budget_item_id != null;
    if (from && to) context.addIssue({ code: 'custom', path: ['to_budget_item_id'], message: ONE_SIDE });
    if ((from || to) && data.budget_period_id === null) context.addIssue({ code: 'custom', path: ['budget_period_id'], message: PERIOD_NEEDED });
  });

interface TransferFormProps {
  accounts: Account[];
  budgetPeriods: BudgetPeriod[];
  /** Seed values (e.g. prefilled from a Close-Out card). Read once on mount. */
  initialValues?: Partial<TransferFormData> | undefined;
  onSuccess?: () => void;
  onCancel?: () => void;
  /**
   * The fields' columns on a wide screen: two (the page), or one for a narrow place such as
   * a dialog. A phone always has one.
   */
  columns?: 1 | 2;
}

/** The budget period that covers `day`, or null. */
const periodCovering = (budgetPeriods: BudgetPeriod[], day: string): number | null =>
  budgetPeriods.find((period) => isCalendarDateInRange(day, period.start_date, period.end_date))?.id ?? null;

const currentPeriodId = (budgetPeriods: BudgetPeriod[]): number | null => periodCovering(budgetPeriods, todayLocal());

/** The kinds in the order the switch shows them: the plain transfer, the default, first. */
const KINDS: readonly TransferCreateInput['type'][] = PAIR_TRANSACTION_TYPE_OPTIONS;

/**
 * A kind's segment. On a phone, or in a dialog that narrow, a third of the field leaves no room
 * for "Savings move" on one line, so it says "Savings" there; its name is the whole label.
 */
const KindLabel: React.FC<{ kind: TransferCreateInput['type'] }> = ({ kind }) =>
  kind === SAVINGS_MOVE ? (
    <>
      <Box as="span" display={{ initial: 'none', xs: 'inline' }}>
        {transactionTypeSentence(kind)}
      </Box>
      <Box as="span" display={{ initial: 'inline', xs: 'none' }}>
        Savings
      </Box>
    </>
  ) : (
    <>{transactionTypeSentence(kind)}</>
  );

/**
 * What each kind records, said under the switch: POST /transfer names the merchant after the
 * destination ("Transfer: Savings", "Payment: Card", "Savings move: Savings").
 */
export const kindNote = (kind: TransferCreateInput['type'], destination: string | undefined): string => {
  const word = transactionTypeSentence(kind);
  const merchant = destination ? `under the merchant “${word}: ${destination}”` : `under a merchant named after the To account (“${word}: …”)`;
  if (kind === pairTransactionType.enum.payment) return `For paying a card or a loan. Both sides are recorded as payments, ${merchant}.`;
  if (kind === SAVINGS_MOVE) {
    return `Two linked transactions, ${merchant}. Give one side a budget item to count it in the budget; the other side stays out.`;
  }
  return `Money moved between your accounts. Both sides are recorded as transfers, ${merchant}.`;
};

/** The fields of the form a refusal of POST /transfer can be about, by the name the server gives them. */
const REFUSED_FIELDS: Readonly<Record<string, keyof TransferFormData>> = {
  source_account_id: 'source_account_id',
  source_account_uuid: 'source_account_id',
  destination_account_id: 'destination_account_id',
  destination_account_uuid: 'destination_account_id',
  budget_period_id: 'budget_period_id',
  budget_period_uuid: 'budget_period_id',
  from_budget_item_id: 'from_budget_item_id',
  from_budget_item_uuid: 'from_budget_item_id',
  to_budget_item_id: 'to_budget_item_id',
  to_budget_item_uuid: 'to_budget_item_id',
};

/**
 * What a side's budget item that is a Transfer line (400 SAVINGS_MOVE_ITEM_KIND) says, in words:
 * the pickers don't offer one, so it was made a Transfer line meanwhile, or the list is old.
 */
const TRANSFER_LINE: Readonly<Partial<Record<keyof TransferFormData, string>>> = {
  from_budget_item_id: 'The From side’s budget item is a transfer line, which counts in none of the budget’s totals. Choose an income or an expense line.',
  to_budget_item_id: 'The To side’s budget item is a transfer line, which counts in none of the budget’s totals. Choose an income or an expense line.',
};

/** What a field's reference that names nothing of this ledger (400 INVALID_REFERENCE) says, in words. */
const GONE: Readonly<Partial<Record<keyof TransferFormData, string>>> = {
  source_account_id: 'The From account isn’t in this ledger any more. Reload the page and choose again.',
  destination_account_id: 'The To account isn’t in this ledger any more. Reload the page and choose again.',
  budget_period_id: 'That budget period isn’t in this ledger any more. Reload the page and choose another.',
  from_budget_item_id: 'The From side’s budget item isn’t in this ledger any more. Reload the page and choose another.',
  to_budget_item_id: 'The To side’s budget item isn’t in this ledger any more. Reload the page and choose another.',
};

/**
 * Why POST /transfer refused, in words, and the form's field it is about (when it names one).
 * The server's own sentence when it wrote one for people; a reference that names nothing of the
 * ledger, or a check whose message is about a field by its API name ("to_budget_item_uuid must
 * be a uuid"), is said here instead, never by the field's name.
 */
export function transferRefusal(error: unknown): { message: string; field: keyof TransferFormData | null } {
  const body = errorResponseData(error);
  const details = Array.isArray(body?.details) ? (body.details as unknown[]) : [];
  const first = details[0];
  const detailField = typeof first === 'object' && first !== null && 'field' in first ? String((first as { field: unknown }).field) : null;
  const apiField = typeof body?.field === 'string' ? body.field : detailField;
  const field = apiField === null ? null : (REFUSED_FIELDS[apiField] ?? null);
  const fallback = 'The transfer couldn’t be saved. Check the form and try again.';
  if (errorCode(error) === 'INVALID_REFERENCE') {
    return { message: (field && GONE[field]) ?? 'Something chosen here isn’t in this ledger any more. Reload the page and try again.', field };
  }
  if (errorCode(error) === 'BUDGET_PERIOD_REQUIRED') return { message: apiErrorMessage(error, PERIOD_NEEDED), field: 'budget_period_id' };
  if (errorCode(error) === 'SAVINGS_MOVE_ITEM_KIND') {
    return { message: (field && TRANSFER_LINE[field]) ?? apiErrorMessage(error, fallback), field };
  }
  const message = apiErrorMessage(error, 'Failed to create transfer');
  // A message that names a field by its API name is a check's, not a sentence for people.
  if (apiField !== null && message.includes(apiField)) return { message: fallback, field };
  if (/\b[a-z]+_(?:id|uuid)\b/.test(message)) return { message: fallback, field };
  return { message, field };
}

/** An account in a picker: its institution, when it has one, then its name. */
/** A picker's account: its name and number first, so a label cut short keeps what tells two cards apart. */
const accountLabel = (account: Account): string => {
  const named = withAccountNumber(account.name, account.account_number);
  return account.institution_name ? `${named} · ${account.institution_name}` : named;
};

/**
 * Reusable transfer form: the field set, validation, confirmation, and submit
 * extracted from TransferMoneyPage so it can also be rendered prefilled inside a
 * modal (e.g. paying a credit card from Close-Out). The caller owns the accounts and
 * periods, page/modal chrome, and what happens onSuccess/onCancel; the budget items a
 * savings move may be filed under are read here, once that kind is chosen.
 *
 * From and To share a row, with a button between them that swaps the two; the amount and
 * the date follow, then the kind, which says what it records. A savings move then has an
 * optional budget item for each side, the From side's (the money out) beside the To side's
 * (the money in): choosing one clears and turns off the other, since only one side counts in
 * the budget, and the budget period it counts in is then needed. Each side's hint says the
 * signed amount it counts; a side whose sign doesn't fit its item's kind (money arriving under
 * an expense line, money leaving under an income line) gets a warning that says what it does,
 * not a refusal. The pickers offer no Transfer line, whose actual counts in no budget total.
 *
 * react-hook-form with transferFormSchema: a refused submit shows each field's
 * message under it, ties it to the field (aria-invalid, aria-describedby) and focuses
 * the first such field.
 */
const TransferForm: React.FC<TransferFormProps> = ({
  accounts: accountsProp,
  budgetPeriods,
  initialValues,
  onSuccess,
  onCancel,
  columns = 2,
}) => {
  const fieldId = useId();
  const ids = {
    from: `${fieldId}-from`,
    to: `${fieldId}-to`,
    amount: `${fieldId}-amount`,
    date: `${fieldId}-date`,
    period: `${fieldId}-budget-period`,
    type: `${fieldId}-type`,
    fromItem: `${fieldId}-from-budget-item`,
    toItem: `${fieldId}-to-budget-item`,
    description: `${fieldId}-description`,
  };
  const { confirmAsync, dialogProps } = useConfirmation();
  const createTransferMutation = useCreateTransferMutation();

  // Sort accounts by custom_sort (nulls/undefined last), then by name.
  const accounts = useMemo(() => {
    return [...accountsProp].sort((a, b) => {
      const aSort = a.custom_sort ?? null;
      const bSort = b.custom_sort ?? null;
      if (aSort === null && bSort === null) return a.name.localeCompare(b.name);
      if (aSort === null) return 1;
      if (bSort === null) return -1;
      return aSort - bSort;
    });
  }, [accountsProp]);

  const {
    control,
    register,
    handleSubmit,
    getValues,
    setValue,
    setError,
    clearErrors,
    trigger,
    getFieldState,
    formState: { errors, isSubmitting, isSubmitted },
  } = useForm<TransferFormData>({
    defaultValues: {
      source_account_id: null,
      destination_account_id: null,
      amount: null,
      transaction_date: todayLocal(),
      type: 'transfer',
      description: '',
      // The budget period that covers today, unless the caller chose one.
      budget_period_id: currentPeriodId(budgetPeriods),
      from_budget_item_id: null,
      to_budget_item_id: null,
      ...initialValues,
    },
    resolver: withTypedDates(zodResolver(transferFormSchema)) as never,
    shouldFocusError: false,
  });
  const [sourceAccountId, destinationAccountId, kind, fromItemId, toItemId, amountValue] = useWatch({
    control,
    name: ['source_account_id', 'destination_account_id', 'type', 'from_budget_item_id', 'to_budget_item_id', 'amount'],
  });
  const submitting = isSubmitting || createTransferMutation.isPending;
  const savingsMove = kind === SAVINGS_MOVE;
  // The items a savings move's side may be filed under, read once that kind is chosen: not a
  // Transfer line, whose actual counts in no budget total (the server refuses one, 400
  // SAVINGS_MOVE_ITEM_KIND).
  const { data: allBudgetItems = EMPTY_LIST } = useBudgetItemsQuery({ enabled: savingsMove });
  const budgetItems = useMemo(() => allBudgetItems.filter((item) => savingsMoveTakesItemType(item.expense_type)), [allBudgetItems]);
  const itemChosen = savingsMove && (fromItemId != null || toItemId != null);

  // Periods that arrive after the form mounts: pick today's, if none is chosen yet.
  useEffect(() => {
    const today = currentPeriodId(budgetPeriods);
    if (today !== null && getValues('budget_period_id') == null) setValue('budget_period_id', today);
  }, [budgetPeriods, getValues, setValue]);

  /** A savings move's budget item for `side` (one at most), else null: a transfer or a payment has none. */
  const budgetSide = (formData: TransferFormData): { side: TransferBudgetSide; item: BudgetItem | undefined } | null => {
    if (formData.type !== SAVINGS_MOVE) return null;
    const side: TransferBudgetSide | null = formData.from_budget_item_id != null ? 'from' : formData.to_budget_item_id != null ? 'to' : null;
    if (side === null) return null;
    const id = side === 'from' ? formData.from_budget_item_id : formData.to_budget_item_id;
    return { side, item: budgetItems.find((item) => item.id === id) };
  };

  const onSubmit = async (formData: TransferFormData) => {
    const sourceAccount = accounts.find((a) => a.id === formData.source_account_id);
    const destAccount = accounts.find((a) => a.id === formData.destination_account_id);
    const amount = formData.amount as number;
    const filed = budgetSide(formData);
    // The picker offers only the items it has, so a chosen one is among them.
    if (filed && !filed.item) {
      toast.error('Choose the budget item again: the list of budget items changed.');
      return;
    }
    // Which side counts, by its account and signed amount, and what it does when its sign doesn't
    // fit the item's kind.
    const budgetWords =
      formData.type !== SAVINGS_MOVE
        ? ''
        : filed?.item
          ? ` ${savingsMoveConfirmation({ side: filed.side, amount, fromName: sourceAccount && withAccountNumber(sourceAccount.name, sourceAccount.account_number), toName: destAccount && withAccountNumber(destAccount.name, destAccount.account_number) }, filed.item)}`
          : ' Neither side counts in the budget.';

    const confirmed = await confirmAsync({
      title: formData.type === SAVINGS_MOVE ? 'Confirm savings move' : 'Confirm transfer',
      message: `Transfer ${ledgerMoney(amount)} from ${sourceAccount ? withAccountNumber(sourceAccount.name, sourceAccount.account_number) : ''} to ${destAccount ? withAccountNumber(destAccount.name, destAccount.account_number) : ''}?${budgetWords}`,
      variant: 'info',
      confirmText: 'Transfer',
    });
    if (!confirmed) return;

    // What POST /transfer takes: a savings move's one budget item by uuid, on its side; none for
    // a transfer or a payment (an item chosen and then the kind changed stays unsent).
    const payload: TransferPayload = {
      source_account_id: formData.source_account_id,
      destination_account_id: formData.destination_account_id,
      amount,
      transaction_date: formData.transaction_date,
      type: formData.type,
      description: formData.description,
      budget_period_id: formData.budget_period_id,
      ...(filed?.item ? (filed.side === 'from' ? { from_budget_item_uuid: filed.item.uuid } : { to_budget_item_uuid: filed.item.uuid }) : {}),
    };
    try {
      // The mutation invalidates accounts, transactions, and budgets on success
      // (a transfer moves money between accounts and affects budget spend).
      await createTransferMutation.mutateAsync(payload);
      toast.success(formData.type === SAVINGS_MOVE ? 'Savings move created successfully' : 'Transfer created successfully');
      onSuccess?.();
    } catch (err) {
      logger.error({ err, formData }, 'Failed to create transfer');
      const refusal = transferRefusal(err);
      if (refusal.field) setError(refusal.field, { type: 'server', message: refusal.message });
      toast.error(refusal.message);
    }
  };

  /**
   * Once the form has been refused, the checks that depend on the kind and the budget items
   * again (a period needed for an item): a message from before doesn't outlive what it was about.
   * The server's own refusal of a field (a budget item no longer in the ledger) stays until that
   * field changes.
   */
  const recheckBudget = () => {
    if (!isSubmitted) return;
    const names = (['budget_period_id', 'to_budget_item_id'] as const).filter((name) => getFieldState(name).error?.type !== 'server');
    if (names.length > 0) void trigger(names);
  };

  /**
   * A savings move's budget item for one side: the other side's is cleared (only one side counts
   * in the budget), and the item counts under a budget period, so one is picked when none is:
   * the open period of the transfer's date, else today's open one (a closed or archived period
   * takes no transaction).
   */
  const chooseItem = (side: TransferBudgetSide, itemId: number | null) => {
    setValue(side === 'from' ? 'from_budget_item_id' : 'to_budget_item_id', itemId);
    if (itemId !== null) setValue(side === 'from' ? 'to_budget_item_id' : 'from_budget_item_id', null);
    clearErrors(['from_budget_item_id', 'to_budget_item_id']);
    if (itemId !== null && getValues('budget_period_id') == null) {
      const open = assignablePeriods(budgetPeriods);
      const period = periodCovering(open, getValues('transaction_date')) ?? currentPeriodId(open);
      if (period !== null) setValue('budget_period_id', period);
    }
    recheckBudget();
  };

  const onInvalid = (formErrors: typeof errors) => {
    toast.error('Please fix form errors');
    focusFirstError(formErrors, [
      ['source_account_id', `[id="${ids.from}"]`],
      ['destination_account_id', `[id="${ids.to}"]`],
      ['amount', `[id="${ids.amount}"]`],
      ['transaction_date', `[id="${ids.date}"]`],
      ['to_budget_item_id', `[id="${ids.toItem}"]`],
      ['budget_period_id', `[id="${ids.period}"]`],
    ]);
  };

  /** From becomes To and To becomes From; a savings move's budget item stays with its account, so it changes side too. */
  const swapAccounts = () => {
    const { source_account_id: from, destination_account_id: to, from_budget_item_id: fromItem, to_budget_item_id: toItem } = getValues();
    setValue('source_account_id', to, { shouldValidate: isSubmitted });
    setValue('destination_account_id', from, { shouldValidate: isSubmitted });
    setValue('from_budget_item_id', toItem ?? null, { shouldValidate: isSubmitted });
    setValue('to_budget_item_id', fromItem ?? null, { shouldValidate: isSubmitted });
  };

  const activeAccounts = accounts.filter((acc) => !acc.hide_account && !acc.close_account);
  const destinationAccounts = activeAccounts.filter((acc) => acc.id !== sourceAccountId);
  const sourceName = accounts.find((acc) => acc.id === sourceAccountId)?.name;
  const destinationName = accounts.find((acc) => acc.id === destinationAccountId)?.name;
  // A side's budget item picker: off while the other side has one; else the signed amount it counts.
  const amountEntered = typeof amountValue === 'number' ? amountValue : null;
  const sideHint = (side: TransferBudgetSide): string => {
    const other = side === 'from' ? toItemId : fromItemId;
    if (other != null) return `${ONE_SIDE} The ${side === 'from' ? 'To' : 'From'} side has one.`;
    return savingsMoveSideHint({ side, amount: amountEntered, fromName: sourceName, toName: destinationName });
  };
  // The side with a budget item, when its sign doesn't fit the item's kind: said, not refused.
  const chosenSide: TransferBudgetSide | null = !savingsMove ? null : fromItemId != null ? 'from' : toItemId != null ? 'to' : null;
  const chosenItem = chosenSide === null ? undefined : budgetItems.find((item) => item.id === (chosenSide === 'from' ? fromItemId : toItemId));
  const mismatch =
    chosenSide !== null && chosenItem
      ? savingsMoveMismatch({ side: chosenSide, amount: amountEntered, fromName: sourceName, toName: destinationName }, chosenItem)
      : null;
  const signWarningId = `${fieldId}-sign-warning`;
  const accountValue = (id: number | null) => id?.toString() || 'null';
  const toAccountId = (value: string) => (value && value !== 'null' ? parseInt(value) : null);
  // Where the swap button sits: over the gap between From and To when they share a row,
  // at the right of To's label when To is under From (a phone, a dialog).
  const sideBySide = columns === 2;

  return (
    <>
      <form onSubmit={handleSubmit(onSubmit, onInvalid)} noValidate>
        <Flex direction="column" gap={scaled(22)}>
          <FormSection columns={columns}>
            <FormField label="From" htmlFor={ids.from} required error={errors.source_account_id?.message}>
              <Controller
                control={control}
                name="source_account_id"
                render={({ field }) => (
                  <FormSelectRoot value={accountValue(field.value)} onValueChange={(value) => field.onChange(toAccountId(value))} size="3">
                    <Select.Trigger
                      id={ids.from}
                      placeholder="Choose an account"
                      color={errors.source_account_id ? 'red' : undefined}
                      {...fieldErrorProps(ids.from, errors.source_account_id)}
                    />
                    <Select.Content>
                      <Select.Item value="null">Choose an account</Select.Item>
                      {activeAccounts.map((account) => (
                        <Select.Item key={account.id} value={account.id.toString()}>
                          {accountLabel(account)}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>

            <Box position="relative" minWidth="0">
              <FormField label="To" htmlFor={ids.to} required error={errors.destination_account_id?.message}>
                <Controller
                  control={control}
                  name="destination_account_id"
                  render={({ field }) => (
                    <FormSelectRoot
                      value={accountValue(field.value)}
                      onValueChange={(value) => field.onChange(toAccountId(value))}
                      size="3"
                      disabled={!sourceAccountId}
                    >
                      <Select.Trigger
                        id={ids.to}
                        placeholder={sourceAccountId ? 'Choose an account' : 'Choose the From account first'}
                        color={errors.destination_account_id ? 'red' : undefined}
                        {...fieldErrorProps(ids.to, errors.destination_account_id)}
                      />
                      <Select.Content>
                        <Select.Item value="null">Choose an account</Select.Item>
                        {destinationAccounts.map((account) => (
                          <Select.Item key={account.id} value={account.id.toString()}>
                            {accountLabel(account)}
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>
              <Box
                position="absolute"
                top={sideBySide ? { initial: '-4px', sm: '32px' } : '-4px'}
                right={sideBySide ? { initial: '0', sm: 'auto' } : '0'}
                left={sideBySide ? { initial: 'auto', sm: '-20px' } : 'auto'}
              >
                <IconButton
                  type="button"
                  size="1"
                  radius="full"
                  variant="soft"
                  color="gray"
                  aria-label="Swap From and To"
                  title="Swap From and To"
                  onClick={swapAccounts}
                  disabled={sourceAccountId == null && destinationAccountId == null}
                >
                  {/* Across when From and To share a row, down when To is under From. */}
                  <Box asChild display={sideBySide ? { initial: 'none', sm: 'block' } : 'none'}>
                    <ArrowLeftRight size={12} aria-hidden="true" />
                  </Box>
                  <Box asChild display={sideBySide ? { initial: 'block', sm: 'none' } : 'block'}>
                    <ArrowUpDown size={12} aria-hidden="true" />
                  </Box>
                </IconButton>
              </Box>
            </Box>

            <FormField label="Amount" htmlFor={ids.amount} required error={errors.amount?.message}>
              <Controller
                control={control}
                name="amount"
                render={({ field }) => (
                  <CurrencyInput
                    id={ids.amount}
                    className={LARGE_AMOUNT}
                    {...nullableAmountInput(field.value, field.onChange)}
                    onBlur={field.onBlur}
                    size="3"
                    color={errors.amount ? 'red' : undefined}
                    {...fieldErrorProps(ids.amount, errors.amount)}
                  />
                )}
              />
            </FormField>

            <FormField label="Date" htmlFor={ids.date} labelId={`${ids.date}-label`} required error={errors.transaction_date?.message}>
              <Controller
                control={control}
                name="transaction_date"
                render={({ field }) => (
                  <RadixDatePicker
                    id={ids.date}
                    aria-labelledby={`${ids.date}-label`}
                    aria-describedby={fieldErrorDescribedBy(ids.date, errors.transaction_date)}
                    value={field.value}
                    onChange={field.onChange}
                    size="3"
                  />
                )}
              />
            </FormField>

            <FormField label="Kind" htmlFor={ids.type} labelId={`${ids.type}-label`} span="full" hint={kindNote(kind, destinationName)}>
              {/* A row lets the switch keep its own width; on a phone it takes the field's. */}
              <Flex direction={{ initial: 'column', sm: 'row' }}>
                <Controller
                  control={control}
                  name="type"
                  render={({ field }) => (
                    <SegmentedControl.Root
                      id={ids.type}
                      size="2"
                      aria-labelledby={`${ids.type}-label`}
                      aria-describedby={fieldHintId(ids.type)}
                      value={field.value}
                      onValueChange={(value) => {
                        field.onChange(value);
                        recheckBudget();
                      }}
                      className={SEGMENTS}
                    >
                      {KINDS.map((t) => (
                        <SegmentedControl.Item key={t} value={t} aria-label={transactionTypeSentence(t)}>
                          <KindLabel kind={t} />
                        </SegmentedControl.Item>
                      ))}
                    </SegmentedControl.Root>
                  )}
                />
              </Flex>
            </FormField>

            {savingsMove &&
              (['from', 'to'] as const).map((side) => {
                const id = side === 'from' ? ids.fromItem : ids.toItem;
                const value = side === 'from' ? fromItemId : toItemId;
                const error = side === 'from' ? errors.from_budget_item_id : errors.to_budget_item_id;
                const otherChosen = (side === 'from' ? toItemId : fromItemId) != null;
                return (
                  <FormField
                    key={side}
                    label={side === 'from' ? 'From side’s budget item' : 'To side’s budget item'}
                    htmlFor={id}
                    labelId={`${id}-label`}
                    hint={sideHint(side)}
                    error={error?.message}
                  >
                    <RadixBudgetItemSelector
                      id={id}
                      aria-labelledby={`${id}-label`}
                      aria-describedby={fieldErrorDescribedBy(id, error, fieldHintId(id), mismatch !== null && chosenSide === side && signWarningId)}
                      value={value ?? null}
                      onChange={(itemId) => chooseItem(side, itemId)}
                      budgetItems={budgetItems}
                      placeholder="No budget item"
                      disabled={otherChosen && value == null}
                      error={error?.message}
                    />
                  </FormField>
                );
              })}

            {mismatch && (
              <Box id={signWarningId} gridColumn="1 / -1">
                <Notice tone="warn">
                  {mismatch.effect} {mismatch.usual} {mismatch.keep}
                </Notice>
              </Box>
            )}

            <FormField label="Budget period" htmlFor={ids.period} required={itemChosen} error={errors.budget_period_id?.message}>
              <Controller
                control={control}
                name="budget_period_id"
                render={({ field }) => (
                  <FormSelectRoot
                    value={field.value?.toString() || 'null'}
                    onValueChange={(value) => field.onChange(toAccountId(value))}
                    size="3"
                  >
                    <Select.Trigger
                      id={ids.period}
                      placeholder="No budget period"
                      color={errors.budget_period_id ? 'red' : undefined}
                      {...fieldErrorProps(ids.period, errors.budget_period_id)}
                    />
                    <Select.Content>
                      <Select.Item value="null">No budget period</Select.Item>
                      {assignablePeriods(budgetPeriods, field.value).map((period) => (
                        <Select.Item key={period.id} value={period.id.toString()}>
                          {periodOptionLabel(period)}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>

            <FormField label="Description" htmlFor={ids.description}>
              <TextField.Root id={ids.description} size="3" placeholder="Optional" {...register('description')} />
            </FormField>
          </FormSection>

          <FormActions>
            <Button type="button" variant="soft" color="gray" onClick={() => onCancel?.()} disabled={submitting} size="3">
              Cancel
            </Button>
            <Button type="submit" disabled={submitting} loading={submitting} size="3">
              Transfer
            </Button>
          </FormActions>
        </Flex>
      </form>

      <ConfirmationDialog {...dialogProps} />
    </>
  );
};

export default TransferForm;
