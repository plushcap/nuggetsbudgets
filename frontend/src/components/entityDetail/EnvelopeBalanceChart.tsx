import React, { useMemo } from 'react';
import { Box } from '@radix-ui/themes';
import { ResponsiveLine } from '@nivo/line';
import type { BudgetItemHistory } from '../../services/api';
import { useChartTheme } from '../../hooks/useChartTheme';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import ChartFigure from '../ChartFigure';
import EmptyState from '../EmptyState';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { ChartTooltip } from './transactionRowActions';

interface EnvelopeBalanceChartProps {
  /** The envelope's figures at each of its recent periods, oldest first (GET /budget-items/:uuid/history). */
  periods: BudgetItemHistory['periods'];
  /** The amount the envelope is saving toward, drawn as a dashed line; none without one. */
  target?: number | null;
}

// A line needs two points: with one nivo draws nothing, with none it logs an error per path.
const MIN_POINTS = 2;

const AREA_FILL = 'envelope-balance-area';

/** Labels along the axis: about six, or four where a phone leaves no room for more. */
const WIDE_TICKS = 6;
const NARROW_TICKS = 4;
const NARROW = '(max-width: 519px)';
const tickEvery = (points: number, ticks: number): number => Math.max(1, Math.ceil(points / ticks));

/**
 * An envelope's balance at the end of each of its recent periods, as a line over a tinted area:
 * what it had left after each month's budget, spending and money moved, from the event log
 * (never a stored total).
 */
const EnvelopeBalanceChart: React.FC<EnvelopeBalanceChartProps> = ({ periods, target }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const points = useMemo(
    () => periods.map((period) => ({ x: `${period.month.slice(0, 3)} ${period.year}`, y: period.remaining, name: period.period_name })),
    [periods],
  );
  const last = points[points.length - 1];
  const hasTarget = target != null && target > 0;
  const summary = last
    ? `${ledgerMoney(last.y)} at the end of ${last.name}${hasTarget ? `, against a target of ${ledgerMoney(target)}` : ''}.`
    : 'No balance history.';
  const top = Math.max(...points.map((point) => point.y), hasTarget ? target : 0);
  const bottom = Math.min(0, ...points.map((point) => point.y));
  const every = tickEvery(points.length, narrow ? NARROW_TICKS : WIDE_TICKS);

  return (
    <ChartFigure
      card
      title="Envelope balance, past 2 years"
      note="Month-end balance"
      summary={summary}
      columns={['Month', 'Balance']}
      rows={points.map((point) => [point.name, <Money key={point.name} amount={point.y} tone="negative" />])}
    >
      {points.length < MIN_POINTS ? (
        <EmptyState bare compact level="none" title="Not enough history to chart yet" description="The line starts with the envelope's second month." />
      ) : (
        <Box height="220px">
          <ResponsiveLine
            data={[{ id: 'Balance', data: points }]}
            margin={{ top: 16, right: 32, bottom: 28, left: 56 }}
            xScale={{ type: 'point' }}
            // Room above the highest month (and the target), so the line never rides the frame.
            yScale={{ type: 'linear', min: bottom, max: top > 0 ? top * 1.1 : 'auto' }}
            colors={[chart.accent]}
            lineWidth={2}
            enableArea
            areaBaselineValue={bottom}
            areaOpacity={1}
            // The area under the line is a tint of the theme's gold (a stop takes the variable
            // itself, so it follows the theme without being resolved here).
            defs={[{ id: AREA_FILL, type: 'linearGradient', colors: [{ offset: 0, color: 'var(--accent-9)', opacity: 0.28 }, { offset: 100, color: 'var(--accent-9)', opacity: 0.12 }] }]}
            fill={[{ match: '*', id: AREA_FILL }]}
            enablePoints={false}
            enableGridX={false}
            gridYValues={4}
            axisTop={null}
            axisRight={null}
            axisBottom={{
              tickSize: 0,
              tickPadding: 10,
              tickValues: points.filter((_, at) => (points.length - 1 - at) % every === 0).map((point) => point.x),
            }}
            axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
            markers={
              hasTarget
                ? [
                    {
                      axis: 'y',
                      value: target,
                      lineStyle: { stroke: chart.warning, strokeWidth: 1.5, strokeDasharray: '6 4' },
                      legend: `Target ${ledgerMoney(target)}`,
                      legendPosition: 'top-left',
                      textStyle: { fill: chart.text, fontSize: 11, fontWeight: 600 },
                    },
                  ]
                : []
            }
            useMesh
            theme={chart.nivo}
            tooltip={({ point }) => <ChartTooltip value={ledgerMoney(Number(point.data.y))} label={String(point.data.x)} />}
          />
        </Box>
      )}
    </ChartFigure>
  );
};

export default EnvelopeBalanceChart;
