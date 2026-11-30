import React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, TextArea, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { employerCreateSchema, type EmployerResponse } from '@nuggets/shared';
import { useCreateEmployerMutation, useUpdateEmployerMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import { createDefaultEmployerForm, type EmployerFormData } from '../../types/forms';
import { apiErrorMessage, errorCode } from '../../utils/errors';
import { logger } from '../../utils/logger';
import FormActions from '../FormActions';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import { fieldErrorProps } from '../forms/FieldError';

interface EmployerDialogProps {
  open: boolean;
  /** The employer to edit; null to add one. */
  employer: EmployerResponse | null;
  onClose: () => void;
  /** After a save, with the employer as the server answered it. */
  onSaved?: (employer: EmployerResponse) => void;
}

/** Add an employer, or rename one and change its EIN and notes: a dialog, from the employers page and the paycheck and W-2 forms. */
const EmployerDialog: React.FC<EmployerDialogProps> = ({ open, employer, onClose, onSaved }) => {
  const create = useCreateEmployerMutation();
  const update = useUpdateEmployerMutation();
  const values = (): EmployerFormData => createDefaultEmployerForm(employer);
  // `raw`: the handler reads the form's own text (the EIN as typed), and the server reads it as the schema does.
  const form = useForm<EmployerFormData>({ defaultValues: values(), resolver: zodResolver(employerCreateSchema, undefined, { raw: true }) as never });
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = form;
  useFormReset(reset, values(), [open, employer?.uuid]);

  const save = async (data: EmployerFormData) => {
    const body = { name: data.name.trim(), ein: data.ein.trim() || null, notes: data.notes.trim() || null };
    try {
      const saved = employer ? await update.mutateAsync({ uuid: employer.uuid, body }) : await create.mutateAsync(body);
      toast.success(employer ? 'Employer saved' : `${saved.name} added`);
      onSaved?.(saved);
      onClose();
    } catch (error) {
      logger.error({ err: error, employerUuid: employer?.uuid }, 'Failed to save employer');
      if (errorCode(error) === 'EMPLOYER_NAME_TAKEN') {
        setError('name', { message: 'Another employer has this name.' });
        return;
      }
      toast.error(apiErrorMessage(error, 'Failed to save the employer'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>{employer ? `Edit ${employer.name}` : 'Add employer'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {employer
            ? 'Its name as the paychecks show it, its EIN as its W-2s print it, and notes for whoever reads them.'
            : 'Who pays a paycheck and issues a W-2. Its category rules are kept with it.'}
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(save)(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormSection columns={1}>
              <FormField label="Name" htmlFor="employer-name" required error={errors.name?.message}>
                <TextField.Root id="employer-name" size="3" maxLength={100} autoComplete="off" {...register('name')} {...fieldErrorProps('employer-name', errors.name)} />
              </FormField>
              <FormField label="EIN" htmlFor="employer-ein" error={errors.ein?.message} hint="As printed in box b of a W-2: 12-3456789">
                <TextField.Root
                  id="employer-ein"
                  size="3"
                  maxLength={10}
                  autoComplete="off"
                  placeholder="12-3456789"
                  {...register('ein')}
                  {...fieldErrorProps('employer-ein', errors.ein, fieldHintId('employer-ein'))}
                />
              </FormField>
              <FormField label="Notes" htmlFor="employer-notes" error={errors.notes?.message}>
                <TextArea id="employer-notes" size="3" rows={3} maxLength={1000} {...register('notes')} {...fieldErrorProps('employer-notes', errors.notes)} />
              </FormField>
            </FormSection>
            <FormActions>
              <Button size="3" type="button" variant="soft" color="gray" onClick={onClose}>
                Cancel
              </Button>
              <Button size="3" type="submit" loading={create.isPending || update.isPending}>
                {employer ? 'Save changes' : 'Add employer'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default EmployerDialog;
