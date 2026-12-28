import React, { useId } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, Grid, SegmentedControl, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { type TaxJurisdiction, type TaxReturnAnswer } from '@nuggets/shared';
import { useDeleteTaxReturnMutation, useSetTaxReturnMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import type { TaxReturnFormData } from '../../types/forms';
import { decimalTextProblem } from '../../utils/decimalText';
import { apiErrorMessage } from '../../utils/errors';
import { FORM_1040_LINES_SINCE, JURISDICTION_NAMES, RETURN_FIGURES, returnBody, returnFormFrom } from '../../utils/taxFilings';
import CurrencyInput from '../CurrencyInput';
import FormActions from '../FormActions';
import { FormField, fieldHintId } from '../FormSection';
import RadixDatePicker from '../RadixDatePicker';
import { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';
import { dayProblem } from '../forms/typedDates';
import { UNREADABLE_AMOUNT_MESSAGE, nullableAmountInput, refuseAmountPastColumn } from '../forms/optionalAmount';

const amount = z.number({ error: UNREADABLE_AMOUNT_MESSAGE }).nullable().superRefine(refuseAmountPastColumn);
const schema = z
  .object({
    status: z.enum(['filed', 'extension']),
    filed_on: z.string(),
    adjusted_gross_income: amount,
    taxable_income: amount,
    total_tax: amount,
    total_payments: amount,
    outcome: z.enum(['refund', 'owed']),
    refund: amount,
    effective_tax_rate_percent: z.string(),
  })
  .superRefine((form, ctx) => {
    if (form.status !== 'filed') return;
    const rate = form.effective_tax_rate_percent.trim();
    const empty = form.filed_on === '' && rate === '' && form.refund === null && RETURN_FIGURES.every(([name]) => form[name] === null);
    const day = empty ? 'Enter the day it was filed, or a figure from the return.' : dayProblem(form.filed_on);
    if (day) ctx.addIssue({ code: 'custom', path: ['filed_on'], message: day });
    if (rate === '') return;
    const problem = decimalTextProblem(rate, 2, { allowZero: true }) ?? (Number(rate) > 100 ? 'A rate is from 0 to 100%.' : null);
    if (problem) ctx.addIssue({ code: 'custom', path: ['effective_tax_rate_percent'], message: problem });
  });

interface TaxReturnDialogProps {
  filingUuid: string;
  year: number;
  jurisdiction: TaxJurisdiction;
  recorded: TaxReturnAnswer | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Records that a return was filed, with its main figures, or that its extension was. */
const TaxReturnDialog: React.FC<TaxReturnDialogProps> = ({ filingUuid, year, jurisdiction, recorded, open, onOpenChange }) => {
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const save = useSetTaxReturnMutation();
  const remove = useDeleteTaxReturnMutation();
  const defaults = returnFormFrom(recorded);
  const {
    control,
    register,
    getValues,
    handleSubmit,
    reset,
    setValue,
    formState: { errors },
  } = useForm<TaxReturnFormData>({ defaultValues: defaults, resolver: zodResolver(schema) });
  useFormReset(reset, defaults, [open, jurisdiction]);
  const status = useWatch({ control, name: 'status' });
  const which = JURISDICTION_NAMES[jurisdiction];

  /** The boxes an extension hides lose what they can't save: nothing would show why it stops the save, nor what was typed once they are back. */
  const dropUnreadable = () => {
    if (dayProblem(getValues('filed_on'))) setValue('filed_on', '');
    for (const name of [...RETURN_FIGURES.map(([figure]) => figure), 'refund'] as const) {
      if (!amount.safeParse(getValues(name)).success) setValue(name, null);
    }
  };

  const submit = async (values: TaxReturnFormData) => {
    try {
      await save.mutateAsync({ uuid: filingUuid, jurisdiction, body: returnBody(values) });
      toast.success(values.status === 'filed' ? `${which} return saved` : `${which} extension saved`);
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t save the return'));
    }
  };
  const clear = async () => {
    try {
      await remove.mutateAsync({ uuid: filingUuid, jurisdiction });
      toast.success('Marked not filed');
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t clear the return'));
    }
  };

  const money = (name: 'adjusted_gross_income' | 'taxable_income' | 'total_tax' | 'total_payments' | 'refund', allowNegative = false) => (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <CurrencyInput id={id(name)} ref={field.ref} size="3" hideOwnHint allowNegative={allowNegative} onBlur={field.onBlur} {...nullableAmountInput(field.value, field.onChange)} {...fieldErrorProps(id(name), errors[name])} />
      )}
    />
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>{`${which} return for ${year}`}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          A record of what you filed, to set beside the estimate. Nuggets doesn’t file anything.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(submit)(event)} noValidate>
          <Flex direction="column" gap="4">
            <Controller
              control={control}
              name="status"
              render={({ field }) => (
                <SegmentedControl.Root
                  value={field.value}
                  onValueChange={(value) => {
                    if (value === 'extension') dropUnreadable();
                    field.onChange(value);
                  }}
                  aria-label="What was filed"
                >
                  <SegmentedControl.Item value="filed">Return filed</SegmentedControl.Item>
                  <SegmentedControl.Item value="extension">Extension only</SegmentedControl.Item>
                </SegmentedControl.Root>
              )}
            />
            {status === 'filed' && (
              <>
                <FormField label="Filed on" labelId={id('filed-label')} htmlFor={id('filed')} hint="Leave it empty if you don’t know." error={errors.filed_on?.message}>
                  <Controller
                    control={control}
                    name="filed_on"
                    render={({ field }) => (
                      <RadixDatePicker clearable id={id('filed')} aria-labelledby={id('filed-label')} aria-describedby={fieldErrorDescribedBy(id('filed'), errors.filed_on, fieldHintId(id('filed')))} value={field.value} onChange={field.onChange} size="3" />
                    )}
                  />
                </FormField>
                <Grid columns={{ initial: '1', sm: '2' }} gap="3">
                  {RETURN_FIGURES.map(([name, label, line]) => (
                    <FormField key={name} label={label} htmlFor={id(name)} error={errors[name]?.message} {...(jurisdiction === 'federal' && year >= FORM_1040_LINES_SINCE ? { hint: line } : {})}>
                      {money(name, name === 'adjusted_gross_income')}
                    </FormField>
                  ))}
                  <FormField label="It ended in" htmlFor={id('outcome')}>
                    <Controller
                      control={control}
                      name="outcome"
                      render={({ field }) => (
                        <SegmentedControl.Root id={id('outcome')} value={field.value} onValueChange={field.onChange} aria-label="Refund or owed">
                          <SegmentedControl.Item value="refund">A refund</SegmentedControl.Item>
                          <SegmentedControl.Item value="owed">Tax owed</SegmentedControl.Item>
                        </SegmentedControl.Root>
                      )}
                    />
                  </FormField>
                  <FormField label="Refund or amount owed" htmlFor={id('refund')} error={errors.refund?.message}>
                    {money('refund')}
                  </FormField>
                  <FormField label="Effective tax rate" htmlFor={id('rate')} hint="As your return’s summary prints it." error={errors.effective_tax_rate_percent?.message}>
                    <TextField.Root id={id('rate')} size="3" inputMode="decimal" autoComplete="off" {...register('effective_tax_rate_percent')} {...fieldErrorProps(id('rate'), errors.effective_tax_rate_percent, fieldHintId(id('rate')))}>
                      <TextField.Slot side="right">%</TextField.Slot>
                    </TextField.Root>
                  </FormField>
                </Grid>
              </>
            )}
            <FormActions
              {...(recorded
                ? {
                    start: (
                      <Button type="button" variant="ghost" color="red" onClick={() => void clear()} loading={remove.isPending}>
                        Mark not filed
                      </Button>
                    ),
                  }
                : {})}
            >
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

export default TaxReturnDialog;
