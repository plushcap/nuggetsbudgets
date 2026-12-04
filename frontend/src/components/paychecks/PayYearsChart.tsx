import React from 'react';
import { Box } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import { centsAmount, type PayYearListItem } from '@nuggets/shared';
import { colorsByPlace, useChartTheme } from '../../hooks/useChartTheme';
import { axisTicks, everyYear } from '../../utils/chartAxis';
import { sumCents } from '../../utils/currency';
import { inOrder } from '../../utils/paychecks';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import ChartFigure from '../ChartFigure';
import ChartLegend from '../ChartLegend';
import { ChartTooltipBox } from '../reports/TrendChart';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';

/**
 * The Pay years tab's chart: each year's pay (a pay year's `pay`: W-2 box 5, else the paystubs'
 * gross), one bar a year from the first to the last, stacked by person. A year that isn't over is
 * hatched, its pay so far. Each person keeps the theme's series colour of their place in the
 * household, so a filter repaints no one.
 */

/** One year of the chart: its pay by person (uuid), and whether it isn't over. */
interface PayYearBar {
  year: number;
  pay: ReadonlyMap<string, number>;
  soFar: boolean;
}

/** The chart's key of a bar's year: no person's (a uuid). */
const YEAR_KEY = 'year';
const SO_FAR = 'so-far';

/** Every year from the first pay year to the last, oldest first, each person's pay in it. */
function payYearBars(payYears: readonly PayYearListItem[]): PayYearBar[] {
  const byYear = new Map<number, PayYearListItem[]>();
  payYears.forEach((row) => byYear.set(row.tax_year, [...(byYear.get(row.tax_year) ?? []), row]));
  const years = [...byYear.keys()];
  return everyYear(Math.min(...years), Math.max(...years)).map((year) => {
    const rows = byYear.get(year) ?? [];
    return { year, pay: new Map(rows.map((row) => [row.person.uuid, row.pay])), soFar: rows.some((row) => !row.year_ended) };
  });
}

/** A year's pay, everyone's together. */
const householdPay = (bar: PayYearBar): number => centsAmount(sumCents([...bar.pay.values()]));

/** The sentence under the chart: the first and last years' pay, and the most. */
function paySummary(bars: readonly PayYearBar[]): string {
  const withPay = bars.filter((bar) => bar.pay.size > 0);
  const first = withPay[0];
  const last = withPay[withPay.length - 1];
  if (!first || !last) return 'No pay years yet.';
  const most = withPay.reduce((best, bar) => (householdPay(bar) > householdPay(best) ? bar : best), first);
  const lastWords = `${ledgerMoney(householdPay(last))} in ${last.year}${last.soFar ? ' so far' : ''}`;
  if (first === last) return `${lastWords}.`;
  return `${ledgerMoney(householdPay(first))} in ${first.year}, ${lastWords}; the most, ${ledgerMoney(householdPay(most))}, in ${most.year}.`;
}

const NARROW = '(max-width: 519px)';

interface PayYearsChartProps {
  payYears: readonly PayYearListItem[];
  /** The household's people in order (uuids), for each person's colour. */
  order: readonly string[];
}

const PayYearsChart: React.FC<PayYearsChartProps> = ({ payYears, order }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  // The people with a pay year, in the household's order (anyone else after them).
  const people = inOrder(
    payYears.map((row) => row.person),
    new Map(order.map((uuid, at) => [uuid, at])),
  );
  const bars = payYearBars(payYears);
  const soFar = new Set(bars.filter((bar) => bar.soFar).map((bar) => String(bar.year)));
  const keys = people.map((p) => p.uuid);
  const colors = colorsByPlace(keys, order, chart);
  const colorOf = (uuid: string) => colors[keys.indexOf(uuid)] ?? chart.accent;
  const nameOf = (uuid: string | number) => people.find((p) => p.uuid === uuid)?.name ?? String(uuid);
  const together = people.length > 1;
  return (
    <ChartFigure
      card
      title="Pay by year"
      note={soFar.size > 0 ? 'W-2 box 5, else the paystubs’ gross · hatched: so far' : 'W-2 box 5, else the paystubs’ gross'}
      summary={paySummary(bars)}
      columns={['Year', ...people.map((p) => p.name), ...(together ? ['Household'] : [])]}
      rows={bars.map((bar) => [
        `${bar.year}${bar.soFar ? ' (so far)' : ''}`,
        ...people.map((p) => (bar.pay.has(p.uuid) ? <Money key={p.uuid} amount={bar.pay.get(p.uuid) ?? null} /> : '—')),
        ...(together ? [bar.pay.size > 0 ? <Money key="household" amount={householdPay(bar)} /> : '—'] : []),
      ])}
    >
      <Box height={narrow ? '280px' : '260px'}>
        <ResponsiveBar
          data={bars.map((bar) => ({ [YEAR_KEY]: String(bar.year), ...Object.fromEntries(people.map((p) => [p.uuid, bar.pay.get(p.uuid) ?? 0])) }))}
          keys={people.map((p) => p.uuid)}
          indexBy={YEAR_KEY}
          groupMode="stacked"
          margin={{ top: 12, right: 12, bottom: 32, left: 64 }}
          padding={0.3}
          colors={(bar) => colorOf(String(bar.id))}
          // The year that isn't over: its bars striped with the panel's colour over their own.
          defs={[{ id: SO_FAR, type: 'patternLines', background: 'inherit', color: chart.panel, rotation: -45, lineWidth: 3, spacing: 7 }]}
          fill={[{ id: SO_FAR, match: (bar) => soFar.has(String(bar.data.indexValue)) }]}
          enableGridY
          gridYValues={4}
          axisTop={null}
          axisRight={null}
          axisBottom={{ tickSize: 0, tickPadding: 8, tickValues: axisTicks(bars.map((bar) => String(bar.year)), narrow ? 6 : 14) }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
          enableLabel={false}
          theme={chart.nivo}
          tooltip={({ id, value, indexValue }) => (
            <ChartTooltipBox>
              {indexValue}
              {soFar.has(String(indexValue)) ? ' (so far)' : ''} · {nameOf(id)}: {ledgerMoney(Number(value))}
            </ChartTooltipBox>
          )}
        />
      </Box>
      {together && <ChartLegend items={people.map((p) => ({ label: p.name, color: colorOf(p.uuid), swatch: true }))} />}
    </ChartFigure>
  );
};

export default PayYearsChart;
