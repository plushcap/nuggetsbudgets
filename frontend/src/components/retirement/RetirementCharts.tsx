import React from 'react';
import { Box, Flex, Text } from '@radix-ui/themes';
import { ResponsiveLine, type LineCustomSvgLayerProps } from '@nivo/line';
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

/** The charts' note when no other dollars are given. */
const TODAYS_DOLLARS = 'In today’s dollars';

/** Projected money in whole units of the ledger's currency: a projection is no more exact than that. */
const WHOLE = { wholeUnits: true } as const;

/** One label in every so many years along the bottom. */
const yearTicks = (years: readonly number[], room: number): string[] => {
  const every = Math.max(1, Math.ceil(years.length / room));
  return years.filter((_, at) => at % every === 0).map(String);
};

/** The treatments that hold money in some year, in the order the legend lists them. */
const heldTreatments = (years: readonly ProjectionYear[]): ModelTaxTreatment[] =>
  MODEL_TAX_TREATMENTS.filter((t) => years.some((y) => y.balances[t] > 0));

export const Legend: React.FC<{ items: { label: string; color: string; dashed?: boolean; swatch?: boolean }[] }> = ({ items }) => (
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

type ChartTheme = ReturnType<typeof useChartTheme>;

/** One tax treatment's balances, a series of the burn-down chart. */
type BalanceSeries = { id: string; color: string; data: { x: string; y: number }[] };

/** A marker's badge: a circle with its number, over its line above the plot. */
const BADGE_RADIUS = 7;
/** The height of one row of badges, and the space between the plot and the first. */
const BADGE_ROW = 17;
const BADGE_GAP = 6;
/** Badges closer than this (centre to centre) go on another row. */
const BADGE_MIN_GAP = BADGE_RADIUS * 2 + 2;
/** Rows of badges at most: beyond them a badge overlaps the row whose badge is furthest away. */
const MAX_BADGE_ROWS = 6;
/** The narrowest plot the badges' rows are worked out for: a phone's (390px less the gutters, card and axis), and a desktop's at its narrowest. */
const NARROW_PLOT_WIDTH = 240;
const WIDE_PLOT_WIDTH = 360;

/**
 * The rows of badges the markers need on a plot this wide or wider, by their years' places on the
 * point scale (evenly spaced): the room the chart keeps above the plot. A wider plot spreads them
 * further apart, so it needs no more.
 */
export function badgeRowsNeeded(markerYears: readonly number[], years: readonly number[], plotWidth: number): number {
  if (markerYears.length === 0) return 0;
  const step = years.length > 1 ? plotWidth / (years.length - 1) : 0;
  const xs = markerYears.map((year) => Math.max(0, years.indexOf(year)) * step);
  return Math.max(...badgeRows(xs)) + 1;
}

/**
 * The row each badge goes on, for badges at these x positions (in order, left to right): the
 * first row whose last badge it clears, else the row whose last badge is furthest away, so
 * markers a year or two apart on a phone stack rather than overlap.
 */
export function badgeRows(xs: readonly number[], minGap = BADGE_MIN_GAP, maxRows = MAX_BADGE_ROWS): number[] {
  const lastX: number[] = [];
  return xs.map((x) => {
    let row = lastX.findIndex((prev) => x - prev >= minGap);
    if (row === -1) {
      if (lastX.length < maxRows) row = lastX.length;
      else row = lastX.reduce((best, prev, at) => (prev < (lastX[best] ?? Infinity) ? at : best), 0);
    }
    lastX[row] = x;
    return row;
  });
}

/**
 * The marked years drawn on the chart: a dashed line at each, and above the plot a numbered
 * badge, which the key under the chart spells out. A label written along the line was clipped
 * at the plot's top once it ran longer than the plot is tall ("Morgan and Sasha claim SS").
 */
const yearMarkerLayer = (markers: readonly YearMarker[], chart: ChartTheme, maxRows: number) =>
  function YearMarkers({ xScale, innerHeight }: LineCustomSvgLayerProps<BalanceSeries>) {
    // Numbered by the key's order; a year the scale doesn't have (no series to draw) is left out.
    const placed = markers
      .map((m, at) => ({ year: m.year, number: at + 1, x: Number((xScale as unknown as (v: string) => number)(String(m.year))) }))
      .filter((m) => Number.isFinite(m.x));
    // No more rows than the room kept above the plot: a badge beyond them would be cut off.
    const rows = badgeRows(placed.map((m) => m.x), BADGE_MIN_GAP, maxRows);
    return (
      <g>
        {placed.map(({ year, number, x }, at) => {
          const cy = -BADGE_GAP - BADGE_RADIUS - (rows[at] ?? 0) * BADGE_ROW;
          return (
            <g key={year} data-marker-year={year}>
              <line x1={x} x2={x} y1={cy + BADGE_RADIUS} y2={innerHeight} stroke={chart.axis} strokeWidth={1} strokeDasharray="4 4" />
              <circle cx={x} cy={cy} r={BADGE_RADIUS} fill={chart.panel} stroke={chart.text} strokeWidth={1} />
              <text x={x} y={cy} textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={600} fill={chart.textStrong}>
                {number}
              </text>
            </g>
          );
        })}
      </g>
    );
  };

/** The marked years in words, under the chart, each by its badge's number: never cut short. */
const MarkerKey: React.FC<{ markers: readonly YearMarker[]; chart: ChartTheme }> = ({ markers, chart }) =>
  markers.length === 0 ? null : (
    <Flex asChild direction="column" gap="1" mt="2">
      <ol aria-label="Marked years">
        {markers.map((m, at) => (
          <Flex asChild key={m.year} align="start" gap="2">
            <li>
              <svg width="16" height="16" viewBox="0 0 16 16" className="shrink-0" aria-hidden="true">
                <circle cx="8" cy="8" r="7" fill={chart.panel} stroke={chart.text} strokeWidth={1} />
                <text x="8" y="8" textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={600} fill={chart.textStrong}>
                  {at + 1}
                </text>
              </svg>
              <Text size="1" color="gray">
                <Text weight="medium" className="tabular-nums">
                  {m.year}
                </Text>{' '}
                {m.label}
              </Text>
            </li>
          </Flex>
        ))}
      </ol>
    </Flex>
  );

interface BurnDownProps {
  years: readonly ProjectionYear[];
  markers: readonly YearMarker[];
  /** What the figures are in ("In today’s dollars", or future dollars): the years are given in it. */
  dollars?: string;
}

/**
 * The balances by tax treatment, stacked, year by year (in the dollars given), with a line at each
 * retirement and Social Security claim: how the savings build while the household works and are
 * drawn down after.
 */
export const BurnDownChart: React.FC<BurnDownProps> = ({ years, markers, dollars = TODAYS_DOLLARS }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const treatments = heldTreatments(years);
  const colorOf = (t: ModelTaxTreatment) => chart.series[MODEL_TAX_TREATMENTS.indexOf(t) % chart.series.length] ?? chart.accent;
  const data: BalanceSeries[] = treatments.map((t) => ({
    id: TREATMENT_SHORT[t],
    color: colorOf(t),
    data: years.map((y) => ({ x: String(y.year), y: centsToAmount(y.balances[t]) })),
  }));
  const axis = moneyAxis([0, ...years.map((y) => centsToAmount(y.total_balance_cents))], 4);
  const first = years[0];
  const last = years[years.length - 1];
  const peak = years.reduce<ProjectionYear | undefined>((best, y) => (!best || y.total_balance_cents > best.total_balance_cents ? y : best), undefined);
  const shown = markers.filter((m) => years.some((y) => y.year === m.year));
  // Room above the plot for the badges: the rows they need at the narrowest this plot is drawn (the layer packs them).
  const rowsAbove = badgeRowsNeeded(
    shown.map((m) => m.year),
    years.map((y) => y.year),
    narrow ? NARROW_PLOT_WIDTH : WIDE_PLOT_WIDTH,
  );
  const top = rowsAbove === 0 ? 16 : BADGE_GAP + rowsAbove * BADGE_ROW;
  const markerLayer = yearMarkerLayer(shown, chart, Math.max(1, rowsAbove));

  return (
    <ChartFigure
      card
      title="Savings by tax treatment"
      summary={
        first && last && peak
          ? balanceSummaryText(
              { year: first.year, total: ledgerMoney(centsToAmount(first.total_balance_cents), WHOLE) },
              { year: peak.year, total: ledgerMoney(centsToAmount(peak.total_balance_cents), WHOLE) },
              { year: last.year, total: ledgerMoney(centsToAmount(last.total_balance_cents), WHOLE) },
            )
          : 'No years to show.'
      }
      description={`The savings in each tax treatment at each year’s end, ${dollars.charAt(0).toLowerCase()}${dollars.slice(1)}`}
      columns={['Year', ...treatments.map((t) => TREATMENT_SHORT[t]), 'Total']}
      rows={years.map((y) => [String(y.year), ...treatments.map((t) => <Money key={t} amount={centsToAmount(y.balances[t])} wholeUnits />), <Money key="total" amount={centsToAmount(y.total_balance_cents)} wholeUnits />])}
    >
      <Box height="300px">
        <ResponsiveLine
          data={data}
          margin={{ top, right: narrow ? 16 : 28, bottom: 30, left: narrow ? 52 : 64 }}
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
          layers={['grid', 'axes', 'areas', 'lines', markerLayer, 'slices', 'crosshair', 'legends']}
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
                    {ledgerMoney(Number(point.data.y), WHOLE)}
                  </Text>
                </Flex>
              ))}
            </ChartTooltipBox>
          )}
          theme={chart.nivo}
        />
      </Box>
      <Legend items={data.map((d) => ({ label: String(d.id), color: d.color, swatch: true }))} />
      <MarkerKey markers={shown} chart={chart} />
    </ChartFigure>
  );
};

/** Social Security in two parts: each person's own benefit, and the spousal and survivor top-ups on it. */
const INCOME_KEYS = ['Salary', 'Social Security', 'Family SS', 'Pensions & annuities', 'Other income', 'From savings'] as const;

/** A year's Social Security as paid: each person's own, and the rest (spousal, survivor, children's), the earnings test's withholding taken from their own first. */
function socialSecurityParts(y: ProjectionYear): { own: number; family: number } {
  let own = 0;
  let family = 0;
  for (const p of y.social_security_by_person) {
    const fromOwn = Math.min(p.own_cents, p.withheld_cents);
    own += p.own_cents - fromOwn;
    family += p.spousal_cents + p.survivor_cents + p.children_cents - (p.withheld_cents - fromOwn);
  }
  return { own, family };
}
type IncomeKey = (typeof INCOME_KEYS)[number];
type IncomeBar = Record<IncomeKey, number> & { year: string; essentialSpending: number; allSpending: number; taxes: number; saved: number };

/** The lines over the bars, by the bar's field each follows. */
type OverLineKey = 'essentialSpending' | 'allSpending' | 'taxes' | 'saved';
interface OverLine {
  key: OverLineKey;
  color: string;
  dashed?: boolean;
}

/** What a line is called, in the legend and the data table. */
const LINE_LABELS: Record<OverLineKey, string> = { allSpending: 'All spending', essentialSpending: 'Essential spending', taxes: 'Taxes', saved: 'Saved' };

/**
 * Lines over the bars: total and essential spending, the taxes and what is saved, a point at each
 * year's middle. They follow the chart's own rows, every year of them: not the bars nivo drew,
 * which leave out a bar of 0 (a year of no income has none) and carry their own value, not the
 * row's lines. A year of nothing is a point at 0; only a value that isn't a number is a gap.
 */
const overLines = (lines: readonly OverLine[], rows: readonly IncomeBar[]) =>
  function OverLines({ xScale, yScale }: BarCustomLayerProps<IncomeBar>) {
    const step = (xScale as unknown as { bandwidth: () => number }).bandwidth?.() ?? 0;
    const x = (year: string) => Number((xScale as unknown as (v: string) => number)(year)) + step / 2;
    const y = (v: number) => Number((yScale as unknown as (v: number) => number)(v));
    const path = (key: OverLineKey) => {
      let pen = 'M';
      const parts: string[] = [];
      for (const row of rows) {
        const px = x(row.year);
        const py = y(row[key]);
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          pen = 'M';
          continue;
        }
        parts.push(`${pen}${px},${py}`);
        pen = 'L';
      }
      return parts.join(' ');
    };
    return (
      <g>
        {lines.map((line) => (
          <path key={line.key} d={path(line.key)} fill="none" stroke={line.color} strokeWidth={2} {...(line.dashed ? { strokeDasharray: '5 4' } : {})} />
        ))}
      </g>
    );
  };

/**
 * Each year's income by source, stacked, with what is drawn from savings, against lines for the
 * spending, the taxes and what is saved (contributions and the surplus): where the money comes
 * from and where it goes. The taxes' and the savings' lines show when some year has them.
 */
export const IncomeSpendingChart: React.FC<{ years: readonly ProjectionYear[]; dollars?: string }> = ({ years, dollars = TODAYS_DOLLARS }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const data: IncomeBar[] = years.map((y) => ({
    year: String(y.year),
    Salary: centsToAmount(y.income.salary_cents),
    'Social Security': centsToAmount(socialSecurityParts(y).own),
    // Spousal, survivor and children's benefits.
    'Family SS': centsToAmount(socialSecurityParts(y).family),
    'Pensions & annuities': centsToAmount(y.income.pension_annuity_cents),
    'Other income': centsToAmount(y.income.other_cents),
    'From savings': centsToAmount(y.withdrawals_total_cents),
    essentialSpending: centsToAmount(y.spending.essential_cents),
    allSpending: centsToAmount(y.spending.total_cents),
    taxes: centsToAmount(y.taxes_cents),
    saved: centsToAmount(y.contributions_cents + y.surplus_cents),
  }));
  const keys = INCOME_KEYS.filter((key) => data.some((d) => d[key] > 0));
  const colors = keys.map((key) => chart.series[INCOME_KEYS.indexOf(key) + 1] ?? chart.accent);
  const lines: OverLine[] = [
    { key: 'essentialSpending', color: chart.warning, dashed: true },
    { key: 'allSpending', color: chart.textStrong },
    ...(years.some((y) => y.taxes_cents > 0) ? [{ key: 'taxes' as const, color: chart.negative }] : []),
    ...(years.some((y) => y.contributions_cents + y.surplus_cents > 0) ? [{ key: 'saved' as const, color: chart.positive, dashed: true }] : []),
  ];
  const axis = moneyAxis([0, ...data.map((d) => Math.max(d.allSpending, d.taxes, d.saved, keys.reduce((s, k) => s + d[k], 0)))], 4);
  const ticks = new Set(yearTicks(years.map((y) => y.year), narrow ? 4 : 9));
  const retired = years.find((y) => y.income.salary_cents === 0 && y.withdrawals_total_cents > 0);
  const taxCents = years.reduce((sum, y) => sum + y.taxes_cents, 0);
  const savedCents = years.reduce((sum, y) => sum + y.contributions_cents + y.surplus_cents, 0);
  return (
    <ChartFigure
      card
      title="Income and spending"
      summary={`${
        retired
          ? `From ${retired.year} the savings make up what income doesn’t cover: ${ledgerMoney(centsToAmount(retired.withdrawals_total_cents), WHOLE)} that year.`
          : 'Income covers spending in every year, without drawing on savings.'
      } Over the plan, ${ledgerMoney(centsToAmount(taxCents), WHOLE)} goes in taxes and ${ledgerMoney(centsToAmount(savedCents), WHOLE)} is saved.`}
      description={`A year, ${dollars.charAt(0).toLowerCase()}${dollars.slice(1)}`}
      columns={['Year', ...keys, ...lines.map((line) => LINE_LABELS[line.key])]}
      rows={data.map((d) => [d.year, ...keys.map((k) => <Money key={k} amount={d[k]} wholeUnits />), ...lines.map((line) => <Money key={line.key} amount={d[line.key]} wholeUnits />)])}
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
          layers={['grid', 'axes', 'bars', overLines(lines, data), 'markers', 'legends']}
          theme={chart.nivo}
          tooltip={({ id, value, indexValue, data: d }) => (
            <ChartTooltipBox>
              <Text as="div" color="gray" className="note-text">
                {indexValue}
              </Text>
              <Text as="div" size="2">
                {id}: {ledgerMoney(Number(value), WHOLE)}
              </Text>
              <Text as="div" size="2">
                Spending: {ledgerMoney(d.allSpending, WHOLE)} ({ledgerMoney(d.essentialSpending, WHOLE)} essential)
              </Text>
              <Text as="div" size="2">
                Taxes: {ledgerMoney(d.taxes, WHOLE)} · Saved: {ledgerMoney(d.saved, WHOLE)}
              </Text>
            </ChartTooltipBox>
          )}
        />
      </Box>
      <Legend
        items={[
          ...keys.map((key, at) => ({ label: key, color: colors[at] ?? chart.accent, swatch: true })),
          ...lines.map((line) => ({ label: LINE_LABELS[line.key], color: line.color, ...(line.dashed ? { dashed: true } : {}) })),
        ]}
      />
    </ChartFigure>
  );
};

/** The total balance of the plan shown against another's, year by year. */
export const balanceSeries = (years: readonly ProjectionYear[]) => years.map((y) => ({ x: String(y.year), y: centsToAmount(y.total_balance_cents) }));
