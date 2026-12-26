import React, { useId } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, Grid, SegmentedControl, Select } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { TAX_JURISDICTIONS, TAX_PAYMENT_KINDS, taxJurisdiction, taxPaymentKind, type TaxPaymentAnswer } from '@nuggets/shared';
import { useSaveTaxPaymentMutation, useTaxPaymentCandidatesQuery } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import type { TaxPaymentFormData } from '../../types/forms';
import { mediumDate } from '../../utils/dateUtils';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import { JURISDICTION_NAMES, NO_TRANSACTION, PAYMENT_KIND_NAMES, paymentBody, paymentFormFrom } from '../../utils/taxFilings';
import CurrencyInput from '../CurrencyInput';
import FormActions from '../FormActions';
import { FormField, fieldHintId } from '../FormSection';
import { ledgerMoney } from '../LedgerMoneyFormat';
import RadixDatePicker from '../RadixDatePicker';
import { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';
import { requiredDay } from '../forms/typedDates';
import FormSelectRoot from '../forms/FormSelectRoot';
import { UNREADABLE_REQUIRED_AMOUNT_MESSAGE, nullableAmountInput, refuseAmountPastColumn } from '../forms/optionalAmount';

const schema = z.object({
  jurisdiction: taxJurisdiction,
  kind: taxPaymentKind,
  paid_on: requiredDay('Pick the day.'),
  amount: z
    .number({ error: UNREADABLE_REQUIRED_AMOUNT_MESSAGE })
    .nullable()
    .superRefine((value, ctx) => {
      if (value === null || value <= 0) ctx.addIssue({ code: 'custom', message: 'Enter an amount above 0.' });
      else refuseAmountPastColumn(value, ctx);
    }),
  transaction: z.string(),
});

interface TaxPaymentDialogProps {
  filingUuid: string;
  today: string;
  /** The payment to change; null to add one. */
  payment: TaxPaymentAnswer | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Adds or changes money sent to a tax office for the year, or refunded by it, from its transaction or typed. */
const TaxPaymentDialog: React.FC<TaxPaymentDialogProps> = ({ filingUuid, today, payment, open, onOpenChange }) => {
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const save = useSaveTaxPaymentMutation();
  // Only to offer: the payment can be typed without them.
  const candidates = useTaxPaymentCandidatesQuery(filingUuid, { enabled: open, meta: { suppressErrorToast: true } });
  const defaults = paymentFormFrom(payment, today);
  const {
    control,
    handleSubmit,
    reset,
    getValues,
    setValue,
    formState: { errors },
  } = useForm<TaxPaymentFormData>({ defaultValues: defaults, resolver: zodResolver(schema) });
  useFormReset(reset, defaults, [open, payment?.uuid]);

  const found = candidates.data?.transactions ?? EMPTY_LIST;
  const options = found.map((t) => ({ uuid: t.uuid, words: `${mediumDate(t.transaction_date)} · ${ledgerMoney(Math.abs(t.amount))} · ${t.name ?? t.account_name}` }));
  const linked = payment?.transaction;
  if (linked && !options.some((option) => option.uuid === linked.uuid)) options.unshift({ uuid: linked.uuid, words: `${mediumDate(linked.transaction_date)} · ${linked.name ?? 'Transaction'}` });

  /** A transaction picked fills in its day and amount, and money in is a refund. */
  const pick = (uuid: string) => {
    const transaction = found.find((t) => t.uuid === uuid);
    if (!transaction) return;
    setValue('paid_on', transaction.transaction_date, { shouldValidate: true });
    setValue('amount', Math.abs(transaction.amount), { shouldValidate: true });
    if (transaction.amount > 0) setValue('kind', 'refund');
    else if (getValues('kind') === 'refund') setValue('kind', 'estimated');
  };

  const submit = async (values: TaxPaymentFormData) => {
    try {
      await save.mutateAsync({ uuid: filingUuid, paymentUuid: payment?.uuid ?? null, body: paymentBody(values) });
      toast.success(values.kind === 'refund' ? 'Refund saved' : 'Payment saved');
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t save the payment'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>{payment ? 'Edit payment or refund' : 'Add payment or refund'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Money you sent the IRS or your state yourself, or a refund they sent. Tax withheld from pay is counted already.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(submit)(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Transaction" htmlFor={id('transaction')} hint={options.length === 0 && !candidates.isLoading ? 'No transactions here look like a tax payment or refund.' : 'Picking one fills in its day and amount.'}>
              <Controller
                control={control}
                name="transaction"
                render={({ field }) => (
                  <FormSelectRoot
                    size="3"
                    value={field.value}
                    onValueChange={(uuid) => {
                      field.onChange(uuid);
                      pick(uuid);
                    }}
                  >
                    <Select.Trigger id={id('transaction')} aria-describedby={fieldHintId(id('transaction'))} />
                    <Select.Content>
                      <Select.Item value={NO_TRANSACTION}>Not linked</Select.Item>
                      {options.map((option) => (
                        <Select.Item key={option.uuid} value={option.uuid}>
                          {option.words}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>
            <Controller
              control={control}
              name="jurisdiction"
              render={({ field }) => (
                <SegmentedControl.Root value={field.value} onValueChange={field.onChange} aria-label="Federal or state">
                  {TAX_JURISDICTIONS.map((jurisdiction) => (
                    <SegmentedControl.Item key={jurisdiction} value={jurisdiction}>
                      {JURISDICTION_NAMES[jurisdiction]}
                    </SegmentedControl.Item>
                  ))}
                </SegmentedControl.Root>
              )}
            />
            <Grid columns={{ initial: '1', sm: '2' }} gap="3">
              <FormField label="What it is" htmlFor={id('kind')} span="full">
                <Controller
                  control={control}
                  name="kind"
                  render={({ field }) => (
                    <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                      <Select.Trigger id={id('kind')} />
                      <Select.Content>
                        {TAX_PAYMENT_KINDS.map((kind) => (
                          <Select.Item key={kind} value={kind}>
                            {PAYMENT_KIND_NAMES[kind]}
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>
              <FormField label="Date" labelId={id('date-label')} htmlFor={id('date')} required error={errors.paid_on?.message}>
                <Controller
                  control={control}
                  name="paid_on"
                  render={({ field }) => (
                    <RadixDatePicker id={id('date')} aria-labelledby={id('date-label')} aria-describedby={fieldErrorDescribedBy(id('date'), errors.paid_on)} value={field.value} onChange={field.onChange} size="3" />
                  )}
                />
              </FormField>
              <FormField label="Amount" htmlFor={id('amount')} required error={errors.amount?.message}>
                <Controller
                  control={control}
                  name="amount"
                  render={({ field }) => (
                    <CurrencyInput id={id('amount')} ref={field.ref} size="3" hideOwnHint onBlur={field.onBlur} {...nullableAmountInput(field.value, field.onChange)} {...fieldErrorProps(id('amount'), errors.amount)} />
                  )}
                />
              </FormField>
            </Grid>
            <FormActions>
              <Button type="button" variant="soft" color="gray" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={save.isPending}>
                Save
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default TaxPaymentDialog;
