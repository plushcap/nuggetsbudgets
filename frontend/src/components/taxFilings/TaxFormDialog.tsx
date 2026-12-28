import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, Select, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { TAX_FORMS, TAX_FORM_STATUSES, taxForm, taxFormStatus, type TaxFormAnswer } from '@nuggets/shared';
import { useSetTaxFormMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import { createDefaultTaxFormForm, type TaxFormFormData } from '../../types/forms';
import { apiErrorMessage } from '../../utils/errors';
import { FORM_STATUS_NAMES, formKindName } from '../../utils/taxFilings';
import FormActions from '../FormActions';
import { FormField, fieldHintId } from '../FormSection';
import { fieldErrorProps } from '../forms/FieldError';
import FormSelectRoot from '../forms/FormSelectRoot';

const schema = z.object({
  form: taxForm,
  issuer: z.string().trim().min(1, 'Enter who sends it.').max(100, 'An issuer’s name must be 100 characters or fewer.'),
  status: taxFormStatus,
});

interface TaxFormDialogProps {
  filingUuid: string;
  /** The form to change, one added by hand; null to add one. */
  form: TaxFormAnswer | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Adds a form that no paycheck, account or loan here shows, or changes one added before. */
const TaxFormDialog: React.FC<TaxFormDialogProps> = ({ filingUuid, form: changed, open, onOpenChange }) => {
  const save = useSetTaxFormMutation();
  const defaults: TaxFormFormData = changed ? { form: changed.form, issuer: changed.issuer, status: changed.status } : createDefaultTaxFormForm();
  const {
    control,
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<TaxFormFormData>({ defaultValues: defaults, resolver: zodResolver(schema) });
  useFormReset(reset, defaults, [open, changed?.uuid]);

  const submit = async ({ form, issuer, status }: TaxFormFormData) => {
    // One of an account stays the account's until another sender is typed.
    const sender = changed?.account_uuid && issuer === changed.issuer ? { account_uuid: changed.account_uuid } : { issuer };
    try {
      await save.mutateAsync({ uuid: filingUuid, body: { ...(changed?.uuid ? { uuid: changed.uuid } : {}), form, status, ...sender } });
      toast.success(changed ? 'Form saved' : 'Form added');
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, changed ? 'Couldn’t save the form' : 'Couldn’t add the form'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="440px">
        <Dialog.Title>{changed ? 'Edit form' : 'Add form'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {changed ? 'Change what the form is, who sends it or where it stands.' : 'For one your paychecks, accounts and loans don’t show, such as a bank Nuggets doesn’t track.'}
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
                          {formKindName(form)}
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
            <FormField label="Status" htmlFor="tax-form-status">
              <Controller
                control={control}
                name="status"
                render={({ field }) => (
                  <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                    <Select.Trigger id="tax-form-status" />
                    <Select.Content>
                      {TAX_FORM_STATUSES.map((status) => (
                        <Select.Item key={status} value={status}>
                          {FORM_STATUS_NAMES[status]}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>
            <FormActions>
              <Button type="button" variant="soft" color="gray" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={save.isPending}>
                {changed ? 'Save' : 'Add form'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default TaxFormDialog;
