/**
 * W-2s (/api/w2s): each employer's statement of a household person's pay and withholding for a
 * tax year, as its boxes and lines, and its documents. Every answer is parsed with its
 * `@nuggets/shared` schema (w2s.ts there), so amounts are numbers and a drift from the contract
 * shows in development and the tests. A document is opened and deleted through the attachment
 * routes every attachment shares (`deleteAttachment`).
 */
import type { z } from 'zod';
import {
  attachmentListResponseSchema,
  queryString,
  w2DeletedResponseSchema,
  w2ListQuery,
  w2ListResponseSchema,
  w2ResponseSchema,
  w2SummaryQuery,
  w2SummaryResponseSchema,
  type AttachmentListResponse,
  type W2ListResponse,
  type W2Response,
  type W2SummaryResponse,
  type w2CreateSchema,
  type w2UpdateSchema,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPostFormData, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

/** What POST /api/w2s takes, as sent: a box left out is 0, a checkbox unchecked. */
export type W2CreateInput = z.input<typeof w2CreateSchema>;
/** What PUT /api/w2s/:uuid takes, as sent: every field and line, replaced. */
export type W2UpdateInput = z.input<typeof w2UpdateSchema>;

export interface W2ListParams {
  page?: number;
  limit?: number;
  person?: string | undefined;
  employer?: string | undefined;
  year?: number | undefined;
  from_year?: number | undefined;
  to_year?: number | undefined;
}

/** A page of W-2s, newest tax year first. */
export const getW2s = async (params: W2ListParams = {}): Promise<W2ListResponse> =>
  parseAnswer(w2ListResponseSchema, await apiGet<unknown>(`/w2s${queryString(w2ListQuery, { ...params })}`), 'W-2s');

export interface W2SummaryParams {
  person?: string | undefined;
  employer?: string | undefined;
}

/** Each tax year's W-2s added up, oldest first: a person's, an employer's or everyone's. */
export const getW2Summary = async (params: W2SummaryParams = {}): Promise<W2SummaryResponse> =>
  parseAnswer(w2SummaryResponseSchema, await apiGet<unknown>(`/w2s/summary${queryString(w2SummaryQuery, { ...params })}`), 'W-2 summary');

/** One W-2 with its lines, in order, and its documents. */
export const getW2 = async (uuid: string): Promise<W2Response> => parseAnswer(w2ResponseSchema, await apiGet<unknown>(`/w2s/${uuid}`), 'W-2');

export const createW2 = async (body: W2CreateInput): Promise<W2Response> => parseAnswer(w2ResponseSchema, await apiPost<unknown>('/w2s', body), 'W-2');

export const updateW2 = async (uuid: string, body: W2UpdateInput): Promise<W2Response> => parseAnswer(w2ResponseSchema, await apiPut<unknown>(`/w2s/${uuid}`, body), 'W-2');

/** Deletes the W-2 with its lines and its documents. */
export const deleteW2 = async (uuid: string): Promise<void> => {
  parseAnswer(w2DeletedResponseSchema, await apiDelete<unknown>(`/w2s/${uuid}`), 'deleted W-2');
};

// --- a W-2's documents ----------------------------------------------------------

export const getW2Attachments = async (uuid: string): Promise<AttachmentListResponse> =>
  parseAnswer(attachmentListResponseSchema, await apiGet<unknown>(`/w2s/${uuid}/attachments`), 'W-2 attachments');

/**
 * Upload documents to a W-2 (multipart, the files as `attachments`, as a paycheck's upload takes
 * them). Only that it worked is read: the list is fetched again after it.
 */
export const uploadW2Attachments = async (uuid: string, files: readonly File[]): Promise<void> => {
  const formData = new FormData();
  files.forEach((file) => formData.append('attachments', file));
  await apiPostFormData<unknown>(`/w2s/${uuid}/attachments`, formData);
};
