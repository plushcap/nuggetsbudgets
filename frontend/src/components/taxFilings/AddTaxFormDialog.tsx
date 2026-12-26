import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, Select, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { TAX_FORMS, taxForm } from '@nuggets/shared';
import { useSetTaxFormMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import { createDefaultTaxFormForm, type TaxFormFormData } from '../../types/forms';
import { apiErrorMessage } from '../../utils/errors';
import FormActions from '../FormActions';
import { FormField, fieldHintId } from '../FormSection';
import { fieldErrorProps } from '../forms/FieldError';
import FormSelectRoot from '../forms/FormSelectRoot';

const schema = z.object({
  form: taxForm,
  issuer: z.string().trim().min(1, 'Enter who sends it.').max(100, 'An issuer’s name must be 100 characters or fewer.'),
});

/** Adds a form to expect that no paycheck, account or loan here shows. */
const AddTaxFormDialog: React.FC<{ filingUuid: string; open: boolean; onOpenChange: (open: boolean) => void }> = ({ filingUuid, open, onOpenChange }) => {
  const save = useSetTaxFormMutation();
  const defaults = createDefaultTaxFormForm();
  const {
    control,
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<TaxFormFormData>({ defaultValues: defaults, resolver: zodResolver(schema) });
  useFormReset(reset, defaults, [open]);

  const submit = async ({ form, issuer }: TaxFormFormData) => {
    try {
      await save.mutateAsync({ uuid: filingUuid, body: { form, issuer, status: 'expected' } });
      toast.success('Form added');
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t add the form'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="440px">
        <Dialog.Title>Add a form to expect</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          For one your paychecks, accounts and loans don’t show, such as a bank Nuggets doesn’t track.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(submit)(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Form" htmlFor="tax-form-kind">
              <Controller
                control={control}
                name="form"
                render={({ field }) => (
                  <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                    <Select.Trigger id="tax-form-kind" />
                    <Select.Content>
                      {TAX_FORMS.map((form) => (
                        <Select.Item key={form} value={form}>
                          {form === 'other' ? 'Other' : form}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>
            <FormField label="Who sends it" htmlFor="tax-form-issuer" required error={errors.issuer?.message} hint="The bank, employer or office.">
              <TextField.Root id="tax-form-issuer" size="3" autoComplete="off" maxLength={100} {...register('issuer')} {...fieldErrorProps('tax-form-issuer', errors.issuer, fieldHintId('tax-form-issuer'))} />
            </FormField>
            <FormActions>
              <Button type="button" variant="soft" color="gray" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={save.isPending}>
                Add form
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default AddTaxFormDialog;
