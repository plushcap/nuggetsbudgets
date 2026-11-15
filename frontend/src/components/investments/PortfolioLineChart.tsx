import React from 'react';
import { Box, Text } from '@radix-ui/themes';
import { ResponsiveLine, type ComputedDatum, type LineCustomSvgLayerProps } from '@nivo/line';
import { useChartTheme } from '../../hooks/useChartTheme';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { calendarDaysBetween, compareCalendarDates, formatCalendarDate } from '../../utils/dateUtils';
import { DAY_FORMAT } from './reportFigures';
import { dateTicks } from './chartDates';

/** One day's figure on a line. */
export interface ChartPoint {
  /** The day, 'YYYY-MM-DD'. */
  date: string;
  /** The amount, in the ledger's currency. */
  value: number;
  /** Nothing is known between the point before and this one: the line stops there and starts again here. */
  gap?: boolean;
  /** A line under the figure when the point is hovered ("2 holdings on an earlier close"). */
  detail?: string;
}

/** A line of the chart, its points oldest first. */
export interface ChartLine {
  /** Its name, shown when a point is hovered ("Value", "Money in"). */
  id: string;
  points: readonly ChartPoint[];
  /** `solid` (the default) is the chart's own line; `dashed` the one it is read against. */
  look?: 'solid' | 'dashed';
  /** The figure holds until the next point, then changes at once (money paid in), instead of sloping between points. */
  step?: boolean;
  /** The design's wash under the line, down to the axis. */
  wash?: boolean;
}

/** A level drawn across the whole chart: a figure known for one day only (the value today). */
export interface ChartLevel {
  value: number;
  label: string;
}

interface PortfolioLineChartProps {
  lines: readonly ChartLine[];
  level?: ChartLevel | undefined;
  /** The chart's height. Default 240px. */
  height?: string;
}

interface Datum {
  /** Days after the chart's first day. */
  x: number;
  y: number;
  date: string;
  gap: boolean;
  detail: string | null;
}
interface Series {
  id: string;
  data: Datum[];
  dashed: boolean;
  step: boolean;
  wash: boolean;
}

const WASH_ID = 'portfolio-line-wash';

/** A line's points in runs: a new run starts at each point marked as coming after a gap. */
function runsOf(points: readonly ComputedDatum<Series>[]): ComputedDatum<Series>[][] {
  const runs: ComputedDatum<Series>[][] = [];
  for (const point of points) {
    const run = runs[runs.length - 1];
    if (!run || point.data.gap) runs.push([point]);
    else run.push(point);
  }
  return runs;
}

/** The path through a run's points: straight from one to the next, or level then straight up or down (`step`). */
function pathOf(run: readonly ComputedDatum<Series>[], step: boolean): string {
  return run
    .map(({ position }, at) => (at === 0 ? `M${position.x},${position.y}` : step ? `H${position.x}V${position.y}` : `L${position.x},${position.y}`))
    .join('');
}

/**
 * The lines, drawn here rather than by nivo: one of them is dashed, one steps, and a line
 * breaks where nothing was recorded, none of which nivo's own layer does per line.
 */
const Lines: React.FC<LineCustomSvgLayerProps<Series>> = ({ series, innerHeight }) => (
  <g>
    {series.map((line) => {
      const runs = runsOf(line.data);
      return (
        <g key={line.id} data-line={line.id}>
          {line.wash &&
            runs.map((run, at) => {
              const first = run[0];
              return first && run.length > 1 ? (
                <path key={`wash-${at}`} d={`${pathOf(run, line.step)}V${innerHeight}H${first.position.x}Z`} fill={`url(#${WASH_ID})`} stroke="none" />
              ) : null;
            })}
          {runs.map((run, at) => {
            const first = run[0];
            if (!first) return null;
            // A day with nothing recorded on either side of it: a dot, since one point makes no line.
            if (run.length === 1) return <circle key={at} cx={first.position.x} cy={first.position.y} r={2.5} fill={line.color} />;
            return (
              <path
                key={at}
                d={pathOf(run, line.step)}
                fill="none"
                stroke={line.color}
                strokeWidth={line.dashed ? 2 : 2.5}
                strokeLinejoin="round"
                {...(line.dashed ? { strokeDasharray: '5 4' } : {})}
              />
            );
          })}
        </g>
      );
    })}
  </g>
);

/**
 * A portfolio's figures over time, as the investment reports draw them: the solid line in the
 * chart's own colour with the gold wash under it, a dashed line to read it against, a quiet
 * money axis and a time axis that names months. Days are placed by the calendar, so two
 * contributions a week apart sit a week apart whatever lies between them.
 */
const PortfolioLineChart: React.FC<PortfolioLineChartProps> = ({ lines, level, height = '240px' }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery('(max-width: 519px)');

  const days = lines.flatMap((line) => line.points.map((point) => point.date)).sort(compareCalendarDates);
  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  if (!firstDay || !lastDay) return null;

  const span = Math.max(calendarDaysBetween(firstDay, lastDay), 1);
  const series: Series[] = lines
    .filter((line) => line.points.length > 0)
    .map((line) => ({
      id: line.id,
      dashed: line.look === 'dashed',
      step: line.step ?? false,
      wash: line.wash ?? false,
      data: line.points.map((point) => ({
        x: calendarDaysBetween(firstDay, point.date),
        y: point.value,
        date: point.date,
        gap: point.gap ?? false,
        detail: point.detail ?? null,
      })),
    }));

  // Room above and below the figures, never below zero for figures that aren't.
  const values = [...lines.flatMap((line) => line.points.map((point) => point.value)), ...(level ? [level.value] : [])];
  const lowest = Math.min(...values);
  const highest = Math.max(...values);
  const room = (highest - lowest) * 0.08 || Math.max(Math.abs(highest) * 0.08, 1);
  const floor = lowest >= 0 ? Math.max(0, lowest - room) : lowest - room;
  const ceiling = highest + room;

  const ticks = dateTicks(firstDay, lastDay, narrow ? 4 : 8);
  const tickLabels = new Map(ticks.map((tick) => [tick.day, tick.label]));

  return (
    <Box height={height}>
      <ResponsiveLine<Series>
        data={series}
        margin={{ top: 12, right: 12, bottom: 28, left: 56 }}
        xScale={{ type: 'linear', min: 0, max: span, nice: false }}
        yScale={{ type: 'linear', min: floor, max: ceiling, nice: false }}
        axisTop={null}
        axisRight={null}
        axisBottom={{ tickSize: 0, tickPadding: 8, tickValues: ticks.map((tick) => tick.day), format: (day) => tickLabels.get(Number(day)) ?? '' }}
        axisLeft={{ tickSize: 0, tickPadding: 8, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
        enableGridX={false}
        gridYValues={4}
        colors={(line) => (line.dashed ? (chart.series[1] ?? chart.axis) : chart.accent)}
        enablePoints={false}
        // The design's wash under the line: the theme's gold, thinned.
        defs={[
          {
            id: WASH_ID,
            type: 'linearGradient',
            colors: [
              { offset: 0, color: 'var(--accent-9)', opacity: 0.28 },
              { offset: 100, color: 'var(--accent-9)', opacity: 0.1 },
            ],
          },
        ]}
        markers={
          level
            ? [
                {
                  axis: 'y',
                  value: level.value,
                  lineStyle: { stroke: chart.accent, strokeWidth: 2.5 },
                  legend: level.label,
                  legendPosition: 'top-left',
                  textStyle: { fill: chart.text, fontSize: 12 },
                },
              ]
            : []
        }
        layers={['grid', 'markers', 'axes', Lines, 'crosshair', 'mesh']}
        useMesh
        theme={chart.nivo}
        tooltip={({ point }) => (
          <Box px="3" py="2" className="whitespace-nowrap rounded-[var(--radius-3)] bg-[var(--color-panel-solid)] border border-[var(--gray-6)] text-[var(--gray-12)]">
            <Text as="div" size="1" weight="bold">
              {formatCalendarDate(point.data.date, undefined, DAY_FORMAT)}
            </Text>
            <Text as="div" size="1">
              {point.seriesId}: {ledgerMoney(point.data.y)}
            </Text>
            {point.data.detail && (
              <Text as="div" size="1" color="gray">
                {point.data.detail}
              </Text>
            )}
          </Box>
        )}
      />
    </Box>
  );
};

export default PortfolioLineChart;
