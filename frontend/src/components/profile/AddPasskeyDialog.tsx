import React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, TextField } from '@radix-ui/themes';
import { useFormReset } from '../../hooks/useFormReset';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import FormActions from '../FormActions';
import { fieldErrorProps } from '../forms/FieldError';
import type { PasskeyNameFormData } from '../../types/forms';
import { passkeyNameSchema } from './profileForms';

const NAME_ID = 'passkey-device-name';

interface AddPasskeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Registers the passkey under the name typed ('' for none); the dialog waits for it. */
  onAdd: (deviceName: string) => Promise<void>;
}

/** Names a new passkey before the browser is asked to make it. */
const AddPasskeyDialog: React.FC<AddPasskeyDialogProps> = ({ open, onOpenChange, onAdd }) => {
  // The name is sent as typed: the server trims it.
  const { register, handleSubmit, reset, formState } = useForm<PasskeyNameFormData>({
    defaultValues: { deviceName: '' },
    resolver: zodResolver(passkeyNameSchema, undefined, { raw: true }),
  });
  const errors = formState.errors;
  const adding = formState.isSubmitting;
  // The dialog starts empty each time it opens.
  useFormReset(reset, { deviceName: '' }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !adding && onOpenChange(next)}>
      <Dialog.Content maxWidth="440px">
        <Dialog.Title>Add passkey</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Give it a name you will recognize, then confirm it's you.
        </Dialog.Description>
        <form noValidate onSubmit={(event) => void handleSubmit(({ deviceName }) => onAdd(deviceName))(event)}>
          <Flex direction="column" gap="4">
            <FormSection columns={1}>
              <FormField
                label="Device name"
                htmlFor={NAME_ID}
                error={errors.deviceName?.message}
                hint="Optional: helps you identify this passkey later"
              >
                <TextField.Root
                  id={NAME_ID}
                  size="3"
                  placeholder="e.g., My phone, Work laptop"
                  {...register('deviceName')}
                  {...fieldErrorProps(NAME_ID, errors.deviceName, fieldHintId(NAME_ID))}
                />
              </FormField>
            </FormSection>
            <FormActions>
              <Button type="button" size="3" variant="soft" color="gray" disabled={adding} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" size="3" loading={adding}>
                Add passkey
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default AddPasskeyDialog;
