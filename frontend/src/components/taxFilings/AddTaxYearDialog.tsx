import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, TextField } from '@radix-ui/themes';
import { z } from 'zod';
import { TAX_FILING_YEARS } from '@nuggets/shared';
import { useFormReset } from '../../hooks/useFormReset';
import { createDefaultTaxYearForm, type TaxYearFormData } from '../../types/forms';
import FormActions from '../FormActions';
import { FormField, fieldHintId } from '../FormSection';
import { fieldErrorProps } from '../forms/FieldError';

const PROBLEM = `Enter a year from ${TAX_FILING_YEARS.min} to ${TAX_FILING_YEARS.max}.`;
const schema = z.object({
  tax_year: z
    .string()
    .trim()
    .refine((text) => /^\d{4}$/.test(text) && Number(text) >= TAX_FILING_YEARS.min && Number(text) <= TAX_FILING_YEARS.max, PROBLEM),
});

/** Asks which tax year to add, then opens its form (or the year itself, when it is here already). */
const AddTaxYearDialog: React.FC<{ open: boolean; onOpenChange: (open: boolean) => void }> = ({ open, onOpenChange }) => {
  const navigate = useNavigate();
  const defaults = createDefaultTaxYearForm();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<TaxYearFormData>({ defaultValues: defaults, resolver: zodResolver(schema) });
  useFormReset(reset, defaults, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="400px">
        <Dialog.Title>Add a tax year</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Any year you want to keep, past or to come.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(({ tax_year }) => navigate(`/paychecks/tax-filings/new/${tax_year}`))(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Tax year" htmlFor="tax-year" required error={errors.tax_year?.message} hint="The year the income is from, not the year you file. One that’s here already opens.">
              <TextField.Root id="tax-year" size="3" inputMode="numeric" autoComplete="off" maxLength={4} {...register('tax_year')} {...fieldErrorProps('tax-year', errors.tax_year, fieldHintId('tax-year'))} />
            </FormField>
            <FormActions>
              <Button type="button" variant="soft" color="gray" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit">Continue</Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default AddTaxYearDialog;
