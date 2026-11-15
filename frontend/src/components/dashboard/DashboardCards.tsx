import React from 'react';
import { amountCents, centsAmount } from '@nuggets/shared';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Flex, Link, Text } from '@radix-ui/themes';
import AttentionList, { type AttentionItem } from '../AttentionList';
import EmptyState from '../EmptyState';
import { Money } from '../LedgerMoneyFormat';
import ProgressBar from '../ProgressBar';
import SectionCard from '../SectionCard';
import StatusDot from '../StatusDot';
import { AmountText } from '../transactions/TransactionCells';
import { payeeOf } from '../transactions/transactionRows';
import type { BarTone, StatusTone } from '../displayTones';
import type { Goal, Transaction } from '../../services/api';
import { formatCalendarDate } from '../../utils/dateUtils';
import { billOwed, type DashboardBudget } from './dashboardFigures';
import type { DashboardData, Loaded } from './useDashboardData';

/** Where Home's tiles and rows lead: each to the screen that fixes it. */
export interface DashboardPaths {
  budgets: string;
  closeOut: string;
  bills: string;
  /** Tasks, the person's own. */
  myTasks: string;
  /** Tasks, everyone's and the unassigned. */
  allTasks: string;
  /** Tasks, the ones of a closed month. */
  closedPeriodTasks: string;
}

const shortDay = (day: string): string => formatCalendarDate(day, 'en-US', { month: 'short', day: 'numeric' });

/** A card's body while its figures load, or when they didn't. */
const CardNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Box px="20px" py="5">
    <Text as="p" size="2" color="gray">
      {children}
    </Text>
  </Box>
);

/** What a card shows in place of a list that is loading or failed; null once it is there. */
function pending(loaded: Loaded<unknown>, what: string): React.ReactNode {
  if (loaded.state === 'loading') return <CardNote>Loading {what}…</CardNote>;
  if (loaded.state === 'error') return <CardNote>Couldn’t load {what}. Reload the page to try again.</CardNote>;
  return null;
}

// ---- The month's budget ------------------------------------------------------------------------

const BudgetLine: React.FC<{ label: string; amount: number; of: number; tone: BarTone }> = ({ label, amount, of, tone }) => (
  <Flex direction="column" gap="2" py="14px" className="border-b border-[var(--hairline-soft)]">
    <Flex justify="between" gap="3" wrap="wrap">
      <Text as="span" size="2" weight="medium">
        {label}
      </Text>
      <Text as="span" size="2" color="gray">
        <Text weight="medium" className="text-[var(--gray-12)]">
          <Money amount={amount} />
        </Text>{' '}
        of <Money amount={of} />
      </Text>
    </Flex>
    {/* Past the plan is not a fault here: more income than planned, a goal given more. */}
    <ProgressBar size="3" tone={tone} value={Math.max(0, amount)} max={of} over={false} label={label} />
  </Flex>
);

interface BudgetCardProps {
  budget: Loaded<DashboardBudget | null>;
  /** "November": the card is the month's. */
  monthName: string;
  paths: DashboardPaths;
}

/**
 * The month's budget in three lines: income received, expenses spent, goals funded, each
 * against its plan, then the bills still to pay and what is left after them (Close-Out's
 * "estimated remaining").
 */
export const DashboardBudgetCard: React.FC<BudgetCardProps> = ({ budget, monthName, paths }) => {
  const header = { label: monthName ? `${monthName} budget` : 'Budget', viewTo: paths.budgets, viewLabel: 'Open budget' } as const;
  const waiting = pending(budget, 'the budget');
  if (waiting) return <SectionCard {...header}>{waiting}</SectionCard>;
  const figures = budget.state === 'ready' ? budget.value : null;
  if (!figures) {
    return (
      <SectionCard {...header}>
        <EmptyState
          bare
          compact
          level={3}
          title="No budget for this month yet"
          description="Plan the month’s income, expenses and goals to see how it is going."
          action={
            <Button asChild variant="soft" color="gray">
              <RouterLink to={paths.budgets}>Open budgets</RouterLink>
            </Button>
          }
        />
      </SectionCard>
    );
  }
  const { actual } = figures;
  return (
    <SectionCard {...header}>
      <Flex direction="column" px="20px" pt="2" pb="20px">
        <BudgetLine label="Income received" amount={actual.actualIncome} of={figures.incomePlanned} tone="ink" />
        <BudgetLine label="Expenses spent" amount={figures.expensesSpent} of={figures.expensesPlanned} tone="ink" />
        {/* What the goals have set aside so far, as the Budget page's goal rows show it: never the plan against itself. */}
        <BudgetLine label="Goals funded" amount={figures.goalsSetAside} of={figures.goalsPlanned} tone="gold" />
        <Flex justify="between" gap="2" wrap="wrap" pt="14px">
          <Text as="span" size="2" color="gray">
            <Link asChild color="gray" underline="hover">
              <RouterLink to={paths.bills}>Unpaid fixed bills:</RouterLink>
            </Link>{' '}
            <Money amount={-actual.fixedRemaining} tone="negative" />
          </Text>
          <Text as="span" size="2" color="gray">
            <Link asChild color="gray" underline="hover">
              <RouterLink to={paths.closeOut}>Estimated remaining</RouterLink>
            </Link>{' '}
            <Text weight="bold" className="text-[var(--gray-12)]">
              <Money amount={actual.estimatedRemaining} tone="negative" />
            </Text>
          </Text>
        </Flex>
      </Flex>
    </SectionCard>
  );
};

// ---- Recent activity ---------------------------------------------------------------------------

/** A transaction's second line: its budget item and its account, whichever it has. */
const transactionDetail = (transaction: Transaction): string =>
  [transaction.budget_item_name, transaction.account_name].filter((part) => !!part).join(' · ');

/** The latest transactions, newest first; each row opens its transaction. */
export const DashboardRecentActivity: React.FC<{ recent: Loaded<Transaction[]> }> = ({ recent }) => {
  const header = { label: 'Recent activity', viewTo: '/transactions', viewLabel: 'All transactions' } as const;
  const waiting = pending(recent, 'recent transactions');
  if (waiting) return <SectionCard {...header}>{waiting}</SectionCard>;
  const transactions = recent.state === 'ready' ? recent.value : [];
  if (transactions.length === 0) {
    return (
      <SectionCard {...header}>
        <EmptyState bare compact level={3} title="No transactions yet" description="They appear here as they are added or imported." />
      </SectionCard>
    );
  }
  return (
    <SectionCard {...header}>
      <Box asChild m="0" p="0">
        <ul className="list-none">
          {transactions.map((transaction, at) => {
            const detail = transactionDetail(transaction);
            return (
              <li key={transaction.uuid} className={at < transactions.length - 1 ? 'border-b border-[var(--hairline-soft)]' : undefined}>
                <Flex asChild align="center" gap="14px" px="20px" py="3">
                  <RouterLink to={`/transactions/${transaction.uuid}?returnTo=%2Fdashboard`} className="link-row">
                    <Box width="52px" flexShrink="0">
                      <Text as="span" color="gray" className="note-text">
                        {shortDay(transaction.transaction_date)}
                      </Text>
                    </Box>
                    <Flex direction="column" flexGrow="1" minWidth="0">
                      <Text as="span" size="2" weight="medium" truncate>
                        {payeeOf(transaction) || 'Transaction'}
                      </Text>
                      {detail && (
                        <Text as="span" color="gray" truncate className="note-text">
                          {detail}
                        </Text>
                      )}
                    </Flex>
                    <Text as="span" size="2" weight="medium">
                      {/* As the Transactions list shows it: money out in red, income in green with a plus. */}
                      <AmountText transaction={transaction} />
                    </Text>
                  </RouterLink>
                </Flex>
              </li>
            );
          })}
        </ul>
      </Box>
    </SectionCard>
  );
};

// ---- Needs attention ---------------------------------------------------------------------------

const ready = <T,>(loaded: Loaded<T>): T | undefined => (loaded.state === 'ready' ? loaded.value : undefined);

/** An overdue bill's row: "Electricity bill"; a name that already says what it is stays as it is. */
export const billLabel = (name: string): string => (/\b(bill|payment)$/i.test(name.trim()) ? name : `${name} bill`);

/** How many overdue bills get a row each before the rest are summed into one. */
const OVERDUE_ROWS = 3;

/** The rows of "Needs attention": only what does, each leading to the screen that fixes it. */
export function attentionItems(data: DashboardData, paths: DashboardPaths): AttentionItem[] {
  const items: AttentionItem[] = [];

  const mine = ready(data.myTasks) ?? 0;
  const everyone = ready(data.toReview) ?? 0;
  if (mine > 0 || everyone > 0) {
    items.push({
      key: 'tasks',
      to: paths.myTasks,
      tone: 'amber',
      label: 'Tasks assigned to you',
      detail: `${everyone} unreviewed across the family`,
      value: mine,
    });
  }

  // A closed month takes no transaction, so what a bank sync brings in for one afterwards (or
  // changes in one) waits here until someone files it elsewhere or an admin reopens the month.
  const closedReview = ready(data.closedPeriodReview) ?? 0;
  if (closedReview > 0) {
    items.push({
      key: 'closed-period-review',
      to: paths.closedPeriodTasks,
      tone: 'amber',
      label: closedReview === 1 ? 'A transaction in a closed month needs review' : 'Transactions in a closed month need review',
      detail: 'File under an open period, or have an admin reopen the month',
      value: closedReview,
    });
  }

  const overdue = ready(data.bills)?.overdue ?? [];
  for (const bill of overdue.slice(0, OVERDUE_ROWS)) {
    items.push({
      key: `bill-${bill.uuid}`,
      to: paths.bills,
      tone: 'red',
      label: billLabel(bill.bill.name),
      detail: `Was due ${shortDay(bill.due_date)}`,
      value: <Money amount={billOwed(bill)} />,
      valueTone: 'red',
    });
  }
  if (overdue.length > OVERDUE_ROWS) {
    const rest = overdue.slice(OVERDUE_ROWS);
    items.push({
      key: 'bills-more',
      to: paths.bills,
      tone: 'red',
      label: `${rest.length} more overdue ${rest.length === 1 ? 'bill' : 'bills'}`,
      detail: rest.map((bill) => bill.bill.name).join(', '),
      value: <Money amount={centsAmount(rest.reduce((sum, bill) => sum + amountCents(billOwed(bill)), 0))} />,
      valueTone: 'red',
    });
  }

  const overspent = ready(data.budget)?.overspent ?? [];
  const [worst] = overspent;
  if (worst) {
    items.push({
      key: 'overspent',
      to: paths.budgets,
      tone: 'red',
      label: 'Overspent budget items',
      detail: overspent.length > 1 ? `${worst.budget_item_name} and ${overspent.length - 1} more` : worst.budget_item_name,
      value: overspent.length,
      valueTone: 'red',
    });
  }

  const zero = ready(data.zeroBalance);
  if (zero && zero.needs_adjustment_count > 0) {
    items.push({
      key: 'close-out',
      to: paths.closeOut,
      tone: 'amber',
      label: 'Close-out',
      detail: `${zero.needs_adjustment_count} ${zero.needs_adjustment_count === 1 ? 'account' : 'accounts'} to balance`,
      value: `${zero.balanced_count} / ${zero.total_accounts}`,
    });
  }

  const threads = ready(data.openThreads) ?? 0;
  // The figure is the menu's badge: the open threads marked as needing attention. With none
  // marked, it is the open threads themselves, and the line under it says which it is.
  const flagged = Math.min(threads, ready(data.flaggedThreads) ?? 0);
  if (threads > 0) {
    items.push({
      key: 'activity',
      to: '/activity',
      tone: 'gray',
      label: 'Agent activity',
      detail:
        flagged > 0
          ? `${flagged === 1 ? 'Needs' : 'Need'} attention · ${threads} open`
          : threads === 1
            ? 'An open thread waiting for an answer'
            : 'Open threads waiting for an answer',
      value: flagged > 0 ? flagged : threads,
    });
  }

  const connections = ready(data.connections);
  if (connections && connections.disconnected + connections.delayed > 0) {
    items.push({
      key: 'connections',
      to: '/accounts',
      tone: connections.disconnected > 0 ? 'red' : 'amber',
      label: 'Bank connections',
      detail: `${connections.disconnected} failing · ${connections.delayed} delayed`,
      value: connections.disconnected + connections.delayed,
      valueTone: connections.disconnected > 0 ? 'red' : 'ink',
    });
  }

  return items;
}

/**
 * What the card says while it has no rows: that nothing needs attention only once every
 * source has answered. While one is still loading it is checking, and when one didn't load
 * it says so: neither is "nothing".
 */
export function attentionEmptyText(data: DashboardData): string {
  const sources = [data.myTasks, data.toReview, data.closedPeriodReview, data.bills, data.budget, data.zeroBalance, data.openThreads, data.connections];
  if (sources.some((source) => source.state === 'error')) return 'Couldn’t check everything. Reload the page to try again.';
  if (sources.some((source) => source.state === 'loading')) return 'Checking what needs attention…';
  return 'Nothing needs attention.';
}

/** What asks for someone's attention, and under it how the bank connections are doing. */
export const DashboardAttention: React.FC<{ data: DashboardData; paths: DashboardPaths }> = ({ data, paths }) => {
  const connections = ready(data.connections);
  const tone: StatusTone = !connections ? 'gray' : connections.disconnected > 0 ? 'red' : connections.delayed > 0 ? 'amber' : 'green';
  return (
    <SectionCard label="Needs attention">
      <AttentionList
        items={attentionItems(data, paths)}
        emptyText={attentionEmptyText(data)}
        {...(connections && connections.total > 0
          ? {
              footer: (
                <Link asChild color="gray" underline="hover">
                  <RouterLink to="/accounts">
                    <StatusDot tone={tone} variant="plain" size="2">
                      {connections.healthy} of {connections.total} bank connections healthy
                    </StatusDot>
                  </RouterLink>
                </Link>
              ),
            }
          : {})}
      />
    </SectionCard>
  );
};

// ---- Goals -------------------------------------------------------------------------------------

/** A goal's progress as the design writes it: "81.7%". */
const percentText = (percent: number): string => `${percent.toFixed(1)}%`;

/** The active goals, each a name, how far along it is, and a gold bar; each row opens its goal. */
export const DashboardGoals: React.FC<{ goals: Loaded<Goal[]> }> = ({ goals }) => {
  const header = { label: 'Goals', viewTo: '/goals' } as const;
  const waiting = pending(goals, 'the goals');
  if (waiting) return <SectionCard {...header}>{waiting}</SectionCard>;
  const list = goals.state === 'ready' ? goals.value : [];
  if (list.length === 0) {
    return (
      <SectionCard {...header}>
        <EmptyState
          bare
          compact
          level={3}
          title="No active goals"
          action={
            <Button asChild variant="soft" color="gray">
              <RouterLink to="/goals/add">Add goal</RouterLink>
            </Button>
          }
        />
      </SectionCard>
    );
  }
  return (
    <SectionCard {...header}>
      <Box asChild m="0" px="0" pt="6px" pb="4">
        <ul className="list-none">
          {list.map((goal) => {
            const percent = goal.progress_percentage ?? null;
            return (
              <li key={goal.uuid}>
                <Flex asChild direction="column" gap="6px" px="20px" py="10px">
                  <RouterLink to={`/goals/${goal.uuid}/view`} className="link-row">
                    <Flex justify="between" gap="2">
                      <Text as="span" size="2" weight="medium" truncate>
                        {goal.name}
                      </Text>
                      <Text as="span" size="2" weight="medium">
                        {percent !== null ? percentText(percent) : <Money amount={goal.current_progress ?? null} />}
                      </Text>
                    </Flex>
                    {/* A goal saved past its target is done, not over. */}
                    <ProgressBar size="2" tone="gold" value={percent ?? 0} over={false} label={goal.name} />
                  </RouterLink>
                </Flex>
              </li>
            );
          })}
        </ul>
      </Box>
    </SectionCard>
  );
};
