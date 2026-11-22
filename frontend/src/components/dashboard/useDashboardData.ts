import { useMemo } from 'react';
import type { ZeroBalanceAudit } from '@nuggets/shared';
import { useAuth } from '../../contexts/AuthContext';
import {
  useAccountsQuery,
  useAnnotationCountsQuery,
  useBillMonthQuery,
  useBudgetPeriodItemsQuery,
  useCurrentNetWorthQuery,
  useGoalsQuery,
  useNetWorthHistoryQuery,
  usePaginatedTransactionsQuery,
  useZeroBalanceAccountsQuery,
  useClosedPeriodReviewCountQuery,
  useCloseOutStatusQuery,
} from '../../hooks/queries';
import type { Account, BudgetPeriod, Goal, Transaction } from '../../services/api';
import { periodKey } from '../../utils/budgetPeriods';
import { todayLocal } from '../../utils/dateUtils';
import { EMPTY_LIST } from '../../utils/emptyList';
import { savedZeroBalance } from '../closeout/savedStatement';
import {
  connectionHealth,
  dashboardBills,
  dashboardBudget,
  dashboardGoals,
  netWorthTrend,
  NET_WORTH_TREND_DAYS,
  type ConnectionHealth,
  type DashboardBills,
  type DashboardBudget,
  type NetWorthPoint,
} from './dashboardFigures';

/**
 * A figure that is still loading, didn't load, or is there. A tile shows a dash while one
 * loads and "Unavailable" when it failed: never a 0 that might be read as the answer.
 */
export type Loaded<T> = { state: 'loading' } | { state: 'error' } | { state: 'ready'; value: T };

const loaded = <T,>(isError: boolean, value: T | undefined): Loaded<T> =>
  value !== undefined ? { state: 'ready', value } : isError ? { state: 'error' } : { state: 'loading' };

/** How many recent transactions Home lists. */
export const RECENT_COUNT = 6;

export interface NetWorthFigure {
  /** Today's net worth. */
  amount: number;
  /**
   * Each day's net worth over the last NET_WORTH_TREND_DAYS days, oldest first, ending with
   * today's (`amount`); just today's when there is no history (or it didn't load).
   */
  trend: NetWorthPoint[];
  /** How far it has moved since `since`; null when the history has no earlier day. */
  change: number | null;
  /** The trend's first day, 'YYYY-MM-DD'; null when the history has no earlier day. */
  since: string | null;
}

export interface DashboardData {
  /** The period's 'YYYY-MM', or '' when the ledger has none. */
  periodKey: string;
  /** The period's budget figures; `ready` with null when there is no period, or it has no items. */
  budget: Loaded<DashboardBudget | null>;
  netWorth: Loaded<NetWorthFigure>;
  bills: Loaded<DashboardBills>;
  /** Transactions that need review, everyone's. */
  toReview: Loaded<number>;
  /** Those assigned to the person signed in. */
  myTasks: Loaded<number>;
  /** Those that came into a closed month after it was closed (a bank sync brought them in, or changed them). */
  closedPeriodReview: Loaded<number>;
  /** The accounts that must end the period at zero (Close-Out's audit); null without a period. */
  zeroBalance: Loaded<ZeroBalanceAudit['summary'] | null>;
  /** Open agent threads. */
  openThreads: Loaded<number>;
  /** Those of them marked as needing attention: the ones the menu's badge counts. */
  flaggedThreads: Loaded<number>;
  connections: Loaded<ConnectionHealth>;
  recent: Loaded<Transaction[]>;
  goals: Loaded<Goal[]>;
  /** The ledger's accounts, for "Add transaction". */
  accounts: Account[];
}

// Home says so itself where a figure didn't load: no toast per query.
const QUIET = { meta: { suppressErrorToast: true } } as const;

/**
 * Everything Home shows, from the queries the other pages already use: the period's items (the
 * Budget page's), the month's bills (the Bills page's), today's net worth and its daily history
 * (the Accounts page's and the net worth report's), the review counts (Tasks), Close-Out's
 * zero-balance audit, the agent threads' count (the menu's badge), the goals and the accounts.
 */
export function useDashboardData(period: BudgetPeriod | undefined, periodsLoaded: boolean): DashboardData {
  const { user } = useAuth();
  const key = period ? periodKey(period) : '';

  const itemsQuery = useBudgetPeriodItemsQuery(period?.uuid, undefined, QUIET);
  const netWorthQuery = useCurrentNetWorthQuery(QUIET);
  // By day (a month's point is its average), newest first. A month more than the chart's days:
  // a snapshot dated after today comes first, and would push the oldest of them out.
  const historyQuery = useNetWorthHistoryQuery('day', NET_WORTH_TREND_DAYS + 31, true, QUIET);
  const billsQuery = useBillMonthQuery(key || todayLocal().slice(0, 7), QUIET);
  const myTasksQuery = usePaginatedTransactionsQuery(
    1,
    1,
    user ? { review_status: 'needs review', assigned_to: user.id.toString() } : undefined,
    { enabled: !!user, ...QUIET },
  );
  const allTasksQuery = usePaginatedTransactionsQuery(1, 1, { review_status: 'needs review' }, QUIET);
  const closedReviewQuery = useClosedPeriodReviewCountQuery(QUIET);
  const zeroBalanceQuery = useZeroBalanceAccountsQuery(period?.uuid, QUIET);
  // A closed month's zero-balance accounts are the ones saved at its close, as its Close-out shows them.
  const closedStatusQuery = useCloseOutStatusQuery(period?.closed_at ? period.uuid : undefined, QUIET);
  const countsQuery = useAnnotationCountsQuery();
  const accountsQuery = useAccountsQuery(false, QUIET);
  const recentQuery = usePaginatedTransactionsQuery(1, RECENT_COUNT, undefined, QUIET);
  const goalsQuery = useGoalsQuery(QUIET);

  const budget = useMemo<Loaded<DashboardBudget | null>>(() => {
    if (!period) return periodsLoaded ? { state: 'ready', value: null } : { state: 'loading' };
    const answer = itemsQuery.data;
    if (!answer) return itemsQuery.isError ? { state: 'error' } : { state: 'loading' };
    if (!answer.success || !Array.isArray(answer.data)) return { state: 'error' };
    return { state: 'ready', value: answer.data.length > 0 ? dashboardBudget(answer.data) : null };
  }, [period, periodsLoaded, itemsQuery.data, itemsQuery.isError]);

  const current = netWorthQuery.data?.current_net_worth;
  const history = historyQuery.data?.history;
  const historyPending = historyQuery.isPending;
  const netWorth = useMemo(() => {
    // Until the history answers, the tile waits rather than show today's figure and then swap it for the chart.
    if (!current || historyPending) return loaded<NetWorthFigure>(netWorthQuery.isError, undefined);
    const trend = netWorthTrend(current.net_worth, current.snapshot_date, history ?? EMPTY_LIST);
    return loaded<NetWorthFigure>(false, { amount: current.net_worth, trend: trend.points, change: trend.change, since: trend.since });
  }, [current, history, historyPending, netWorthQuery.isError]);

  const bills = useMemo(() => loaded(billsQuery.isError, billsQuery.data ? dashboardBills(billsQuery.data) : undefined), [billsQuery.data, billsQuery.isError]);
  const accounts = accountsQuery.data ?? (EMPTY_LIST as Account[]);
  const connections = useMemo(
    () => loaded(accountsQuery.isError, accountsQuery.data ? connectionHealth(accountsQuery.data) : undefined),
    [accountsQuery.data, accountsQuery.isError],
  );
  const goals = useMemo(
    () => loaded(goalsQuery.isError, goalsQuery.data ? dashboardGoals(goalsQuery.data.goals) : undefined),
    [goalsQuery.data, goalsQuery.isError],
  );

  return {
    periodKey: key,
    budget,
    netWorth,
    bills,
    toReview: loaded(allTasksQuery.isError, allTasksQuery.data?.pagination.total),
    myTasks: loaded(myTasksQuery.isError, myTasksQuery.data?.pagination.total),
    closedPeriodReview: loaded(closedReviewQuery.isError, closedReviewQuery.data),
    zeroBalance: !period
      ? { state: 'ready', value: null }
      : period.closed_at && closedStatusQuery.isLoading
        ? { state: 'loading' }
        : closedStatusQuery.data?.closed && closedStatusQuery.data.statement
          ? { state: 'ready', value: savedZeroBalance(closedStatusQuery.data.statement).summary }
          : loaded(zeroBalanceQuery.isError, zeroBalanceQuery.data?.summary),
    openThreads: loaded(countsQuery.isError, countsQuery.data?.open),
    flaggedThreads: loaded(countsQuery.isError, countsQuery.data?.notify),
    connections,
    recent: loaded(recentQuery.isError, recentQuery.data?.transactions),
    goals,
    accounts,
  };
}
