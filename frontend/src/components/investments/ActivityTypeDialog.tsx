import React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { ACTIVITY_KIND_INFO, activityTypeUpdateSchema, type ActivityKind } from '@nuggets/shared';
import { useCreateActivityTypeMutation, useRenameActivityKindMutation, useUpdateActivityTypeMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import { createDefaultActivityTypeForm, type ActivityTypeFormData } from '../../types/forms';
import { apiErrorMessage, errorCode } from '../../utils/errors';
import { logger } from '../../utils/logger';
import FormActions from '../FormActions';
import FormSection, { FormField } from '../FormSection';
import { fieldErrorProps } from '../forms/FieldError';

/** What the dialog is open on: a built-in type's name, a new type under one, or one of the ledger's own. */
export type ActivityTypeTarget = { kind: ActivityKind; kindName: string } & ({ action: 'rename-kind' } | { action: 'add' } | { action: 'rename'; uuid: string; name: string });

const WORDS = {
  'rename-kind': { save: 'Save name', about: 'Its name everywhere in this ledger. What it counts as in the reports stays the same.' },
  add: { save: 'Add type', about: 'The reports list it by its own name and count it with the type it is under.' },
  rename: { save: 'Save name', about: 'Its transactions show the new name at once.' },
} as const;

/** Name an activity type: rename a built-in one or one of the ledger's own, or add one under a built-in type. */
const ActivityTypeDialog: React.FC<{ target: ActivityTypeTarget | null; onClose: () => void }> = ({ target, onClose }) => {
  const renameKind = useRenameActivityKindMutation();
  const create = useCreateActivityTypeMutation();
  const update = useUpdateActivityTypeMutation();
  const values = createDefaultActivityTypeForm(target?.action === 'rename' ? target.name : target?.action === 'rename-kind' ? target.kindName : '');
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<ActivityTypeFormData>({ defaultValues: values, resolver: zodResolver(activityTypeUpdateSchema) as never });
  useFormReset(reset, values, [target]);

  const save = async ({ name }: ActivityTypeFormData) => {
    if (!target) return;
    try {
      if (target.action === 'rename-kind') await renameKind.mutateAsync({ kind: target.kind, name });
      else if (target.action === 'add') await create.mutateAsync({ kind: target.kind, name });
      else await update.mutateAsync({ uuid: target.uuid, name });
      toast.success(target.action === 'add' ? `${name} added` : 'Name saved');
      onClose();
    } catch (error) {
      logger.error({ err: error, kind: target.kind }, 'Failed to save the activity type');
      if (errorCode(error) === 'ACTIVITY_NAME_TAKEN') {
        setError('name', { message: 'Another type has this name.' });
        return;
      }
      toast.error(apiErrorMessage(error, 'Failed to save the type'));
    }
  };

  const words = WORDS[target?.action ?? 'add'];
  const original = target ? ACTIVITY_KIND_INFO[target.kind].label : '';
  return (
    <Dialog.Root open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>{target?.action === 'add' ? `Add a type under ${target.kindName}` : `Rename ${target?.action === 'rename' ? target.name : (target?.kindName ?? '')}`}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {words.about}
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(save)(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormSection columns={1}>
              <FormField label="Name" htmlFor="activity-type-name" required error={errors.name?.message} {...(target?.action === 'rename-kind' ? { hint: `Nuggets calls it ${original}` } : {})}>
                <TextField.Root id="activity-type-name" size="3" maxLength={60} autoComplete="off" {...register('name')} {...fieldErrorProps('activity-type-name', errors.name)} />
              </FormField>
            </FormSection>
            <FormActions>
              <Button size="3" type="button" variant="soft" color="gray" onClick={onClose}>
                Cancel
              </Button>
              <Button size="3" type="submit" loading={renameKind.isPending || create.isPending || update.isPending}>
                {words.save}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default ActivityTypeDialog;
