import React, { useMemo } from 'react';
import { Box } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import { centsAmount, paycheckEffect, type PaycheckCategoryTree, type PaycheckGroupTotal, type PaycheckReport } from '@nuggets/shared';
import { colorsByPlace, useChartTheme, type ChartColors } from '../../hooks/useChartTheme';
import { axisTicks } from '../../utils/chartAxis';
import { sumCents } from '../../utils/currency';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { formatCalendarMonth } from '../../utils/dateUtils';
import { asPrinted, groupOrder, inOrder } from '../../utils/paychecks';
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
const BAR_KEY = 'bar';
const TAKE_HOME_KEY = 'take_home';

/** One part of the chart: its series key (a group's uuid, or take-home's), its name, and its figure in a bar. */
interface ChartPart {
  key: string;
  label: string;
  of: (bar: GrossPayBar) => number;
}

/**
 * The chart's parts of gross pay, bottom up, each with its colour from the theme: take-home in the
 * accent, then each group that comes off pay and has some in the bars, in the tree's order, as
 * printed, in the series colour of its place among the tree's groups that come off pay, from the
 * second on (the first is the brand's accent).
 */
function chartParts(bars: readonly GrossPayBar[], tree: PaycheckCategoryTree | undefined, chart: ChartColors): (ChartPart & { color: string })[] {
  const groups = inOrder(
    bars.flatMap((bar) => bar.totals.filter((total) => total.amount !== 0).map((total) => total.group)),
    groupOrder(tree),
  ).filter((group) => group.effect === paycheckEffect.enum.comes_off_net);
  const offPay = (tree?.groups ?? []).filter((group) => group.effect === paycheckEffect.enum.comes_off_net).map((group) => group.uuid);
  const colors = colorsByPlace(groups.map((group) => group.uuid), offPay, chart, 1);
  return [
    { key: TAKE_HOME_KEY, label: 'Take-home', color: chart.accent, of: (bar) => bar.net_pay },
    ...groups.map((group, at) => ({
      key: group.uuid,
      label: group.name,
      color: colors[at] ?? chart.accent,
      // A bar without the group has none of it: 0, not -0, which money formats as "-$0.00".
      of: (bar: GrossPayBar) => {
        const total = bar.totals.find((each) => each.group.uuid === group.uuid);
        return total ? asPrinted(group.effect, total.amount) : 0;
      },
    })),
  ];
}

const NARROW = '(max-width: 519px)';
/** How many labels fit along the bottom: one in every so many bars past that. */
const LABELS = { wide: 24, narrow: 8 } as const;

interface GrossPayChartProps {
  /** The figure's title ("Where gross pay went"). */
  title: string;
  /** What a bar is ("period", "paycheck"): the data table's first column, and the sentence under the chart's count. */
  unit: 'period' | 'year' | 'month' | 'paycheck';
  bars: readonly GrossPayBar[];
  tree: PaycheckCategoryTree | undefined;
}

const GrossPayChart: React.FC<GrossPayChartProps> = ({ title, unit, bars, tree }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const parts = useMemo(() => chartParts(bars, tree, chart), [bars, tree, chart]);
  // Each bar's figure of each part, worked out once for the chart and the data table.
  const figures = useMemo(() => bars.map((bar) => parts.map((part) => part.of(bar))), [bars, parts]);
  const barOf = new Map(bars.map((bar) => [bar.key, bar]));
  const colorOf = new Map(parts.map((part) => [part.key, part.color]));
  const labelOf = (key: string | number) => parts.find((part) => part.key === key)?.label ?? String(key);
  const sum = (pick: (bar: GrossPayBar) => number) => ledgerMoney(centsAmount(sumCents(bars.map(pick))));
  const summary = `${sum((bar) => bar.gross_pay)} gross pay in ${bars.length} ${unit}${bars.length === 1 ? '' : 's'}, ${sum((bar) => bar.net_pay)} of it taken home.`;
  return (
    <ChartFigure
      card
      title={title}
      summary={summary}
      columns={[unit.charAt(0).toUpperCase() + unit.slice(1), ...parts.map((part) => part.label)]}
      rows={bars.map((bar, at) => [bar.name, ...parts.map((part, p) => <Money key={part.key} amount={figures[at]?.[p] ?? 0} />)])}
    >
      <Box height={narrow ? '292px' : '260px'}>
        <ResponsiveBar
          data={bars.map((bar, at) => ({ [BAR_KEY]: bar.key, ...Object.fromEntries(parts.map((part, p) => [part.key, figures[at]?.[p] ?? 0])) }))}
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
            tickValues: axisTicks(bars.map((bar) => bar.key), narrow ? LABELS.narrow : LABELS.wide),
            format: (key) => barOf.get(String(key))?.label ?? '',
          }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
          enableLabel={false}
          theme={chart.nivo}
          tooltip={({ id, value, indexValue }) => (
            <ChartTooltipBox>
              {barOf.get(String(indexValue))?.name ?? indexValue} · {labelOf(id)}: {ledgerMoney(Number(value))}
            </ChartTooltipBox>
          )}
        />
      </Box>
      <ChartLegend items={parts.map((part) => ({ label: part.label, color: part.color, swatch: true }))} />
    </ChartFigure>
  );
};

export default GrossPayChart;
