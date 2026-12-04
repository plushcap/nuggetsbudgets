import React from 'react';
import { Box, Text } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import { amountCents, centsAmount, paycheckEffect, type PaycheckCategoryTree, type PaycheckGroupTotal, type PaycheckReport } from '@nuggets/shared';
import { useChartTheme, type ChartColors } from '../../hooks/useChartTheme';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { formatCalendarMonth } from '../../utils/dateUtils';
import { asPrinted, groupOrder, groupsInOrder } from '../../utils/paychecks';
import ChartFigure from '../ChartFigure';
import ChartLegend from '../ChartLegend';
import { ChartTooltipBox } from '../reports/TrendChart';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';

/**
 * Gross pay split into take-home and each group that comes off it, one stacked bar per period
 * (Reports → Paychecks: a month or a year) or per paycheck (the Paychecks tab), the bars in the
 * order given. The groups are the ledger's own: each is a part of its own, keyed by its uuid and
 * named by its name, so a group called "Take-home" is one too.
 */

/** One bar: a period's or a paycheck's take-home and group totals (pre-signed, as the API answers them). */
export interface GrossPayBar {
  /** Unique along the chart: a period ("2026-01"), a paycheck's uuid. */
  key: string;
  /** Its label along the bottom ("Jan", "Nov 30"). */
  label: string;
  /** Its name in the tooltip and the data table ("January 2026", "Nov 30, 2026 · Robin"). */
  name: string;
  gross_pay: number;
  net_pay: number;
  totals: readonly PaycheckGroupTotal[];
}

/** A period's name: "Jan" in a year's months ("January 2026" in full), "2026" for a year. */
export const periodName = (period: string, short = true): string =>
  /^\d{4}-\d{2}$/.test(period) ? formatCalendarMonth(period, 'en-US', short ? { month: 'short' } : { month: 'long', year: 'numeric' }) : period;

/** A summary period's bar (Reports → Paychecks; the Paychecks tab by year). */
export const periodBar = (period: PaycheckReport['periods'][number]): GrossPayBar => ({
  key: period.period,
  label: periodName(period.period),
  name: periodName(period.period, false),
  gross_pay: period.gross_pay,
  net_pay: period.net_pay,
  totals: period.totals,
});

/** The chart's key of a bar's place, and of take-home pay: neither can be a group's (a uuid), whatever the groups are called. */
export const BAR_KEY = 'bar';
export const TAKE_HOME_KEY = 'take_home';

/** One part of the chart: its series key (a group's uuid, or take-home's), its name, and its figure in a bar. */
export interface ChartPart {
  key: string;
  label: string;
  of: (bar: GrossPayBar) => number;
}

/**
 * The chart's parts of gross pay, bottom up: take-home, then each group that comes off pay and
 * has some in the bars, in the tree's order, as printed.
 */
export function chartParts(bars: readonly GrossPayBar[], tree: PaycheckCategoryTree | undefined): ChartPart[] {
  const groups = groupsInOrder(
    bars.flatMap((bar) => bar.totals.filter((total) => total.amount !== 0).map((total) => total.group)),
    groupOrder(tree),
  ).filter((group) => group.effect === paycheckEffect.enum.comes_off_net);
  return [
    { key: TAKE_HOME_KEY, label: 'Take-home', of: (bar) => bar.net_pay },
    ...groups.map((group) => ({
      key: group.uuid,
      label: group.name,
      // A bar without the group has none of it: 0, not -0, which money formats as "-$0.00".
      of: (bar: GrossPayBar) => {
        const total = bar.totals.find((each) => each.group.uuid === group.uuid);
        return total ? asPrinted(group.effect, total.amount) : 0;
      },
    })),
  ];
}

/** The chart's rows: each bar's key (under BAR_KEY) and each part's figure (under its key). */
export const chartRows = (bars: readonly GrossPayBar[], parts: readonly ChartPart[]): Record<string, string | number>[] =>
  bars.map((bar) => ({ [BAR_KEY]: bar.key, ...Object.fromEntries(parts.map((part) => [part.key, part.of(bar)])) }));

/**
 * Each part's colour from the theme: take-home the accent; a group the series colour of its place
 * among the tree's groups that come off pay, from the second on (the first is the brand's accent).
 * A group the tree doesn't have (merged or deleted since) comes after them. So a filter that
 * leaves a group out repaints none of the others.
 */
export function partColors(parts: readonly ChartPart[], tree: PaycheckCategoryTree | undefined, chart: Pick<ChartColors, 'accent' | 'series'>): string[] {
  const offPay = (tree?.groups ?? []).filter((group) => group.effect === paycheckEffect.enum.comes_off_net).map((group) => group.uuid);
  let unknown = offPay.length;
  return parts.map((part) => {
    if (part.key === TAKE_HOME_KEY) return chart.accent;
    const at = offPay.indexOf(part.key);
    const place = at === -1 ? unknown++ : at;
    return chart.series[(place + 1) % chart.series.length] ?? chart.accent;
  });
}

const NARROW = '(max-width: 519px)';
/** How many labels fit along the bottom: one in every so many bars past that. */
const LABELS = { wide: 24, narrow: 8 } as const;

interface GrossPayChartProps {
  /** The figure's title ("Where gross pay went"). */
  title: string;
  /** What a bar is, one and many ("period", "periods"), for the sentence under the chart. */
  noun: readonly [one: string, many: string];
  bars: readonly GrossPayBar[];
  tree: PaycheckCategoryTree | undefined;
  /** The data table's first column ("Period", "Paycheck"). */
  rowHeading: string;
}

const GrossPayChart: React.FC<GrossPayChartProps> = ({ title, noun, bars, tree, rowHeading }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const parts = chartParts(bars, tree);
  const colors = partColors(parts, tree, chart);
  const barOf = new Map(bars.map((bar) => [bar.key, bar]));
  const labelOf = (key: string | number) => parts.find((part) => part.key === key)?.label ?? String(key);
  const every = Math.max(1, Math.ceil(bars.length / (narrow ? LABELS.narrow : LABELS.wide)));
  const sum = (pick: (bar: GrossPayBar) => number) => centsAmount(bars.reduce((cents, bar) => cents + amountCents(pick(bar)), 0));
  const summary = `${ledgerMoney(sum((bar) => bar.gross_pay))} gross pay in ${bars.length} ${bars.length === 1 ? noun[0] : noun[1]}, ${ledgerMoney(sum((bar) => bar.net_pay))} of it taken home.`;
  return (
    <ChartFigure
      card
      title={title}
      summary={summary}
      columns={[rowHeading, ...parts.map((part) => part.label)]}
      rows={bars.map((bar) => [bar.name, ...parts.map((part) => <Money key={part.key} amount={part.of(bar)} />)])}
    >
      <Box height={narrow ? '292px' : '260px'}>
        <ResponsiveBar
          data={chartRows(bars, parts)}
          keys={parts.map((part) => part.key)}
          indexBy={BAR_KEY}
          groupMode="stacked"
          margin={{ top: 12, right: 12, bottom: narrow ? 60 : 32, left: 64 }}
          padding={0.3}
          colors={colors}
          enableGridY
          gridYValues={4}
          axisTop={null}
          axisRight={null}
          axisBottom={{
            tickSize: 0,
            tickPadding: 8,
            tickRotation: narrow ? -40 : 0,
            tickValues: bars.filter((_, at) => at % every === 0).map((bar) => bar.key),
            format: (key) => barOf.get(String(key))?.label ?? '',
          }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
          enableLabel={false}
          theme={chart.nivo}
          tooltip={({ id, value, indexValue }) => (
            <ChartTooltipBox>
              <Text as="div" size="2" className="whitespace-nowrap">
                {barOf.get(String(indexValue))?.name ?? indexValue} · {labelOf(id)}: {ledgerMoney(Number(value))}
              </Text>
            </ChartTooltipBox>
          )}
        />
      </Box>
      <ChartLegend items={parts.map((part, at) => ({ label: part.label, color: colors[at] ?? chart.accent, swatch: true }))} />
    </ChartFigure>
  );
};

export default GrossPayChart;
