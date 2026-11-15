import React, { useEffect, useMemo } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Box, Button, Flex, Grid, Text } from '@radix-ui/themes';
import { ACCOUNT_TYPE_LABELS, BUDGET_ITEM_STATUS_LABELS, budgetItemStatus, vocabularyLabel } from '@nuggets/shared';
import { type Goal } from '../services/api';
import { useGoalQuery, useGoalBalanceHistoryQuery, useGoalAccountBalanceHistoryQuery } from '../hooks/queries';
import { useChartTheme } from '../hooks/useChartTheme';
import { calendarDatePart, calendarDaysBetween, formatCalendarDate } from '../utils/dateUtils';
import { centsOf, centsToAmount, toCents } from '../utils/currency';
import { EMPTY_LIST } from '../utils/emptyList';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import StatBand, { Stat } from '../components/StatBand';
import FilterBar, { FilterChoice } from '../components/FilterBar';
import ChartFigure from '../components/ChartFigure';
import SectionCard from '../components/SectionCard';
import EmptyState from '../components/EmptyState';
import AllocationBar, { allocationShares } from '../components/AllocationBar';
import KeyValueList from '../components/KeyValueList';
import StatusDot from '../components/StatusDot';
import Notice, { type NoticeTone } from '../components/Notice';
import MonthlySuggestion, { fallsShort } from '../components/MonthlySuggestion';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { type MonthlyToTarget, monthlyToTarget } from '../utils/envelopeSavings';
import { RowLink } from '../components/TableCard';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { BAR_FILL, BAR_SERIES, SWATCH_EDGE, type BarTone, type StatusTone, type TextTone } from '../components/displayTones';
import { SMALL_TEXT, cx, scaled } from '../components/templateStyles';
import TrendChart, { LineKey, type TrendSeries } from '../components/reports/TrendChart';

type HistoryPeriod = 'day' | 'week' | 'month';

interface Range {
  value: string;
  label: string;
  /** What the balance history is asked for: `limit` steps of `period` back from today. */
  period: HistoryPeriod;
  limit: number;
  /** How a step's day reads along the chart. */
  dateFormat: Intl.DateTimeFormatOptions;
}

const DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
const MONTH: Intl.DateTimeFormatOptions = { month: 'short', year: '2-digit' };

const RANGES = [
  { value: '1m', label: '1 month', period: 'day', limit: 30, dateFormat: DAY },
  { value: '3m', label: '3 months', period: 'week', limit: 13, dateFormat: DAY },
  { value: '6m', label: '6 months', period: 'month', limit: 6, dateFormat: MONTH },
  { value: '1y', label: '1 year', period: 'month', limit: 12, dateFormat: MONTH },
  { value: '3y', label: '3 years', period: 'month', limit: 36, dateFormat: { month: 'short', year: 'numeric' } },
] as const satisfies readonly Range[];

type RangeValue = (typeof RANGES)[number]['value'];

/** The range the page opens on, and the one its plain address means. */
const DEFAULT_RANGE: RangeValue = '1y';
/** The query parameter that names the range (`/goals/:uuid/view?range=3y`). */
const RANGE_PARAM = 'range';

// A line needs two points: with none nivo renders <path d="null">, with one a zero-length line.
const MIN_CHART_POINTS = 2;

/** Two cards to a row where each has 360px, one under the other below that. */
const TWO_UP = `repeat(auto-fit, minmax(min(100%, ${scaled(360)}), 1fr))`;

// The goal's target date is a calendar day, not an instant.
const formatDay = (day: string): string => formatCalendarDate(day, 'en-US', { year: 'numeric', month: 'short', day: 'numeric' });

interface Verdict {
  value: React.ReactNode;
  note: React.ReactNode;
  tone: TextTone;
}

/**
 * Whether the goal is on pace, from the same sum as the monthly amount the page suggests
 * (`plan`, monthlyToTarget: what is left over the calendar months left to save in), so the two
 * can't disagree: on pace exactly when the planned monthly contribution covers the amount
 * suggested. Without a planned contribution, it is the months the server projects at the
 * goal's recent growth against those same months. Behind the plan, it says by how much the
 * plan falls short over them. The day it is reached by is the server's (GET /goals/:uuid's
 * `projection`), counted the same way.
 */
const goalVerdict = (goal: Goal, plan: MonthlyToTarget): Verdict => {
  if (goal.target_amount == null || plan.state === 'no-target') {
    return { value: 'No target', note: 'Set a target amount and date to track its pace.', tone: 'ink' };
  }
  if (plan.state === 'funded') return { value: 'Funded', note: 'The target is reached.', tone: 'green' };
  if (goal.status !== budgetItemStatus.enum.active) {
    return { value: BUDGET_ITEM_STATUS_LABELS[goal.status], note: 'Its pace is not tracked while it is not active.', tone: 'amber' };
  }
  if (plan.state === 'no-date') return { value: 'No target date', note: 'Add a date to see whether it is on pace.', tone: 'ink' };
  if (plan.state === 'past') return { value: 'Overdue', note: `The target date was ${formatDay(plan.targetDate)}.`, tone: 'red' };

  const monthlyCents = toCents(goal.estimated_monthly_contribution ?? 0);
  const planned = monthlyCents > 0;
  const recentMonths = goal.projection?.pastPerformanceMonths ?? null;
  if (!planned && recentMonths === null) return { value: 'No pace yet', note: 'No monthly contribution is planned.', tone: 'amber' };

  const basis = planned ? 'at the planned monthly amount' : 'at its recent pace';
  const projected = calendarDatePart(planned ? goal.projection?.plannedContributionDate : goal.projection?.pastPerformanceDate);
  const onPace = planned ? !fallsShort(plan, goal.estimated_monthly_contribution) : (recentMonths ?? Infinity) <= plan.months;
  if (onPace) {
    // The server's day is on or before the target date when it counted from the same today.
    const by = projected && projected <= plan.targetDate ? projected : plan.targetDate;
    return { value: 'On pace', note: `Reached by ${formatDay(by)} ${basis}.`, tone: 'green' };
  }

  // What the plan still adds over the months left, against what is left to save.
  const shortCents = planned ? toCents(plan.remaining) - monthlyCents * plan.months : 0;
  const reached = projected && projected > plan.targetDate ? `Reached ${formatDay(projected)} ${basis}. ` : '';
  return {
    // In whole dollars, but for less than a dollar: "Short by $0" says nothing is missing.
    value: shortCents > 0 ? `Short by ${ledgerMoney(centsToAmount(shortCents), { wholeUnits: shortCents >= 100 })}` : 'Behind',
    note: `${reached}${planned ? 'Raise it' : 'Save more each month'} or move the date.`,
    tone: 'red',
  };
};

/** What a goal made as a budget item shows for the target, date and remainder it doesn't have. */
const NONE = 'None';

const STATUS_TONE: Record<Goal['status'], StatusTone> = {
  active: 'gold',
  completed: 'green',
  paused: 'amber',
  archived: 'gray',
};

/** One line of a breakdown's list: its swatch, what it is (a link to it), its amount and its share. */
interface SourceRow {
  key: string;
  label: React.ReactNode;
  tone?: BarTone;
  /** null: the balance couldn't be computed. */
  amount: number | null;
  share?: number;
}

const SourceList: React.FC<{ rows: readonly SourceRow[] }> = ({ rows }) => (
  <Flex asChild direction="column" gap="2" m="0" p="0">
    <ul className="list-none">
      {rows.map((row) => (
        <Flex asChild key={row.key} justify="between" align="center" gap="3">
          <li>
            <Flex as="span" align="center" gap="2" minWidth="0">
              <Box
                as="span"
                display="inline-block"
                flexShrink="0"
                width="10px"
                height="10px"
                aria-hidden="true"
                className={row.tone ? cx(BAR_FILL[row.tone], row.tone === 'muted' && SWATCH_EDGE) : undefined}
              />
              <Text as="span" size="2">
                {row.label}
              </Text>
            </Flex>
            <Text as="span" size="2" className="whitespace-nowrap">
              {row.amount === null ? (
                <Text color="gray">Unavailable</Text>
              ) : (
                <>
                  <Text weight="bold">
                    <Money amount={row.amount} tone="negative" />
                  </Text>
                  {row.share !== undefined && <Text color="gray"> · {(row.share * 100).toFixed(1)}%</Text>}
                </>
              )}
            </Text>
          </li>
        </Flex>
      ))}
    </ul>
  </Flex>
);

const GoalAnalysisPage: React.FC = () => {
  const navigate = useNavigate();
  const { uuid } = useParams<{ uuid: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const range = RANGES.find((option) => option.value === searchParams.get(RANGE_PARAM)) ?? RANGES.find((option) => option.value === DEFAULT_RANGE) ?? RANGES[0];
  const setRange = (value: RangeValue) => {
    const next = new URLSearchParams(searchParams);
    if (value === DEFAULT_RANGE) next.delete(RANGE_PARAM);
    else next.set(RANGE_PARAM, value);
    setSearchParams(next, { replace: true });
  };

  // Chart colours, from the theme.
  const chart = useChartTheme();

  const { data: goalData, isLoading, isError } = useGoalQuery(uuid);
  const goal: Goal | null = goalData?.goal ?? null;

  const balanceHistoryQuery = useGoalBalanceHistoryQuery(uuid ?? '', range.period, range.limit);
  const accountHistoryQuery = useGoalAccountBalanceHistoryQuery(uuid ?? '', range.period, range.limit);

  // Redirect if the goal can't be loaded.
  useEffect(() => {
    if (isError) {
      toast.error('Failed to load goal');
      navigate('/goals');
    }
  }, [isError, navigate]);

  // The linked accounts' total at each step of the range, oldest first.
  const balanceHistory = useMemo(
    () =>
      (balanceHistoryQuery.data?.history ?? EMPTY_LIST).map((point) => ({
        date: point.date,
        x: formatCalendarDate(point.date, 'en-US', range.dateFormat),
        y: point.balance,
      })),
    [balanceHistoryQuery.data, range.dateFormat],
  );

  // Each linked account's balance at each step.
  const accountSeries: TrendSeries[] = useMemo(
    () =>
      (accountHistoryQuery.data?.accounts ?? EMPTY_LIST).map((account) => ({
        id: account.account_name,
        data: account.history.map((point) => ({ x: formatCalendarDate(point.date, 'en-US', range.dateFormat), y: point.balance })),
      })),
    [accountHistoryQuery.data, range.dateFormat],
  );

  // The household's today, as the server counts the goal's days and projects its pace.
  const { today } = useHouseholdToday();
  // What it takes each month from now to reach the target by its date, from the same "saved"
  // the band shows (linked accounts and envelopes together), over the calendar months left: the
  // sum the "On pace?" verdict is read from too.
  const savedSoFar = goal
    ? (goal.current_progress ?? centsToAmount(toCents(goal.total_from_accounts ?? 0) + toCents(goal.total_from_budget_items ?? 0)))
    : null;
  const monthlyPlan = monthlyToTarget(goal?.target_amount, savedSoFar, goal?.target_date, today);

  if (isLoading || !goal) {
    return (
      <PageContainer>
        <PageLoader label="Loading goal…" />
      </PageContainer>
    );
  }

  const accounts = goal.associated_accounts ?? EMPTY_LIST;
  const envelopes = goal.associated_budget_items ?? EMPTY_LIST;
  const fromEnvelopes = goal.total_from_budget_items ?? 0;
  // What the goal has saved: its linked accounts and envelopes together, as the Goals page counts it.
  const saved = savedSoFar ?? 0;
  // A goal made as a budget item has no target: no share of it and nothing left.
  const targetAmount = goal.target_amount;
  const progress = targetAmount == null ? null : targetAmount > 0 ? (saved / targetAmount) * 100 : 0;
  // What is left to save, in whole cents.
  const remainingAmount = targetAmount == null ? null : centsToAmount(Math.max(0, toCents(targetAmount) - toCents(saved)));
  const targetDay = calendarDatePart(goal.target_date);
  const daysLeft = targetDay ? calendarDaysBetween(today, targetDay) : null;
  const monthly = goal.estimated_monthly_contribution ?? 0;
  const verdict = goalVerdict(goal, monthlyPlan);
  // A completed or archived goal is no longer being saved for: no monthly amount to suggest.
  const savingStill = goal.status === budgetItemStatus.enum.active || goal.status === budgetItemStatus.enum.paused;
  const suggestionTone: NoticeTone =
    monthlyPlan.state === 'funded'
      ? 'success'
      : monthlyPlan.state === 'past' || fallsShort(monthlyPlan, monthly)
        ? 'warn'
        : monthlyPlan.state === 'needed'
          ? 'success'
          : 'neutral';

  const daysText =
    daysLeft === null
      ? null
      : daysLeft < 0
        ? `${(-daysLeft).toLocaleString('en-US')} ${daysLeft === -1 ? 'day' : 'days'} past`
        : daysLeft === 0
          ? 'due today'
          : `${daysLeft.toLocaleString('en-US')} ${daysLeft === 1 ? 'day' : 'days'} left`;
  const subtitle =
    [
      progress != null && targetAmount != null ? `${progress.toFixed(1)}% of ${ledgerMoney(targetAmount)}` : null,
      targetDay ? `target ${formatDay(targetDay)}` : null,
      daysText,
    ]
      .filter(Boolean)
      .join(' · ') || 'No target amount or date';

  const plannedMonths = goal.projection?.plannedContributionMonths ?? null;
  const monthlyNote =
    toCents(monthly) <= 0
      ? 'No monthly contribution planned'
      : plannedMonths != null && plannedMonths > 0
        ? `Reaches the target in ${plannedMonths.toLocaleString('en-US')} ${plannedMonths === 1 ? 'month' : 'months'}`
        : 'Planned each month';

  // ---- Balance over time, against an even pace to the target --------------------------------

  const firstPoint = balanceHistory[0];
  const lastPoint = balanceHistory[balanceHistory.length - 1];
  // The linked accounts' part of the target: what envelopes hold needn't come from them.
  const accountsTarget = targetAmount == null ? null : Math.max(0, centsToAmount(toCents(targetAmount) - toCents(fromEnvelopes)));
  const paceSpan = firstPoint && targetDay ? calendarDaysBetween(firstPoint.date, targetDay) : NaN;
  const pace =
    firstPoint && accountsTarget !== null && paceSpan > 0
      ? balanceHistory.map((point) => {
          const along = Math.min(1, Math.max(0, calendarDaysBetween(firstPoint.date, point.date) / paceSpan));
          return { x: point.x, y: centsToAmount(Math.round(toCents(firstPoint.y) + (toCents(accountsTarget) - toCents(firstPoint.y)) * along)) };
        })
      : null;
  const balanceSeries: TrendSeries[] = [
    { id: 'Balance', data: balanceHistory.map(({ x, y }) => ({ x, y })) },
    ...(pace ? [{ id: 'Even pace to the target', dashed: true, data: pace }] : []),
  ];
  const balanceSummary =
    firstPoint && lastPoint
      ? `${ledgerMoney(firstPoint.y)} on ${firstPoint.x}, ${ledgerMoney(lastPoint.y)} on ${lastPoint.x}; ${
          targetAmount == null ? 'the goal has no target' : `the target is ${ledgerMoney(targetAmount)}`
        }.${
          pace && targetDay
            ? ` The dashed line is an even pace from ${firstPoint.x} to the target on ${formatDay(targetDay)}${
                toCents(fromEnvelopes) !== 0 ? `, less the ${ledgerMoney(fromEnvelopes)} held in envelopes` : ''
              }.`
            : ''
        }`
      : 'No balance history for this period.';

  let balanceCard: React.ReactNode;
  if (balanceHistoryQuery.isLoading) {
    balanceCard = (
      <SectionCard label="Balance over time" flush padded>
        <PageLoader label="Loading history…" minHeight="15rem" />
      </SectionCard>
    );
  } else if (balanceHistory.length < MIN_CHART_POINTS) {
    balanceCard = (
      <SectionCard label="Balance over time" flush padded>
        <EmptyState
          bare
          compact
          level="none"
          title={accounts.length === 0 ? 'No linked accounts to chart' : 'Not enough history to chart yet'}
          description={
            accounts.length === 0
              ? envelopes.length > 0
                ? 'This goal is saved in envelopes. Link an account to it to chart a balance over time.'
                : 'Link an account or an envelope to this goal to track what it has saved.'
              : 'The line starts once the linked accounts have a balance on two days.'
          }
          action={
            accounts.length === 0 ? (
              <Button asChild variant="soft" color="gray">
                <Link to={`/goals/${goal.uuid}/edit`}>Link an account</Link>
              </Button>
            ) : undefined
          }
        />
      </SectionCard>
    );
  } else {
    balanceCard = (
      <ChartFigure
        card
        title="Balance over time"
        note={
          <Flex as="span" align="center" gapX="4" gapY="1" wrap="wrap" justify="end">
            <Flex as="span" align="center" gap="2">
              <LineKey color={chart.series[0] ?? chart.accent} />
              <Text as="span">Balance</Text>
            </Flex>
            {pace && (
              <Flex as="span" align="center" gap="2">
                <LineKey color={chart.series[1] ?? chart.accent} dashed />
                <Text as="span">Even pace to the target</Text>
              </Flex>
            )}
          </Flex>
        }
        summary={balanceSummary}
        columns={['Date', 'Balance', ...(pace ? ['Even pace'] : [])]}
        rows={balanceHistory.map((point, at) => [
          point.x,
          <Money key="balance" amount={point.y} tone="negative" />,
          ...(pace ? [<Money key="pace" amount={pace[at]?.y} />] : []),
        ])}
      >
        <TrendChart series={balanceSeries} />
      </ChartFigure>
    );
  }

  // ---- Where the balance is: by account (and envelopes), and by account type -----------------

  // An unavailable balance (null) takes no room on the bar: it is not a $0 share.
  const counted = accounts.filter((account) => account.calculated_balance != null);
  const envelopesCounted = toCents(fromEnvelopes) !== 0 && envelopes.length > 0;
  const sourceSegments = [
    ...counted.map((account) => ({ label: account.name, amount: account.calculated_balance ?? 0 })),
    ...(envelopesCounted ? [{ label: 'Envelopes', amount: fromEnvelopes }] : []),
  ].map((segment, at) => ({ ...segment, tone: BAR_SERIES[at % BAR_SERIES.length] ?? ('ink' as const) }));
  const sourceShares = allocationShares(sourceSegments);
  const sourceRows: SourceRow[] = [
    ...accounts.map((account) => {
      const at = counted.indexOf(account);
      const segment = sourceSegments[at];
      return {
        key: account.uuid,
        label: <RowLink to={`/accounts/${account.uuid}`}>{account.name}</RowLink>,
        amount: account.calculated_balance ?? null,
        ...(segment ? { tone: segment.tone, share: sourceShares[at] ?? 0 } : {}),
      };
    }),
    ...(envelopes.length > 0
      ? [
          {
            key: 'envelopes',
            label: (
              <>
                {envelopes.length === 1 ? 'Envelope: ' : 'Envelopes: '}
                {envelopes.map((envelope, at) => (
                  <React.Fragment key={envelope.uuid}>
                    {at > 0 && ', '}
                    <RowLink to={`/budget-items/${envelope.uuid}/view`}>{envelope.name}</RowLink>
                  </React.Fragment>
                ))}
              </>
            ),
            amount: fromEnvelopes,
            ...(envelopesCounted
              ? { tone: sourceSegments[counted.length]?.tone ?? ('ink' as const), share: sourceShares[counted.length] ?? 0 }
              : {}),
          },
        ]
      : []),
  ];

  // Each account type's balances, added in whole cents: by the account's own subtype where it
  // has one, else by its type ("Savings"), never "Other" for an account whose type is known.
  const typeCents: Record<string, number> = {};
  for (const account of counted) {
    const label = account.subtype || vocabularyLabel(ACCOUNT_TYPE_LABELS, account.account_type) || 'Other';
    typeCents[label] = (typeCents[label] || 0) + centsOf(account.calculated_balance);
  }
  const typeSegments = Object.entries(typeCents).map(([label, cents]) => ({ label, amount: centsToAmount(cents) }));

  const details = [
    { label: 'Target', value: targetAmount == null ? NONE : <Money amount={targetAmount} /> },
    { label: 'Saved', value: <Money amount={saved} tone="negative" /> },
    { label: 'Remaining', value: remainingAmount == null ? NONE : <Money amount={remainingAmount} /> },
    { label: 'Target date', value: targetDay ? formatDay(targetDay) : NONE },
    ...(toCents(monthly) > 0 ? [{ label: 'Monthly contribution', value: <Money amount={monthly} /> }] : []),
    ...(goal.projection?.plannedContributionDate && toCents(remainingAmount ?? 0) > 0
      ? [{ label: 'Reached at the planned amount', value: formatDay(goal.projection.plannedContributionDate) }]
      : []),
    ...(goal.projection?.pastPerformanceDate && toCents(remainingAmount ?? 0) > 0
      ? [{ label: 'Reached at the recent pace', value: formatDay(goal.projection.pastPerformanceDate) }]
      : []),
    { label: 'Status', value: <StatusDot tone={STATUS_TONE[goal.status]}>{BUDGET_ITEM_STATUS_LABELS[goal.status]}</StatusDot> },
  ];

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Planning · Goal"
        title={goal.name}
        subtitle={subtitle}
        backPath="/goals"
        backLabel="Back to goals"
        actions={
          <Button size="3" asChild>
            <Link to={`/goals/${goal.uuid}/edit`}>Edit goal</Link>
          </Button>
        }
      />
      <PageStack>
        <StatBand label="Where the goal stands">
          <Stat
            lead
            label="Saved"
            value={<Money amount={saved} />}
            note={targetAmount == null ? 'No target set' : <>of <Money amount={targetAmount} /></>}
          />
          <Stat label="Monthly" labelTone="gold" tone="gold" value={<Money amount={monthly} />} note={monthlyNote} />
          <Stat label="On pace?" value={verdict.value} tone={verdict.tone} note={verdict.note} />
        </StatBand>

        {savingStill && (
          <Notice tone={suggestionTone} title="Monthly amount needed">
            <MonthlySuggestion plan={monthlyPlan} monthly={monthly} detail="summary" />
          </Notice>
        )}

        <FilterBar label="Range">
          <FilterChoice label="Range" value={range.value} onValueChange={setRange} options={RANGES} />
        </FilterBar>

        {balanceCard}

        {sourceRows.length > 0 && (
          <SectionCard
            label="Balance by account"
            flush
            padded
            aside={
              <Text color="gray" className={SMALL_TEXT}>
                {envelopes.length > 0 ? (accounts.length > 0 ? 'Linked accounts and envelopes' : 'Linked envelopes') : 'Linked accounts'}
              </Text>
            }
          >
            <Flex direction="column" gap="3">
              <AllocationBar legend="none" size="2" label="Balance by account" segments={sourceSegments} />
              <SourceList rows={sourceRows} />
            </Flex>
          </SectionCard>
        )}

        {accountSeries.length > 1 && accountSeries.every((series) => series.data.length >= MIN_CHART_POINTS) && (
          <ChartFigure
            card
            title="Each account over time"
            note={
              <Flex as="span" align="center" gapX="4" gapY="1" wrap="wrap" justify="end">
                {accountSeries.map((series, at) => (
                  <Flex as="span" key={series.id} align="center" gap="2">
                    <LineKey color={chart.series[at % chart.series.length] ?? chart.accent} />
                    <Text as="span">{series.id}</Text>
                  </Flex>
                ))}
              </Flex>
            }
            summary={`${accountSeries.length} accounts over the period.`}
            columns={['Account', 'Date', 'Balance']}
            rows={accountSeries.flatMap((series) => series.data.map((point) => [series.id, point.x, <Money key="balance" amount={point.y} tone="negative" />]))}
          >
            <TrendChart series={accountSeries} area={false} />
          </ChartFigure>
        )}

        <Grid columns={TWO_UP} gap={scaled(20)} align="start">
          <KeyValueList title="Goal details" items={details} />
          {typeSegments.length > 0 && (
            <SectionCard label="Balance by account type" flush padded>
              <AllocationBar legend="list" size="2" label="Balance by account type" segments={typeSegments} />
            </SectionCard>
          )}
          {goal.description && (
            <SectionCard label="Description" flush padded>
              <Text as="p" size="2" className="whitespace-pre-wrap">
                {goal.description}
              </Text>
            </SectionCard>
          )}
        </Grid>
      </PageStack>
    </PageContainer>
  );
};

export default GoalAnalysisPage;
