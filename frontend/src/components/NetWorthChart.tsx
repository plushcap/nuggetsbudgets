import React, { useMemo } from 'react';
import { Flex, Text } from '@radix-ui/themes';
import type { NetWorthHistoryPoint } from '../services/api/networth';
import { useChartTheme } from '../hooks/useChartTheme';
import { formatCalendarDate } from '../utils/dateUtils';
import ChartFigure from './ChartFigure';
import EmptyState from './EmptyState';
import SectionCard from './SectionCard';
import { Money, ledgerMoney } from './LedgerMoneyFormat';
import TrendChart, { LineKey } from './reports/TrendChart';

export type NetWorthPeriod = 'day' | 'week' | 'month' | 'year';

/** One step of the history, oldest first, as the chart and the table under it both show it. */
export interface NetWorthStep {
  /** The step's first day ('YYYY-MM-DD'): a day, a week's Monday, a month's or a year's first. */
  date: string;
  /** How the step reads: "Oct 19", "Nov 2026", "2026". */
  label: string;
  assets: number;
  liabilities: number;
  netWorth: number;
}

/** How a step of each period reads. A week is named by its first day; with the year once the range passes one. */
const stepLabel = (date: string, period: NetWorthPeriod, limit: number): string => {
  // snapshot_date is a calendar day: formatted on its own day, not as midnight UTC.
  switch (period) {
    case 'year':
      return formatCalendarDate(date, 'en-US', { year: 'numeric' });
    case 'month':
      return formatCalendarDate(date, 'en-US', { month: 'short', year: 'numeric' });
    case 'week':
      return formatCalendarDate(date, 'en-US', limit > 52 ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
    default:
      return formatCalendarDate(date, 'en-US', limit > 365 ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
  }
};

/**
 * The history as the API answers it (GET /net-worth/history: newest first), as steps oldest
 * first with their labels.
 */
export function netWorthSteps(history: readonly NetWorthHistoryPoint[], period: NetWorthPeriod, limit: number): NetWorthStep[] {
  return history
    .map((point) => ({
      date: point.snapshot_date,
      label: stepLabel(point.snapshot_date, period, limit),
      assets: point.total_assets,
      liabilities: point.total_liabilities,
      netWorth: point.net_worth,
    }))
    .reverse();
}

/** "days", "weeks"…: what the history is counted in. */
export const PERIOD_PLURALS: Record<NetWorthPeriod, string> = {
  day: 'days',
  week: 'weeks',
  month: 'months',
  year: 'years',
};

interface NetWorthChartProps {
  /** GET /net-worth/history's points for `period` and `limit`, newest first. */
  history: readonly NetWorthHistoryPoint[];
  period: NetWorthPeriod;
  limit: number;
  /** Draw total assets as a dashed line beside net worth. Default: yes. */
  showAssets?: boolean;
  height?: number;
}

// A line needs two points: with none nivo renders <path d="null"> (a console
// error per path), with one a zero-length line.
const MIN_CHART_POINTS = 2;

const TITLE = 'Net worth over time';

/**
 * Net worth over the chosen range, as a card: net worth as the solid line over a tinted area,
 * total assets dashed beside it, and the same numbers as a table behind "Show data". With
 * fewer than two steps it says so in place of the chart.
 */
const NetWorthChart: React.FC<NetWorthChartProps> = ({ history, period, limit, showAssets = true, height = 260 }) => {
  const chart = useChartTheme();
  const steps = useMemo(() => netWorthSteps(history, period, limit), [history, period, limit]);
  const first = steps[0];
  const last = steps[steps.length - 1];

  if (steps.length < MIN_CHART_POINTS || !first || !last) {
    return (
      <SectionCard label={TITLE} flush padded>
        <EmptyState
          bare
          compact
          level="none"
          title="Not enough history to chart yet."
          description={`This view needs net worth from at least two different ${PERIOD_PLURALS[period]}. Net worth is recorded each day your balances change.`}
        />
      </SectionCard>
    );
  }

  const series = [
    { id: 'Net worth', data: steps.map((step) => ({ x: step.label, y: step.netWorth })) },
    ...(showAssets ? [{ id: 'Assets', dashed: true, data: steps.map((step) => ({ x: step.label, y: step.assets })) }] : []),
  ];

  return (
    <ChartFigure
      card
      title={TITLE}
      note={
        <Flex as="span" align="center" gapX="4" gapY="1" wrap="wrap" justify="end">
          <Flex as="span" align="center" gap="2">
            <LineKey color={chart.series[0] ?? chart.accent} />
            <Text as="span">Net worth</Text>
          </Flex>
          {showAssets && (
            <Flex as="span" align="center" gap="2">
              <LineKey color={chart.series[1] ?? chart.accent} dashed />
              <Text as="span">Assets</Text>
            </Flex>
          )}
        </Flex>
      }
      summary={`${ledgerMoney(first.netWorth)} on ${first.label}, ${ledgerMoney(last.netWorth)} on ${last.label}; ${steps.length} points.`}
      columns={['Date', 'Net worth', 'Assets']}
      rows={steps.map((step) => [
        step.label,
        <Money key="net" amount={step.netWorth} tone="negative" />,
        <Money key="assets" amount={step.assets} />,
      ])}
    >
      <TrendChart series={series} height={height} />
    </ChartFigure>
  );
};

export default NetWorthChart;
