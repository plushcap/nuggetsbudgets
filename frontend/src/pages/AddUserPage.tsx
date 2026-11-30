import React, { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { createUserCreateSchema, describePasswordPolicy } from '@nuggets/shared';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import toast from 'react-hot-toast';
import { Button, IconButton, Link as TextLink, TextField } from '@radix-ui/themes';
import { CreateUserFormData, createDefaultUserForm } from '../types/forms';
import { useCreateUserMutation, usePasswordPolicy } from '../hooks/queries';
import { isReauthCancelledError, useReauth } from '../hooks/useReauth';
import { apiErrorMessage } from '../utils/errors';
import ReauthDialog from '../components/ReauthDialog';
import { fieldErrorProps } from '../components/forms/FieldError';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageContainer, { PageStack } from '../components/PageContainer';
import FormCard from '../components/FormCard';
import FormSection, { FormField, fieldHintId } from '../components/FormSection';
import FormActions from '../components/FormActions';
import Notice from '../components/Notice';

const USERS_PATH = '/settings/users';

const AddUserPage: React.FC = () => {
  const navigate = useNavigate();
  const createUserMutation = useCreateUserMutation();
  const { withReauth, dialogProps: reauthDialogProps } = useReauth();
  const loading = createUserMutation.isPending;
  // The server's password rules, so the form refuses what the server would.
  const passwordPolicy = usePasswordPolicy();
  const schema = useMemo(() => createUserCreateSchema(passwordPolicy), [passwordPolicy]);
  const [showPassword, setShowPassword] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<CreateUserFormData>({
    defaultValues: createDefaultUserForm(),
    resolver: zodResolver(schema) as never,
  });

  const onSubmit = async (data: CreateUserFormData) => {
    try {
      // The server asks for the admin's own password or passkey when they haven't confirmed it lately.
      await withReauth(() => createUserMutation.mutateAsync(data));
      // The password is the admin's choice, so the new user replaces it at first sign-in.
      toast.success('User created. They will be asked to choose their own password when they first sign in.');
      navigate(USERS_PATH);
    } catch (error) {
      // The admin closed the password prompt: nothing was created, and the form stays.
      if (isReauthCancelledError(error)) return;
      toast.error(apiErrorMessage(error, 'Failed to create user'));
    }
  };

  return (
    <PageContainer width="form">
      <SettingsPageHeader eyebrow="Settings · Users" title="Add user" subtitle="An account with a temporary password." backPath={USERS_PATH} />

      <PageStack>
        <Notice title="An invitation is usually better">
          Invite people from{' '}
          <TextLink asChild underline="always">
            <Link to="/settings/organization">Organization</Link>
          </TextLink>
          : they choose their own password and join the organization as they accept. An account added here belongs to no
          organization or ledger until an admin adds it.
        </Notice>

        <FormCard onSubmit={(event) => void handleSubmit(onSubmit)(event)}>
          <FormSection>
            <FormField label="First name" htmlFor="add-user-first-name" required error={errors.first_name?.message}>
              <TextField.Root
                id="add-user-first-name"
                size="3"
                autoComplete="off"
                {...register('first_name')}
                {...fieldErrorProps('add-user-first-name', errors.first_name)}
                disabled={loading}
              />
            </FormField>

            {/* The create schema requires a last name too (an edit doesn't). */}
            <FormField label="Last name" htmlFor="add-user-last-name" required error={errors.last_name?.message}>
              <TextField.Root
                id="add-user-last-name"
                size="3"
                autoComplete="off"
                {...register('last_name')}
                {...fieldErrorProps('add-user-last-name', errors.last_name)}
                disabled={loading}
              />
            </FormField>

            <FormField label="Email" htmlFor="add-user-email" required error={errors.email?.message}>
              <TextField.Root
                id="add-user-email"
                type="email"
                size="3"
                autoComplete="off"
                {...register('email')}
                {...fieldErrorProps('add-user-email', errors.email)}
                disabled={loading}
              />
            </FormField>

            <FormField
              label="Temporary password"
              htmlFor="add-user-password"
              required
              error={errors.password?.message}
              hint={`${describePasswordPolicy(passwordPolicy)} They’ll be asked to change it at first sign-in.`}
            >
              <TextField.Root
                id="add-user-password"
                type={showPassword ? 'text' : 'password'}
                size="3"
                autoComplete="new-password"
                {...register('password')}
                {...fieldErrorProps('add-user-password', errors.password, fieldHintId('add-user-password'))}
                minLength={passwordPolicy.minLength}
                disabled={loading}
              >
                <TextField.Slot side="right">
                  <IconButton
                    type="button"
                    variant="ghost"
                    color="gray"
                    size="1"
                    onClick={() => setShowPassword((shown) => !shown)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </IconButton>
                </TextField.Slot>
              </TextField.Root>
            </FormField>
          </FormSection>

          <FormActions>
            <Button type="button" size="3" variant="soft" color="gray" onClick={() => navigate(USERS_PATH)} disabled={loading}>
              Cancel
            </Button>
            <Button type="submit" size="3" disabled={loading} loading={loading}>
              Add user
            </Button>
          </FormActions>
        </FormCard>
      </PageStack>
      <ReauthDialog {...reauthDialogProps} />
    </PageContainer>
  );
};

export default AddUserPage;
