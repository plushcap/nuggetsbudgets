/**
 * Transaction filters to and from query parameters: the API's (server-side
 * filtering) and the page URL's.
 */
import { ACTIVITY_KINDS, REVIEW_STATUSES, TAX_TYPES, TRANSACTION_TYPES, isUuid } from '@nuggets/shared';
import { TransactionFilters, type TransactionAssigneeFilter } from '../components/SharedTransactionFilter';
import { oneOf } from './vocabularyOptions';

/** The words an assignee filter takes besides a member (`user:<id>`). */
const ASSIGNEE_WORDS = ['all', 'mine', 'mine-or-unassigned', 'unassigned', 'assigned'] as const;

/** An assignee filter read from outside the app (the page's address, storage): the value when it is one, else undefined. */
export const parseAssigneeFilter = (value: string | null | undefined): TransactionAssigneeFilter | undefined => {
  if (!value) return undefined;
  if (/^user:\d{1,10}$/.test(value)) return value as TransactionAssigneeFilter;
  return oneOf(ASSIGNEE_WORDS, value);
};

/**
 * The API's parameters for an assignee filter. `currentUserId` is who "mine" means; without
 * one (signed out mid-request) those two filter nothing. "Unassigned" asks for "assigned to
 * member 0 or unassigned": ids start at 1, so no transaction is member 0's, and the API has no
 * filter for unassigned alone.
 */
export const assigneeFilterParams = (
  assignee: TransactionAssigneeFilter | undefined,
  currentUserId?: number | null,
): Record<string, string> => {
  if (!assignee || assignee === 'all') return {};
  if (assignee === 'assigned') return { exclude_unassigned: 'true' };
  if (assignee === 'unassigned') return { assigned_to_or_unassigned: '0' };
  if (assignee === 'mine') return currentUserId ? { assigned_to: String(currentUserId) } : {};
  if (assignee === 'mine-or-unassigned') return currentUserId ? { assigned_to_or_unassigned: String(currentUserId) } : {};
  return { assigned_to: assignee.slice('user:'.length) };
};

/**
 * The filters both transaction requests take (the list's and an account's register's), in the
 * order they send them.
 */
const commonFilterParams = (filters: TransactionFilters): Record<string, string> => {
  const params: Record<string, string> = {};

  if (filters.search) {
    params.search = filters.search;
  }

  if (filters.reviewStatus && filters.reviewStatus !== 'all') {
    params.review_status = filters.reviewStatus;
  }

  if (filters.dateFrom) {
    params.date_from = filters.dateFrom;
  }

  if (filters.dateTo) {
    params.date_to = filters.dateTo;
  }

  if (filters.transactionType && filters.transactionType !== 'all') {
    params.type = filters.transactionType;
  }

  if (filters.budgetPeriodId) {
    params.budget_period_id = filters.budgetPeriodId.toString();
  }

  if (filters.budgetItemId) {
    params.budget_item_id = filters.budgetItemId.toString();
  }

  if (filters.amountMin !== undefined) {
    params.amount_min = filters.amountMin.toString();
  }

  if (filters.amountMax !== undefined) {
    params.amount_max = filters.amountMax.toString();
  }

  return params;
};

/**
 * Build query parameters for API filtering
 * Use this when you want to filter transactions on the backend
 */
export const buildTransactionFilterParams = (filters: TransactionFilters, currentUserId?: number | null): Record<string, string> => {
  const params: Record<string, string> = { ...assigneeFilterParams(filters.assignee, currentUserId) };

  if (filters.accountId) {
    params.account_id = filters.accountId.toString();
  }

  Object.assign(params, commonFilterParams(filters));

  if (filters.closedPeriod) {
    params.closed_period = 'true';
  }

  if (filters.closeOutPeriod) {
    params.close_out_period = filters.closeOutPeriod;
  }

  if (filters.tasks) {
    params.tasks = 'true';
  }

  // No budget item at all: never sent with one chosen, which nothing could match.
  if (filters.uncategorized && !filters.budgetItemId) {
    params.uncategorized = 'true';
  }
  
  if (filters.taxType && filters.taxType !== 'all') {
    params.tax_type = filters.taxType;
  }

  if (filters.activity && filters.activity !== 'all') {
    params.activity = filters.activity;
  }

  return params;
};

/**
 * Parse URL parameters into TransactionFilters
 */
export const parseUrlFilters = (searchParams: URLSearchParams): Partial<TransactionFilters> => {
  const filters: Partial<TransactionFilters> = {};
  
  const search = searchParams.get('search');
  if (search) filters.search = search;
  
  // A list's value, as the database has it, or 'all'; any other spelling ("Needs Review",
  // needs_review) is dropped, which the API would compare exactly and match nothing.
  const reviewStatus = oneOf(['all', ...REVIEW_STATUSES], searchParams.get('reviewStatus'));
  if (reviewStatus) filters.reviewStatus = reviewStatus;
  
  const dateFrom = searchParams.get('dateFrom');
  if (dateFrom) filters.dateFrom = dateFrom;
  
  const dateTo = searchParams.get('dateTo');
  if (dateTo) filters.dateTo = dateTo;
  
  const transactionType = oneOf(['all', ...TRANSACTION_TYPES], searchParams.get('transactionType'));
  if (transactionType) filters.transactionType = transactionType;
  
  const budgetPeriodId = searchParams.get('budgetPeriodId');
  if (budgetPeriodId) filters.budgetPeriodId = parseInt(budgetPeriodId);
  
  const budgetItemId = searchParams.get('budgetItemId');
  if (budgetItemId) filters.budgetItemId = parseInt(budgetItemId);

  const accountId = searchParams.get('accountId');
  if (accountId && /^\d{1,10}$/.test(accountId)) filters.accountId = parseInt(accountId);

  const assignee = parseAssigneeFilter(searchParams.get('assignee'));
  if (assignee) filters.assignee = assignee;

  if (searchParams.get('closedPeriod') === 'true') filters.closedPeriod = true;

  const closeOutPeriod = searchParams.get('closeOutPeriod');
  if (closeOutPeriod && isUuid(closeOutPeriod)) filters.closeOutPeriod = closeOutPeriod;

  // "No budget item" and a budget item can't both be asked for: the item wins, as it does in the request.
  if (searchParams.get('uncategorized') === 'true' && !filters.budgetItemId) filters.uncategorized = true;
  
  const taxType = oneOf(['all', 'unsure', ...TAX_TYPES] as const, searchParams.get('taxType'));
  if (taxType) filters.taxType = taxType;

  // A built-in type, one of the ledger's own by its uuid, or what needs a look.
  const activity = searchParams.get('activity');
  if (activity && (oneOf(['all', 'none', 'sign', ...ACTIVITY_KINDS] as const, activity) || isUuid(activity))) filters.activity = activity;

  // An amount bound from the URL is read to the cent, as its box shows it: a hand-edited
  // `amountMin=10.005` would otherwise be put back by the box as it opens.
  const amountMin = toBoundCents(searchParams.get('amountMin'));
  if (amountMin !== undefined) filters.amountMin = amountMin;
  
  const amountMax = toBoundCents(searchParams.get('amountMax'));
  if (amountMax !== undefined) filters.amountMax = amountMax;
  
  return filters;
};

/**
 * Build query parameters for account transaction filtering: the filters an account's register
 * takes, which are the list's without the account, the assignee and the list's own flags.
 */
export const buildAccountTransactionFilterParams = (filters: TransactionFilters): Record<string, string> => commonFilterParams(filters);

/**
 * A URL amount bound as its box will show it (2 decimals, rounded as CurrencyInput's
 * toLocaleString rounds), or undefined when it is missing or not a number.
 */
function toBoundCents(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const value = parseFloat(raw);
  if (!Number.isFinite(value)) return undefined;
  return Number(value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 2 })) || 0;
}
