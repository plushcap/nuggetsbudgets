import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { Button, Flex } from '@radix-ui/themes';
import { passwordProblem } from '@nuggets/shared';
import AuthCard from '../components/AuthCard';
import AuthPage from '../components/AuthPage';
import FormActions from '../components/FormActions';
import { FormField, fieldHintId } from '../components/FormSection';
import PasswordInput from '../components/PasswordInput';
import PasswordPolicyHint from '../components/PasswordPolicyHint';
import { useAuth } from '../contexts/AuthContext';
import { usePasswordPolicy } from '../hooks/queries';
import { changePassword } from '../services/api';
import { errorMessage } from '../utils/errors';

/**
 * Shown instead of the app to someone whose password an admin set: a new account, or a
 * reset. The server refuses their session everything but changing it (403
 * PASSWORD_CHANGE_REQUIRED). Changing it signs them out everywhere, as it always does, so
 * they then sign in with the password only they know.
 */
const ChangePasswordRequiredPage: React.FC = () => {
  const { user, forgetSession, logout } = useAuth();
  const passwordPolicy = usePasswordPolicy();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }
    const problem = passwordProblem(newPassword, passwordPolicy, { email: user?.email ?? null });
    if (problem) {
      toast.error(problem);
      return;
    }
    if (newPassword === currentPassword) {
      toast.error('Choose a password different from your current one');
      return;
    }

    setSaving(true);
    try {
      await changePassword({ currentPassword, newPassword });
      // The server ended this session with the others: sign in with the new password.
      toast.success('Password changed. Sign in with your new password.');
      forgetSession();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not change your password'));
      setSaving(false);
    }
  };

  return (
    <AuthPage>
      <AuthCard
        title="Choose a new password"
        subtitle="An administrator set the password you signed in with. Replace it with one only you know to continue."
        footer="Changing it signs you out everywhere. You then sign in with the new password."
      >
        <form onSubmit={handleSubmit}>
          <Flex direction="column" gap="3">
            <FormField label="Current password" htmlFor="required-current-password" required>
              <PasswordInput
                id="required-current-password"
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                disabled={saving}
              />
            </FormField>

            <FormField
              label="New password"
              htmlFor="required-new-password"
              required
              hint={<PasswordPolicyHint policy={passwordPolicy} password={newPassword} email={user?.email ?? null} />}
            >
              <PasswordInput
                id="required-new-password"
                autoComplete="new-password"
                required
                minLength={passwordPolicy.minLength}
                aria-describedby={fieldHintId('required-new-password')}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                disabled={saving}
              />
            </FormField>

            <FormField label="Confirm new password" htmlFor="required-confirm-password" required>
              <PasswordInput
                id="required-confirm-password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                disabled={saving}
              />
            </FormField>

            <FormActions
              start={
                <Button type="button" size="3" variant="soft" color="gray" onClick={() => void logout()} disabled={saving}>
                  Sign out
                </Button>
              }
            >
              <Button type="submit" size="3" loading={saving} disabled={saving}>
                Change password
              </Button>
            </FormActions>
          </Flex>
        </form>
      </AuthCard>
    </AuthPage>
  );
};

export default ChangePasswordRequiredPage;
