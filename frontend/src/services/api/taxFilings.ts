/**
 * Tax filings (/api/tax-filings): a year's record, its estimate, its returns, payments and forms.
 * Every answer is parsed with its `@nuggets/shared` schema (taxFilings.ts there); every write but a
 * delete of the whole year answers the year. Its documents go through the documents library's calls.
 */
import {
  taxFilingDeletedSchema,
  taxFilingDetailSchema,
  taxFilingListSchema,
  taxPaymentCandidatesSchema,
  type TaxFilingCreateInput,
  type TaxFilingDetail,
  type TaxFilingList,
  type TaxFilingUpdateInput,
  type TaxFormInput,
  type TaxJurisdiction,
  type TaxPaymentCandidates,
  type TaxPaymentInput,
  type TaxReturnInput,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

const detail = (answer: unknown): TaxFilingDetail => parseAnswer(taxFilingDetailSchema, answer, 'tax filing');

export const getTaxFilings = async (): Promise<TaxFilingList> => parseAnswer(taxFilingListSchema, await apiGet<unknown>('/tax-filings'), 'tax filings');

export const getTaxFiling = async (uuid: string): Promise<TaxFilingDetail> => detail(await apiGet<unknown>(`/tax-filings/${uuid}`));

export const createTaxFiling = async (body: TaxFilingCreateInput): Promise<TaxFilingDetail> => detail(await apiPost<unknown>('/tax-filings', body));

/** Replaces how it files and every typed figure. */
export const updateTaxFiling = async (uuid: string, body: TaxFilingUpdateInput): Promise<TaxFilingDetail> => detail(await apiPut<unknown>(`/tax-filings/${uuid}`, body));

export const deleteTaxFiling = async (uuid: string): Promise<void> => {
  parseAnswer(taxFilingDeletedSchema, await apiDelete<unknown>(`/tax-filings/${uuid}`), 'deleted tax filing');
};

export const setTaxReturn = async (uuid: string, jurisdiction: TaxJurisdiction, body: TaxReturnInput): Promise<TaxFilingDetail> =>
  detail(jurisdiction === 'federal' ? await apiPut<unknown>(`/tax-filings/${uuid}/returns/federal`, body) : await apiPut<unknown>(`/tax-filings/${uuid}/returns/state`, body));

export const deleteTaxReturn = async (uuid: string, jurisdiction: TaxJurisdiction): Promise<TaxFilingDetail> =>
  detail(jurisdiction === 'federal' ? await apiDelete<unknown>(`/tax-filings/${uuid}/returns/federal`) : await apiDelete<unknown>(`/tax-filings/${uuid}/returns/state`));

/** Transactions that look like a tax office's, and are no filing's yet. */
export const getTaxPaymentCandidates = async (uuid: string): Promise<TaxPaymentCandidates> =>
  parseAnswer(taxPaymentCandidatesSchema, await apiGet<unknown>(`/tax-filings/${uuid}/payment-candidates`), 'tax payment candidates');

export const addTaxPayment = async (uuid: string, body: TaxPaymentInput): Promise<TaxFilingDetail> => detail(await apiPost<unknown>(`/tax-filings/${uuid}/payments`, body));

export const updateTaxPayment = async (uuid: string, paymentUuid: string, body: TaxPaymentInput): Promise<TaxFilingDetail> =>
  detail(await apiPut<unknown>(`/tax-filings/${uuid}/payments/${paymentUuid}`, body));

export const deleteTaxPayment = async (uuid: string, paymentUuid: string): Promise<TaxFilingDetail> =>
  detail(await apiDelete<unknown>(`/tax-filings/${uuid}/payments/${paymentUuid}`));

export const setTaxForm = async (uuid: string, body: TaxFormInput): Promise<TaxFilingDetail> => detail(await apiPut<unknown>(`/tax-filings/${uuid}/forms`, body));

export const deleteTaxForm = async (uuid: string, formUuid: string): Promise<TaxFilingDetail> => detail(await apiDelete<unknown>(`/tax-filings/${uuid}/forms/${formUuid}`));
