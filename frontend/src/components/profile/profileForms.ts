import { z } from 'zod';
import {
  changePasswordSchema,
  ownProfileUpdateSchema,
  passkeyRegistrationSchema,
  passwordProblem,
  type PasswordPolicy,
} from '@nuggets/shared';
import type { OwnPasswordChangeFormData, ProfileFormData } from '../../types/forms';

// The profile, password and passkey-name forms are react-hook-form forms,
// checked with the shared schemas of the routes they call.

/** A name: required here (the form always marked it so), bounded by PUT /api/auth/profile's schema. */
const nameField = (field: 'first_name' | 'last_name', missing: string) =>
  ownProfileUpdateSchema.shape[field].unwrap().refine((value) => value.trim() !== '', missing);

/** The profile's details, as `ownProfileUpdateSchema` (the route's) bounds them, and the picture. */
export const profileFormSchema = z.object({
  first_name: nameField('first_name', 'Enter your first name.'),
  last_name: nameField('last_name', 'Enter your last name.'),
  default_color: ownProfileUpdateSchema.shape.default_color.unwrap(),
  icon: ownProfileUpdateSchema.shape.icon.unwrap(),
  profile_image: z.instanceof(File).nullable(),
  remove_profile_image: z.boolean(),
});

/** The multipart body PUT /api/auth/profile takes (its fields `ownProfileUpdateSchema`, the picture `profile_image`). */
export function profileFormBody(form: ProfileFormData): FormData {
  const body = new FormData();
  body.append('first_name', form.first_name);
  body.append('last_name', form.last_name);
  body.append('default_color', form.default_color);
  body.append('icon', form.icon);
  if (form.remove_profile_image) body.append('remove_profile_image', 'true');
  if (form.profile_image) body.append('profile_image', form.profile_image);
  return body;
}

/**
 * A new password: the current one given, the new one by the server's policy and its message
 * (it checks again), confirmed; then as PUT /api/auth/change-password's schema reads them.
 */
export const ownPasswordSchema = (policy: PasswordPolicy, email: string) =>
  z
    .object({ currentPassword: z.string(), newPassword: z.string(), confirmPassword: z.string() })
    .superRefine((form, ctx) => {
      let refused = false;
      const refuse = (field: keyof OwnPasswordChangeFormData, message: string) => {
        refused = true;
        ctx.addIssue({ code: 'custom', path: [field], message });
      };
      if (!form.currentPassword) refuse('currentPassword', 'Enter your current password.');
      const problem = passwordProblem(form.newPassword, policy, { email });
      if (problem) refuse('newPassword', problem);
      else if (form.confirmPassword !== form.newPassword) refuse('confirmPassword', 'Passwords do not match');
      if (refused) return;
      const checked = changePasswordSchema.safeParse({ currentPassword: form.currentPassword, newPassword: form.newPassword });
      for (const issue of checked.success ? [] : checked.error.issues) {
        ctx.addIssue({ code: 'custom', path: [String(issue.path[0] ?? 'newPassword')], message: issue.message });
      }
    });

/** A passkey's name, as POST /api/passkeys/register/verify bounds it. */
export const passkeyNameSchema = z.object({ deviceName: passkeyRegistrationSchema.shape.deviceName.unwrap().unwrap() });
