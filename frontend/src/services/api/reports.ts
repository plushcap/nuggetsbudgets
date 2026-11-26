/**
 * Reports API client.
 */

import type { z } from 'zod';
import { API_BASE_URL, getAuthHeaders, handleResponse } from './base';
import {
  envelopeBalancesQuery,
  envelopeBalancesResponseSchema,
  monthlyStatementQuery,
  monthlyStatementResponseSchema,
  moneyFlowQuery,
  moneyFlowResponseSchema,
  type MoneyFlowResponse,
  queryString,
  reimbursableQuery,
  reimbursableResponseSchema,
  sankeyResponseSchema,
  spendingByMerchantQuery,
  spendingByMerchantResponseSchema,
  type EnvelopeBalancesResponse,
  type MonthlyStatementResponse,
  type ReimbursableResponse,
  type SankeyResponse,
  type SpendingByMerchantResponse,
  type TagReportFlowMeasure,
} from '@nuggets/shared';
import { parseAnswer } from './parseAnswer';
import { logger } from '../../utils/logger';

/** tags.report_flow_measure's values (@nuggets/shared). */
export type SankeyFlowMeasure = TagReportFlowMeasure;

/** The report and its parts: `@nuggets/shared`'s sankeyResponseSchema. */
export type { SankeyResponse };
export type SankeyNode = SankeyResponse['nodes'][number];
export type SankeyLink = SankeyResponse['links'][number];
export type SankeyDrilldownItem = SankeyResponse['_drilldown'][string][number];

export interface SankeyParams {
  start_date?: string;
  end_date?: string;
  budget_period_uuid?: string;
  include_untagged?: boolean;
  include_transfers?: boolean;
  flow_measure_override?: SankeyFlowMeasure;
}

export const getSankeyReport = async (
  rootTagUuid: string,
  params: SankeyParams
): Promise<SankeyResponse> => {
  const qs = new URLSearchParams();
  if (params.start_date) qs.set('start_date', params.start_date);
  if (params.end_date) qs.set('end_date', params.end_date);
  if (params.budget_period_uuid) qs.set('budget_period_uuid', params.budget_period_uuid);
  if (params.include_untagged !== undefined) qs.set('include_untagged', String(params.include_untagged));
  if (params.include_transfers !== undefined) qs.set('include_transfers', String(params.include_transfers));
  if (params.flow_measure_override) qs.set('flow_measure_override', params.flow_measure_override);

  try {
    const response = await fetch(
      `${API_BASE_URL}/reports/sankey/${rootTagUuid}?${qs.toString()}`,
      { headers: getAuthHeaders() }
    );
    return parseAnswer(sankeyResponseSchema, await handleResponse<unknown>(response), 'Sankey report');
  } catch (error) {
    logger.error(
      { err: error, rootTagUuid, params, endpoint: `/reports/sankey/${rootTagUuid}` },
      'Failed to fetch Sankey report'
    );
    throw error;
  }
};

// ---- The household reports ----------------------------------------------------------------
// Each query string comes from the route's own query schema (@nuggets/shared reports.ts), so a
// value the route would refuse throws here, before any request.

export type { EnvelopeBalancesResponse, MonthlyStatementResponse, MoneyFlowResponse, ReimbursableResponse, SpendingByMerchantResponse };

/** A report's answer, read with its schema. */
const readReport = async <S extends z.ZodType>(response: Response, schema: S, name: string): Promise<z.output<S>> =>
  parseAnswer(schema, await handleResponse<unknown>(response), name);

/** One budget period's statement (GET /api/reports/monthly-statement). */
export const getMonthlyStatement = async (budgetPeriodUuid: string): Promise<MonthlyStatementResponse> =>
  readReport(
    await fetch(`${API_BASE_URL}/reports/monthly-statement${queryString(monthlyStatementQuery, { budget_period_uuid: budgetPeriodUuid })}`, { headers: getAuthHeaders() }),
    monthlyStatementResponseSchema,
    'Monthly statement',
  );

export interface SpendingByMerchantParams {
  start_date: string;
  end_date: string;
  page?: number;
  limit?: number;
}

/** Merchants ranked by net spending over a range of days, a page at a time (GET /api/reports/spending-by-merchant). */
export const getSpendingByMerchant = async (params: SpendingByMerchantParams): Promise<SpendingByMerchantResponse> =>
  readReport(
    await fetch(`${API_BASE_URL}/reports/spending-by-merchant${queryString(spendingByMerchantQuery, params)}`, { headers: getAuthHeaders() }),
    spendingByMerchantResponseSchema,
    'Spending by merchant',
  );

/** Each envelope's balance at each period's end, up to the one named (GET /api/reports/envelope-balances). */
export const getEnvelopeBalances = async (budgetPeriodUuid: string, periods: number): Promise<EnvelopeBalancesResponse> =>
  readReport(
    await fetch(`${API_BASE_URL}/reports/envelope-balances${queryString(envelopeBalancesQuery, { budget_period_uuid: budgetPeriodUuid, periods })}`, {
      headers: getAuthHeaders(),
    }),
    envelopeBalancesResponseSchema,
    'Envelope balances',
  );

export interface ReimbursableParams {
  /** The tag; without one, the ledger's tag named Reimbursable. */
  tag_uuid?: string | undefined;
  page?: number;
  limit?: number;
}

/** A reimbursable tag's spending, money back and what is still owed (GET /api/reports/reimbursable). */
export const getReimbursable = async (params: ReimbursableParams): Promise<ReimbursableResponse> =>
  readReport(
    await fetch(`${API_BASE_URL}/reports/reimbursable${queryString(reimbursableQuery, params)}`, { headers: getAuthHeaders() }),
    reimbursableResponseSchema,
    'Reimbursable',
  );

/** The window and options of the money flow by category: a range of days, or a budget period (which wins). */
export interface MoneyFlowParams {
  start_date?: string | undefined;
  end_date?: string | undefined;
  budget_period_uuid?: string | undefined;
  flow_measure?: SankeyFlowMeasure | undefined;
  include_uncategorized?: boolean | undefined;
  include_transfers?: boolean | undefined;
}

/** The money flow by category, the main Sankey (GET /api/reports/money-flow): income on the left, expense on the right. */
export const getMoneyFlowReport = async (params: MoneyFlowParams): Promise<MoneyFlowResponse> =>
  readReport(
    await fetch(`${API_BASE_URL}/reports/money-flow${queryString(moneyFlowQuery, params)}`, { headers: getAuthHeaders() }),
    moneyFlowResponseSchema,
    'Money flow',
  );
