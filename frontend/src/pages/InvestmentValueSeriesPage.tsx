import React from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import FilterBar, { FilterChoice } from '../components/FilterBar';
import ChartFigure from '../components/ChartFigure';
import Notice from '../components/Notice';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import PortfolioLineChart, { type ChartLine } from '../components/investments/PortfolioLineChart';
import { CHART_RANGES, rangeStart, useChartRange } from '../components/investments/chartDates';
import { GAP_DAYS, valueLine } from '../components/investments/valueSeries';
import { counted } from '../components/investments/reportFigures';
import { useValueSeriesQuery } from '../hooks/queries/investments';
import { MEDIUM_DATE, formatCalendarDate, todayLocal } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';

const dayText = (day: string) => formatCalendarDate(day, undefined, MEDIUM_DATE);

/**
 * Equity curve — the daily mark-to-market portfolio value series. Snapshots are
 * produced by the scheduled/manual price sync, so the curve is forward-only (it
 * grows from when sync was first enabled).
 */
const InvestmentValueSeriesPage: React.FC = () => {
  const [range, setRange] = useChartRange('3m');
  const valuesQuery = useValueSeriesQuery(rangeStart(range, todayLocal()));
  const points = valuesQuery.data?.series ?? EMPTY_LIST;
  // A range with nothing in it: is there any history at all? Asked only then.
  const emptyRange = range !== 'all' && valuesQuery.isSuccess && points.length === 0;
  const historyQuery = useValueSeriesQuery(undefined, { enabled: emptyRange });
  const hasHistory = (historyQuery.data?.series.length ?? 0) > 0;
  // The first and last points, for the summary; both are missing when there are none.
  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];

  if (valuesQuery.isError) {
    return (
      <PageContainer>
        <LoadError
          title="Value history didn't load"
          message="The portfolio's daily values didn't load. Nothing has changed; try again."
          error={valuesQuery.error}
          onRetry={() => void valuesQuery.refetch()}
          retrying={valuesQuery.isFetching}
        />
      </PageContainer>
    );
  }

  const value = valueLine(points);
  // A day with no basis recorded has no point on that line, rather than one at zero.
  const basis = points.flatMap((day) => (day.cost_basis == null ? [] : [{ date: day.snapshot_date, value: day.cost_basis }]));
  const lines: ChartLine[] = [
    { id: 'Value', points: value.points, wash: true },
    { id: 'Cost basis', points: basis, look: 'dashed' },
  ];
  const staleDays = points.filter((day) => day.stale_securities > 0).length;
  const longestGap = [...value.gaps].sort((a, b) => b.days - a.days)[0];

  return (
    <PageContainer>
      <PageHeader eyebrow="Investments · Value" title="Value over time" subtitle="Daily portfolio value at market prices." />
      <PageStack>
        <InvestmentsTabs />
        <FilterBar label="Range">
          <FilterChoice label="Range" value={range} onValueChange={setRange} options={CHART_RANGES} />
        </FilterBar>
        {valuesQuery.isLoading || (emptyRange && historyQuery.isLoading) ? (
          <PageLoader label="Loading value history…" />
        ) : !firstPoint || !lastPoint ? (
          !hasHistory ? (
            <EmptyState
              title="No value history yet"
              description="Enable scheduled price sync (Organization settings) — a portfolio value snapshot is recorded each day, and the curve builds from there. You can also trigger a run manually to capture today."
              action={
                <Button asChild variant="soft" color="gray">
                  <Link to="/settings/price-sync">Open price sync</Link>
                </Button>
              }
            />
          ) : (
            <EmptyState
              title="No values recorded in this range"
              description="A value is recorded each day the price sync runs. Choose a longer range to see earlier ones."
              action={
                <Button variant="soft" color="gray" onClick={() => setRange('all')}>
                  Show all
                </Button>
              }
            />
          )
        ) : (
          <>
            {staleDays > 0 && (
              <Notice tone="warn" title="Some days are estimates">
                {counted(staleDays, 'day includes', 'days include')} positions valued on a carried-forward (stale) close — e.g. non-trading
                days or missing prices. Those points are estimates.
              </Notice>
            )}
            {longestGap && (
              <Notice tone="info" title="Days without a recorded value">
                {value.gaps.length === 1
                  ? `No value was recorded between ${dayText(longestGap.from)} and ${dayText(longestGap.to)}.`
                  : `${value.gaps.length} stretches of more than ${GAP_DAYS} days have no recorded value, the longest between ${dayText(longestGap.from)} and ${dayText(longestGap.to)}.`}{' '}
                The line stops there instead of guessing.
              </Notice>
            )}
            <ChartFigure
              card
              title="Portfolio value"
              note={basis.length > 0 ? 'Daily close · solid = value, dashed = cost basis' : 'Daily close'}
              summary={`${ledgerMoney(firstPoint.total_value)} on ${dayText(firstPoint.snapshot_date)}, ${ledgerMoney(lastPoint.total_value)} on ${dayText(lastPoint.snapshot_date)}; ${counted(points.length, 'day', 'days')}.`}
              columns={['Day', 'Value', 'Cost basis', 'On an earlier close']}
              numericColumns={[1, 2, 3]}
              rows={points.map((day) => [
                dayText(day.snapshot_date),
                <Money key="value" amount={day.total_value} tone="negative" />,
                <Money key="basis" amount={day.cost_basis} />,
                day.stale_securities > 0 ? counted(day.stale_securities, 'holding', 'holdings') : '—',
              ])}
            >
              <PortfolioLineChart lines={lines} />
            </ChartFigure>
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentValueSeriesPage;
