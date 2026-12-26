import React, { useId } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useNavigate } from 'react-router-dom';
import { Button, SegmentedControl, Select, TextArea, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { TAX_LINES, TAX_LINE_GROUPS, TAX_LINE_INFO, taxLineMayBeNegative, type TaxEstimateLine, type TaxFilingDetail, type TaxLine, type TaxLineGroup } from '@nuggets/shared';
import { useCreateTaxFilingMutation, useHouseholdPeopleQuery, useUpdateTaxFilingMutation } from '../../hooks/queries';
import type { TaxFilingFormData } from '../../types/forms';
import { decimalTextProblem } from '../../utils/decimalText';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { EVERYONE, FILING_STATUS_NAMES, filingBody, filingPath, newFilingBody, stateNeedsRate } from '../../utils/taxFilings';
import CurrencyInput from '../CurrencyInput';
import FormActions from '../FormActions';
import FormCard from '../FormCard';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import { ledgerMoney } from '../LedgerMoneyFormat';
import PageLoader from '../PageLoader';
import { fieldErrorProps } from '../forms/FieldError';
import FormSelectRoot from '../forms/FormSelectRoot';
import { UNREADABLE_AMOUNT_MESSAGE, nullableAmountInput, refuseAmountPastColumn } from '../forms/optionalAmount';

const amount = z.number({ error: UNREADABLE_AMOUNT_MESSAGE }).nullable().superRefine(refuseAmountPastColumn);
const wholeUpTo = (max: number, message: string) => z.string().refine((text) => /^\d{1,2}$/.test(text.trim()) && Number(text) <= max, message);

/** The form's own checks, before anything is sent; the server checks the same and more. */
const taxFilingFormSchema = z
  .object({
    filing_status: z.enum(['married', 'single']),
    person: z.string(),
    state: z.string().refine((text) => text.trim() === '' || /^[A-Za-z]{2}$/.test(text.trim()), 'A state is its two-letter code, such as SC.'),
    state_rate_percent: z.string(),
    filers_65: z.string(),
    children: wholeUpTo(20, 'Enter a whole number, 0 to 20.'),
    notes: z.string().max(1000, 'Notes must be 1000 characters or fewer.'),
    amounts: z.object(Object.fromEntries(TAX_LINES.map((line) => [line, amount])) as Record<TaxLine, typeof amount>),
  })
  .superRefine((form, ctx) => {
    if (!stateNeedsRate(form.state) || form.state_rate_percent.trim() === '') return;
    const problem = decimalTextProblem(form.state_rate_percent, 3, { allowZero: true }) ?? (Number(form.state_rate_percent) > 20 ? 'A rate is from 0 to 20%.' : null);
    if (problem) ctx.addIssue({ code: 'custom', path: ['state_rate_percent'], message: problem });
  });

const GROUPS: Readonly<Record<TaxLineGroup, { title: string; description: string }>> = {
  income: { title: 'Income besides pay', description: 'Pay comes from your paychecks and W-2s. Leave a box empty to use what your records show.' },
  deductions: { title: 'Deductions', description: 'The estimate takes the standard deduction when these come to less.' },
  credits: { title: 'Credits and state', description: 'What else lowers the tax.' },
  withholding: { title: 'Other withholding', description: 'On top of what your paychecks and W-2s show. Payments you sent yourself are added on the year’s page.' },
  last_year: { title: 'Last year’s return', description: 'Used only to check for an underpayment penalty.' },
};

/** What the box counts as while it is empty: the records' figure, or last year's. */
function whenEmpty(line: TaxEstimateLine | undefined): string {
  if (!line) return '';
  const found = line.source === 'entered' ? line.instead_of : line.source === 'none' ? null : line.amount;
  if (found === null) return ' Counts as 0 while empty.';
  return ` ${line.source === 'last_year' ? 'From the year before' : 'Your records'}: ${ledgerMoney(found)}.`;
}

interface TaxFilingFormProps {
  year: number;
  initial: TaxFilingFormData;
  /** The year being edited; left out to begin one. */
  filing?: TaxFilingDetail;
  cancelPath: string;
}

/** Begins a tax year or changes one: how the household files, and the figures no record here has. Saving replaces them all. */
const TaxFilingForm: React.FC<TaxFilingFormProps> = ({ year, initial, filing, cancelPath }) => {
  const navigate = useNavigate();
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const create = useCreateTaxFilingMutation();
  const update = useUpdateTaxFilingMutation();
  const peopleQuery = useHouseholdPeopleQuery();
  const {
    control,
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<TaxFilingFormData>({ defaultValues: initial, resolver: zodResolver(taxFilingFormSchema) });
  const [status, state] = useWatch({ control, name: ['filing_status', 'state'] });
  const lines = new Map((filing?.estimate?.lines ?? []).map((line) => [line.line, line]));

  const save = async (values: TaxFilingFormData) => {
    try {
      const saved = filing ? await update.mutateAsync({ uuid: filing.filing.uuid, body: filingBody(values) }) : await create.mutateAsync(newFilingBody(year, values));
      toast.success(filing ? 'Saved' : `${year} taxes started`);
      navigate(filingPath(saved.filing.uuid));
    } catch (error) {
      logger.error({ err: error, taxYear: year }, 'Failed to save a tax filing');
      toast.error(apiErrorMessage(error, 'Failed to save the tax year'));
    }
  };

  if (peopleQuery.isLoading) return <PageLoader label="Loading the form…" />;
  const people = peopleQuery.data?.people ?? EMPTY_LIST;

  return (
    <FormCard onSubmit={(event) => void handleSubmit(save)(event)} label={`${year} taxes`}>
      <FormSection title="How you file">
        <FormField label="Filing status" htmlFor={id('status')}>
          <Controller
            control={control}
            name="filing_status"
            render={({ field }) => (
              <SegmentedControl.Root id={id('status')} value={field.value} onValueChange={field.onChange} aria-label="Filing status">
                <SegmentedControl.Item value="married">Married jointly</SegmentedControl.Item>
                <SegmentedControl.Item value="single">{FILING_STATUS_NAMES.single}</SegmentedControl.Item>
              </SegmentedControl.Root>
            )}
          />
        </FormField>
        {status === 'single' && (
          <FormField label="Whose return" htmlFor={id('person')} hint="Only this person’s pay and stock count.">
            <Controller
              control={control}
              name="person"
              render={({ field }) => (
                <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                  <Select.Trigger id={id('person')} aria-describedby={fieldHintId(id('person'))} />
                  <Select.Content>
                    <Select.Item value={EVERYONE}>Everyone in the household</Select.Item>
                    {people.map((person) => (
                      <Select.Item key={person.uuid} value={person.uuid}>
                        {person.name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </FormSelectRoot>
              )}
            />
          </FormField>
        )}
        <FormField label="State" htmlFor={id('state')} error={errors.state?.message} hint="Two letters. Leave it empty to skip state tax.">
          <TextField.Root id={id('state')} size="3" autoComplete="off" maxLength={2} {...register('state')} {...fieldErrorProps(id('state'), errors.state, fieldHintId(id('state')))} />
        </FormField>
        {stateNeedsRate(state) && (
          <FormField
            label="State tax rate"
            htmlFor={id('rate')}
            error={errors.state_rate_percent?.message}
            hint="Nuggets doesn’t have this state’s rules. Enter the share of your federal taxable income it usually takes."
          >
            <TextField.Root id={id('rate')} size="3" inputMode="decimal" autoComplete="off" {...register('state_rate_percent')} {...fieldErrorProps(id('rate'), errors.state_rate_percent, fieldHintId(id('rate')))}>
              <TextField.Slot side="right">%</TextField.Slot>
            </TextField.Root>
          </FormField>
        )}
        <FormField label="Children under 17" htmlFor={id('children')} error={errors.children?.message} hint={`On December 31, ${year}. For the child tax credit.`}>
          <TextField.Root id={id('children')} size="3" inputMode="numeric" autoComplete="off" {...register('children')} {...fieldErrorProps(id('children'), errors.children, fieldHintId(id('children')))} />
        </FormField>
        <FormField label="Filers 65 or older" htmlFor={id('filers-65')}>
          <Controller
            control={control}
            name="filers_65"
            render={({ field }) => (
              <FormSelectRoot size="3" value={status === 'single' && field.value === '2' ? '1' : field.value} onValueChange={field.onChange}>
                <Select.Trigger id={id('filers-65')} />
                <Select.Content>
                  <Select.Item value="0">None</Select.Item>
                  <Select.Item value="1">One</Select.Item>
                  {status !== 'single' && <Select.Item value="2">Two</Select.Item>}
                </Select.Content>
              </FormSelectRoot>
            )}
          />
        </FormField>
      </FormSection>

      {TAX_LINE_GROUPS.map((group) => (
        <FormSection key={group} title={GROUPS[group].title} description={GROUPS[group].description}>
          {TAX_LINES.filter((line) => TAX_LINE_INFO[line].group === group).map((line) => {
            const error = errors.amounts?.[line];
            return (
              <FormField key={line} label={TAX_LINE_INFO[line].label} htmlFor={id(line)} error={error?.message} hint={`${TAX_LINE_INFO[line].hint}${whenEmpty(lines.get(line))}`}>
                <Controller
                  control={control}
                  name={`amounts.${line}`}
                  render={({ field }) => (
                    <CurrencyInput
                      id={id(line)}
                      ref={field.ref}
                      size="3"
                      hideOwnHint
                      allowNegative={taxLineMayBeNegative(line)}
                      onBlur={field.onBlur}
                      {...nullableAmountInput(field.value, field.onChange)}
                      {...fieldErrorProps(id(line), error, fieldHintId(id(line)))}
                    />
                  )}
                />
              </FormField>
            );
          })}
        </FormSection>
      ))}

      <FormSection title="Notes" columns={1}>
        <FormField label="Notes" htmlFor={id('notes')} error={errors.notes?.message} hint="Don’t put a Social Security number here.">
          <TextArea id={id('notes')} size="3" rows={3} maxLength={1000} {...register('notes')} {...fieldErrorProps(id('notes'), errors.notes, fieldHintId(id('notes')))} />
        </FormField>
      </FormSection>
      <FormActions>
        <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(cancelPath)}>
          Cancel
        </Button>
        <Button size="3" type="submit" loading={create.isPending || update.isPending}>
          {filing ? 'Save changes' : `Start ${year}`}
        </Button>
      </FormActions>
    </FormCard>
  );
};

export default TaxFilingForm;
