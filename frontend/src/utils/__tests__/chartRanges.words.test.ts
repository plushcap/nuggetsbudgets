import { describe, it, expect } from 'vitest';
import { bucketCountText, bucketWhenText, bucketsBetween } from '../chartRanges';

// A chart's bars are days, weeks or months, by its range. Its one-line summary called them
// all "periods", which on a budget page means budget months: "across 6 periods … in Nov 3".
describe('a chart summary’s words for its buckets', () => {
  it('counts the buckets as what they are', () => {
    expect(bucketCountText('day', 6)).toBe('on 6 days');
    expect(bucketCountText('day', 1)).toBe('on 1 day');
    expect(bucketCountText('week', 3)).toBe('across 3 weeks');
    expect(bucketCountText('week', 1)).toBe('across 1 week');
    expect(bucketCountText('month', 12)).toBe('across 12 months');
    expect(bucketCountText('month', 1)).toBe('across 1 month');
  });

  it('says when a bucket was, by its label', () => {
    expect(bucketWhenText('day', 'Nov 3')).toBe('on Nov 3');
    expect(bucketWhenText('week', 'Nov 2')).toBe('in the week of Nov 2');
    expect(bucketWhenText('month', 'Nov 2026')).toBe('in Nov 2026');
  });
});

// A line through the buckets needs the empty ones too: a month with nothing in it is a zero, not a gap.
describe('every bucket between two days', () => {
  it('lists each day, week (from its Sunday) or month, both ends included', () => {
    const labels = (start: Date, end: Date, bucket: 'day' | 'week' | 'month') => bucketsBetween(start, end, bucket).map((b) => b.label);
    expect(labels(new Date(2026, 9, 30), new Date(2026, 10, 2), 'day')).toEqual(['Oct 30', 'Oct 31', 'Nov 1', 'Nov 2']);
    // Wed Oct 28 is in the week of Sun Oct 25; Mon Nov 9 in the week of Nov 8.
    expect(labels(new Date(2026, 9, 28), new Date(2026, 10, 9), 'week')).toEqual(['Oct 25', 'Nov 1', 'Nov 8']);
    expect(labels(new Date(2025, 9, 23), new Date(2026, 10, 23), 'month')).toEqual([
      'Oct 2025', 'Nov 2025', 'Dec 2025', 'Jan 2026', 'Feb 2026', 'Mar 2026', 'Apr 2026',
      'May 2026', 'Jun 2026', 'Jul 2026', 'Aug 2026', 'Sep 2026', 'Oct 2026', 'Nov 2026',
    ]);
    // From the 31st, a month later is the next month's first, never a skipped month.
    expect(labels(new Date(2026, 0, 31), new Date(2026, 2, 1), 'month')).toEqual(['Jan 2026', 'Feb 2026', 'Mar 2026']);
    expect(labels(new Date(2026, 10, 3), new Date(2026, 10, 2), 'day')).toEqual([]);
  });
});
