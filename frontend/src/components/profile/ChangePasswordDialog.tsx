import React, { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import toast from 'react-hot-toast';
import { Eye, EyeOff } from 'lucide-react';
import { Button, Dialog, Flex, IconButton, TextField } from '@radix-ui/themes';
import { describePasswordPolicy } from '@nuggets/shared';
import { changePassword } from '../../services/api';
import { usePasswordPolicy } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import FormSection, { FormField } from '../FormSection';
import FormActions from '../FormActions';
import { fieldErrorProps } from '../forms/FieldError';
import { errorMessage } from '../../utils/errors';
import { createDefaultOwnPasswordChangeForm, type OwnPasswordChangeFormData } from '../../types/forms';
import { ownPasswordSchema } from './profileForms';

/** A password box with its own show/hide button. */
const PasswordField: React.FC<{
  id: string;
  label: string;
  error: string | undefined;
  field: React.ComponentProps<typeof TextField.Root>;
  hint?: string;
}> = ({ id, label, error, field, hint }) => {
  const [visible, setVisible] = useState(false);
  return (
    <FormField label={label} htmlFor={id} required error={error} hint={hint}>
      <TextField.Root id={id} type={visible ? 'text' : 'password'} size="3" {...field} {...fieldErrorProps(id, error)}>
        <TextField.Slot side="right">
          <IconButton
            type="button"
            onClick={() => setVisible(!visible)}
            variant="ghost"
            color="gray"
            size="1"
            aria-label={visible ? 'Hide password' : 'Show password'}
          >
            {visible ? <EyeOff size={16} /> : <Eye size={16} />}
          </IconButton>
        </TextField.Slot>
      </TextField.Root>
    </FormField>
  );
};

interface ChangePasswordDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The person's email: a new password may not contain it. */
  email: string;
  /** The password was changed, which ended every session, this one too. */
  onChanged: () => void;
}

/**
 * Changing your own password: the current one, then the new one twice, checked against the
 * server's policy before it is sent (PUT /api/auth/change-password, which checks again).
 */
const ChangePasswordDialog: React.FC<ChangePasswordDialogProps> = ({ open, onOpenChange, email, onChanged }) => {
  const policy = usePasswordPolicy();
  const schema = useMemo(() => ownPasswordSchema(policy, email), [policy, email]);
  const { register, handleSubmit, reset, formState } = useForm<OwnPasswordChangeFormData>({
    defaultValues: createDefaultOwnPasswordChangeForm(),
    resolver: zodResolver(schema),
  });
  const errors = formState.errors;
  const changing = formState.isSubmitting;
  // Open or closed, the form starts empty.
  useFormReset(reset, createDefaultOwnPasswordChangeForm(), [open]);

  const change = async (form: OwnPasswordChangeFormData) => {
    try {
      await changePassword({ currentPassword: form.currentPassword, newPassword: form.newPassword });
      // Changing the password ended every session, this one too: sign in with the new one.
      toast.success('Password changed. Sign in with your new password.');
      onOpenChange(false);
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error, 'Error changing password'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !changing && onOpenChange(next)}>
      <Dialog.Content maxWidth="440px">
        <Dialog.Title>Change password</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Changing it signs you out everywhere and ends your MCP tokens. You sign in again with the new one.
        </Dialog.Description>
        <form noValidate onSubmit={(event) => void handleSubmit(change)(event)}>
          <Flex direction="column" gap="4">
            <FormSection columns={1}>
              <PasswordField
                id="profile-current-password"
                label="Current password"
                error={errors.currentPassword?.message}
                field={{ ...register('currentPassword'), required: true, autoComplete: 'current-password' }}
              />
              <PasswordField
                id="profile-new-password"
                label="New password"
                error={errors.newPassword?.message}
                field={{ ...register('newPassword'), required: true, minLength: policy.minLength, autoComplete: 'new-password' }}
                hint={describePasswordPolicy(policy)}
              />
              <PasswordField
                id="profile-confirm-password"
                label="Confirm new password"
                error={errors.confirmPassword?.message}
                field={{ ...register('confirmPassword'), required: true, minLength: policy.minLength, autoComplete: 'new-password' }}
              />
            </FormSection>
            <FormActions>
              <Button type="button" size="3" variant="soft" color="gray" disabled={changing} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" size="3" loading={changing}>
                Change password
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default ChangePasswordDialog;
