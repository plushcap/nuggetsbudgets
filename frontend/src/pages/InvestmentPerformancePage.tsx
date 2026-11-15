import React from 'react';
import { Flex, Text } from '@radix-ui/themes';
import type { PerformanceResult, ValueSeriesPoint } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import FilterBar, { FilterChoice } from '../components/FilterBar';
import StatBand, { Stat } from '../components/StatBand';
import ChartFigure from '../components/ChartFigure';
import InfoPopover from '../components/InfoPopover';
import Notice from '../components/Notice';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import type { TextTone } from '../components/displayTones';
import PortfolioLineChart, { type ChartLevel, type ChartLine, type ChartPoint } from '../components/investments/PortfolioLineChart';
import { CHART_RANGES, rangeStart, useChartRange } from '../components/investments/chartDates';
import { GAP_DAYS, valueLine } from '../components/investments/valueSeries';
import { DAY_FORMAT } from '../components/investments/reportFigures';
import { usePerformanceQuery, useValueSeriesQuery } from '../hooks/queries/investments';
import { centsOf, centsToAmount } from '../utils/currency';
import { calendarDaysBetween, formatCalendarDate, isCalendarDateInRange, todayLocal } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';

/** A return (0.094) as "+9.40%"; one that couldn't be worked out is a dash. */
const returnText = (rate: number | null): string => (rate == null ? '—' : `${rate > 0 ? '+' : ''}${(rate * 100).toFixed(2)}%`);
/** A gain green, a loss red; nothing either way keeps the surface's ink. */
const signTone = (figure: number | null): TextTone => (figure == null || figure === 0 ? 'ink' : figure > 0 ? 'green' : 'red');
const dayText = (day: string) => formatCalendarDate(day, undefined, DAY_FORMAT);

/**
 * The chart's lines. Money in is the running total of what was paid in less what was taken
 * out, level between one contribution and the next. Value is the portfolio's recorded daily
 * values where the price sync has kept them, ending at its value today; without any, today's
 * value is all that is known of it, drawn as a level across the chart.
 */
function chartLines(data: PerformanceResult, recorded: readonly ValueSeriesPoint[]): { lines: ChartLine[]; level?: ChartLevel } {
  const moneyIn: ChartPoint[] = [
    { date: data.start_date, value: data.begin_value },
    ...data.timeline.map((step) => ({ date: step.date, value: step.net_invested })),
    { date: data.end_date, value: data.net_invested },
  ];
  const values = valueLine(recorded.filter((day) => isCalendarDateInRange(day.snapshot_date, data.start_date, data.end_date))).points;
  if (values.length === 0) {
    return {
      lines: [{ id: 'Money in', points: moneyIn, look: 'dashed', step: true, wash: true }],
      level: { value: data.current_value, label: 'Value today' },
    };
  }
  // Today's value ends the line, unless the last recorded one is from too long ago to join it to.
  const last = values[values.length - 1];
  if (last && last.date < data.end_date) {
    values.push({ date: data.end_date, value: data.current_value, ...(calendarDaysBetween(last.date, data.end_date) > GAP_DAYS ? { gap: true } : {}) });
  }
  return {
    lines: [
      { id: 'Value', points: values, wash: true },
      { id: 'Money in', points: moneyIn, look: 'dashed', step: true },
    ],
  };
}

const InvestmentPerformancePage: React.FC = () => {
  const [range, setRange] = useChartRange('all');
  const startDate = rangeStart(range, todayLocal());
  const performanceQuery = usePerformanceQuery(undefined, startDate ? { start_date: startDate } : {});
  // The recorded daily values draw the value line; the page reads the same without them.
  const { data: valueSeries } = useValueSeriesQuery(startDate);
  const data = performanceQuery.data;

  if (performanceQuery.isError) {
    return (
      <PageContainer>
        <LoadError
          title="Performance didn't load"
          message="The portfolio's returns didn't load. Nothing has changed; try again."
          error={performanceQuery.error}
          onRetry={() => void performanceQuery.refetch()}
          retrying={performanceQuery.isFetching}
        />
      </PageContainer>
    );
  }

  const growth = data ? centsToAmount(centsOf(data.current_value) - centsOf(data.net_invested)) : 0;
  const chart = data ? chartLines(data, valueSeries?.series ?? EMPTY_LIST) : null;
  const drawn = chart ? chart.lines.some((line) => line.id === 'Value') : false;

  return (
    <PageContainer>
      <PageHeader eyebrow="Investments · Performance" title="Performance" subtitle="Money-weighted and time-weighted returns." />
      <PageStack>
        <InvestmentsTabs />
        <FilterBar
          label="Period"
          actions={
            data ? (
              <Text color="gray" className="note-text">
                {dayText(data.start_date)} to {dayText(data.end_date)}
              </Text>
            ) : undefined
          }
        >
          <FilterChoice label="Period" value={range} onValueChange={setRange} options={CHART_RANGES} />
        </FilterBar>
        {performanceQuery.isLoading ? (
          <PageLoader label="Computing performance…" />
        ) : !data ? (
          <EmptyState title="No performance data" description="Returns appear here once the ledger has investment activity." />
        ) : (
          <>
            {data.unpriced_securities > 0 && (
              <Notice tone="warn" title="Returns can't be worked out yet">
                {data.note}
              </Notice>
            )}
            <StatBand label="Returns">
              <Stat
                lead
                label={
                  <Flex as="span" align="center" gap="2">
                    IRR (money-weighted)
                    <InfoPopover label="About IRR">
                      The internal rate of return: the yearly rate at which the money you put in, counted from the day each
                      amount went in, grew to today&apos;s value. Money added early counts for longer, so it reflects your
                      timing as well as the investments.
                    </InfoPopover>
                  </Flex>
                }
                value={returnText(data.irr)}
                tone={signTone(data.irr)}
                note="Your yearly return, counting when each dollar went in."
              />
              <Stat
                label={
                  <Flex as="span" align="center" gap="2">
                    TWR (time-weighted)
                    <InfoPopover label="About TWR">
                      The time-weighted return over the period (Modified Dietz): what the investments returned with the
                      effect of your deposits and withdrawals taken out. It measures the investments, not when you added
                      money. Both returns are before standalone fees.
                    </InfoPopover>
                  </Flex>
                }
                value={returnText(data.twr)}
                tone={signTone(data.twr)}
                note="The investments' own return, whatever you added or took out."
              />
              <Stat label="Growth" value={<Money amount={growth} plusSign />} tone={signTone(growth)} note="Value minus money in" />
            </StatBand>

            {chart && data.timeline.length === 0 && !drawn ? (
              <EmptyState title="No contributions recorded yet" description="Buys, sales and dividends in this period appear here as money in and out." />
            ) : (
              chart && (
                <ChartFigure
                  card
                  title="Invested vs current value"
                  note={drawn ? 'Solid = value, dashed = money in' : 'Solid = value today, dashed = money in'}
                  summary={`${ledgerMoney(data.net_invested)} of money in; worth ${ledgerMoney(data.current_value)} on ${dayText(data.end_date)}.`}
                  columns={['Line', 'Day', 'Amount']}
                  rows={chart.lines.flatMap((line) =>
                    line.points.map((point) => [line.id, dayText(point.date), <Money key="amount" amount={point.value} tone="negative" />]),
                  )}
                >
                  <PortfolioLineChart lines={chart.lines} level={chart.level} />
                </ChartFigure>
              )
            )}

            <StatBand surface="card" label="The period in figures">
              <Stat label="Current value" value={<Money amount={data.current_value} />} note={`On ${dayText(data.end_date)}`} />
              <Stat
                label="Money in"
                value={<Money amount={data.net_invested} tone="negative" />}
                note={
                  <>
                    {data.begin_value !== 0 && (
                      <>
                        <Money amount={data.begin_value} /> at the start,{' '}
                      </>
                    )}
                    <Money amount={data.total_contributed} /> in, <Money amount={data.total_distributed} /> out
                  </>
                }
              />
              <Stat
                label="Total return"
                value={returnText(data.total_return)}
                tone={signTone(data.total_return)}
                note={data.annualized_return == null ? 'Growth as a share of money in' : `${returnText(data.annualized_return)} a year`}
              />
              <Stat label="Fees" value={<Money amount={data.total_fees} />} note="Standalone fees; the returns are before them" />
            </StatBand>
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentPerformancePage;
