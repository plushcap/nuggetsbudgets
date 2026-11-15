import { describe, it, expect } from 'vitest';
import { bucketCountText, bucketWhenText } from '../chartRanges';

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
