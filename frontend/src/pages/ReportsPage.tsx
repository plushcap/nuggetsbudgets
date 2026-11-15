import React, { lazy, Suspense, useId, useMemo } from 'react';
import { Link, Navigate, Routes, Route } from 'react-router-dom';
import { Button, Card, Flex, Grid, Heading, Link as ThemeLink, Text } from '@radix-ui/themes';
import { amountCents, calculateActualRemaining, centsAmount, deriveBudgetSections, type ActualRemaining } from '@nuggets/shared';
import type { BudgetPeriod, BudgetPeriodItem } from '../services/api';
import { useBudgetPeriodItemsQuery, useBudgetPeriodsQuery, useCurrentNetWorthQuery } from '../hooks/queries';
import { useBudgetPeriodSelection, periodLabel } from '../hooks/useBudgetPeriodSelection';
import { periodKey } from '../utils/budgetPeriods';
import { EMPTY_LIST } from '../utils/emptyList';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import ReportHeader from '../components/ReportHeader';
import ReportTabs from '../components/ReportTabs';
import SectionCard from '../components/SectionCard';
import AttentionList, { type AttentionItem } from '../components/AttentionList';
import ProgressBar from '../components/ProgressBar';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { TONE_TEXT, type BarTone } from '../components/displayTones';
import { CARD_FLUSH, ROOMY_GAP, SMALL_TEXT, cx, scaled } from '../components/templateStyles';
import NotFoundPage from './NotFoundPage';

// Lazy load report pages
const NetWorthReportPage = lazy(() => import('./NetWorthReportPage'));
const SankeyReportPage = lazy(() => import('./SankeyReportPage'));

/** Two cards to a row where each has 420px, one under the other below that. */
const TWO_UP = `repeat(auto-fit, minmax(min(100%, ${scaled(420)}), 1fr))`;

/**
 * A share of a whole as "36.2%", from whole cents: rounded to a tenth in whole numbers, as the
 * money-flow report rounds the same shares (as a float, 7.55 printed as 7.5).
 */
const percentOf = (partCents: number, wholeCents: number): string => `${(Math.round((partCents * 1000) / wholeCents) / 10).toFixed(1)}%`;

interface SummaryCardProps {
  title: string;
  /** The header's right end: the whole the rows are shares of, a link to where they are edited. */
  aside?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * One of the hub's two summary cards, as the design draws them: a plain card padded 20px, its
 * title, then its rows 14px apart. (A SectionCard's title sits in a header bar of its own, with
 * other spacing.) It is a `<section>` named by its title.
 */
const SummaryCard: React.FC<SummaryCardProps> = ({ title, aside, children }) => {
  const headingId = useId();
  return (
    <Card asChild size="1" className={CARD_FLUSH}>
      <section aria-labelledby={headingId}>
        <Flex direction="column" gap="14px" p="20px">
          <Flex justify="between" align="baseline" gap="3" wrap="wrap">
            <Heading as="h2" size="3" weight="bold" id={headingId}>
              {title}
            </Heading>
            {aside}
          </Flex>
          {children}
        </Flex>
      </section>
    </Card>
  );
};

interface BarRowProps {
  label: string;
  /** The row's figures, on the right. */
  figure: React.ReactNode;
  /** The bar under them. */
  bar: React.ReactNode;
}

/** One line of a summary card: what it is, its figures, and a bar under both. */
const BarRow: React.FC<BarRowProps> = ({ label, figure, bar }) => (
  <Flex asChild direction="column" gap="6px">
    <li>
      <Flex justify="between" align="baseline" gap="2">
        <Text size="2">{label}</Text>
        {/* A long name wraps; its figures stay on one line. */}
        <Text size="2" align="right" wrap="nowrap">
          {figure}
        </Text>
      </Flex>
      {bar}
    </li>
  </Flex>
);

const BarRows: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Flex asChild direction="column" gap="14px" m="0" p="0">
    <ul className="list-none">{children}</ul>
  </Flex>
);

interface IncomeShare {
  label: string;
  cents: number;
  tone: BarTone;
}

interface IncomeWentCardProps {
  /** The period's "Actual" remaining and its parts (calculateActualRemaining). */
  remaining: ActualRemaining;
  periodName: string;
  /** Whether the period is the household's month today: what is left is "this month"'s. */
  isCurrentMonth: boolean;
}

/**
 * Where the period's income went: what monthly expenses spent, what envelopes plan, what goals
 * save and what is left, the four parts of the Budget page's "Actual" remaining, each against
 * the income that came in.
 */
const IncomeWentCard: React.FC<IncomeWentCardProps> = ({ remaining, periodName, isCurrentMonth }) => {
  const incomeCents = amountCents(remaining.actualIncome);
  const shares: IncomeShare[] = [
    // Spending is pre-signed (negative), so what was spent is its opposite.
    { label: 'Monthly spending', cents: -amountCents(remaining.monthlyActual) || 0, tone: 'ink' },
    { label: 'Envelopes', cents: amountCents(remaining.envelopeBudgetAmount), tone: 'gold' },
    { label: 'Goals', cents: amountCents(remaining.savingsBudgetAmount), tone: 'blue' },
    // As Home names it: "this month" only for the household's month today.
    { label: isCurrentMonth ? 'Left this month' : `Left in ${periodName}`, cents: amountCents(remaining.remaining), tone: 'muted' },
  ];
  const nothingYet = incomeCents === 0 && shares.every((share) => share.cents === 0);

  return (
    <SummaryCard
      title="Where income went"
      aside={
        nothingYet ? undefined : (
          <Text color="gray" className={SMALL_TEXT}>
            of <Money amount={remaining.actualIncome} /> income
          </Text>
        )
      }
    >
      {nothingYet ? (
        <EmptyState bare compact level={3} title="No income or spending yet" description={`Nothing is recorded for ${periodName} so far.`} />
      ) : (
        <BarRows>
          {shares.map((share) => {
            const amount = centsAmount(share.cents);
            // A share of the income that came in; none to show without income, or for a part below zero.
            const percent = incomeCents > 0 && share.cents >= 0 ? percentOf(share.cents, incomeCents) : null;
            return (
              <BarRow
                key={share.label}
                label={share.label}
                figure={
                  <>
                    <Text weight="bold">
                      <Money amount={amount} tone="negative" />
                    </Text>
                    {percent && <Text color="gray"> · {percent}</Text>}
                  </>
                }
                bar={
                  <ProgressBar
                    size="4"
                    tone={share.tone}
                    value={share.cents}
                    max={incomeCents}
                    over={false}
                    label={share.label}
                    valueText={percent ? `${ledgerMoney(amount)}, ${percent} of income` : ledgerMoney(amount)}
                  />
                }
              />
            );
          })}
        </BarRows>
      )}
    </SummaryCard>
  );
};

/**
 * The period's flexible monthly expenses, each as what it spent of what it planned. The bar
 * turns amber once a quarter of the plan or less is left (the Budget page's "Warning") and red
 * past the plan.
 */
const FlexibleSpendingCard: React.FC<{ items: readonly BudgetPeriodItem[]; periodName: string; budgetPath: string }> = ({
  items,
  periodName,
  budgetPath,
}) => {
  // As the Budget page lists them: expense items of type Monthly, subtype Flexible, by name.
  const flexible = useMemo(() => deriveBudgetSections(items).expenseGrouped['Monthly']?.['Flexible'] ?? [], [items]);

  return (
    <SummaryCard
      title="Flexible spending vs plan"
      aside={
        <ThemeLink asChild size="2" weight="medium" underline="none">
          <Link to={budgetPath}>
            Open budget <span aria-hidden="true">→</span>
          </Link>
        </ThemeLink>
      }
    >
      {flexible.length === 0 ? (
        <EmptyState bare compact level={3} title="No flexible expenses" description={`${periodName} has no flexible monthly expenses in its budget.`} />
      ) : (
        <BarRows>
          {flexible.map((item) => {
            // An actual is pre-signed: spending is negative. A month of net refunds spent nothing.
            const spentCents = Math.max(0, -amountCents(item.calculated_actual));
            const plannedCents = amountCents(item.calculated_budget);
            const over = spentCents > plannedCents;
            const nearlySpent = !over && plannedCents > 0 && (plannedCents - spentCents) * 4 <= plannedCents;
            const spent = centsAmount(spentCents);
            const planned = centsAmount(plannedCents);
            return (
              <BarRow
                key={item.uuid}
                label={item.budget_item_name}
                figure={
                  <>
                    <Text weight="bold" className={cx(over && TONE_TEXT.red)}>
                      <Money amount={spent} />
                    </Text>{' '}
                    <Text color="gray">
                      of <Money amount={planned} />
                    </Text>
                  </>
                }
                bar={
                  <ProgressBar
                    size="4"
                    tone={nearlySpent ? 'amber' : 'ink'}
                    value={spentCents}
                    max={plannedCents}
                    over={over}
                    label={item.budget_item_name}
                    valueText={`${ledgerMoney(spent)} of ${ledgerMoney(planned)}`}
                  />
                }
              />
            );
          })}
        </BarRows>
      )}
    </SummaryCard>
  );
};

/** A report's latest figure at the right of its row: the number, and under it what it is. */
const RowFigure: React.FC<{ caption: string; children: React.ReactNode }> = ({ caption, children }) => (
  <Flex asChild direction="column" align="end">
    <span>
      <span>{children}</span>
      <Text as="span" color="gray" weight="regular" className={SMALL_TEXT}>
        {caption}
      </Text>
    </span>
  </Flex>
);

const Unavailable: React.FC = () => (
  <Text color="gray" weight="regular">
    Unavailable
  </Text>
);

interface AllReportsProps {
  /** The selected period, which the money-flow report opens on. */
  period: BudgetPeriod | undefined;
  /** The income that came in in it; undefined until its figures load. */
  income: number | undefined;
  /** Its figures didn't load. */
  incomeFailed: boolean;
}

/**
 * The reports there are, each a row with its latest figure: today's net worth, and the income
 * the money-flow report divides up for the selected period (its default view, the budget
 * method's, which the row opens).
 */
const AllReports: React.FC<AllReportsProps> = ({ period, income, incomeFailed }) => {
  // The row says "Unavailable" itself, so the failure needs no toast.
  const netWorth = useCurrentNetWorthQuery({ meta: { suppressErrorToast: true } });
  const reports: AttentionItem[] = [
    {
      to: '/reports/networth',
      label: 'Net worth report',
      detail: 'Assets and liabilities, month by month',
      value: (
        <RowFigure caption="Net worth today">
          {netWorth.isError ? <Unavailable /> : <Money amount={netWorth.data?.current_net_worth.net_worth} tone="negative" />}
        </RowFigure>
      ),
    },
    {
      to: period ? `/reports/sankey?period=${periodKey(period)}` : '/reports/sankey',
      label: 'Money flow',
      detail: 'Where income went, as a flow diagram',
      // Without a period the report has no month to total.
      ...(period
        ? { value: <RowFigure caption={`Income in ${periodLabel(period, 'short')}`}>{incomeFailed ? <Unavailable /> : <Money amount={income} />}</RowFigure> }
        : {}),
    },
  ];

  return (
    <SectionCard title="All reports" headerTone="subtle">
      <AttentionList items={reports} />
    </SectionCard>
  );
};

/**
 * The Reports hub: the selected period's summary (where its income went, and its flexible
 * spending against plan), then the list of reports. It reads the one selected budget period,
 * so the header's stepper changes its month.
 */
const ReportsHub: React.FC = () => {
  const periodsQuery = useBudgetPeriodsQuery();
  const budgetPeriods = periodsQuery.data ?? EMPTY_LIST;
  const { currentPeriod, isCurrentMonth } = useBudgetPeriodSelection(budgetPeriods);
  // The summary says so itself when its figures don't load.
  const itemsQuery = useBudgetPeriodItemsQuery(currentPeriod?.uuid, undefined, { meta: { suppressErrorToast: true } });
  const items = itemsQuery.data?.data;
  const remaining = useMemo(() => (items ? calculateActualRemaining(items) : undefined), [items]);
  const periodName = currentPeriod ? periodLabel(currentPeriod) : '';
  const failed = periodsQuery.isError || itemsQuery.isError;
  const retry = () => {
    if (periodsQuery.isError) void periodsQuery.refetch();
    if (itemsQuery.isError) void itemsQuery.refetch();
  };

  let summary: React.ReactNode;
  if (failed) {
    summary = (
      <Flex direction="column" align="start" gap="3">
        <Notice tone="danger" title="This period's figures didn't load">
          The reports below still open. Try again in a moment.
        </Notice>
        <Button size="2" variant="soft" color="gray" onClick={retry} loading={periodsQuery.isRefetching || itemsQuery.isRefetching}>
          Try again
        </Button>
      </Flex>
    );
  } else if (periodsQuery.isLoading || (currentPeriod && !items)) {
    summary = <PageLoader label="Loading the period…" minHeight="12rem" />;
  } else if (!currentPeriod || !items || !remaining) {
    summary = (
      <EmptyState
        compact
        title="No budget period yet"
        description="Once the ledger has a budget month, this page shows where its income went."
        action={
          <Button asChild variant="soft" color="gray">
            <Link to="/budgets">Open budget</Link>
          </Button>
        }
      />
    );
  } else {
    summary = (
      <Grid columns={TWO_UP} gap={ROOMY_GAP} align="start">
        <IncomeWentCard remaining={remaining} periodName={periodName} isCurrentMonth={isCurrentMonth} />
        <FlexibleSpendingCard items={items} periodName={periodName} budgetPath={`/budgets?period=${periodKey(currentPeriod)}`} />
      </Grid>
    );
  }

  return (
    <PageContainer>
      <ReportHeader
        eyebrow={eyebrowText('Insights', periodName)}
        title="Reports"
        description={!currentPeriod || isCurrentMonth ? 'Where every dollar went this month.' : `Where every dollar went in ${periodName}.`}
        showBackButton={false}
      />
      <PageStack roomy>
        <ReportTabs />
        {summary}
        <AllReports period={currentPeriod} income={remaining?.actualIncome} incomeFailed={failed} />
      </PageStack>
    </PageContainer>
  );
};

/** `/reports/*`: the hub at its root, and each report under it. */
const ReportsPage: React.FC = () => (
  <Suspense
    fallback={
      <PageContainer>
        <PageLoader label="Loading report…" />
      </PageContainer>
    }
  >
    <Routes>
      <Route index element={<ReportsHub />} />
      <Route path="networth" element={<NetWorthReportPage />} />
      {/* The old report showed made-up returns; the real one lives under Investments. */}
      <Route path="investment-performance" element={<Navigate to="/investments/performance" replace />} />
      <Route path="sankey" element={<SankeyReportPage />} />
      <Route path="sankey/:rootTagUuid" element={<SankeyReportPage />} />
      {/* Add more report routes here as they're created */}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  </Suspense>
);

export default ReportsPage;
