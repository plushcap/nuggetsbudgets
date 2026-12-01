/**
 * Pay years (/api/pay-years): each household person's tax year, its pay made complete from their
 * W-2s, compared with their paystubs box by box, and whether it is closed. Every answer is parsed
 * with its `@nuggets/shared` schema (payYears.ts there), so amounts are numbers and a drift from
 * the contract shows in development and the tests. Closing and reopening answer the year's
 * summary, as its GET does.
 */
import {
  payYearListQuery,
  payYearListResponseSchema,
  payYearSummarySchema,
  queryString,
  type PayYearListResponse,
  type PayYearSummary,
} from '@nuggets/shared';
import { apiGet, apiPost } from './base';
import { parseAnswer } from './parseAnswer';

export interface PayYearListParams {
  /** One person's years (their uuid); every person's when left out. */
  person?: string | undefined;
}

/** One row per person and year with paychecks, W-2s or a close, newest year first. */
export const getPayYears = async (params: PayYearListParams = {}): Promise<PayYearListResponse> =>
  parseAnswer(payYearListResponseSchema, await apiGet<unknown>(`/pay-years${queryString(payYearListQuery, { ...params })}`), 'pay years');

// Each path is written out in its call, the uuid and the year each one segment, so the backend's
// API contract test (apiCallScanner) can read it.

/** A person's year: its pay, each employer's comparison, the checks; a closed year's as saved at its close, with what differs since. */
export const getPayYear = async (personUuid: string, year: number): Promise<PayYearSummary> =>
  parseAnswer(payYearSummarySchema, await apiGet<unknown>(`/pay-years/${encodeURIComponent(personUuid)}/${encodeURIComponent(year)}`), 'pay year');

/** Closes an ended year (any member): its summary is saved, and its paychecks and W-2s are read-only until it is reopened. */
export const closePayYear = async (personUuid: string, year: number): Promise<PayYearSummary> =>
  parseAnswer(payYearSummarySchema, await apiPost<unknown>(`/pay-years/${encodeURIComponent(personUuid)}/${encodeURIComponent(year)}/close`), 'closed pay year');

/** Reopens a closed year (ledger admins). */
export const reopenPayYear = async (personUuid: string, year: number): Promise<PayYearSummary> =>
  parseAnswer(payYearSummarySchema, await apiPost<unknown>(`/pay-years/${encodeURIComponent(personUuid)}/${encodeURIComponent(year)}/reopen`), 'reopened pay year');
