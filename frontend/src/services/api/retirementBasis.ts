/**
 * A retirement account's tax basis (/api/retirement-basis): what its money counts as for tax,
 * beside its transactions, and the Roth layers the retirement plan reads from it.
 */
import {
  basisApplyRulesResponseSchema,
  basisEntryResponseSchema,
  basisRuleResponseSchema,
  retirementBasisResponseSchema,
  transactionBasisResponseSchema,
  type BasisApplyRulesAnswer,
  type BasisConversionBody,
  type BasisEntry,
  type BasisEntryCreateBody,
  type BasisEntryUpdateBody,
  type BasisOpeningBody,
  type BasisRule,
  type BasisRuleCreateBody,
  type BasisRuleUpdateBody,
  type BasisTransactionEntriesBody,
  type RetirementBasisAnswer,
  type TransactionBasisAnswer,
} from '@nuggets/shared';
import { z } from 'zod';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

export const getRetirementBasis = async (accountUuid: string): Promise<RetirementBasisAnswer> =>
  parseAnswer(retirementBasisResponseSchema, await apiGet<unknown>(`/retirement-basis/accounts/${accountUuid}`), 'retirement basis');

export const createBasisEntry = async (accountUuid: string, body: BasisEntryCreateBody): Promise<BasisEntry> =>
  parseAnswer(basisEntryResponseSchema, await apiPost<unknown>(`/retirement-basis/accounts/${accountUuid}/entries`, body), 'basis entry');

export const recordBasisConversion = async (accountUuid: string, body: BasisConversionBody): Promise<BasisEntry[]> =>
  parseAnswer(z.object({ entries: z.array(basisEntryResponseSchema) }), await apiPost<unknown>(`/retirement-basis/accounts/${accountUuid}/conversions`, body), 'conversion')
    .entries;

export const putBasisOpening = async (accountUuid: string, body: BasisOpeningBody): Promise<RetirementBasisAnswer> =>
  parseAnswer(retirementBasisResponseSchema, await apiPut<unknown>(`/retirement-basis/accounts/${accountUuid}/opening`, body), 'opening basis');

export const applyBasisRules = async (accountUuid: string): Promise<BasisApplyRulesAnswer> =>
  parseAnswer(basisApplyRulesResponseSchema, await apiPost<unknown>(`/retirement-basis/accounts/${accountUuid}/apply-rules`), 'apply rules');

export const updateBasisEntry = async (uuid: string, body: BasisEntryUpdateBody): Promise<BasisEntry> =>
  parseAnswer(basisEntryResponseSchema, await apiPatch<unknown>(`/retirement-basis/entries/${uuid}`, body), 'basis entry');

export const deleteBasisEntry = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/retirement-basis/entries/${uuid}`);
};

export const createBasisRule = async (accountUuid: string, body: BasisRuleCreateBody): Promise<BasisRule> =>
  parseAnswer(basisRuleResponseSchema, await apiPost<unknown>(`/retirement-basis/accounts/${accountUuid}/rules`, body), 'basis rule');

export const updateBasisRule = async (uuid: string, body: BasisRuleUpdateBody): Promise<BasisRule> =>
  parseAnswer(basisRuleResponseSchema, await apiPatch<unknown>(`/retirement-basis/rules/${uuid}`, body), 'basis rule');

export const deleteBasisRule = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/retirement-basis/rules/${uuid}`);
};

export const getTransactionBasis = async (transactionUuid: string): Promise<TransactionBasisAnswer> =>
  parseAnswer(transactionBasisResponseSchema, await apiGet<unknown>(`/retirement-basis/transactions/${transactionUuid}`), 'transaction basis');

export const putTransactionBasis = async (transactionUuid: string, body: BasisTransactionEntriesBody): Promise<TransactionBasisAnswer> =>
  parseAnswer(transactionBasisResponseSchema, await apiPut<unknown>(`/retirement-basis/transactions/${transactionUuid}`, body), 'transaction basis');
