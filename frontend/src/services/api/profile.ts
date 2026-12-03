import {
  ownProfileResponseSchema,
  passwordChangedResponseSchema,
  type OwnProfile,
  type PasswordChangedResponse,
} from '@nuggets/shared';
import { apiPut, apiPutFormData } from './base';
import { parseAnswer } from './parseAnswer';

export interface PasswordChangeData {
  currentPassword: string;
  newPassword: string;
}

/**
 * Update current user's profile
 */
/** Answers the updated user (the fields GET /auth/me has, but must_change_password). */
export const updateProfile = async (formData: FormData): Promise<OwnProfile> =>
  // The FormData helper sends the X-CSRF-Token header and leaves Content-Type to the browser (the multipart boundary).
  parseAnswer(ownProfileResponseSchema, await apiPutFormData<unknown>('/auth/profile', formData), 'profile');

/**
 * Change current user's password
 */
export const changePassword = async (passwordData: PasswordChangeData): Promise<PasswordChangedResponse> =>
  parseAnswer(passwordChangedResponseSchema, await apiPut<unknown>('/auth/change-password', passwordData), 'password changed');
