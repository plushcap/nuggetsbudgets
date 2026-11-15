import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { Button, TextField } from '@radix-ui/themes';
import { deletePasskey, isPasskeySupported, registerPasskey, type PasskeyCredential } from '../../services/api';
import { useUserPasskeysQuery } from '../../hooks/queries';
import { useConfirmation } from '../../hooks/useConfirmation';
import { isReauthCancelledError, useReauth } from '../../hooks/useReauth';
import ConfirmationDialog from '../ConfirmationDialog';
import ReauthDialog from '../ReauthDialog';
import SettingsSection from '../SettingsSection';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import Notice from '../Notice';
import { errorMessage } from '../../utils/errors';
import { EMPTY_LIST } from '../../utils/emptyList';
import AddPasskeyDialog from './AddPasskeyDialog';
import ChangePasswordDialog from './ChangePasswordDialog';
import PasskeyList from './PasskeyList';

const PASSWORD_ID = 'profile-password';
const PASSKEYS_LABEL_ID = 'profile-passkeys-label';
/** A password is never shown, or known: the field holds dots in its place. */
const HIDDEN_PASSWORD = '•'.repeat(8);

interface SigningInSectionProps {
  /** The person's email: a new password may not contain it. */
  email: string;
  /** The password was changed, which ended every session, this one too. */
  onPasswordChanged: () => void;
}

/**
 * How the person signs in: their password (changed with the current one) and their passkeys
 * (listed by the names they gave them; adding one asks them to confirm it's them first).
 */
const SigningInSection: React.FC<SigningInSectionProps> = ({ email, onPasswordChanged }) => {
  const [changingPassword, setChangingPassword] = useState(false);
  const [addingPasskey, setAddingPasskey] = useState(false);

  const passkeysQuery = useUserPasskeysQuery({ meta: { suppressErrorToast: true } });
  const passkeys: readonly PasskeyCredential[] = passkeysQuery.data ?? EMPTY_LIST;
  // Passkey sign-in asks for no email: only a discoverable passkey can answer it. One
  // added before may not be (some security keys), unless it has signed in that way since.
  const maybeNotDiscoverable = passkeys.filter((passkey) => passkey.discoverable !== true).length;
  const passkeySupported = isPasskeySupported();

  const { confirmAsync, dialogProps } = useConfirmation();
  const { withReauth, dialogProps: reauthDialogProps } = useReauth();

  const addPasskey = async (deviceName: string) => {
    try {
      // Adding a passkey needs a fresh password/passkey confirmation; this prompts and retries.
      await withReauth(() => registerPasskey(deviceName || undefined));
      toast.success('Passkey added successfully!');
      setAddingPasskey(false);
      await passkeysQuery.refetch();
    } catch (error) {
      if (isReauthCancelledError(error)) return;
      toast.error(errorMessage(error, 'Failed to register passkey'));
    }
  };

  const removePasskey = async (passkey: PasskeyCredential) => {
    const confirmed = await confirmAsync({
      title: 'Delete passkey',
      message: `Are you sure you want to delete ${passkey.deviceName || 'this passkey'}? This action cannot be undone.`,
      variant: 'danger',
      confirmText: 'Delete passkey',
    });
    if (!confirmed) return;
    try {
      await deletePasskey(passkey.id);
      toast.success('Passkey deleted successfully');
      await passkeysQuery.refetch();
    } catch {
      toast.error('Failed to delete passkey');
    }
  };

  return (
    <>
      <SettingsSection
        title="Signing in"
        actions={
          <>
            <Button type="button" size="3" variant="soft" color="gray" onClick={() => setChangingPassword(true)}>
              Change password
            </Button>
            {passkeySupported && (
              <Button type="button" size="3" onClick={() => setAddingPasskey(true)}>
                Add passkey
              </Button>
            )}
          </>
        }
      >
        {maybeNotDiscoverable > 0 && (
          <Notice tone="warn">
            Signing in with a passkey no longer asks for your email.{' '}
            {maybeNotDiscoverable === 1
              ? "One of your passkeys isn't known to work that way"
              : `${maybeNotDiscoverable} of your passkeys aren't known to work that way`}
            : some older security keys only sign in after an email. If a passkey doesn't sign
            you in, add a new one on that device or key, then delete the old one. Your password
            still works.
          </Notice>
        )}

        <FormSection>
          <FormField label="Password" htmlFor={PASSWORD_ID} hint="Changing it signs you out everywhere.">
            <TextField.Root id={PASSWORD_ID} size="3" value={HIDDEN_PASSWORD} disabled readOnly aria-describedby={fieldHintId(PASSWORD_ID)} />
          </FormField>
          <FormField label="Passkeys" htmlFor="profile-passkeys" labelId={PASSKEYS_LABEL_ID}>
            {passkeysQuery.isError ? (
              <Notice tone="danger">
                Your passkeys didn't load.{' '}
                <Button type="button" variant="ghost" size="1" onClick={() => void passkeysQuery.refetch()}>
                  Try again
                </Button>
              </Notice>
            ) : (
              <PasskeyList
                passkeys={passkeys}
                loading={passkeysQuery.isLoading}
                canAdd={passkeySupported}
                labelledBy={PASSKEYS_LABEL_ID}
                onDelete={(passkey) => void removePasskey(passkey)}
              />
            )}
          </FormField>
        </FormSection>

        {!passkeySupported && (
          <Notice tone="warn" title="Passkeys are not supported in your browser">
            Use a current browser to add one. Your password still works.
          </Notice>
        )}
      </SettingsSection>

      <ChangePasswordDialog open={changingPassword} onOpenChange={setChangingPassword} email={email} onChanged={onPasswordChanged} />
      <AddPasskeyDialog open={addingPasskey} onOpenChange={setAddingPasskey} onAdd={addPasskey} />
      <ConfirmationDialog {...dialogProps} />
      <ReauthDialog {...reauthDialogProps} />
    </>
  );
};

export default SigningInSection;
