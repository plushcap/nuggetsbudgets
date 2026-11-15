import React, { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import toast from 'react-hot-toast';
import { Box, Button, Flex, TextField } from '@radix-ui/themes';
import { updateProfile, type AuthUser } from '../../services/api';
import SettingsSection from '../SettingsSection';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import FormActions from '../FormActions';
import FieldError, { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';
import FilePickerButton from '../forms/FilePickerButton';
import RadixIconPicker from '../RadixIconPicker';
import RadixColorPicker from '../RadixColorPicker';
import PersonAvatar from '../users/PersonAvatar';
import { profileImageUrl } from '../../utils/profileImage';
import { IMAGE_UPLOAD_TYPES, imageUploadProblem } from '../../utils/imageUploads';
import { createProfileForm, type ProfileFormData } from '../../types/forms';
import { profileFormBody, profileFormSchema } from './profileForms';

const PICTURE_ID = 'profile-picture';
const FIRST_NAME_ID = 'profile-first-name';
const LAST_NAME_ID = 'profile-last-name';
const EMAIL_ID = 'profile-email';
const ICON_ID = 'profile-icon';
const COLOR_ID = 'profile-color';

interface AboutYouSectionProps {
  /** The signed-in person. */
  user: AuthUser;
  /** Takes the saved profile into the session (the shell's name and picture follow it). */
  onSaved: (user: AuthUser) => void;
}

/**
 * Who the person is to the rest of the household: their photo, their name, and the icon and
 * colour that stand for them where there is no photo. Saved on its own (PUT /api/auth/profile).
 */
const AboutYouSection: React.FC<AboutYouSectionProps> = ({ user, onSaved }) => {
  const { control, register, handleSubmit, setValue, reset, formState } = useForm<ProfileFormData>({
    defaultValues: createProfileForm(user),
    resolver: zodResolver(profileFormSchema),
  });
  const errors = formState.errors;
  const saving = formState.isSubmitting;
  const [color, icon, removeImage] = useWatch({ control, name: ['default_color', 'icon', 'remove_profile_image'] });
  // The picked picture, shown before it is saved.
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const savedImage = profileImageUrl(user.profile_image);
  // Why a picked file wasn't taken, shown beside the field.
  const [imageProblem, setImageProblem] = useState<string | null>(null);

  const save = async (form: ProfileFormData) => {
    try {
      const updated = await updateProfile(profileFormBody(form));
      // What the profile doesn't change (must_change_password and the like) stays as it was.
      onSaved({ ...user, ...updated });
      toast.success('Profile updated successfully');
      // Start over from what was saved, with no picture change pending.
      setImagePreview(null);
      setImageProblem(null);
      reset(createProfileForm(updated));
    } catch {
      toast.error('Error updating profile');
    }
  };

  // A picture that isn't one of these, or is too big, isn't taken: the field says why, and
  // the picture stays as it was.
  const pickImage = (file: File) => {
    const problem = imageUploadProblem(file);
    setImageProblem(problem);
    if (problem) return;
    setValue('profile_image', file);
    setValue('remove_profile_image', false);
    const reader = new FileReader();
    reader.onloadend = () => setImagePreview(reader.result as string);
    reader.readAsDataURL(file);
  };

  /** Drops a picked picture (`remove`: and marks the saved one for removal). */
  const clearImage = (remove: boolean) => {
    setImagePreview(null);
    setImageProblem(null);
    setValue('profile_image', null);
    setValue('remove_profile_image', remove);
  };

  // The picture shown: one picked, else the saved one unless it is to be removed.
  const shownImage = imagePreview || (removeImage ? null : savedImage);

  return (
    <SettingsSection title="About you">
      {/* handleSubmit is called on submit: the handler clears the picked picture. */}
      <form noValidate onSubmit={(event) => void handleSubmit(save)(event)}>
        <Flex direction="column" gap="4">
          <FormSection>
            <FormField
              label="Photo"
              htmlFor={PICTURE_ID}
              labelId={`${PICTURE_ID}-label`}
              hint="JPEG, PNG, GIF, or WebP. Max 5MB."
            >
              <Box>
                <Flex align="center" gap="3" wrap="wrap">
                  <PersonAvatar image={shownImage} icon={icon} color={color} size={56} shape="square" />
                  <FilePickerButton
                    accept={IMAGE_UPLOAD_TYPES.join(',')}
                    onFiles={([file]) => file && pickImage(file)}
                    aria-describedby={fieldErrorDescribedBy(PICTURE_ID, imageProblem, fieldHintId(PICTURE_ID))}
                    color="gray"
                    size="3"
                    disabled={saving}
                  >
                    {shownImage ? 'Change image' : 'Choose image'}
                  </FilePickerButton>
                  {shownImage && (
                    <Button
                      type="button"
                      size="3"
                      variant="soft"
                      color="gray"
                      disabled={saving}
                      onClick={() => clearImage(!imagePreview)}
                      aria-label="Remove image"
                    >
                      Remove
                    </Button>
                  )}
                </Flex>
                {/* Said as it appears: the chooser leaves the focus on the button. */}
                <Box aria-live="polite" {...(imageProblem ? { pt: '6px' as const } : {})}>
                  <FieldError fieldId={PICTURE_ID} message={imageProblem} />
                </Box>
              </Box>
            </FormField>

            <FormField
              label="Icon"
              htmlFor={ICON_ID}
              labelId={`${ICON_ID}-label`}
              error={errors.icon?.message}
              hint="Stands for you, on your color, where you have no photo."
            >
              <Controller
                control={control}
                name="icon"
                render={({ field }) => (
                  <RadixIconPicker
                    value={field.value}
                    onChange={field.onChange}
                    color={color}
                    disabled={saving}
                    placeholder="Select an icon"
                    aria-labelledby={`${ICON_ID}-label`}
                    aria-describedby={fieldErrorDescribedBy(ICON_ID, errors.icon, fieldHintId(ICON_ID))}
                  />
                )}
              />
            </FormField>

            <FormField label="First name" htmlFor={FIRST_NAME_ID} required error={errors.first_name?.message}>
              <TextField.Root
                id={FIRST_NAME_ID}
                size="3"
                required
                autoComplete="given-name"
                {...register('first_name')}
                {...fieldErrorProps(FIRST_NAME_ID, errors.first_name)}
              />
            </FormField>

            <FormField label="Last name" htmlFor={LAST_NAME_ID} required error={errors.last_name?.message}>
              <TextField.Root
                id={LAST_NAME_ID}
                size="3"
                required
                autoComplete="family-name"
                {...register('last_name')}
                {...fieldErrorProps(LAST_NAME_ID, errors.last_name)}
              />
            </FormField>

            <FormField label="Email" htmlFor={EMAIL_ID} hint="Your email can't be changed.">
              <TextField.Root id={EMAIL_ID} size="3" value={user.email || ''} disabled readOnly aria-describedby={fieldHintId(EMAIL_ID)} />
            </FormField>

            <FormField label="Color" htmlFor={COLOR_ID} labelId={`${COLOR_ID}-label`} error={errors.default_color?.message}>
              <Controller
                control={control}
                name="default_color"
                render={({ field }) => (
                  <RadixColorPicker
                    value={field.value}
                    onChange={field.onChange}
                    disabled={saving}
                    aria-labelledby={`${COLOR_ID}-label`}
                    aria-describedby={fieldErrorDescribedBy(COLOR_ID, errors.default_color)}
                  />
                )}
              />
            </FormField>
          </FormSection>

          <FormActions>
            <Button type="submit" size="3" loading={saving}>
              Save
            </Button>
          </FormActions>
        </Flex>
      </form>
    </SettingsSection>
  );
};

export default AboutYouSection;
