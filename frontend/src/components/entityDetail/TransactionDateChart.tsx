import React from 'react';
import { Box } from '@radix-ui/themes';
import { ResponsiveLine } from '@nivo/line';
import { useChartTheme } from '../../hooks/useChartTheme';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import ChartFigure from '../ChartFigure';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { centsOf, centsToAmount } from '../../utils/currency';
import { ChartTooltip } from './transactionRowActions';
import {
  bucketCountText,
  bucketWhenText,
  getBucketAxisLegend,
  type ChartBucket,
} from '../../utils/chartRanges';

/** One point: a day, week or month by transaction date (its label, getBucketKey's), and the size of its net. */
export interface DateTotal {
  label: string;
  total: number;
}

interface TransactionDateChartProps {
  /** Every bucket of the range, oldest first, an empty one at 0. */
  points: readonly DateTotal[];
  bucket: ChartBucket;
  title: string;
}

const AREA_FILL = 'transaction-date-area';

/** Labels along the axis: about six, or four where a phone leaves no room for more. */
const WIDE_TICKS = 6;
const NARROW_TICKS = 4;
const NARROW = '(max-width: 519px)';
const tickEvery = (points: number, ticks: number): number =>
  Math.max(1, Math.ceil(points / ticks));

/**
 * A budget item's transactions by their dates, as a line over a tinted area: each day, week or
 * month of the range (by its length) the size of the net of the transactions dated in it,
 * whatever period they are filed under. The budget-period view is the bars beside it.
 */
const TransactionDateChart: React.FC<TransactionDateChartProps> = ({
  points,
  bucket,
  title,
}) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const total = centsToAmount(
    points.reduce((sum, point) => sum + centsOf(point.total), 0)
  );
  const peak = points.reduce<DateTotal | null>(
    (top, point) =>
      point.total > 0 && (!top || point.total > top.total) ? point : top,
    null
  );
  const summary = peak
    ? `${ledgerMoney(total)} in total ${bucketCountText(bucket, points.length)}; the most, ${ledgerMoney(peak.total)}, ${bucketWhenText(bucket, peak.label)}.`
    : 'No transactions in this range.';
  const every = tickEvery(points.length, narrow ? NARROW_TICKS : WIDE_TICKS);
  const data = points.map((point) => ({ x: point.label, y: point.total }));
  const top = Math.max(0, ...points.map((point) => point.total));

  return (
    <ChartFigure
      title={title}
      summary={summary}
      columns={[getBucketAxisLegend(bucket), 'Total']}
      rows={points.map((point) => [point.label, ledgerMoney(point.total)])}
    >
      <Box height="240px">
        <ResponsiveLine
          data={[{ id: 'Total', data }]}
          margin={{ top: 16, right: 24, bottom: 28, left: 56 }}
          xScale={{ type: 'point' }}
          // Room above the highest point, so the line never rides the frame.
          yScale={{ type: 'linear', min: 0, max: top > 0 ? top * 1.1 : 'auto' }}
          colors={[chart.accent]}
          lineWidth={2}
          enableArea
          areaBaselineValue={0}
          areaOpacity={1}
          // A tint of the theme's accent (a stop takes the variable itself, so it follows the theme).
          defs={[
            {
              id: AREA_FILL,
              type: 'linearGradient',
              colors: [
                { offset: 0, color: 'var(--accent-9)', opacity: 0.28 },
                { offset: 100, color: 'var(--accent-9)', opacity: 0.12 },
              ],
            },
          ]}
          fill={[{ match: '*', id: AREA_FILL }]}
          enablePoints={points.length <= 31}
          pointSize={5}
          enableGridX={false}
          gridYValues={4}
          axisTop={null}
          axisRight={null}
          axisBottom={{
            tickSize: 0,
            tickPadding: 10,
            tickValues: data
              .filter((_, at) => (data.length - 1 - at) % every === 0)
              .map((point) => point.x),
          }}
          axisLeft={{
            tickSize: 0,
            tickPadding: 10,
            tickValues: 4,
            format: (value) => ledgerMoney(Number(value), { compact: true }),
          }}
          useMesh
          theme={chart.nivo}
          tooltip={({ point }) => (
            <ChartTooltip
              value={ledgerMoney(Number(point.data.y))}
              label={String(point.data.x)}
            />
          )}
        />
      </Box>
    </ChartFigure>
  );
};

export default TransactionDateChart;
