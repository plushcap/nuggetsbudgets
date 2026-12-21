/**
 * API Attachments Module - Attachment Operations
 *
 * A transaction's attachments, listed. Uploading, linking and deleting documents are the
 * documents library's calls (documents.ts).
 */

import { attachmentListResponseSchema, type AttachmentListResponse } from '@nuggets/shared';
import { apiGet } from './base';
import { parseAnswer } from './parseAnswer';

/** A transaction's attachments: attachmentListResponseSchema. */
export type AttachmentsResponse = AttachmentListResponse;

/**
 * Get all attachments for a specific transaction
 */
export const getAttachmentsByTransaction = async (transactionUuid: string): Promise<AttachmentsResponse> =>
  parseAnswer(attachmentListResponseSchema, await apiGet<unknown>(`/transactions/${transactionUuid}/attachments`), 'attachments');
