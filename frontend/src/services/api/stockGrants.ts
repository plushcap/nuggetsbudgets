/**
 * Stock grants, RSUs (/api/stock-grants), and their vests (/api/stock-vests). Every answer is
 * parsed with its `@nuggets/shared` schema (stockGrants.ts there). Their documents go through the
 * documents library's calls (documents.ts).
 */
import {
  stockGrantDeletedResponseSchema,
  stockGrantDetailSchema,
  stockGrantLastDayResponseSchema,
  stockGrantListResponseSchema,
  stockPriceFillResponseSchema,
  stockVestDetailSchema,
  type StockGrantDetail,
  type StockGrantInput,
  type StockGrantLastDayInput,
  type StockGrantList,
  type StockPriceFill,
  type StockVestDetail,
  type StockVestUpdateInput,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

/** Every grant with its vests, the newest first, and the prices and withholding their estimates read. */
export const getStockGrants = async (): Promise<StockGrantList> => parseAnswer(stockGrantListResponseSchema, await apiGet<unknown>('/stock-grants'), 'stock grants');

export const getStockGrant = async (uuid: string): Promise<StockGrantDetail> => parseAnswer(stockGrantDetailSchema, await apiGet<unknown>(`/stock-grants/${uuid}`), 'stock grant');

export const createStockGrant = async (body: StockGrantInput): Promise<StockGrantDetail> => parseAnswer(stockGrantDetailSchema, await apiPost<unknown>('/stock-grants', body), 'stock grant');

/** Replaces the whole grant; a vest sent with its uuid keeps what is recorded on it. */
export const updateStockGrant = async (uuid: string, body: StockGrantInput): Promise<StockGrantDetail> =>
  parseAnswer(stockGrantDetailSchema, await apiPut<unknown>(`/stock-grants/${uuid}`, body), 'stock grant');

export const deleteStockGrant = async (uuid: string): Promise<void> => {
  parseAnswer(stockGrantDeletedResponseSchema, await apiDelete<unknown>(`/stock-grants/${uuid}`), 'deleted stock grant');
};

/** The last day someone works for an employer: their later vests are forfeited; null takes it back. */
export const setStockGrantLastDay = async (body: StockGrantLastDayInput): Promise<{ forfeited: number }> =>
  parseAnswer(stockGrantLastDayResponseSchema, await apiPost<unknown>('/stock-grants/last-day', body), 'last day');

/** The past year's closes, fetched for the granted stocks that lack them. */
export const fillStockPrices = async (): Promise<StockPriceFill> => parseAnswer(stockPriceFillResponseSchema, await apiPost<unknown>('/stock-grants/prices'), 'stock prices');

export const getStockVest = async (uuid: string): Promise<StockVestDetail> => parseAnswer(stockVestDetailSchema, await apiGet<unknown>(`/stock-vests/${uuid}`), 'stock vest');

export const updateStockVest = async (uuid: string, body: StockVestUpdateInput): Promise<StockVestDetail> =>
  parseAnswer(stockVestDetailSchema, await apiPatch<unknown>(`/stock-vests/${uuid}`, body), 'stock vest');
