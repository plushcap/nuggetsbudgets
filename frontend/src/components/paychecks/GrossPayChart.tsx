import React, { useMemo } from 'react';
import { Box } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import { centsAmount, paycheckEffect, type PaycheckCategoryTree, type PaycheckReport } from '@nuggets/shared';
import { colorsByPlace, useChartTheme, type ChartColors } from '../../hooks/useChartTheme';
import { axisTicks, everyPeriod } from '../../utils/chartAxis';
import { sumCents } from '../../utils/currency';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { formatCalendarMonth } from '../../utils/dateUtils';
import { asPrinted, groupOrder, inOrder } from '../../utils/paychecks';
import ChartFigure from '../ChartFigure';
import ChartLegend from '../ChartLegend';
import { ChartTooltipBox } from '../reports/TrendChart';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';

/**
 * Gross pay split into take-home and each group that comes off it: one stacked bar for each period
 * of a paycheck summary (a month or a year: Reports → Paychecks, the Paychecks tab), oldest first,
 * each the paychecks of that period added up, and an empty one for each period between them that
 * has none, so a gap in pay shows. The groups are the ledger's own: each is a part of its own,
 * keyed by its uuid and named by its name, so a group called "Take-home" is one too.
 */

/** One period of a summary: a bar. */
type Period = Pick<PaycheckReport['periods'][number], 'period' | 'gross_pay' | 'net_pay' | 'totals'>;

/** The summary's periods, oldest first, with an empty one for each period between them that has no paychecks. */
function withGaps(periods: readonly Period[]): Period[] {
  const first = periods[0];
  const last = periods[periods.length - 1];
  if (!first || !last) return [];
  const byKey = new Map(periods.map((period) => [period.period, period]));
  return everyPeriod(first.period, last.period).map((key) => byKey.get(key) ?? { period: key, gross_pay: 0, net_pay: 0, totals: [] });
}

/** A period's name: "Jan" in a year's months ("January 2026" in full), "2026" for a year. */
export const periodName = (period: string, short = true): string =>
  /^\d{4}-\d{2}$/.test(period) ? formatCalendarMonth(period, 'en-US', short ? { month: 'short' } : { month: 'long', year: 'numeric' }) : period;

/** The chart's key of a bar's place, and of take-home pay: neither can be a group's (a uuid), whatever the groups are called. */
const BAR_KEY = 'bar';
const TAKE_HOME_KEY = 'take_home';

/** One part of the chart: its series key (a group's uuid, or take-home's), its name, and its figure in a period. */
interface ChartPart {
  key: string;
  label: string;
  of: (period: Period) => number;
}

/**
 * The chart's parts of gross pay, bottom up, each with its colour from the theme: take-home in the
 * accent, then each group that comes off pay and has some in the periods, in the tree's order, as
 * printed, in the series colour of its place among the tree's groups that come off pay, from the
 * second on (the first is the brand's accent).
 */
function chartParts(periods: readonly Period[], tree: PaycheckCategoryTree | undefined, chart: ChartColors): (ChartPart & { color: string })[] {
  const groups = inOrder(
    periods.flatMap((period) => period.totals.filter((total) => total.amount !== 0).map((total) => total.group)),
    groupOrder(tree),
  ).filter((group) => group.effect === paycheckEffect.enum.comes_off_net);
  const offPay = (tree?.groups ?? []).filter((group) => group.effect === paycheckEffect.enum.comes_off_net).map((group) => group.uuid);
  const colors = colorsByPlace(groups.map((group) => group.uuid), offPay, chart, 1);
  return [
    { key: TAKE_HOME_KEY, label: 'Take-home', color: chart.accent, of: (period) => period.net_pay },
    ...groups.map((group, at) => ({
      key: group.uuid,
      label: group.name,
      color: colors[at] ?? chart.accent,
      // A period without the group has none of it: 0, not -0, which money formats as "-$0.00".
      of: (period: Period) => {
        const total = period.totals.find((each) => each.group.uuid === group.uuid);
        return total ? asPrinted(group.effect, total.amount) : 0;
      },
    })),
  ];
}

const NARROW = '(max-width: 519px)';
/** How many labels fit along the bottom: one in every so many periods past that. */
const LABELS = { wide: 24, narrow: 8 } as const;

interface GrossPayChartProps {
  /** The figure's title ("Where gross pay went"). */
  title: string;
  /** The summary: its periods are the bars, and what they are ("month", "year") heads the data table and counts the ones with pay under the chart. */
  report: PaycheckReport;
  tree: PaycheckCategoryTree | undefined;
}

const GrossPayChart: React.FC<GrossPayChartProps> = ({ title, report, tree }) => {
  const unit = report.period;
  const periods = useMemo(() => withGaps(report.periods), [report.periods]);
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const parts = useMemo(() => chartParts(periods, tree, chart), [periods, tree, chart]);
  // Each period's figure of each part, worked out once for the chart and the data table.
  const figures = useMemo(() => periods.map((period) => parts.map((part) => part.of(period))), [periods, parts]);
  const colorOf = new Map(parts.map((part) => [part.key, part.color]));
  const labelOf = (key: string | number) => parts.find((part) => part.key === key)?.label ?? String(key);
  const sum = (pick: (period: Period) => number) => ledgerMoney(centsAmount(sumCents(periods.map(pick))));
  const summary = `${sum((period) => period.gross_pay)} gross pay in ${report.periods.length} ${unit}${report.periods.length === 1 ? '' : 's'}, ${sum((period) => period.net_pay)} of it taken home.`;
  return (
    <ChartFigure
      card
      title={title}
      summary={summary}
      columns={[unit === 'month' ? 'Month' : 'Year', ...parts.map((part) => part.label)]}
      rows={periods.map((period, at) => [periodName(period.period, false), ...parts.map((part, p) => <Money key={part.key} amount={figures[at]?.[p] ?? 0} />)])}
    >
      <Box height={narrow ? '292px' : '260px'}>
        <ResponsiveBar
          data={periods.map((period, at) => ({ [BAR_KEY]: period.period, ...Object.fromEntries(parts.map((part, p) => [part.key, figures[at]?.[p] ?? 0])) }))}
          keys={parts.map((part) => part.key)}
          indexBy={BAR_KEY}
          groupMode="stacked"
          margin={{ top: 12, right: 12, bottom: narrow ? 60 : 32, left: 64 }}
          padding={0.3}
          colors={(bar) => colorOf.get(String(bar.id)) ?? chart.accent}
          enableGridY
          gridYValues={4}
          axisTop={null}
          axisRight={null}
          axisBottom={{
            tickSize: 0,
            tickPadding: 8,
            tickRotation: narrow ? -40 : 0,
            tickValues: axisTicks(periods.map((period) => period.period), narrow ? LABELS.narrow : LABELS.wide),
            format: (key) => periodName(String(key)),
          }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
          enableLabel={false}
          theme={chart.nivo}
          tooltip={({ id, value, indexValue }) => (
            <ChartTooltipBox>
              {periodName(String(indexValue), false)} · {labelOf(id)}: {ledgerMoney(Number(value))}
            </ChartTooltipBox>
          )}
        />
      </Box>
      <ChartLegend items={parts.map((part) => ({ label: part.label, color: part.color, swatch: true }))} />
    </ChartFigure>
  );
};

export default GrossPayChart;
