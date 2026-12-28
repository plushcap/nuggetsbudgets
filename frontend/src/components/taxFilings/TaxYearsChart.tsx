import React from 'react';
import { Box, Text } from '@radix-ui/themes';
import { ResponsiveBar, type BarCustomLayerProps } from '@nivo/bar';
import type { TaxFilingSummary } from '@nuggets/shared';
import { useChartTheme } from '../../hooks/useChartTheme';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { axisTicks, everyYear } from '../../utils/chartAxis';
import { moneyAxis } from '../../utils/moneyAxis';
import { federalRate, filedNet, ratePercent, refundWord } from '../../utils/taxFilings';
import ChartFigure from '../ChartFigure';
import ChartLegend from '../ChartLegend';
import { ChartTooltipBox } from '../reports/TrendChart';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';

/** One tax year: its net refund (below 0, owed) and its federal return's effective rate, null where not recorded. */
interface TaxYear {
  year: string;
  net: number | null;
  rate: number | null;
}
/** The bar's row: nivo draws none for a year without a net. */
type TaxYearBar = { year: string; net?: number };

const NARROW = '(max-width: 519px)';
const RATE_STEPS = [1, 2, 2.5, 5, 10, 20, 25, 50, 100];

/** The top of the rate's axis: a round step for each of the money axis' `intervals`, so one set of grid lines serves both. */
const rateTop = (highest: number, intervals: number): number => (RATE_STEPS.find((step) => step * intervals >= highest) ?? 100) * intervals;

const netWords = (net: number) => `${refundWord(net).toLowerCase()} ${ledgerMoney(Math.abs(net))}`;

/** The rate over the bars, on its own axis (0 at the plot's foot to `top`): a point at each year's middle, joined where the years are next to each other. */
const rateLayer = (years: readonly TaxYear[], top: number, color: string, fill: string) =>
  function RateLine({ xScale, innerHeight }: BarCustomLayerProps<TaxYearBar>) {
    const band = xScale as unknown as { (year: string): number; bandwidth: () => number };
    const points = years.map(({ year, rate }) => (rate === null ? null : { year, x: band(year) + band.bandwidth() / 2, y: innerHeight * (1 - rate / top) }));
    const path = points.map((point, at) => (point ? `${points[at - 1] ? 'L' : 'M'}${point.x},${point.y}` : '')).join('');
    return (
      <g pointerEvents="none">
        <path d={path} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" />
        {points.map((point) => point && <circle key={point.year} cx={point.x} cy={point.y} r={3.5} fill={fill} stroke={color} strokeWidth={2} />)}
      </g>
    );
  };

/** The sentence under the chart: the latest year's figures, and the years' biggest refund and amount owed. */
function yearsSummary(years: readonly TaxYear[]): string {
  const latest = years[years.length - 1];
  if (!latest) return 'No filed years yet.';
  const figures = [latest.net === null ? null : netWords(latest.net), latest.rate === null ? null : `a ${ratePercent(latest.rate)} federal rate`].filter(Boolean).join(', ');
  const nets = years.flatMap(({ year, net }) => (net === null ? [] : [{ year, net }])).sort((a, b) => a.net - b.net);
  const least = nets[0];
  const most = nets[nets.length - 1];
  const extremes = [
    most && most.net > 0 ? `most back ${ledgerMoney(most.net)} in ${most.year}` : null,
    least && least.net < 0 ? `most owed ${ledgerMoney(-least.net)} in ${least.year}` : null,
  ].filter(Boolean).join(', ');
  return `${latest.year}: ${figures}.${extremes ? ` ${extremes.charAt(0).toUpperCase()}${extremes.slice(1)}.` : ''}`;
}

/**
 * The Tax filings list's chart: each filed year's net refund, federal and state together, as a bar
 * (below the line when owed), and the federal return's effective tax rate as a line on the right
 * axis. Drawn once two years have one of the figures; a year between them without one is a gap.
 */
const TaxYearsChart: React.FC<{ filings: readonly TaxFilingSummary[] }> = ({ filings }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const recorded = new Map(filings.map((filing) => [filing.tax_year, { net: filedNet(filing), rate: federalRate(filing) }] as const).filter(([, { net, rate }]) => net !== null || rate !== null));
  if (recorded.size < 2) return null;
  const years: TaxYear[] = everyYear(Math.min(...recorded.keys()), Math.max(...recorded.keys())).map((year) => ({ year: String(year), ...(recorded.get(year) ?? { net: null, rate: null }) }));
  const nets = years.flatMap(({ net }) => (net === null ? [] : [net]));
  const rates = years.flatMap(({ rate }) => (rate === null ? [] : [rate]));
  const money = moneyAxis([0, ...nets], 5);
  const top = rateTop(Math.max(0, ...rates), money.tickValues.length - 1);
  const rateAt = (value: number) => ((value - money.min) / (money.max - money.min)) * top;
  const netColor = chart.series[0] ?? chart.accent;
  const rateColor = chart.series[1] ?? chart.accent;
  return (
    <ChartFigure
      card
      title="Refunds and tax rate by year"
      note="Bars below zero: owed"
      summary={yearsSummary(years)}
      columns={['Tax year', 'Net refund', 'Federal effective tax rate']}
      rows={years.map(({ year, net, rate }) => [year, <Money key="net" amount={net} fallback="—" tone="negative" />, ratePercent(rate)])}
      numericColumns={[1, 2]}
    >
      <Box height={narrow ? '260px' : '280px'}>
        <ResponsiveBar<TaxYearBar>
          data={years.map(({ year, net }) => ({ year, ...(net === null ? {} : { net }) }))}
          keys={['net']}
          indexBy="year"
          margin={{ top: 12, right: rates.length > 0 ? 48 : 12, bottom: 32, left: nets.length > 0 ? 60 : 12 }}
          padding={0.35}
          colors={[netColor]}
          valueScale={{ type: 'linear', min: money.min, max: money.max }}
          enableGridY
          gridYValues={money.tickValues}
          axisTop={null}
          axisRight={rates.length > 0 ? { tickSize: 0, tickPadding: 10, tickValues: money.tickValues, format: (value) => `${Number(rateAt(Number(value)).toFixed(1))}%` } : null}
          axisBottom={{ tickSize: 0, tickPadding: 8, tickValues: axisTicks(years.map(({ year }) => year), narrow ? 5 : 12) }}
          axisLeft={nets.length > 0 ? { tickSize: 0, tickPadding: 10, tickValues: money.tickValues, format: (value) => money.format(Number(value)) } : null}
          enableLabel={false}
          markers={[{ axis: 'y', value: 0, lineStyle: { stroke: chart.axis, strokeWidth: 1 } }]}
          layers={['grid', 'axes', 'bars', 'markers', rateLayer(years, top, rateColor, chart.panel)]}
          theme={chart.nivo}
          tooltip={({ indexValue, value }) => {
            const rate = recorded.get(Number(indexValue))?.rate ?? null;
            return (
              <ChartTooltipBox>
                <Text as="div" color="gray" className="note-text">
                  {indexValue}
                </Text>
                <Text as="div" size="2">
                  Net {netWords(Number(value))}
                </Text>
                {rate !== null && (
                  <Text as="div" size="2">
                    {ratePercent(rate)} federal rate
                  </Text>
                )}
              </ChartTooltipBox>
            );
          }}
        />
      </Box>
      <ChartLegend
        items={[
          ...(nets.length > 0 ? [{ label: 'Net refund, federal and state', color: netColor, swatch: true }] : []),
          ...(rates.length > 0 ? [{ label: 'Federal effective tax rate (right axis)', color: rateColor }] : []),
        ]}
      />
    </ChartFigure>
  );
};

export default TaxYearsChart;
