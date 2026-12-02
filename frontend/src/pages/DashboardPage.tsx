import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Button, DropdownMenu, Flex, Grid } from '@radix-ui/themes';
import DashboardSummary from '../components/DashboardSummary';
import { DashboardAttention, DashboardBudgetCard, DashboardGoals, DashboardRecentActivity, type DashboardPaths } from '../components/dashboard/DashboardCards';
import { greeting } from '../components/dashboard/dashboardFigures';
import { useDashboardData } from '../components/dashboard/useDashboardData';
import LoadError from '../components/LoadError';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import { ROOMY_GAP } from '../components/templateStyles';
import { useAuth } from '../contexts/AuthContext';
import { useBudgetPeriodsQuery } from '../hooks/queries';
import { useBudgetPeriodSelection } from '../hooks/useBudgetPeriodSelection';
import { useMediaQuery } from '../hooks/useMediaQuery';
import type { Account } from '../services/api';
import { formatCalendarDate, formatCalendarMonth, todayLocal } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { withAccountNumber } from '../utils/accountNumber';

/**
 * "Add transaction": a transaction is added to an account, so the button asks which. Without
 * accounts it leads to the Accounts page, where the first one is made.
 */
const AddTransactionMenu: React.FC<{ accounts: readonly Account[] }> = ({ accounts }) => {
  // A closed account takes no new transactions: the Transactions page's menu leaves it out too.
  const open = accounts.filter((account) => !account.close_account);
  if (open.length === 0) {
    return (
      <Button size="3" asChild>
        <Link to="/accounts">Add transaction</Link>
      </Button>
    );
  }
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <Button size="3">Add transaction</Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        <DropdownMenu.Label>Add to account</DropdownMenu.Label>
        {open.map((account) => (
          <DropdownMenu.Item key={account.uuid} asChild>
            <Link to={`/accounts/${account.uuid}/add-transaction`}>{withAccountNumber(account.name, account.account_number)}</Link>
          </DropdownMenu.Item>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
};

/** From here the cards sit in two columns (Radix's `lg`); a narrower page is one column. */
const TWO_COLUMNS = '(min-width: 1280px)';

/**
 * Home: how the household stands for the month in the header's period stepper. A navy band of
 * the figures that matter (net worth, the plan check, what is left, bills, what to review) over
 * the bar of where income went, then the month's budget and recent activity beside what needs
 * attention and the goals. Every figure and row leads to the screen that fixes it.
 */
const DashboardPage: React.FC = () => {
  const { user, activeTenant } = useAuth();
  const periodsQuery = useBudgetPeriodsQuery();
  const budgetPeriods = periodsQuery.data ?? EMPTY_LIST;
  // Reading the period is what puts the stepper in the header.
  const { currentPeriod, isCurrentMonth } = useBudgetPeriodSelection(budgetPeriods);
  const data = useDashboardData(currentPeriod, !periodsQuery.isLoading);
  const twoColumns = useMediaQuery(TWO_COLUMNS);

  const key = data.periodKey;
  const monthName = key ? formatCalendarMonth(key, 'en-US', { month: 'long' }) : '';
  const monthEnd = currentPeriod ? formatCalendarDate(currentPeriod.end_date, 'en-US', { month: 'short', day: 'numeric' }) : '';
  const paths = useMemo<DashboardPaths>(() => {
    const period = key ? `?period=${key}` : '';
    return {
      budgets: `/budgets${period}`,
      closeOut: `/close-out${period}`,
      // The Bills page shows the header's period, as this page does.
      bills: `/bills${period}`,
      // The Tasks page's views: the person's own, and everyone's with the unassigned.
      myTasks: '/tasks?assignee=mine',
      allTasks: '/tasks?assignee=all',
      // Everyone's tasks of a closed month (the list's `closedPeriod` filter).
      closedPeriodTasks: '/tasks?assignee=all&closedPeriod=true',
    };
  }, [key]);

  if (periodsQuery.isLoading) {
    return (
      <PageContainer>
        <PageLoader />
      </PageContainer>
    );
  }
  if (periodsQuery.isError && budgetPeriods.length === 0) {
    return (
      <LoadError
        title="Couldn't load Home"
        message="The budget periods didn't load. Try again in a moment."
        error={periodsQuery.error}
        onRetry={() => void periodsQuery.refetch()}
        retrying={periodsQuery.isFetching}
      />
    );
  }

  const firstName = user?.first_name?.trim();
  const hello = greeting(new Date().getHours());
  const household = activeTenant?.name ?? 'the household';

  const budgetCard = <DashboardBudgetCard budget={data.budget} monthName={monthName} paths={paths} />;
  const recentCard = <DashboardRecentActivity recent={data.recent} />;
  const attentionCard = <DashboardAttention data={data} paths={paths} />;
  const goalsCard = <DashboardGoals goals={data.goals} />;

  return (
    <PageContainer>
      <PageHeader
        eyebrow={formatCalendarDate(todayLocal(), 'en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
        title={firstName ? `${hello}, ${firstName}` : hello}
        pageName="Home"
        subtitle={monthName ? `Here’s where ${household} stands for ${monthName}.` : `Here’s where ${household} stands today.`}
        actions={
          <>
            <Button size="3" variant="soft" color="gray" asChild>
              <Link to="/transfertransaction" state={{ from: '/dashboard' }}>
                Transfer
              </Link>
            </Button>
            <AddTransactionMenu accounts={data.accounts} />
          </>
        }
      />
      <PageStack roomy>
        <DashboardSummary data={data} monthName={monthName} monthEnd={monthEnd} isCurrentMonth={isCurrentMonth} paths={paths} />
        {twoColumns ? (
          <Grid columns="minmax(0, 1.6fr) minmax(0, 1fr)" gap={ROOMY_GAP} align="start">
            <Flex direction="column" gap={ROOMY_GAP} minWidth="0">
              {budgetCard}
              {recentCard}
            </Flex>
            <Flex direction="column" gap={ROOMY_GAP} minWidth="0">
              {attentionCard}
              {goalsCard}
            </Flex>
          </Grid>
        ) : (
          // One column reads the two as a person reads them side by side: what needs attention
          // comes before the list of recent transactions, not two screens under it.
          <>
            {budgetCard}
            {attentionCard}
            {recentCard}
            {goalsCard}
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default DashboardPage;
