import React from 'react';
import { Box } from '@radix-ui/themes';
import { ResponsiveLine } from '@nivo/line';
import { amountCents, type W2SummaryYear } from '@nuggets/shared';
import { useChartTheme } from '../../hooks/useChartTheme';
import { axisTicks, everyYear } from '../../utils/chartAxis';
import ChartFigure from '../ChartFigure';
import { ChartTooltipBox } from '../reports/TrendChart';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';

/**
 * The W-2s tab's chart: federal tax withheld as a share of wages (box 2 ÷ box 1), tax year by tax
 * year (GET /w2s/summary), drawn once two years have a rate. A W-2 with wages and no federal tax
 * is most often one entered with its wages alone, so the rate reads the W-2s that show federal
 * tax, and a year with none of them is a gap in the line, never 0%. So is a year with no W-2
 * between the first and the last.
 */

/** Box 2 as a percentage of box 1 of the W-2s that show federal tax, to one decimal; null when there are none. */
const withholdingRate = (year: W2SummaryYear): number | null => {
  const wages = amountCents(year.wages_with_federal_tax);
  return wages > 0 ? Math.round((amountCents(year.federal_income_tax) / wages) * 1000) / 10 : null;
};

const percent = (rate: number | null) => (rate === null ? '—' : `${rate}%`);

const WithholdingRateChart: React.FC<{ years: readonly W2SummaryYear[] }> = ({ years }) => {
  const chart = useChartTheme();
  const figuresOf = new Map(years.map((year) => [year.tax_year, year]));
  const rateOf = (taxYear: number) => {
    const figures = figuresOf.get(taxYear);
    return figures ? withholdingRate(figures) : null;
  };
  const rated = years.filter((year) => rateOf(year.tax_year) !== null);
  const first = rated[0];
  const last = rated[rated.length - 1];
  if (!first || !last || first === last) return null;
  // Every tax year from the first W-2's to the last's: a year without a rate is a gap.
  const points = everyYear(years[0]?.tax_year ?? first.tax_year, years[years.length - 1]?.tax_year ?? last.tax_year).map((year) => ({
    x: String(year),
    y: rateOf(year),
  }));
  const unrated = years.filter((year) => rateOf(year.tax_year) === null).map((year) => year.tax_year);
  const summary = `${rateOf(first.tax_year)}% in ${first.tax_year}, ${rateOf(last.tax_year)}% in ${last.tax_year}.${unrated.length > 0 ? ` No rate for ${unrated.join(', ')}: no W-2 there shows both wages and federal tax.` : ''}`;
  // Up to the next 5% past the highest rate, at least 25%, so a year's change reads at its size.
  const top = Math.max(25, Math.ceil(Math.max(...rated.map((year) => rateOf(year.tax_year) ?? 0)) / 5) * 5);
  return (
    <ChartFigure
      card
      title="Federal tax withheld, % of wages"
      note="Box 2 ÷ box 1, every tax year"
      summary={summary}
      columns={['Tax year', 'Wages (box 1)', 'Federal tax (box 2)', 'Wages showing federal tax', 'Withheld']}
      rows={years.map((year) => [
        String(year.tax_year),
        <Money key="wages" amount={year.wages} />,
        <Money key="federal" amount={year.federal_income_tax} />,
        <Money key="counted" amount={year.wages_with_federal_tax} />,
        percent(rateOf(year.tax_year)),
      ])}
      numericColumns={[1, 2, 3, 4]}
    >
      <Box height="240px">
        <ResponsiveLine
          data={[{ id: 'withheld', data: points }]}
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
          axisBottom={{ tickSize: 0, tickPadding: 8, tickValues: axisTicks(points.map((point) => point.x), 12) }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 5, format: (value) => `${Number(value)}%` }}
          useMesh
          theme={chart.nivo}
          tooltip={({ point }) => {
            const year = Number(point.data.x);
            const figures = figuresOf.get(year);
            return (
              <ChartTooltipBox>
                {year} · {percent(rateOf(year))}
                {figures && ` · ${ledgerMoney(figures.federal_income_tax)} of ${ledgerMoney(figures.wages_with_federal_tax)}`}
              </ChartTooltipBox>
            );
          }}
        />
      </Box>
    </ChartFigure>
  );
};

export default WithholdingRateChart;
