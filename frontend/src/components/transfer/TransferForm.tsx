import React, { useEffect, useMemo, useId } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withTypedDates } from '../forms/typedDates';
import { z } from 'zod';
import { TRANSACTION_TYPE_LABELS, transferCreateSchema, type TransferCreateInput } from '@nuggets/shared';
import { Box, Button, Flex, IconButton, SegmentedControl, Select, TextField } from '@radix-ui/themes';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps, fieldErrorDescribedBy } from '../forms/FieldError';
import { LARGE_AMOUNT, SEGMENTS } from '../forms/entryFormStyles';
import { ArrowLeftRight, ArrowUpDown } from 'lucide-react';
import toast from 'react-hot-toast';
import { logger } from '../../utils/logger';
import type { Account, BudgetPeriod } from '../../services/api';
import { useCreateTransferMutation } from '../../hooks/queries';
import { useConfirmation } from '../../hooks/useConfirmation';
import ConfirmationDialog from '../ConfirmationDialog';
import CurrencyInput from '../CurrencyInput';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import FormActions from '../FormActions';
import { ledgerMoney } from '../LedgerMoneyFormat';
import RadixDatePicker from '../RadixDatePicker';
import { scaled } from '../templateStyles';
import { nullableAmountInput, refuseAmountPastColumn } from '../forms/optionalAmount';
import { assignablePeriods, periodOptionLabel } from '../../utils/budgetPeriods';
import { isCalendarDateInRange, todayLocal } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import { focusFirstError } from '../../utils/focusFirstError';

export interface TransferFormData {
  source_account_id: number | null;
  destination_account_id: number | null;
  /** null until an amount is entered. */
  amount: number | null;
  transaction_date: string;
  type: TransferCreateInput['type'];
  description: string;
  budget_period_id: number | null;
}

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
  })
  .refine((data) => data.source_account_id === null || data.source_account_id !== data.destination_account_id, {
    path: ['destination_account_id'],
    message: 'Cannot transfer to the same account',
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

const currentPeriodId = (budgetPeriods: BudgetPeriod[]): number | null => {
  const today = todayLocal();
  return budgetPeriods.find((period) => isCalendarDateInRange(today, period.start_date, period.end_date))?.id ?? null;
};

/** The kinds in the order the switch shows them: the plain transfer, the default, first. */
const KINDS: readonly TransferCreateInput['type'][] = [...transferCreateSchema.shape.type.options].sort((a) => (a === 'transfer' ? -1 : 1));

/** What each kind records, said under the switch: POST /transfer names the merchant after the destination. */
const kindNote = (kind: TransferCreateInput['type'], destination: string | undefined): string => {
  const merchant = destination
    ? `under the merchant “${TRANSACTION_TYPE_LABELS[kind]}: ${destination}”`
    : `under a merchant named after the To account (“${TRANSACTION_TYPE_LABELS[kind]}: …”)`;
  return kind === 'payment'
    ? `For paying a card or a loan. Both sides are recorded as payments, ${merchant}.`
    : `Money moved between your accounts. Both sides are recorded as transfers, ${merchant}.`;
};

/** An account in a picker: its institution, when it has one, then its name. */
const accountLabel = (account: Account): string => (account.institution_name ? `${account.institution_name} · ${account.name}` : account.name);

/**
 * Reusable transfer form: the field set, validation, confirmation, and submit
 * extracted from TransferMoneyPage so it can also be rendered prefilled inside a
 * modal (e.g. paying a credit card from Close-Out). The caller owns the queries,
 * page/modal chrome, and what happens onSuccess/onCancel.
 *
 * From and To share a row, with a button between them that swaps the two; the amount and
 * the date follow, then the kind, which says what it records.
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
      ...initialValues,
    },
    resolver: withTypedDates(zodResolver(transferFormSchema)) as never,
    shouldFocusError: false,
  });
  const [sourceAccountId, destinationAccountId, kind] = useWatch({ control, name: ['source_account_id', 'destination_account_id', 'type'] });
  const submitting = isSubmitting || createTransferMutation.isPending;

  // Periods that arrive after the form mounts: pick today's, if none is chosen yet.
  useEffect(() => {
    const today = currentPeriodId(budgetPeriods);
    if (today !== null && getValues('budget_period_id') == null) setValue('budget_period_id', today);
  }, [budgetPeriods, getValues, setValue]);

  const onSubmit = async (formData: TransferFormData) => {
    const sourceAccount = accounts.find((a) => a.id === formData.source_account_id);
    const destAccount = accounts.find((a) => a.id === formData.destination_account_id);
    const amount = formData.amount as number;

    const confirmed = await confirmAsync({
      title: 'Confirm transfer',
      message: `Transfer ${ledgerMoney(amount)} from ${sourceAccount?.name} to ${destAccount?.name}?`,
      variant: 'info',
      confirmText: 'Transfer',
    });
    if (!confirmed) return;

    try {
      // The mutation invalidates accounts, transactions, and budgets on success
      // (a transfer moves money between accounts and affects budget spend).
      await createTransferMutation.mutateAsync({ ...formData, amount });
      toast.success('Transfer created successfully');
      onSuccess?.();
    } catch (err) {
      logger.error({ err, formData }, 'Failed to create transfer');
      toast.error(apiErrorMessage(err, 'Failed to create transfer'));
    }
  };

  const onInvalid = (formErrors: typeof errors) => {
    toast.error('Please fix form errors');
    focusFirstError(formErrors, [
      ['source_account_id', `[id="${ids.from}"]`],
      ['destination_account_id', `[id="${ids.to}"]`],
      ['amount', `[id="${ids.amount}"]`],
      ['transaction_date', `[id="${ids.date}"]`],
    ]);
  };

  /** From becomes To and To becomes From. */
  const swapAccounts = () => {
    const { source_account_id: from, destination_account_id: to } = getValues();
    setValue('source_account_id', to, { shouldValidate: isSubmitted });
    setValue('destination_account_id', from, { shouldValidate: isSubmitted });
  };

  const activeAccounts = accounts.filter((acc) => !acc.hide_account && !acc.close_account);
  const destinationAccounts = activeAccounts.filter((acc) => acc.id !== sourceAccountId);
  const destinationName = accounts.find((acc) => acc.id === destinationAccountId)?.name;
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
                      onValueChange={field.onChange}
                      className={SEGMENTS}
                    >
                      {KINDS.map((t) => (
                        <SegmentedControl.Item key={t} value={t}>
                          {TRANSACTION_TYPE_LABELS[t]}
                        </SegmentedControl.Item>
                      ))}
                    </SegmentedControl.Root>
                  )}
                />
              </Flex>
            </FormField>

            <FormField label="Budget period" htmlFor={ids.period}>
              <Controller
                control={control}
                name="budget_period_id"
                render={({ field }) => (
                  <FormSelectRoot value={field.value?.toString() || 'null'} onValueChange={(value) => field.onChange(toAccountId(value))} size="3">
                    <Select.Trigger id={ids.period} placeholder="No budget period" />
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
