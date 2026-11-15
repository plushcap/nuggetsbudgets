import { describe, it, expect } from 'vitest';
import { pinTimeZone } from '../../../test/timeZone';
import { dateTicks, monthsBefore, rangeStart } from '../chartDates';
import { GAP_DAYS, valueLine } from '../valueSeries';

// West of UTC, where a day read as a UTC instant would land on the day before.
pinTimeZone('America/Los_Angeles');

describe('monthsBefore', () => {
  it('keeps the day of the month, across a year', () => {
    expect(monthsBefore('2026-11-14', 3)).toBe('2026-08-14');
    expect(monthsBefore('2026-02-10', 3)).toBe('2025-11-10');
    expect(monthsBefore('2026-11-14', 36)).toBe('2023-11-14');
  });

  it("stops at the month's last day when it is shorter", () => {
    expect(monthsBefore('2026-05-31', 3)).toBe('2026-02-28');
    expect(monthsBefore('2024-05-31', 3)).toBe('2024-02-29');
    expect(monthsBefore('2026-12-31', 1)).toBe('2026-11-30');
  });
});

describe('rangeStart', () => {
  it('counts back from today, and has no start for the whole history', () => {
    expect(rangeStart('3m', '2026-11-14')).toBe('2026-08-14');
    expect(rangeStart('1y', '2026-11-14')).toBe('2025-11-14');
    expect(rangeStart('3y', '2026-11-14')).toBe('2023-11-14');
    expect(rangeStart('all', '2026-11-14')).toBeUndefined();
  });
});

describe('dateTicks', () => {
  it('names days across a few weeks', () => {
    expect(dateTicks('2026-11-01', '2026-11-15', 8)).toEqual([
      { day: 0, label: 'Nov 1' },
      { day: 2, label: 'Nov 3' },
      { day: 4, label: 'Nov 5' },
      { day: 6, label: 'Nov 7' },
      { day: 8, label: 'Nov 9' },
      { day: 10, label: 'Nov 11' },
      { day: 12, label: 'Nov 13' },
      { day: 14, label: 'Nov 15' },
    ]);
  });

  it('names the first of each month across a few months, the year on the first and on January', () => {
    expect(dateTicks('2025-10-20', '2026-02-10', 8)).toEqual([
      { day: 12, label: 'Nov 2025' },
      { day: 42, label: 'Dec' },
      { day: 73, label: 'Jan 2026' },
      { day: 104, label: 'Feb' },
    ]);
  });

  it('spaces the months out to fit, on months that divide the year evenly', () => {
    const ticks = dateTicks('2024-12-12', '2026-11-14', 8);
    expect(ticks.map((tick) => tick.label)).toEqual(['Jan 2025', 'Jul', 'Jan 2026', 'Jul']);
    expect(dateTicks('2024-12-12', '2026-11-14', 4).map((tick) => tick.label)).toEqual(['2025', '2026']);
  });

  it('names years across many of them', () => {
    expect(dateTicks('2015-03-01', '2026-11-14', 8).map((tick) => tick.label)).toEqual(['2016', '2018', '2020', '2022', '2024', '2026']);
  });

  it('names the one day of a range that is a single day', () => {
    expect(dateTicks('2026-11-14', '2026-11-14', 8)).toEqual([{ day: 0, label: 'Nov 14' }]);
  });
});

describe('valueLine', () => {
  const day = (snapshot_date: string, total_value: number, stale_securities = 0) => ({ snapshot_date, total_value, cost_basis: null, stale_securities });

  it('breaks the line where more than a few days have no recorded value, and says which', () => {
    const line = valueLine([day('2026-03-01', 100), day('2026-03-02', 101), day(`2026-03-${String(2 + GAP_DAYS + 1).padStart(2, '0')}`, 104), day('2026-03-09', 105)]);
    expect(line.points.map((point) => point.gap ?? false)).toEqual([false, false, true, false]);
    expect(line.gaps).toEqual([{ from: '2026-03-02', to: '2026-03-08', days: 5 }]);
  });

  it('joins days a weekend apart', () => {
    const line = valueLine([day('2026-03-06', 100), day('2026-03-09', 101)]);
    expect(line.points.some((point) => point.gap)).toBe(false);
    expect(line.gaps).toEqual([]);
  });

  it('says on a day how many holdings were valued on an earlier close', () => {
    const line = valueLine([day('2026-03-06', 100, 1), day('2026-03-07', 100, 3), day('2026-03-08', 100)]);
    expect(line.points.map((point) => point.detail)).toEqual(['1 holding on an earlier close', '3 holdings on an earlier close', undefined]);
  });
});
