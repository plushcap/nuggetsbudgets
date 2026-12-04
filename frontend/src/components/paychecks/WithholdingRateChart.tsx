import React from 'react';
import { Box, Text } from '@radix-ui/themes';
import { ResponsiveLine } from '@nivo/line';
import { amountCents, type W2SummaryYear } from '@nuggets/shared';
import { useChartTheme } from '../../hooks/useChartTheme';
import ChartFigure from '../ChartFigure';
import { ChartTooltipBox } from '../reports/TrendChart';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';

/**
 * The W-2s tab's chart: federal tax withheld as a share of wages (box 2 ÷ box 1), tax year by tax
 * year (GET /w2s/summary). A W-2 with wages and no federal tax is most often one entered with its
 * wages alone, so the rate reads the W-2s that show federal tax, and a year with none of them is a
 * gap in the line, never 0%. So is a year with no W-2 between the first and the last.
 */

/** One point of the line: a tax year and its rate, in percent to one decimal, or null for a gap. */
export interface RatePoint {
  year: number;
  rate: number | null;
  /** The year's figures, for the tooltip and the data table; null for a year with no W-2. */
  figures: W2SummaryYear | null;
}

/** Box 2 as a percentage of box 1 of the W-2s that show federal tax, to one decimal; null when there are none. */
export const withholdingRate = (year: W2SummaryYear): number | null => {
  const wages = amountCents(year.wages_with_federal_tax);
  return wages > 0 ? Math.round((amountCents(year.federal_income_tax) / wages) * 1000) / 10 : null;
};

/** Every tax year from the first W-2's to the last's, each with its rate (null for a gap). */
export function ratePoints(years: readonly W2SummaryYear[]): RatePoint[] {
  const first = years[0];
  const last = years[years.length - 1];
  if (!first || !last) return [];
  const byYear = new Map(years.map((year) => [year.tax_year, year]));
  return Array.from({ length: last.tax_year - first.tax_year + 1 }, (_, at) => {
    const year = first.tax_year + at;
    const figures = byYear.get(year) ?? null;
    return { year, rate: figures ? withholdingRate(figures) : null, figures };
  });
}

/** The sentence under the chart: the first and last rates, and the years whose W-2s show no federal tax. */
export function rateSummary(points: readonly RatePoint[]): string {
  const rated = points.filter((point) => point.rate !== null);
  const first = rated[0];
  const last = rated[rated.length - 1];
  if (!first || !last) return 'No W-2 shows federal tax withheld.';
  const unrated = points.filter((point) => point.figures !== null && point.rate === null).map((point) => point.year);
  const range = first === last ? `${first.rate}% in ${first.year}.` : `${first.rate}% in ${first.year}, ${last.rate}% in ${last.year}.`;
  return unrated.length === 0 ? range : `${range} Left out, as their W-2s show wages and no federal tax: ${unrated.join(', ')}.`;
}

const percent = (rate: number | null) => (rate === null ? '—' : `${rate}%`);

const WithholdingRateChart: React.FC<{ years: readonly W2SummaryYear[] }> = ({ years }) => {
  const chart = useChartTheme();
  const points = ratePoints(years);
  const byYear = new Map(points.map((point) => [String(point.year), point]));
  const highest = Math.max(0, ...points.map((point) => point.rate ?? 0));
  // Up to the next 5% past the highest rate, at least 25%, so a year's change reads at its size.
  const top = Math.max(25, Math.ceil(highest / 5) * 5);
  return (
    <ChartFigure
      card
      title="Federal tax withheld, % of wages"
      note="Box 2 ÷ box 1, every tax year"
      summary={rateSummary(points)}
      columns={['Tax year', 'Wages (box 1)', 'Federal tax (box 2)', 'Wages showing federal tax', 'Withheld']}
      rows={points
        .filter((point) => point.figures !== null)
        .map((point) => [
          String(point.year),
          <Money key="wages" amount={point.figures?.wages ?? null} />,
          <Money key="federal" amount={point.figures?.federal_income_tax ?? null} />,
          <Money key="counted" amount={point.figures?.wages_with_federal_tax ?? null} />,
          percent(point.rate),
        ])}
      numericColumns={[1, 2, 3, 4]}
    >
      <Box height="240px">
        <ResponsiveLine
          data={[{ id: 'withheld', data: points.map((point) => ({ x: String(point.year), y: point.rate })) }]}
          margin={{ top: 12, right: 16, bottom: 32, left: 48 }}
          xScale={{ type: 'point' }}
          yScale={{ type: 'linear', min: 0, max: top }}
          colors={[chart.accent]}
          lineWidth={2}
          pointSize={8}
          pointColor={chart.accent}
          pointBorderWidth={2}
          pointBorderColor={chart.panel}
          enableGridX={false}
          gridYValues={5}
          axisTop={null}
          axisRight={null}
          axisBottom={{ tickSize: 0, tickPadding: 8, tickValues: points.filter((_, at) => at % Math.max(1, Math.ceil(points.length / 12)) === 0).map((point) => String(point.year)) }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 5, format: (value) => `${Number(value)}%` }}
          useMesh
          theme={chart.nivo}
          tooltip={({ point }) => {
            const at = byYear.get(String(point.data.x));
            return (
              <ChartTooltipBox>
                <Text as="div" size="2" className="whitespace-nowrap">
                  {String(point.data.x)} · {percent(at?.rate ?? null)}
                  {at?.figures && ` · ${ledgerMoney(at.figures.federal_income_tax)} of ${ledgerMoney(at.figures.wages_with_federal_tax)}`}
                </Text>
              </ChartTooltipBox>
            );
          }}
        />
      </Box>
    </ChartFigure>
  );
};

export default WithholdingRateChart;
