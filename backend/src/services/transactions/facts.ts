import type { TransactionCategoryResponse, TransactionTaxTypeResponse } from '@nuggets/shared';
import { withClosedPeriodNames } from '../budgetPeriods/closedPeriods.js';
import { withTaxTypes } from '../dividends/taxTypes.js';
import { withCategories } from './categories.js';

type TransactionFacts = { closed_period_name: string | null } & TransactionCategoryResponse & TransactionTaxTypeResponse;

/** What every list of transactions says of its rows beside their columns: the closed period that locks one, its category and its tax type. */
export const withTransactionFacts = async <T extends { id: number }>(rows: readonly T[]): Promise<(T & TransactionFacts)[]> =>
  withTaxTypes(await withCategories(await withClosedPeriodNames(rows)));
