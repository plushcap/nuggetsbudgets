import { useSearchParams } from 'react-router-dom';
import { calendarDaysBetween, calendarDatePart, formatCalendarDate } from '../../utils/dateUtils';

/**
 * What the investment charts (performance, value over time) share: the range chips above them
 * and the days their time axis names.
 */

/** The ranges a chart can cover, as the chips name them. */
export const CHART_RANGES = [
  { value: '3m', label: '3 months' },
  { value: '1y', label: '1 year' },
  { value: '3y', label: '3 years' },
  { value: 'all', label: 'All' },
] as const;
export type ChartRange = (typeof CHART_RANGES)[number]['value'];

const RANGE_MONTHS: Record<ChartRange, number | null> = { '3m': 3, '1y': 12, '3y': 36, all: null };

const pad = (value: number, width: number) => String(value).padStart(width, '0');

/** The same day of the month `months` earlier, or that month's last day when it is shorter (May 31 → Feb 28). */
export function monthsBefore(day: string, months: number): string {
  const part = calendarDatePart(day);
  if (!part) return day;
  const [year, month, date] = part.split('-').map(Number) as [number, number, number];
  const index = year * 12 + (month - 1) - months;
  const toYear = Math.floor(index / 12);
  const toMonth = index - toYear * 12 + 1;
  // Day 0 of the next month is this month's last day.
  const lastDay = new Date(toYear, toMonth, 0).getDate();
  return `${pad(toYear, 4)}-${pad(toMonth, 2)}-${pad(Math.min(date, lastDay), 2)}`;
}

/** The first day a range covers, counted back from `today`; none for the whole history. */
export function rangeStart(range: ChartRange, today: string): string | undefined {
  const months = RANGE_MONTHS[range];
  return months === null ? undefined : monthsBefore(today, months);
}

/**
 * The range the address names (`?range=1y`), and how to choose another. The page's own default
 * is left out of the address, so a plain link to the page keeps meaning the default.
 */
export function useChartRange(fallback: ChartRange): [ChartRange, (next: ChartRange) => void] {
  const [params, setParams] = useSearchParams();
  const named = params.get('range');
  const range = CHART_RANGES.find((option) => option.value === named)?.value ?? fallback;
  const choose = (next: ChartRange) => {
    const nextParams = new URLSearchParams(params);
    if (next === fallback) nextParams.delete('range');
    else nextParams.set('range', next);
    setParams(nextParams, { replace: true });
  };
  return [range, choose];
}

/** A tick of a chart's time axis: how many days after the first day it stands, and what it says. */
export interface DateTick {
  day: number;
  label: string;
}

const DAY_STEPS = [1, 2, 7, 14];
const MONTH_STEPS = [1, 2, 3, 6, 12, 24, 60, 120];

/**
 * The days a time axis names between `first` and `last` ('YYYY-MM-DD'), at most `most` of them.
 * Up to about six weeks it names days ("Nov 3"); past that, the first of a month every one, two,
 * three or six months ("Mar", with the year on the first one and on each January), then years.
 */
export function dateTicks(first: string, last: string, most: number): DateTick[] {
  const span = calendarDaysBetween(first, last);
  const limit = Math.max(2, most);
  const dayLabel = (day: string) => formatCalendarDate(day, undefined, { month: 'short', day: 'numeric' });
  if (!Number.isFinite(span) || span <= 0) return [{ day: 0, label: dayLabel(first) }];

  if (span <= 45) {
    const step = DAY_STEPS.find((days) => span / days <= limit) ?? 28;
    const [year, month, date] = first.split('-').map(Number) as [number, number, number];
    const ticks: DateTick[] = [];
    for (let day = 0; day <= span; day += step) {
      const at = new Date(year, month - 1, date + day);
      ticks.push({ day, label: dayLabel(`${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1, 2)}-${pad(at.getDate(), 2)}`) });
    }
    return ticks;
  }

  const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
  // The first month whose first day is in the range.
  const from = first.slice(8, 10) === '01' ? monthIndex(first) : monthIndex(first) + 1;
  const to = monthIndex(last);
  const step = MONTH_STEPS.find((months) => (to - from) / months + 1 <= limit) ?? 120;
  const ticks: DateTick[] = [];
  for (let index = Math.ceil(from / step) * step; index <= to; index += step) {
    const year = Math.floor(index / 12);
    const month = index - year * 12 + 1;
    const day = `${pad(year, 4)}-${pad(month, 2)}-01`;
    const label =
      step >= 12
        ? String(year)
        : formatCalendarDate(day, undefined, ticks.length === 0 || month === 1 ? { month: 'short', year: 'numeric' } : { month: 'short' });
    ticks.push({ day: calendarDaysBetween(first, day), label });
  }
  return ticks.length > 0 ? ticks : [{ day: 0, label: dayLabel(first) }];
}
