import React from 'react';
import { Box, Flex, Text } from '@radix-ui/themes';
import { ResponsiveLine } from '@nivo/line';

type LineMarker = NonNullable<React.ComponentProps<typeof ResponsiveLine>['markers']>[number];
import { ResponsiveBar, type BarCustomLayerProps } from '@nivo/bar';
import { MODEL_TAX_TREATMENTS, type ModelTaxTreatment, type ProjectionYear } from '@nuggets/shared';
import ChartFigure from '../ChartFigure';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { ChartTooltipBox, LineKey } from '../reports/TrendChart';
import { useChartTheme } from '../../hooks/useChartTheme';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { moneyAxis } from '../../utils/moneyAxis';
import { centsToAmount } from '../../utils/currency';
import { TREATMENT_SHORT, balanceSummaryText } from './retirementText';

/** A year the charts mark: a retirement, a Social Security claim, or a scenario's death. */
export interface YearMarker {
  year: number;
  label: string;
}

const NARROW = '(max-width: 519px)';

/** One label in every so many years along the bottom. */
const yearTicks = (years: readonly number[], room: number): string[] => {
  const every = Math.max(1, Math.ceil(years.length / room));
  return years.filter((_, at) => at % every === 0).map(String);
};

/** The treatments that hold money in some year, in the order the legend lists them. */
const heldTreatments = (years: readonly ProjectionYear[]): ModelTaxTreatment[] =>
  MODEL_TAX_TREATMENTS.filter((t) => years.some((y) => y.balances[t] > 0));

const Legend: React.FC<{ items: { label: string; color: string; dashed?: boolean; swatch?: boolean }[] }> = ({ items }) => (
  <Flex gap="4" wrap="wrap" mt="2" aria-hidden="true">
    {items.map((item) => (
      <Flex key={item.label} align="center" gap="2">
        {item.swatch ? (
          <svg width="12" height="12" viewBox="0 0 12 12" className="shrink-0">
            <rect width="12" height="12" rx="2" fill={item.color} />
          </svg>
        ) : (
          <LineKey color={item.color} {...(item.dashed ? { dashed: true } : {})} />
        )}
        <Text size="1" color="gray">
          {item.label}
        </Text>
      </Flex>
    ))}
  </Flex>
);

interface BurnDownProps {
  years: readonly ProjectionYear[];
  markers: readonly YearMarker[];
}

/**
 * The balances by tax treatment, stacked, year by year (today's dollars), with a line at each
 * retirement and Social Security claim: how the savings build while the household works and are
 * drawn down after.
 */
export const BurnDownChart: React.FC<BurnDownProps> = ({ years, markers }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const treatments = heldTreatments(years);
  const colorOf = (t: ModelTaxTreatment) => chart.series[MODEL_TAX_TREATMENTS.indexOf(t) % chart.series.length] ?? chart.accent;
  const data = treatments.map((t) => ({
    id: TREATMENT_SHORT[t],
    color: colorOf(t),
    data: years.map((y) => ({ x: String(y.year), y: centsToAmount(y.balances[t]) })),
  }));
  const axis = moneyAxis([0, ...years.map((y) => centsToAmount(y.total_balance_cents))], 4);
  const first = years[0];
  const last = years[years.length - 1];
  const peak = years.reduce<ProjectionYear | undefined>((best, y) => (!best || y.total_balance_cents > best.total_balance_cents ? y : best), undefined);
  const chartMarkers: LineMarker[] = markers
    .filter((m) => years.some((y) => y.year === m.year))
    .map((m) => ({
      axis: 'x' as const,
      value: String(m.year),
      legend: m.label,
      legendOrientation: 'vertical' as const,
      // lint:guard colour: the chart theme's axis colour, resolved for nivo.
      lineStyle: { stroke: chart.axis, strokeWidth: 1, strokeDasharray: '4 4' },
      // lint:guard colour: the chart theme's text colour, resolved for nivo.
      textStyle: { fill: chart.text, fontSize: 11 },
    }));

  return (
    <ChartFigure
      card
      title="Savings by tax treatment"
      summary={
        first && last && peak
          ? balanceSummaryText(
              { year: first.year, total: ledgerMoney(centsToAmount(first.total_balance_cents)) },
              { year: peak.year, total: ledgerMoney(centsToAmount(peak.total_balance_cents)) },
              { year: last.year, total: ledgerMoney(centsToAmount(last.total_balance_cents)) },
            )
          : 'No years to show.'
      }
      note="Today’s dollars, at each year’s end"
      columns={['Year', ...treatments.map((t) => TREATMENT_SHORT[t]), 'Total']}
      rows={years.map((y) => [String(y.year), ...treatments.map((t) => <Money key={t} amount={centsToAmount(y.balances[t])} />), <Money key="total" amount={centsToAmount(y.total_balance_cents)} />])}
    >
      <Box height="300px">
        <ResponsiveLine
          data={data}
          margin={{ top: 16, right: narrow ? 16 : 28, bottom: 30, left: narrow ? 52 : 64 }}
          xScale={{ type: 'point' }}
          yScale={{ type: 'linear', min: axis.min, max: axis.max, stacked: true, nice: false }}
          colors={data.map((d) => d.color)}
          enableArea
          areaOpacity={0.55}
          lineWidth={1.5}
          enablePoints={false}
          enableGridX={false}
          gridYValues={axis.tickValues}
          axisTop={null}
          axisRight={null}
          axisBottom={{ tickSize: 0, tickPadding: 10, tickValues: yearTicks(years.map((y) => y.year), narrow ? 4 : 9) }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: axis.tickValues, format: (value: number | string) => axis.format(Number(value)) }}
          markers={chartMarkers}
          enableSlices="x"
          sliceTooltip={({ slice }) => (
            <ChartTooltipBox>
              <Text as="div" color="gray" className="note-text">
                {String(slice.points[0]?.data.x ?? '')}
              </Text>
              {[...slice.points].reverse().map((point) => (
                <Flex key={point.id} justify="between" gap="4">
                  <Text size="2">{String(point.seriesId)}</Text>
                  <Text size="2" weight="bold" className="tabular-nums">
                    {ledgerMoney(Number(point.data.y))}
                  </Text>
                </Flex>
              ))}
            </ChartTooltipBox>
          )}
          theme={chart.nivo}
        />
      </Box>
      <Legend items={data.map((d) => ({ label: String(d.id), color: d.color, swatch: true }))} />
    </ChartFigure>
  );
};

/** Social Security in two parts: each person's own benefit, and the spousal and survivor top-ups on it. */
const INCOME_KEYS = ['Salary', 'Social Security', 'Spousal & survivor SS', 'Pensions & annuities', 'Other income', 'From savings'] as const;
type IncomeKey = (typeof INCOME_KEYS)[number];
type IncomeBar = Record<IncomeKey, number> & { year: string; essentialSpending: number; allSpending: number };

/** A line over the bars: essential, then total spending, a point at each year's middle. */
const spendingLines = (essentialColor: string, totalColor: string) =>
  function SpendingLines({ bars, xScale, yScale }: BarCustomLayerProps<IncomeBar>) {
    const byYear = new Map<string, IncomeBar>();
    for (const bar of bars) byYear.set(String(bar.data.indexValue), bar.data.data);
    const step = (xScale as unknown as { bandwidth: () => number }).bandwidth?.() ?? 0;
    const x = (year: string) => Number((xScale as unknown as (v: string) => number)(year)) + step / 2;
    const y = (v: number) => Number((yScale as unknown as (v: number) => number)(v));
    const path = (key: 'essentialSpending' | 'allSpending') =>
      [...byYear.entries()].map(([year, d], at) => `${at === 0 ? 'M' : 'L'}${x(year)},${y(d[key])}`).join(' ');
    return (
      <g>
        <path d={path('allSpending')} fill="none" stroke={totalColor} strokeWidth={2} />
        <path d={path('essentialSpending')} fill="none" stroke={essentialColor} strokeWidth={2} strokeDasharray="5 4" />
      </g>
    );
  };

/** Each year's income by source, stacked, with what is drawn from savings, against the spending lines. */
export const IncomeSpendingChart: React.FC<{ years: readonly ProjectionYear[] }> = ({ years }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const data: IncomeBar[] = years.map((y) => ({
    year: String(y.year),
    Salary: centsToAmount(y.income.salary_cents),
    'Social Security': centsToAmount(y.social_security_by_person.reduce((sum, p) => sum + p.own_cents, 0)),
    'Spousal & survivor SS': centsToAmount(y.social_security_by_person.reduce((sum, p) => sum + p.spousal_cents + p.survivor_cents, 0)),
    'Pensions & annuities': centsToAmount(y.income.pension_annuity_cents),
    'Other income': centsToAmount(y.income.other_cents),
    'From savings': centsToAmount(y.withdrawals_total_cents),
    essentialSpending: centsToAmount(y.spending.essential_cents),
    allSpending: centsToAmount(y.spending.total_cents),
  }));
  const keys = INCOME_KEYS.filter((key) => data.some((d) => d[key] > 0));
  const colors = keys.map((key) => chart.series[INCOME_KEYS.indexOf(key) + 1] ?? chart.accent);
  const axis = moneyAxis([0, ...data.map((d) => Math.max(d.allSpending, keys.reduce((s, k) => s + d[k], 0)))], 4);
  const ticks = new Set(yearTicks(years.map((y) => y.year), narrow ? 4 : 9));
  const retired = years.find((y) => y.income.salary_cents === 0 && y.withdrawals_total_cents > 0);
  return (
    <ChartFigure
      card
      title="Income and spending by year"
      summary={
        retired
          ? `From ${retired.year} the savings make up what income doesn’t cover: ${ledgerMoney(centsToAmount(retired.withdrawals_total_cents))} that year.`
          : 'Income covers spending in every year, without drawing on savings.'
      }
      note="Bars: income and withdrawals · lines: spending"
      columns={['Year', ...keys, 'Essential spending', 'All spending']}
      rows={data.map((d) => [d.year, ...keys.map((k) => <Money key={k} amount={d[k]} />), <Money key="e" amount={d.essentialSpending} />, <Money key="t" amount={d.allSpending} />])}
    >
      <Box height="300px">
        <ResponsiveBar<IncomeBar>
          data={data}
          keys={[...keys]}
          indexBy="year"
          margin={{ top: 16, right: 12, bottom: 30, left: narrow ? 52 : 64 }}
          padding={0.2}
          colors={colors}
          valueScale={{ type: 'linear', min: axis.min, max: axis.max }}
          enableGridY
          gridYValues={axis.tickValues}
          axisTop={null}
          axisRight={null}
          axisBottom={{ tickSize: 0, tickPadding: 8, format: (value) => (ticks.has(String(value)) ? String(value) : '') }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: axis.tickValues, format: (value) => axis.format(Number(value)) }}
          enableLabel={false}
          layers={['grid', 'axes', 'bars', spendingLines(chart.warning, chart.textStrong), 'markers', 'legends']}
          theme={chart.nivo}
          tooltip={({ id, value, indexValue, data: d }) => (
            <ChartTooltipBox>
              <Text as="div" color="gray" className="note-text">
                {indexValue}
              </Text>
              <Text as="div" size="2">
                {id}: {ledgerMoney(Number(value))}
              </Text>
              <Text as="div" size="2">
                Spending: {ledgerMoney(d.allSpending)} ({ledgerMoney(d.essentialSpending)} essential)
              </Text>
            </ChartTooltipBox>
          )}
        />
      </Box>
      <Legend
        items={[
          ...keys.map((key, at) => ({ label: key, color: colors[at] ?? chart.accent, swatch: true })),
          { label: 'All spending', color: chart.textStrong },
          { label: 'Essential spending', color: chart.warning, dashed: true },
        ]}
      />
    </ChartFigure>
  );
};

/** The total balance of the plan shown against another's, year by year. */
export const balanceSeries = (years: readonly ProjectionYear[]) => years.map((y) => ({ x: String(y.year), y: centsToAmount(y.total_balance_cents) }));
