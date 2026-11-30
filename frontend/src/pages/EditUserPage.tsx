import React, { useEffect, useState } from 'react';
import { useForm, useWatch, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { describePasswordPolicy, ownProfileUpdateSchema, passwordProblem, userUpdateSchema } from '@nuggets/shared';
import { useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Box, Button, Dialog, Flex, IconButton, Text, TextField } from '@radix-ui/themes';
import { useAuth } from '../contexts/AuthContext';
import {
  changeUserPassword,
  updateUser,
  updateUserWithImage,
  deleteAdminUserPasskey,
  setUserDeploymentAdmin,
  type AdminUser,
} from '../services/api';
import { useAdminUsersQuery, useAdminUserPasskeysQuery, usePasswordPolicy } from '../hooks/queries';
import { userKeys } from '../hooks/queries/keys';
import { useConfirmation, type UseConfirmationOptions } from '../hooks/useConfirmation';
import { isReauthCancelledError, useReauth } from '../hooks/useReauth';
import { EditUserFormData, PasswordChangeFormData, createDefaultPasswordChangeForm } from '../types/forms';
import { apiErrorMessage, errorMessage } from '../utils/errors';
import { MEDIUM_DATE, formatInstantDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { IMAGE_UPLOAD_TYPES, imageUploadProblem } from '../utils/imageUploads';
import { personName } from '../utils/personName';
import { profileImageUrl } from '../utils/profileImage';
import ConfirmationDialog from '../components/ConfirmationDialog';
import ReauthDialog from '../components/ReauthDialog';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import SettingsSection from '../components/SettingsSection';
import FormSection, { FormField, ToggleField, fieldHintId } from '../components/FormSection';
import FormActions from '../components/FormActions';
import StatusDot from '../components/StatusDot';
import RadixIconPicker from '../components/RadixIconPicker';
import RadixColorPicker from '../components/RadixColorPicker';
import { fieldErrorDescribedBy, fieldErrorProps } from '../components/forms/FieldError';
import FilePickerButton from '../components/forms/FilePickerButton';
import { LABEL_INK, SMALL_TEXT, cx } from '../components/templateStyles';
import PersonAvatar from '../components/users/PersonAvatar';
import { lockConfirmation, signInOffConfirmation } from '../components/users/accessConfirmations';

const USERS_PATH = '/settings/users';

/** The colour and icon an account has until someone picks one (the columns' own defaults). */
const DEFAULT_COLOR = '#3B82F6';
const DEFAULT_ICON = 'User';

/**
 * The admin's form: the route's checks (a first name), and the names, the icon and the colour
 * bounded as My Profile bounds them (`ownProfileUpdateSchema`: their columns' lengths, which the
 * server answers a longer one with an error), so a problem shows beside its field.
 */
const editUserSchema = userUpdateSchema.extend({
  first_name: userUpdateSchema.shape.first_name.pipe(ownProfileUpdateSchema.shape.first_name.unwrap()),
  last_name: ownProfileUpdateSchema.shape.last_name.unwrap(),
  icon: ownProfileUpdateSchema.shape.icon.unwrap(),
  default_color: ownProfileUpdateSchema.shape.default_color.unwrap(),
});

type Confirm = (options?: Partial<UseConfirmationOptions>) => Promise<boolean>;

/** What each section below the profile needs: the account, whether it is the admin's own, and how to refresh it. */
interface SectionProps {
  user: AdminUser;
  isSelf: boolean;
  confirmAsync: Confirm;
  /**
   * Run a change the server allows only right after the admin confirmed their password or
   * passkey (setting a password, the deployment-admin role): asks, then retries.
   */
  withReauth: <T>(action: () => Promise<T>) => Promise<T>;
  /** Read the account again, after a change. */
  refresh: () => void;
}

const EditUserPage: React.FC = () => {
  const navigate = useNavigate();
  const { uuid } = useParams<{ uuid: string }>();
  const { data: adminUsers = EMPTY_LIST, isLoading: usersLoading } = useAdminUsersQuery();
  const userToEdit = usersLoading ? undefined : adminUsers.find((u) => u.uuid === uuid);

  // A user who isn't there: say so, and go back to the list.
  useEffect(() => {
    if (!usersLoading && uuid && !userToEdit) {
      toast.error('User not found');
      navigate(USERS_PATH);
    }
  }, [usersLoading, uuid, userToEdit, navigate]);

  if (usersLoading) {
    return (
      <PageContainer width="form">
        <PageLoader label="Loading user…" />
      </PageContainer>
    );
  }

  if (!userToEdit) {
    return (
      <PageContainer width="form">
        <EmptyState title="User not found" description="This account isn't in the deployment any more." />
      </PageContainer>
    );
  }

  // The form mounts with the user, seeded through its defaults (keyed: another user
  // starts a fresh form).
  return <EditUserForm key={userToEdit.uuid} user={userToEdit} />;
};

const EditUserForm: React.FC<{ user: AdminUser }> = ({ user }) => {
  const { user: currentUser } = useAuth();
  const isSelf = user.id === currentUser?.id;
  const queryClient = useQueryClient();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: userKeys.all });
  const [saving, setSaving] = useState(false);

  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [currentImageUrl, setCurrentImageUrl] = useState<string | null>(
    user.profile_image ? profileImageUrl(user.profile_image) : null,
  );
  const [removeProfileImage, setRemoveProfileImage] = useState(false);

  // Why a picked picture wasn't taken, shown beside the button, as on My Profile.
  const [imageProblem, setImageProblem] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    control,
    setValue,
    getValues,
    formState: { errors },
  } = useForm<EditUserFormData>({
    defaultValues: {
      ...user,
      first_name: user.first_name ?? '',
      last_name: user.last_name ?? '',
      default_color: user.default_color || DEFAULT_COLOR,
      icon: user.icon || DEFAULT_ICON,
      profile_image_file: null,
    },
    resolver: zodResolver(editUserSchema) as never,
  });
  const [firstName, lastName, email, defaultColor, icon] = useWatch({
    control,
    name: ['first_name', 'last_name', 'email', 'default_color', 'icon'],
  });

  const { confirmAsync, dialogProps } = useConfirmation();
  const { withReauth, dialogProps: reauthDialogProps } = useReauth();

  // The Profile section's save: the name, the picture, the icon and the colour, as multipart.
  const onSubmit = async () => {
    const editUser = getValues();
    if (!editUser.uuid) return;

    setSaving(true);

    try {
      // Always use FormData to handle all cases (upload, delete, or regular update)
      const formData = new FormData();
      formData.append('first_name', editUser.first_name ?? '');
      formData.append('last_name', editUser.last_name ?? '');
      formData.append('default_color', editUser.default_color || DEFAULT_COLOR);
      formData.append('icon', editUser.icon || DEFAULT_ICON);

      // Handle profile image deletion
      if (removeProfileImage) {
        formData.append('remove_profile_image', 'true');
      }

      // Handle profile image upload
      if (editUser.profile_image_file) {
        formData.append('profile_image', editUser.profile_image_file);
      }

      const saved = await updateUserWithImage(editUser.uuid, formData);

      // The picture is saved: a second save sends it no more, and the page shows the stored one.
      setValue('profile_image_file', null);
      setRemoveProfileImage(false);
      if (saved?.profile_image !== undefined) {
        setCurrentImageUrl(profileImageUrl(saved.profile_image));
        setImagePreview(null);
      }
      toast.success('Profile saved');
      refresh();
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Error updating user'));
    } finally {
      setSaving(false);
    }
  };

  // A picture the server wouldn't take isn't taken: the field says why (it was a toast), and
  // the picture stays as it was.
  const handleImagePicked = (file: File) => {
    const problem = imageUploadProblem(file);
    setImageProblem(problem);
    if (problem) return;
    setValue('profile_image_file', file);
    setRemoveProfileImage(false); // Reset deletion flag when uploading new image

    // Create preview
    const reader = new FileReader();
    reader.onload = () => {
      setImagePreview(reader.result as string);
    };
    reader.readAsDataURL(file);
  };

  const removeImage = () => {
    setValue('profile_image_file', null);
    setImagePreview(null);
    setCurrentImageUrl(null);
    setRemoveProfileImage(true);
    setImageProblem(null);
  };

  const shownImage = imagePreview || currentImageUrl;
  const sectionProps: SectionProps = { user, isSelf, confirmAsync, withReauth, refresh };

  return (
    <PageContainer width="form">
      <SettingsPageHeader
        eyebrow="Settings · Users"
        title={`Edit ${personName({ first_name: firstName, last_name: lastName }, user.email)}`}
        backPath={USERS_PATH}
      />

      <PageStack>
        <form onSubmit={(event) => void handleSubmit(onSubmit)(event)} noValidate>
          <SettingsSection
            title="Profile"
            actions={
              <Button type="submit" size="3" disabled={saving} loading={saving}>
                Save
              </Button>
            }
          >
            <FormSection>
              <FormField
                label="Photo"
                htmlFor="edit-user-picture"
                labelId="edit-user-picture-label"
                span="full"
                error={imageProblem}
                hint="JPEG, PNG, GIF or WebP, up to 5 MB."
              >
                <Flex align="center" gap="3" wrap="wrap">
                  <PersonAvatar image={shownImage} icon={icon} color={defaultColor} size={56} shape="square" />
                  <FilePickerButton
                    accept={IMAGE_UPLOAD_TYPES.join(',')}
                    onFiles={([file]) => file && handleImagePicked(file)}
                    aria-describedby={fieldErrorDescribedBy('edit-user-picture', imageProblem, fieldHintId('edit-user-picture'))}
                    size="2"
                    color="gray"
                    disabled={saving}
                  >
                    {shownImage ? 'Change image' : 'Choose image'}
                  </FilePickerButton>
                  {shownImage && (
                    <Button type="button" size="2" variant="ghost" color="gray" onClick={removeImage} disabled={saving}>
                      Remove image
                    </Button>
                  )}
                </Flex>
              </FormField>

              <FormField label="First name" htmlFor="edit-user-first-name" required error={errors.first_name?.message}>
                <TextField.Root
                  id="edit-user-first-name"
                  size="3"
                  {...register('first_name')}
                  {...fieldErrorProps('edit-user-first-name', errors.first_name)}
                  disabled={saving}
                />
              </FormField>

              <FormField label="Last name" htmlFor="edit-user-last-name" error={errors.last_name?.message}>
                <TextField.Root
                  id="edit-user-last-name"
                  size="3"
                  {...register('last_name')}
                  {...fieldErrorProps('edit-user-last-name', errors.last_name)}
                  disabled={saving}
                />
              </FormField>

              <FormField label="Email" htmlFor="edit-user-email" hint="An email address can’t be changed.">
                <TextField.Root
                  id="edit-user-email"
                  type="email"
                  size="3"
                  value={email || ''}
                  readOnly
                  disabled
                  aria-describedby={fieldHintId('edit-user-email')}
                />
              </FormField>
            </FormSection>

            <FormSection title="Shown without a photo">
              <FormField label="Icon" htmlFor="edit-user-icon" labelId="edit-user-icon-label" error={errors.icon?.message}>
                <Controller
                  control={control}
                  name="icon"
                  render={({ field }) => (
                    <RadixIconPicker
                      value={field.value || DEFAULT_ICON}
                      onChange={(iconName) => field.onChange(iconName)}
                      color={defaultColor || DEFAULT_COLOR}
                      disabled={saving}
                      aria-labelledby="edit-user-icon-label"
                      aria-describedby={fieldErrorDescribedBy('edit-user-icon', errors.icon)}
                      placeholder="Select an icon"
                    />
                  )}
                />
              </FormField>

              <FormField label="Color" htmlFor="edit-user-color" labelId="edit-user-color-label" error={errors.default_color?.message}>
                <Controller
                  control={control}
                  name="default_color"
                  render={({ field }) => (
                    <RadixColorPicker
                      value={field.value || DEFAULT_COLOR}
                      onChange={(color) => field.onChange(color)}
                      disabled={saving}
                      aria-labelledby="edit-user-color-label"
                      aria-describedby={fieldErrorDescribedBy('edit-user-color', errors.default_color)}
                      placeholder={DEFAULT_COLOR}
                    />
                  )}
                />
              </FormField>
            </FormSection>
          </SettingsSection>
        </form>

        <AccessSection {...sectionProps} />
        <PasswordAndPasskeysSection {...sectionProps} />
        <LockSection {...sectionProps} />
      </PageStack>

      <ConfirmationDialog {...dialogProps} />
      <ReauthDialog {...reauthDialogProps} />
    </PageContainer>
  );
};

/**
 * What the account may do: the deployment-admin role (its own endpoint) and whether it may sign
 * in with a password or a passkey (`login_disabled`, off for a service account). Saved together.
 */
const AccessSection: React.FC<SectionProps> = ({ user, isSelf, confirmAsync, withReauth, refresh }) => {
  const [isAdmin, setIsAdmin] = useState(!!user.is_deployment_admin);
  const [signInAllowed, setSignInAllowed] = useState(!user.login_disabled);
  const [saving, setSaving] = useState(false);

  const adminChanged = isAdmin !== !!user.is_deployment_admin;
  const signInChanged = signInAllowed === user.login_disabled;

  const save = async () => {
    if (!adminChanged && !signInChanged) {
      toast.success('Access is already saved');
      return;
    }
    // Turning sign-in off ends the person's sessions, so it asks first.
    if (signInChanged && !signInAllowed && !(await confirmAsync(signInOffConfirmation(personName(user, user.email))))) return;

    setSaving(true);
    try {
      if (adminChanged) await withReauth(() => setUserDeploymentAdmin(user.uuid, isAdmin));
      if (signInChanged) await updateUser(user.uuid, { login_disabled: !signInAllowed });
      toast.success('Access saved');
    } catch (error) {
      // The admin closed the password prompt: nothing was saved, and nothing to say.
      if (isReauthCancelledError(error)) return;
      // The server's reason (the last deployment admin, say).
      toast.error(apiErrorMessage(error, 'Error updating access'));
    } finally {
      setSaving(false);
      refresh();
    }
  };

  return (
    <SettingsSection
      title="Access"
      {...(isSelf
        ? { description: 'This is your own account: another deployment administrator changes its access.' }
        : {
            actions: (
              <Button type="button" size="3" onClick={() => void save()} disabled={saving} loading={saving}>
                Save
              </Button>
            ),
          })}
    >
      <FormSection>
        <ToggleField
          label="Deployment administrator"
          hint="Full control of the whole deployment: every ledger, organization and user. Grant sparingly."
          checked={isAdmin}
          onCheckedChange={setIsAdmin}
          disabled={isSelf || saving}
        />
        <ToggleField
          label="Sign-in allowed"
          hint="Off for a service account, which works only through its MCP tokens."
          checked={signInAllowed}
          onCheckedChange={setSignInAllowed}
          disabled={isSelf || saving}
        />
      </FormSection>
    </SettingsSection>
  );
};

/** The account's passkeys (an admin can remove one, for a lost device) and the password reset. */
const PasswordAndPasskeysSection: React.FC<SectionProps> = ({ user, isSelf, confirmAsync, withReauth }) => {
  const uuid = user.uuid;
  const passkeysQuery = useAdminUserPasskeysQuery(uuid, { meta: { suppressErrorToast: true } });
  const passkeys = passkeysQuery.data ?? [];
  const loadingPasskeys = passkeysQuery.isLoading;
  const fetchUserPasskeys = () => {
    void passkeysQuery.refetch();
  };
  const [resetOpen, setResetOpen] = useState(false);

  const handleDeletePasskey = async (credentialId: string, deviceName?: string | null) => {
    const confirmed = await confirmAsync({
      title: 'Delete passkey',
      message: `Are you sure you want to delete ${deviceName || 'this passkey'}? This action cannot be undone.`,
      variant: 'danger',
      confirmText: 'Delete passkey',
    });

    if (!confirmed) return;

    try {
      await deleteAdminUserPasskey(uuid, credentialId);
      toast.success('Passkey deleted successfully');
      fetchUserPasskeys();
    } catch {
      toast.error('Failed to delete passkey');
    }
  };

  return (
    <SettingsSection
      title="Password and passkeys"
      actions={
        <Button type="button" size="3" variant="soft" color="gray" onClick={() => setResetOpen(true)}>
          Reset password
        </Button>
      }
    >
      <Flex direction="column" gap="6px">
        <Text as="div" id="edit-user-passkeys-label" weight="medium" className={cx(SMALL_TEXT, LABEL_INK)}>
          Passkeys
        </Text>
        {loadingPasskeys ? (
          <PageLoader minHeight="4rem" />
        ) : passkeys.length > 0 ? (
          <Box asChild className="rounded-[var(--radius-2)] border border-[var(--gray-7)]">
            <ul aria-labelledby="edit-user-passkeys-label">
              {passkeys.map((passkey, index) => (
                <Flex
                  asChild
                  key={passkey.id}
                  align="center"
                  justify="between"
                  gap="3"
                  px="3"
                  py="2"
                  className={cx(index > 0 && 'border-t border-[var(--hairline-soft)]')}
                >
                  <li>
                    <Flex direction="column" minWidth="0">
                      <Text size="2" weight="medium">
                        {passkey.deviceName || 'Unnamed device'}
                      </Text>
                      <Text color="gray" className={SMALL_TEXT}>
                        {[
                          passkey.deviceType === 'multiDevice' ? 'Multi-device (synced)' : 'Single device',
                          passkey.backedUp ? 'Backed up' : null,
                          passkey.lastUsed ? `Last used ${formatInstantDate(passkey.lastUsed, undefined, MEDIUM_DATE)}` : null,
                          `Created ${formatInstantDate(passkey.createdAt, undefined, MEDIUM_DATE)}`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                      {/* Sign-in asks for no email: only a discoverable passkey answers it. */}
                      {passkey.discoverable === false ? (
                        <Text color="amber" className={SMALL_TEXT}>
                          Can't sign in without an email: they need to add a new passkey to replace it
                        </Text>
                      ) : passkey.discoverable !== true ? (
                        <Text color="amber" className={SMALL_TEXT}>
                          Not yet known to sign in without an email
                        </Text>
                      ) : null}
                    </Flex>
                    <IconButton
                      type="button"
                      variant="ghost"
                      color="gray"
                      onClick={() => void handleDeletePasskey(passkey.id, passkey.deviceName)}
                      aria-label={`Delete passkey ${passkey.deviceName || ''}`.trim()}
                    >
                      <Trash2 size={15} />
                    </IconButton>
                  </li>
                </Flex>
              ))}
            </ul>
          </Box>
        ) : (
          <Flex align="center" px="3" minHeight="40px" className="rounded-[var(--radius-2)] border border-[var(--gray-7)]">
            <Text size="2" color="gray">
              No passkeys
            </Text>
          </Flex>
        )}
        <Text as="p" size="1" color="gray">
          {passkeys.length > 0 && `${passkeys.length} passkey${passkeys.length === 1 ? '' : 's'}. `}
          {isSelf ? 'You add a passkey from your own Profile.' : 'They add a passkey from their own Profile.'}
        </Text>
      </Flex>

      {resetOpen && (
        <ResetPasswordDialog
          user={user}
          isSelf={isSelf}
          withReauth={withReauth}
          onClose={() => setResetOpen(false)}
          onReset={fetchUserPasskeys}
        />
      )}
    </SettingsSection>
  );
};

interface ResetPasswordDialogProps {
  user: AdminUser;
  isSelf: boolean;
  withReauth: SectionProps['withReauth'];
  onClose: () => void;
  /** The password was reset (the server removed the account's passkeys with it). */
  onReset: () => void;
}

/** A new password for the account, chosen by the admin: the person replaces it when they next sign in. */
const ResetPasswordDialog: React.FC<ResetPasswordDialogProps> = ({ user, isSelf, withReauth, onClose, onReset }) => {
  const passwordPolicy = usePasswordPolicy();
  const [passwordData, setPasswordData] = useState<PasswordChangeFormData>(createDefaultPasswordChangeForm());
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [problems, setProblems] = useState<{ newPassword?: string; confirmPassword?: string }>({});

  const handlePasswordChange = (field: keyof PasswordChangeFormData, value: string) => {
    setPasswordData({ ...passwordData, [field]: value });
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();

    // The server's own rules and messages (it checks again).
    const problem = passwordProblem(passwordData.newPassword, passwordPolicy, { email: user.email });
    if (problem) {
      setProblems({ newPassword: problem });
      return;
    }
    if (passwordData.newPassword !== passwordData.confirmPassword) {
      setProblems({ confirmPassword: 'Passwords do not match' });
      return;
    }
    setProblems({});

    setChangingPassword(true);

    try {
      await withReauth(() =>
        changeUserPassword(user.uuid, {
          newPassword: passwordData.newPassword,
        }),
      );
      // A password set for someone else is replaced by them when they next sign in.
      toast.success(
        isSelf ? 'Password changed successfully' : 'Password changed. They will be asked to choose their own when they next sign in.',
      );
      onReset();
      onClose();
    } catch (error) {
      // The admin closed the password prompt: the password is unchanged, and the form stays open.
      if (isReauthCancelledError(error)) return;
      toast.error(errorMessage(error, 'Error changing password'));
    } finally {
      setChangingPassword(false);
    }
  };

  const reveal = (shown: boolean, toggle: () => void) => (
    <TextField.Slot side="right">
      <IconButton type="button" onClick={toggle} variant="ghost" color="gray" size="1" aria-label={shown ? 'Hide password' : 'Show password'}>
        {shown ? <EyeOff size={16} /> : <Eye size={16} />}
      </IconButton>
    </TextField.Slot>
  );

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !changingPassword) onClose();
      }}
    >
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>Reset password</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {isSelf
            ? 'Sets a new password for your account. Every session and MCP token ends, and your passkeys are removed.'
            : `Sets a temporary password for ${personName(user, user.email)}. Every session and MCP token of theirs ends, their passkeys are removed, and they choose their own password when they next sign in.`}
        </Dialog.Description>
        <form onSubmit={(event) => void handleChangePassword(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormSection columns={1}>
              <FormField
                label="New password"
                htmlFor="edit-user-new-password"
                required
                error={problems.newPassword}
                hint={describePasswordPolicy(passwordPolicy)}
              >
                <TextField.Root
                  id="edit-user-new-password"
                  type={showPassword ? 'text' : 'password'}
                  size="3"
                  autoComplete="new-password"
                  value={passwordData.newPassword}
                  onChange={(e) => handlePasswordChange('newPassword', e.target.value)}
                  {...fieldErrorProps('edit-user-new-password', problems.newPassword, fieldHintId('edit-user-new-password'))}
                  required
                  minLength={passwordPolicy.minLength}
                  disabled={changingPassword}
                >
                  {reveal(showPassword, () => setShowPassword(!showPassword))}
                </TextField.Root>
              </FormField>

              <FormField label="Confirm new password" htmlFor="edit-user-confirm-password" required error={problems.confirmPassword}>
                <TextField.Root
                  id="edit-user-confirm-password"
                  type={showConfirmPassword ? 'text' : 'password'}
                  size="3"
                  autoComplete="new-password"
                  value={passwordData.confirmPassword}
                  onChange={(e) => handlePasswordChange('confirmPassword', e.target.value)}
                  {...fieldErrorProps('edit-user-confirm-password', problems.confirmPassword)}
                  required
                  minLength={passwordPolicy.minLength}
                  disabled={changingPassword}
                >
                  {reveal(showConfirmPassword, () => setShowConfirmPassword(!showConfirmPassword))}
                </TextField.Root>
              </FormField>
            </FormSection>

            <FormActions>
              <Button type="button" size="3" variant="soft" color="gray" onClick={onClose} disabled={changingPassword}>
                Cancel
              </Button>
              <Button type="submit" size="3" color="red" disabled={changingPassword} loading={changingPassword}>
                Reset password
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/** The danger section: lock the account (its sessions and tokens end), or unlock a locked one. */
const LockSection: React.FC<SectionProps> = ({ user, isSelf, confirmAsync, refresh }) => {
  const [saving, setSaving] = useState(false);
  const locked = user.is_locked;

  const setLocked = async (isLocked: boolean) => {
    if (isLocked && !(await confirmAsync(lockConfirmation(personName(user, user.email))))) return;
    setSaving(true);
    try {
      await updateUser(user.uuid, { is_locked: isLocked });
      toast.success(`User ${isLocked ? 'locked' : 'unlocked'} successfully`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Error updating user status'));
    } finally {
      setSaving(false);
      refresh();
    }
  };

  const description = isSelf
    ? 'You can’t lock your own account: another deployment administrator can.'
    : locked
      ? 'This account is locked: every sign-in and token is refused. Unlocking lets them sign in again; the tokens revoked by the lock stay revoked.'
      : 'Ends every session and MCP token for this person. They can’t sign in until the account is unlocked.';

  return (
    <SettingsSection
      danger
      title="Lock account"
      description={description}
      {...(locked ? { headerAction: <StatusDot tone="red">Locked</StatusDot> } : {})}
      {...(isSelf
        ? {}
        : {
            actions: locked ? (
              <Button type="button" size="3" variant="soft" color="gray" onClick={() => void setLocked(false)} disabled={saving} loading={saving}>
                Unlock account
              </Button>
            ) : (
              <Button type="button" size="3" color="red" onClick={() => void setLocked(true)} disabled={saving} loading={saving}>
                Lock account
              </Button>
            ),
          })}
    />
  );
};

export default EditUserPage;
