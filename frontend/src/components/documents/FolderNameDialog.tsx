import React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button, Dialog, Flex, TextField } from '@radix-ui/themes';
import { documentFolderCreateSchema } from '@nuggets/shared';
import { useFormReset } from '../../hooks/useFormReset';
import FormSection, { FormField } from '../FormSection';
import FormActions from '../FormActions';
import { fieldErrorProps } from '../forms/FieldError';
import type { DocumentFolderNameFormData } from '../../types/forms';

const NAME_ID = 'document-folder-name';
const folderNameSchema = z.object({ name: documentFolderCreateSchema.shape.name });

interface FolderNameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** The name it starts with (a rename's). */
  initialName?: string;
  confirmText: string;
  /** Saves the name; the dialog waits for it. */
  onSave: (name: string) => Promise<void>;
}

/** A folder's name: asked for a new folder, or a rename. */
const FolderNameDialog: React.FC<FolderNameDialogProps> = ({ open, onOpenChange, title, initialName = '', confirmText, onSave }) => {
  const { register, handleSubmit, reset, formState } = useForm<DocumentFolderNameFormData>({
    defaultValues: { name: initialName },
    resolver: zodResolver(folderNameSchema),
  });
  const errors = formState.errors;
  const saving = formState.isSubmitting;
  useFormReset(reset, { name: initialName }, [open, initialName]);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <Dialog.Content maxWidth="420px">
        <Dialog.Title>{title}</Dialog.Title>
        <form noValidate onSubmit={(event) => void handleSubmit(({ name }) => onSave(name))(event)}>
          <Flex direction="column" gap="4">
            <FormSection columns={1}>
              <FormField label="Name" htmlFor={NAME_ID} error={errors.name?.message}>
                <TextField.Root id={NAME_ID} size="3" {...register('name')} {...fieldErrorProps(NAME_ID, errors.name)} />
              </FormField>
            </FormSection>
            <FormActions>
              <Button type="button" size="3" variant="soft" color="gray" disabled={saving} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" size="3" loading={saving}>
                {confirmText}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default FolderNameDialog;
