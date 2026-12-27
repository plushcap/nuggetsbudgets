import type { TransactionActivityResponse, TransactionCategoryResponse, TransactionTaxTypeResponse } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { activityOf } from '../activity/found.js';
import { withClosedPeriodNames } from '../budgetPeriods/closedPeriods.js';
import { dividendsIn, investmentAccounts, payingSecurities } from '../dividends/found.js';
import { taxTypesOf } from '../dividends/taxTypes.js';
import { withCategories } from './categories.js';

type FoundFacts = TransactionTaxTypeResponse & TransactionActivityResponse;
type TransactionFacts = { closed_period_name: string | null } & TransactionCategoryResponse & FoundFacts;

/** Rows with their tax type and activity type, both worked out from their accounts' dividends, which are read once. */
export async function withFoundFacts<T extends { id: number }>(rows: readonly T[]): Promise<(T & FoundFacts)[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const used = await getDb().selectFrom('transactions').select('account_id').distinct().where('id', 'in', ids).execute();
  const accounts = await investmentAccounts(used.map((row) => row.account_id));
  const securities = await payingSecurities();
  const dividends = await dividendsIn(accounts, securities);
  const taxType = await taxTypesOf(ids, accounts, dividends, securities);
  const activity = await activityOf(ids, accounts, dividends);
  return rows.map((row) => ({ ...row, ...taxType(row.id), ...activity(row.id) }));
}

/** What every list of transactions says of its rows beside their columns: the closed period that locks one, its category, its tax type and its activity type. */
export const withTransactionFacts = async <T extends { id: number }>(rows: readonly T[]): Promise<(T & TransactionFacts)[]> =>
  withFoundFacts(await withCategories(await withClosedPeriodNames(rows)));
