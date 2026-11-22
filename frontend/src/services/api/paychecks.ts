/**
 * Paychecks (/api/paychecks), their employers (/api/employers), the paycheck category tree
 * (/api/paycheck-categories) and each employer's category rules (/api/paycheck-category-rules).
 * Every answer is parsed with its `@nuggets/shared` schema (paychecks.ts there), so amounts are
 * numbers and a drift from the contract shows in development and the tests.
 */
import { z } from 'zod';
import {
  attachmentListResponseSchema,
  employerListQuery,
  employerResponseSchema,
  paycheckCategoryRuleListQuery,
  paycheckCategoryRuleResponseSchema,
  paycheckCategoryTreeSchema,
  paycheckLatestQuery,
  paycheckListQuery,
  paycheckListResponseSchema,
  paycheckReportSchema,
  paycheckResponseSchema,
  paycheckSummaryQuery,
  queryString,
  type AttachmentListResponse,
  type EmployerCreateBody,
  type EmployerResponse,
  type EmployerUpdateBody,
  type PaycheckCategoryCreateBody,
  type PaycheckCategoryMergeBody,
  type PaycheckCategoryNode,
  type PaycheckCategoryRuleCreateBody,
  type PaycheckCategoryRuleResponse,
  type PaycheckCategoryRuleUpdateBody,
  type PaycheckCategoryUpdateBody,
  type PaycheckListResponse,
  type PaycheckReport,
  type PaycheckResponse,
  type paycheckCreateSchema,
  type paycheckUpdateSchema,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPostFormData, apiPut } from './base';
import { parseAnswer } from './parseAnswer';
import { errorStatus } from '../../utils/errors';

/** What POST /api/paychecks takes, as sent: the defaults (sequence 1, no deposits) may be left out. */
export type PaycheckCreateInput = z.input<typeof paycheckCreateSchema>;
/** What PUT /api/paychecks/:uuid takes, as sent. */
export type PaycheckUpdateInput = z.input<typeof paycheckUpdateSchema>;

export interface PaycheckListParams {
  page?: number;
  limit?: number;
  person?: string | undefined;
  employer?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  unlinked?: boolean;
}

export interface PaycheckSummaryParams {
  period?: 'month' | 'year';
  person?: string | undefined;
  employer?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

// --- paychecks --------------------------------------------------------------

export const getPaychecks = async (params: PaycheckListParams = {}): Promise<PaycheckListResponse> =>
  parseAnswer(paycheckListResponseSchema, await apiGet<unknown>(`/paychecks${queryString(paycheckListQuery, { ...params })}`), 'paychecks');

export const getPaycheck = async (uuid: string): Promise<PaycheckResponse> =>
  parseAnswer(paycheckResponseSchema, await apiGet<unknown>(`/paychecks/${uuid}`), 'paycheck');

/**
 * The person's last paycheck from the employer, to copy; null when there is none. The contract
 * doesn't name this answer's shape: the paycheck itself is read, or `{ paycheck }` around it
 * (null for none), and a 404 is none too.
 */
const latestAnswerSchema = z.union([paycheckResponseSchema, z.object({ paycheck: paycheckResponseSchema.nullable() })]);
export const getLatestPaycheck = async (person: string, employer: string): Promise<PaycheckResponse | null> => {
  let raw: unknown;
  try {
    raw = await apiGet<unknown>(`/paychecks/latest${queryString(paycheckLatestQuery, { person, employer })}`);
  } catch (error) {
    if (errorStatus(error) === 404) return null;
    throw error;
  }
  if (raw === null || raw === undefined) return null;
  const answer = parseAnswer(latestAnswerSchema, raw, 'latest paycheck');
  return 'lines' in answer ? answer : answer.paycheck;
};

export const createPaycheck = async (body: PaycheckCreateInput): Promise<PaycheckResponse> =>
  parseAnswer(paycheckResponseSchema, await apiPost<unknown>('/paychecks', body), 'paycheck');

export const updatePaycheck = async (uuid: string, body: PaycheckUpdateInput): Promise<PaycheckResponse> =>
  parseAnswer(paycheckResponseSchema, await apiPut<unknown>(`/paychecks/${uuid}`, body), 'paycheck');

export const deletePaycheck = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/paychecks/${uuid}`);
};

export const getPaycheckSummary = async (params: PaycheckSummaryParams = {}): Promise<PaycheckReport> =>
  parseAnswer(paycheckReportSchema, await apiGet<unknown>(`/paychecks/summary${queryString(paycheckSummaryQuery, { ...params })}`), 'paycheck summary');

// --- a paycheck's documents ---------------------------------------------------

export const getPaycheckAttachments = async (uuid: string): Promise<AttachmentListResponse> =>
  parseAnswer(attachmentListResponseSchema, await apiGet<unknown>(`/paychecks/${uuid}/attachments`), 'paycheck attachments');

/**
 * Upload documents to a paycheck (multipart, the files as `attachments`, as the transaction
 * upload takes them). Only that it worked is read: the rows it answers carry the paycheck's own
 * key, which the shared attachment schema doesn't name, and the list is fetched again after it.
 */
export const uploadPaycheckAttachments = async (uuid: string, files: readonly File[]): Promise<void> => {
  const formData = new FormData();
  files.forEach((file) => formData.append('attachments', file));
  await apiPostFormData<unknown>(`/paychecks/${uuid}/attachments`, formData);
};

// --- employers ----------------------------------------------------------------

const employerListSchema = z.object({ employers: z.array(employerResponseSchema) });

/**
 * The ledger's employers. The contract names no list answer: `{ employers: [...] }` is read, or
 * the array itself.
 */
export const getEmployers = async (includeArchived = false): Promise<EmployerResponse[]> => {
  const raw = await apiGet<unknown>(`/employers${queryString(employerListQuery, { include_archived: includeArchived || undefined })}`);
  return Array.isArray(raw) ? parseAnswer(z.array(employerResponseSchema), raw, 'employers') : parseAnswer(employerListSchema, raw, 'employers').employers;
};

export const createEmployer = async (body: EmployerCreateBody): Promise<EmployerResponse> =>
  parseAnswer(employerResponseSchema, await apiPost<unknown>('/employers', body), 'employer');

export const updateEmployer = async (uuid: string, body: EmployerUpdateBody): Promise<EmployerResponse> =>
  parseAnswer(employerResponseSchema, await apiPut<unknown>(`/employers/${uuid}`, body), 'employer');

export const deleteEmployer = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/employers/${uuid}`);
};

// --- paycheck categories ------------------------------------------------------

export const getPaycheckCategories = async (): Promise<PaycheckCategoryNode[]> =>
  parseAnswer(paycheckCategoryTreeSchema, await apiGet<unknown>('/paycheck-categories'), 'paycheck categories').categories;

/*
 * The writes: the contract names no answer for them (a node of the tree, likely), and the page
 * fetches the tree again after each, so only that one worked is read.
 */
export const createPaycheckCategory = async (body: PaycheckCategoryCreateBody): Promise<void> => {
  await apiPost<unknown>('/paycheck-categories', body);
};

export const updatePaycheckCategory = async (uuid: string, body: PaycheckCategoryUpdateBody): Promise<void> => {
  await apiPut<unknown>(`/paycheck-categories/${uuid}`, body);
};

export const deletePaycheckCategory = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/paycheck-categories/${uuid}`);
};

export const mergePaycheckCategory = async (uuid: string, body: PaycheckCategoryMergeBody): Promise<void> => {
  await apiPost<unknown>(`/paycheck-categories/${uuid}/merge`, body);
};

// --- category rules -------------------------------------------------------------

const ruleListSchema = z.object({ rules: z.array(paycheckCategoryRuleResponseSchema) });

/** An employer's category rules. As for employers, `{ rules: [...] }` is read, or the array itself. */
export const getPaycheckCategoryRules = async (employer: string): Promise<PaycheckCategoryRuleResponse[]> => {
  const raw = await apiGet<unknown>(`/paycheck-category-rules${queryString(paycheckCategoryRuleListQuery, { employer })}`);
  return Array.isArray(raw)
    ? parseAnswer(z.array(paycheckCategoryRuleResponseSchema), raw, 'paycheck category rules')
    : parseAnswer(ruleListSchema, raw, 'paycheck category rules').rules;
};

export const createPaycheckCategoryRule = async (body: PaycheckCategoryRuleCreateBody): Promise<PaycheckCategoryRuleResponse> =>
  parseAnswer(paycheckCategoryRuleResponseSchema, await apiPost<unknown>('/paycheck-category-rules', body), 'paycheck category rule');

export const updatePaycheckCategoryRule = async (uuid: string, body: PaycheckCategoryRuleUpdateBody): Promise<PaycheckCategoryRuleResponse> =>
  parseAnswer(paycheckCategoryRuleResponseSchema, await apiPut<unknown>(`/paycheck-category-rules/${uuid}`, body), 'paycheck category rule');

export const deletePaycheckCategoryRule = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/paycheck-category-rules/${uuid}`);
};
