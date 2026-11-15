import type { ValueSeriesPoint } from '@nuggets/shared';
import { calendarDaysBetween } from '../../utils/dateUtils';
import { counted } from './reportFigures';
import type { ChartPoint } from './PortfolioLineChart';

/**
 * The portfolio's recorded daily values (GET /investments/reports/value-series) as a chart
 * line. A value is recorded each day the price sync runs, so a stretch of days without one is
 * a stretch nothing is known about: the line stops there instead of sloping across it.
 */

/** Days between two recorded values past which the stretch between them counts as a gap. */
export const GAP_DAYS = 5;

/** A stretch with no recorded value: the last day before it and the first day after. */
export interface ValueGap {
  from: string;
  to: string;
  days: number;
}

export interface ValueLine {
  points: ChartPoint[];
  gaps: ValueGap[];
}

/** The recorded values as chart points, broken at each gap, and the gaps themselves. */
export function valueLine(series: readonly ValueSeriesPoint[]): ValueLine {
  const points: ChartPoint[] = [];
  const gaps: ValueGap[] = [];
  let before: ValueSeriesPoint | undefined;
  for (const day of series) {
    const since = before ? calendarDaysBetween(before.snapshot_date, day.snapshot_date) : 0;
    const gap = before !== undefined && since > GAP_DAYS;
    if (gap && before) gaps.push({ from: before.snapshot_date, to: day.snapshot_date, days: since - 1 });
    points.push({
      date: day.snapshot_date,
      value: day.total_value,
      ...(gap ? { gap: true } : {}),
      ...(day.stale_securities > 0 ? { detail: `${counted(day.stale_securities, 'holding', 'holdings')} on an earlier close` } : {}),
    });
    before = day;
  }
  return { points, gaps };
}
