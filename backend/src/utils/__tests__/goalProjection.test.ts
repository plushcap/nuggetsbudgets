import { describe, expect, it } from 'vitest';
import { SAVING_MONTHS_CASES, monthsToSaveIn, targetDayPassed } from '@nuggets/shared';
import { projectedDay } from '../goalProjection.js';

// The cases the browser's suggested monthly amount is tested against too (@nuggets/shared):
// one count of months, for a goal and an envelope, on the server and in the browser.
describe('the shared month count', () => {
  it.each(SAVING_MONTHS_CASES)('$today to $target ($why): $months, passed $passed', ({ today, target, months, passed }) => {
    expect(monthsToSaveIn(today, target)).toBe(months);
    expect(targetDayPassed(today, target)).toBe(passed);
  });
});

describe('projectedDay', () => {
  it('is the first day of the month after the months of saving, this month the first of them', () => {
    expect(projectedDay('2026-11-15', 1, null)).toBe('2026-12-01');
    expect(projectedDay('2026-11-15', 2, null)).toBe('2027-01-01');
    expect(projectedDay('2026-11-01', 2, null)).toBe('2027-01-01');
    expect(projectedDay('2026-11-30', 2, null)).toBe('2027-01-01');
    expect(projectedDay('2026-12-31', 1, null)).toBe('2027-01-01');
    expect(projectedDay('2026-12-31', 14, null)).toBe('2028-02-01');
    // No day of the month to clamp: Jan 31 and a month is Feb 1, in a leap year or not.
    expect(projectedDay('2028-01-31', 1, null)).toBe('2028-02-01');
    expect(projectedDay('2028-02-29', 12, null)).toBe('2029-02-01');
  });

  it('is the target date when one amount this month meets a date in this month', () => {
    expect(projectedDay('2026-11-15', 1, '2026-11-15')).toBe('2026-11-15');
    expect(projectedDay('2026-11-15', 1, '2026-11-30')).toBe('2026-11-30');
    // Two amounts don't fit this month, and a date gone by is met by nothing.
    expect(projectedDay('2026-11-15', 2, '2026-11-30')).toBe('2027-01-01');
    expect(projectedDay('2026-11-15', 1, '2026-11-14')).toBe('2026-12-01');
    // A later target date changes nothing.
    expect(projectedDay('2026-11-15', 1, '2026-12-01')).toBe('2026-12-01');
    expect(projectedDay('2026-11-15', 1, '2027-06-30')).toBe('2026-12-01');
  });

  // What "on pace" means everywhere: the months it takes are no more than the months left to
  // save in, which is the same as the projected day being on or before the target date.
  it.each(SAVING_MONTHS_CASES.filter((c) => !c.passed))('is on or before $target from $today exactly within $months months ($why)', ({ today, target, months }) => {
    for (let takes = 1; takes <= months + 14; takes++) {
      const day = projectedDay(today, takes, target);
      expect({ takes, inTime: day !== null && day <= target }).toEqual({ takes, inTime: takes <= months });
    }
  });

  it.each(SAVING_MONTHS_CASES.filter((c) => c.passed))('is after a target gone by: $target from $today ($why)', ({ today, target }) => {
    for (let takes = 1; takes <= 14; takes++) expect(projectedDay(today, takes, target)! > target).toBe(true);
  });

  it('has no day past the last year a date may be in, or for months that are not a number', () => {
    expect(projectedDay('2026-11-15', 11_677, null)).toBe('2999-12-01');
    expect(projectedDay('2026-11-15', 11_678, null)).toBeNull();
    expect(projectedDay('2026-11-15', 100_000_000, null)).toBeNull();
    expect(projectedDay('2026-11-15', Infinity, null)).toBeNull();
    expect(projectedDay('2026-11-15', NaN, null)).toBeNull();
  });
});
