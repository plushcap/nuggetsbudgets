import React from 'react';
import { Box } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import { centsAmount, loanYears, type LoanMonth } from '@nuggets/shared';
import ChartFigure from '../ChartFigure';
import ChartLegend from '../ChartLegend';
import { ChartTooltipBox } from '../reports/TrendChart';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { useChartTheme } from '../../hooks/useChartTheme';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { axisTicks } from '../../utils/chartAxis';

const NARROW = '(max-width: 519px)';

/** What each year's payments go to from here on: off the balance, or to interest. */
const LoanYearsChart: React.FC<{ months: readonly LoanMonth[] }> = ({ months }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const years = loanYears(months).map(({ year, principalCents, interestCents }) => ({ year, Principal: centsAmount(principalCents), Interest: centsAmount(interestCents) }));
  const colors = { Principal: chart.series[0] ?? chart.accent, Interest: chart.series[1] ?? chart.accent };
  const interest = centsAmount(months.reduce((sum, month) => sum + month.interestCents, 0));
  return (
    <ChartFigure
      card
      title="Interest and principal by year"
      note="As it is paid now"
      summary={`${ledgerMoney(interest)} of interest still to pay.`}
      columns={['Year', 'Principal', 'Interest']}
      rows={years.map((row) => [row.year, <Money key="principal" amount={row.Principal} />, <Money key="interest" amount={row.Interest} />])}
    >
      <Box height="240px">
        <ResponsiveBar
          data={years}
          keys={['Principal', 'Interest']}
          indexBy="year"
          groupMode="stacked"
          margin={{ top: 12, right: 12, bottom: 32, left: 64 }}
          padding={0.3}
          colors={(bar) => (bar.id === 'Interest' ? colors.Interest : colors.Principal)}
          enableGridY
          gridYValues={4}
          axisTop={null}
          axisRight={null}
          axisBottom={{ tickSize: 0, tickPadding: 8, tickValues: axisTicks(years.map((row) => row.year), narrow ? 5 : 12) }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
          enableLabel={false}
          theme={chart.nivo}
          tooltip={({ id, value, indexValue }) => (
            <ChartTooltipBox>
              {indexValue} · {id}: {ledgerMoney(value, { wholeUnits: true })}
            </ChartTooltipBox>
          )}
        />
      </Box>
      <ChartLegend items={[{ label: 'Principal', color: colors.Principal, swatch: true }, { label: 'Interest', color: colors.Interest, swatch: true }]} />
    </ChartFigure>
  );
};

export default LoanYearsChart;
