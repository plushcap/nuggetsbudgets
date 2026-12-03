/**
 * API Attachments Module - Attachment Operations
 *
 * Handles all attachment-related API operations:
 * - Upload attachments for transactions
 * - Retrieve attachments for transactions
 * - Delete attachments
 */

import {
  attachmentDeletedResponseSchema,
  attachmentListResponseSchema,
  attachmentUploadResponseSchema,
  type AttachmentListResponse,
  type AttachmentUploadResponse,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPostFormData } from './base';
import { parseAnswer } from './parseAnswer';

/** A transaction's attachments: attachmentListResponseSchema. */
export type AttachmentsResponse = AttachmentListResponse;

/**
 * Upload attachments (files) for a transaction or other entity
 */
export const uploadAttachments = async (formData: FormData): Promise<AttachmentUploadResponse> => {
  // Delegate to the shared FormData helper so the X-CSRF-Token header is attached.
  return parseAnswer(attachmentUploadResponseSchema, await apiPostFormData<unknown>('/attachments/upload', formData), 'attachments upload');
};

/**
 * Get all attachments for a specific transaction
 */
export const getAttachmentsByTransaction = async (transactionUuid: string): Promise<AttachmentsResponse> =>
  parseAnswer(attachmentListResponseSchema, await apiGet<unknown>(`/transactions/${transactionUuid}/attachments`), 'attachments');

/**
 * Delete an attachment by UUID
 */
export const deleteAttachment = async (uuid: string): Promise<void> => {
  parseAnswer(attachmentDeletedResponseSchema, await apiDelete<unknown>(`/attachments/${uuid}`), 'deleted attachment');
};
