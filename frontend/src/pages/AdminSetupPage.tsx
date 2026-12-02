import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Button, Code, Flex, TextField } from '@radix-ui/themes';
import AuthCard from '../components/AuthCard';
import AuthPage from '../components/AuthPage';
import FormActions from '../components/FormActions';
import { FormField, fieldHintId } from '../components/FormSection';
import PageLoader from '../components/PageLoader';
import PasswordInput from '../components/PasswordInput';
import PasswordPolicyHint from '../components/PasswordPolicyHint';
import { SetupStatusError } from '../components/SetupStatusError';
import { fieldErrorProps } from '../components/forms/FieldError';
import { usePasswordPolicy, useSetupStatusQuery, useSetupAdminMutation } from '../hooks/queries';
import { loginSchema, passwordProblem, type PasswordPolicy } from '@nuggets/shared';
import { apiErrorMessage } from '../utils/errors';
import { createDefaultAdminSetupForm, type AdminSetupFormData } from '../types/forms';

/**
 * First-run setup's checks (react-hook-form), each beside its field: the setup
 * token, a first name, an email sign-in will take (`loginSchema`'s), and a password the
 * server's policy takes, with its message (`passwordProblem`, the server's own rules; it
 * checks again), confirmed.
 */
export const adminSetupFormSchema = (policy: PasswordPolicy) =>
  z
    .object({
      setupToken: z.string(),
      email: z.string(),
      password: z.string(),
      confirmPassword: z.string(),
      firstName: z.string(),
      lastName: z.string(),
    })
    .superRefine((form, ctx) => {
      const refuse = (field: keyof AdminSetupFormData, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
      if (!form.setupToken.trim()) refuse('setupToken', 'Setup token is required');
      if (!form.firstName.trim()) refuse('firstName', 'First name is required');
      if (!form.email) refuse('email', 'Email is required');
      else if (!loginSchema.shape.email.safeParse(form.email).success) refuse('email', 'Enter a valid email address');
      if (!form.password) refuse('password', 'Password is required');
      else {
        const problem = passwordProblem(form.password, policy, { email: form.email });
        if (problem) refuse('password', problem);
      }
      if (form.password && form.password !== form.confirmPassword) refuse('confirmPassword', 'Passwords do not match');
    });

const AdminSetupPage: React.FC = () => {
  const setupAdminMutation = useSetupAdminMutation();
  const isLoading = setupAdminMutation.isPending;
  const passwordPolicy = usePasswordPolicy();
  const schema = useMemo(() => adminSetupFormSchema(passwordPolicy), [passwordPolicy]);
  const { register, handleSubmit, control, formState: { errors } } = useForm<AdminSetupFormData>({
    defaultValues: createDefaultAdminSetupForm(),
    resolver: zodResolver(schema),
  });
  // The password as it is typed, for the line under it that says where it stands against the policy.
  const [typedPassword, typedEmail] = useWatch({ control, name: ['password', 'email'] });

  // Set once the admin is created: a second later, after the toast, the page reloads at / to
  // read the session the answer set. The timer is this effect's, so a page closed within the
  // second takes it with it, and a setup that answers after the page has closed sets none.
  const [adminCreated, setAdminCreated] = useState(false);
  useEffect(() => {
    if (!adminCreated) return;
    const reload = window.setTimeout(() => {
      window.location.href = '/';
    }, 1000);
    return () => window.clearTimeout(reload);
  }, [adminCreated]);

  // Whether setup already ran. Null while loading (the status screen) and when the probe
  // failed (a retry screen): only the server's answer may show the first-run form.
  const setupStatusQuery = useSetupStatusQuery();
  const setupComplete = setupStatusQuery.data?.setupComplete ?? null;

  // If setup is already complete, redirect to login
  if (setupComplete === true) {
    return <Navigate to="/login" replace />;
  }

  if (setupComplete === null && setupStatusQuery.isError) {
    return (
      <SetupStatusError
        error={setupStatusQuery.error}
        onRetry={() => void setupStatusQuery.refetch()}
        retrying={setupStatusQuery.isFetching}
      />
    );
  }

  // Still loading setup status
  if (setupComplete === null) {
    return (
      <AuthPage>
        <PageLoader label="Checking system status…" size={48} />
      </AuthPage>
    );
  }

  const onSubmit = async (form: AdminSetupFormData) => {
    try {
      // Session cookie is set by the server on success.
      await setupAdminMutation.mutateAsync({
        setup_token: form.setupToken.trim(),
        email: form.email,
        password: form.password,
        first_name: form.firstName,
        last_name: form.lastName,
      });

      toast.success('Admin user created successfully!');
      setAdminCreated(true);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Setup failed'));
    }
  };

  return (
    <AuthPage>
      <AuthCard
        title="Welcome to Nuggets"
        subtitle="Create the first administrator."
        footer="This account has full administrative access. After setup, administrators add everyone else from Settings."
      >
        <form noValidate onSubmit={handleSubmit(onSubmit)}>
          <Flex direction="column" gap="3">
            {/* The setup token comes first: only the operator, who can read the server log, has it. */}
            <FormField
              label="Setup token"
              htmlFor="setupToken"
              required
              error={errors.setupToken?.message}
              hint={
                <>
                  The backend prints a one-time setup token in its server log when it starts with no users (the line
                  beginning &ldquo;First-run setup&rdquo;). To print a new one, run <Code>node dist/scripts/setup-token.js</Code>{' '}
                  in the backend container.
                </>
              }
            >
              <TextField.Root
                type="text"
                id="setupToken"
                size="3"
                autoComplete="off"
                spellCheck={false}
                required
                {...register('setupToken')}
                {...fieldErrorProps('setupToken', errors.setupToken, fieldHintId('setupToken'))}
              />
            </FormField>

            <FormField label="First name" htmlFor="firstName" required error={errors.firstName?.message}>
              <TextField.Root
                type="text"
                id="firstName"
                size="3"
                autoComplete="given-name"
                required
                {...register('firstName')}
                {...fieldErrorProps('firstName', errors.firstName)}
              />
            </FormField>

            <FormField label="Last name" htmlFor="lastName">
              <TextField.Root type="text" id="lastName" size="3" autoComplete="family-name" {...register('lastName')} />
            </FormField>

            <FormField label="Email" htmlFor="email" required error={errors.email?.message}>
              <TextField.Root
                type="email"
                id="email"
                size="3"
                autoComplete="username"
                required
                {...register('email')}
                {...fieldErrorProps('email', errors.email)}
              />
            </FormField>

            <FormField
              label="Password"
              htmlFor="password"
              required
              error={errors.password?.message}
              hint={
                <PasswordPolicyHint
                  policy={passwordPolicy}
                  password={typedPassword}
                  email={typedEmail}
                  // After a refused submit the field's own message says what is wrong.
                  quietProblem={!!errors.password}
                />
              }
            >
              <PasswordInput
                id="password"
                autoComplete="new-password"
                required
                {...register('password')}
                {...fieldErrorProps('password', errors.password, fieldHintId('password'))}
              />
            </FormField>

            <FormField label="Confirm password" htmlFor="confirmPassword" required error={errors.confirmPassword?.message}>
              <PasswordInput
                id="confirmPassword"
                autoComplete="new-password"
                required
                {...register('confirmPassword')}
                {...fieldErrorProps('confirmPassword', errors.confirmPassword)}
              />
            </FormField>

            <FormActions>
              <Button type="submit" size="3" disabled={isLoading} loading={isLoading}>
                Create administrator
              </Button>
            </FormActions>
          </Flex>
        </form>
      </AuthCard>
    </AuthPage>
  );
};

export default AdminSetupPage;
