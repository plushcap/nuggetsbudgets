// Shared bar-graph time-range options + bucketing helpers used by the tag and
// budget item detail pages. The shortest range uses daily bars (fast to load
// and useful for recent day-by-day detail); mid ranges use weekly bars and the
// longest ranges use monthly bars. Only the selected window is fetched so the
// pages load fast instead of pulling years of history up front.

export type ChartBucket = 'day' | 'week' | 'month';

export interface ChartRangeOption {
  key: string;
  label: string;
  days?: number;
  months?: number;
  bucket: ChartBucket;
}

export const CHART_RANGE_OPTIONS: [ChartRangeOption, ...ChartRangeOption[]] = [
  { key: '1m', label: '1 month', days: 30, bucket: 'day' },
  { key: '3m', label: '3 months', months: 3, bucket: 'week' },
  { key: '6m', label: '6 months', months: 6, bucket: 'week' },
  { key: '12m', label: '12 months', months: 12, bucket: 'month' },
  { key: '24m', label: '24 months', months: 24, bucket: 'month' },
  { key: '36m', label: '36 months', months: 36, bucket: 'month' },
];

// Resolve a range option by key, falling back to the first (default) option.
export const getChartRangeOption = (key: string): ChartRangeOption =>
  CHART_RANGE_OPTIONS.find(o => o.key === key) || CHART_RANGE_OPTIONS[0];

// Compute the inclusive start date for a given range option.
export const getRangeStartDate = (option: ChartRangeOption): Date => {
  const start = new Date();
  if (option.days) {
    start.setDate(start.getDate() - option.days);
  } else if (option.months) {
    start.setMonth(start.getMonth() - option.months);
  }
  start.setHours(0, 0, 0, 0);
  return start;
};

// Start of the week (Sunday) for a given date, at midnight.
export const getStartOfWeek = (date: Date): Date => {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - d.getDay());
  return d;
};

// The display label + chronological sort key for the bucket a date falls into.
export const getBucketKey = (date: Date, bucket: ChartBucket): { label: string; sortKey: Date } => {
  if (bucket === 'day') {
    return {
      label: date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      sortKey: new Date(date.getFullYear(), date.getMonth(), date.getDate()),
    };
  }
  if (bucket === 'week') {
    const weekStart = getStartOfWeek(date);
    return {
      label: weekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      sortKey: weekStart,
    };
  }
  return {
    label: date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
    sortKey: new Date(date.getFullYear(), date.getMonth(), 1),
  };
};

/** How many buckets a chart has, in words that say what a bucket is: "on 6 days", "across 3 weeks", "across 1 month". */
export const bucketCountText = (bucket: ChartBucket, count: number): string => {
  const unit = bucket === 'day' ? 'day' : bucket === 'week' ? 'week' : 'month';
  return `${bucket === 'day' ? 'on' : 'across'} ${count} ${count === 1 ? unit : `${unit}s`}`;
};

/** A bucket by its label (getBucketKey's), in a sentence: "on Nov 3", "in the week of Nov 2", "in Nov 2026". */
export const bucketWhenText = (bucket: ChartBucket, label: string): string =>
  bucket === 'day' ? `on ${label}` : bucket === 'week' ? `in the week of ${label}` : `in ${label}`;

/**
 * Every bucket from `start` to `end` (local calendar days, inclusive), oldest first, by
 * getBucketKey's labels: a chart that draws a line through them shows a day, week or month with
 * nothing in it as nothing, rather than joining the ones either side.
 */
export const bucketsBetween = (start: Date, end: Date, bucket: ChartBucket): { label: string; sortKey: Date }[] => {
  const at =
    bucket === 'day'
      ? new Date(start.getFullYear(), start.getMonth(), start.getDate())
      : bucket === 'week'
        ? getStartOfWeek(start)
        : new Date(start.getFullYear(), start.getMonth(), 1);
  const buckets: { label: string; sortKey: Date }[] = [];
  while (at <= end) {
    buckets.push(getBucketKey(at, bucket));
    if (bucket === 'day') at.setDate(at.getDate() + 1);
    else if (bucket === 'week') at.setDate(at.getDate() + 7);
    else at.setMonth(at.getMonth() + 1);
  }
  return buckets;
};

// X-axis legend label for a bucket granularity.
export const getBucketAxisLegend = (bucket: ChartBucket): string =>
  bucket === 'day' ? 'Day' : bucket === 'week' ? 'Week' : 'Month';
