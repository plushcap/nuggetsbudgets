import React from 'react';
import { Box, Flex, Text } from '@radix-ui/themes';
import { ResponsiveLine, type LineCustomSvgLayer, type SliceTooltipProps } from '@nivo/line';
import { useChartTheme } from '../../hooks/useChartTheme';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { moneyAxis } from '../../utils/moneyAxis';
import { axisTicks } from '../../utils/chartAxis';
import { ledgerMoney } from '../LedgerMoneyFormat';

/** One point of a line: where it sits along the axis (its label, unique in the chart) and its amount. */
export interface TrendPoint {
  x: string;
  y: number;
}

/** A line of the chart. The first is the figure itself, drawn solid over a tinted area; a `dashed` one is what it is read against. */
export interface TrendSeries {
  id: string;
  data: TrendPoint[];
  dashed?: boolean;
}

interface TrendChartProps {
  /** The lines, the main one first. A line may stop short of the others: the labels are the longest line's, which starts where the others do. */
  series: readonly TrendSeries[];
  /** The chart's height in px. */
  height?: number;
  /** Tint the area under the first line. Default: yes; not for lines of equal standing (one per account). */
  area?: boolean;
  /** The tooltip's amounts in whole units ($1,235): a projection's, which is no more exact than that. */
  wholeUnits?: boolean;
}

/** How a line is drawn: the main one 2.5px solid, a dashed one 2px in 5-4 dashes (the design's two-line chart). */
const LINE_WIDTH = 2.5;
const DASHED_WIDTH = 2;
const DASHES = '5 4';

/** How many labels fit along the bottom: seven across a card on a desktop, four on a phone. */
const LABELS = { wide: 7, narrow: 4 } as const;
const NARROW = '(max-width: 519px)';

/**
 * The lines and the area under the first, in place of nivo's own `areas` and `lines` layers:
 * nivo draws every series the same way, and here only the first has an area and the others may
 * be dashed. The area is a tint of the theme's gold (the variable itself, so it follows the theme).
 */
const TrendLines: LineCustomSvgLayer<TrendSeries> = ({ series, lineGenerator, areaGenerator, enableArea }) => {
  const [main] = series;
  const area = enableArea && main ? areaGenerator(main.data.map((datum) => datum.position)) : null;
  return (
    <g>
      {area && <path d={area} fill="var(--accent-9)" fillOpacity={0.2} stroke="none" />}
      {series.map((line) => {
        const d = lineGenerator(line.data.map((datum) => datum.position));
        return d ? (
          <path
            key={String(line.id)}
            d={d}
            fill="none"
            stroke={line.color}
            strokeWidth={line.dashed ? DASHED_WIDTH : LINE_WIDTH}
            strokeLinejoin="round"
            {...(line.dashed ? { strokeDasharray: DASHES } : {})}
          />
        ) : null;
      })}
    </g>
  );
};

/** A line as the legend and the tooltip show it: a short stroke in its colour, dashed when the line is. */
export const LineKey: React.FC<{ color: string; dashed?: boolean }> = ({ color, dashed = false }) => (
  <svg width="18" height="8" viewBox="0 0 18 8" aria-hidden="true" className="shrink-0">
    <line x1="0" y1="4" x2="18" y2="4" stroke={color} strokeWidth={dashed ? DASHED_WIDTH : LINE_WIDTH} {...(dashed ? { strokeDasharray: DASHES } : {})} />
  </svg>
);

/**
 * A chart's tooltip box: the panel's fill with a hairline, as a menu has. As wide as its words
 * (nivo's box beside the pointer would otherwise squeeze them a word a line), up to half the
 * screen's width, where they wrap: nivo puts it on the pointer's roomier side, which is at least
 * that wide, so on a phone it stays on the screen.
 */
export const ChartTooltipBox: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Box px="3" py="2" width="max-content" maxWidth="calc(50vw - 1rem)" className="rounded-[var(--radius-3)] border border-[var(--hairline)] bg-[var(--color-panel-solid)] shadow-[var(--shadow-3)]">
    {children}
  </Box>
);

/** What the pointer is over: the point's label, then each line's amount there. */
const SliceTooltip: React.FC<SliceTooltipProps<TrendSeries> & { dashed: ReadonlySet<string>; wholeUnits: boolean }> = ({ slice, dashed, wholeUnits }) => {
  const [first] = slice.points;
  return (
    <ChartTooltipBox>
      {first && (
        <Text as="div" color="gray" className="note-text whitespace-nowrap">
          {String(first.data.x)}
        </Text>
      )}
      {[...slice.points]
        .sort((a, b) => a.seriesIndex - b.seriesIndex)
        .map((point) => (
          <Flex key={point.id} align="center" justify="between" gap="4">
            <Flex align="center" gap="2">
              <LineKey color={point.seriesColor} dashed={dashed.has(String(point.seriesId))} />
              <Text size="2" className="whitespace-nowrap">
                {String(point.seriesId)}
              </Text>
            </Flex>
            <Text size="2" weight="bold" className="whitespace-nowrap tabular-nums">
              {ledgerMoney(Number(point.data.y), { wholeUnits })}
            </Text>
          </Flex>
        ))}
    </ChartTooltipBox>
  );
};

/**
 * A report's line chart, as the design draws one: the figure as a solid line over a gold-tinted
 * area, what it is read against as a dashed line, quiet grid lines and no frame. The colours are
 * the theme's (useChartTheme): navy then gold on paper, gold then slate blue on navy.
 *
 * The amounts' axis has round ticks labelled as precisely as their step needs (moneyAxis).
 */
const TrendChart: React.FC<TrendChartProps> = ({ series, height = 240, area = true, wholeUnits = false }) => {
  const chart = useChartTheme();
  // The labels along the bottom: the longest line's (lines may end at different points: a
  // shorter plan's stops where its years do).
  const main = series.reduce<TrendPoint[]>((longest, line) => (line.data.length > longest.length ? line.data : longest), []);
  const axis = moneyAxis(series.flatMap((line) => line.data.map((point) => point.y)), 4);
  const narrow = useMediaQuery(NARROW);
  const dashed = new Set(series.filter((line) => line.dashed).map((line) => line.id));
  return (
    <Box height={`${height}px`}>
      <ResponsiveLine<TrendSeries>
        data={series}
        margin={{ top: 12, right: narrow ? 24 : 36, bottom: 30, left: narrow ? 52 : 60 }}
        xScale={{ type: 'point' }}
        yScale={{ type: 'linear', min: axis.min, max: axis.max, nice: false, stacked: false, reverse: false }}
        colors={chart.series}
        // Read by TrendLines, which draws the area itself, down to the axis' foot (not to zero,
        // which may be far below it).
        enableArea={area}
        areaBaselineValue={axis.min}
        layers={['grid', 'axes', TrendLines, 'crosshair', 'slices']}
        enableGridX={false}
        gridYValues={axis.tickValues}
        axisTop={null}
        axisRight={null}
        axisBottom={{
          tickSize: 0,
          tickPadding: 10,
          // Counted back from the latest point, so today's label is always shown.
          tickValues: axisTicks(main.map((point) => point.x), narrow ? LABELS.narrow : LABELS.wide),
        }}
        axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: axis.tickValues, format: (value: number | string) => axis.format(Number(value)) }}
        enableSlices="x"
        sliceTooltip={({ axis: sliceAxis, slice }) => <SliceTooltip axis={sliceAxis} slice={slice} dashed={dashed} wholeUnits={wholeUnits} />}
        theme={{ ...chart.nivo, axis: { ...chart.nivo.axis, domain: { line: { strokeWidth: 0 } } } }}
      />
    </Box>
  );
};

export default TrendChart;
