/**
 * The dividends of a tax year (/api/dividends), and a transaction's tax type. Every answer is
 * parsed with its `@nuggets/shared` schema (dividendApi.ts there).
 */
import {
  dividendYearSchema,
  transactionTaxTypeResponseSchema,
  type DividendStatementInput,
  type DividendYear,
  type TransactionTaxTypeResponse,
  type TransactionTaxTypeSetInput,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

/** GET /dividends/:year: what was found, by account and fund, and what to ask about. */
export const getDividendYear = async (year: number): Promise<DividendYear> => parseAnswer(dividendYearSchema, await apiGet<unknown>(`/dividends/${encodeURIComponent(year)}`), 'dividends');

/** PUT /dividends/:year/statements/:accountUuid: the account's 1099-DIV. Answers the year. */
export const setDividendStatement = async (year: number, accountUuid: string, body: DividendStatementInput): Promise<DividendYear> =>
  parseAnswer(dividendYearSchema, await apiPut<unknown>(`/dividends/${encodeURIComponent(year)}/statements/${encodeURIComponent(accountUuid)}`, body), 'dividends');

/** DELETE /dividends/:year/statements/:accountUuid: back to what was found. Answers the year. */
export const deleteDividendStatement = async (year: number, accountUuid: string): Promise<DividendYear> =>
  parseAnswer(dividendYearSchema, await apiDelete<unknown>(`/dividends/${encodeURIComponent(year)}/statements/${encodeURIComponent(accountUuid)}`), 'dividends');

/** PUT /transactions/:uuid/tax-type: a person's tax type for it, or null to go back to what Nuggets finds. */
export const setTransactionTaxType = async (transactionUuid: string, body: TransactionTaxTypeSetInput): Promise<TransactionTaxTypeResponse> =>
  parseAnswer(transactionTaxTypeResponseSchema, await apiPut<unknown>(`/transactions/${encodeURIComponent(transactionUuid)}/tax-type`, body), 'tax type');
