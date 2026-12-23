import { describe, it, expect } from 'vitest';
import { missingNextMonth, nextPeriodMonth } from '../CreatePeriodDialog';
import { monthName } from '../../../utils/dateUtils';

const period = (year: number, month_number: number) => ({ year, month_number });

describe('nextPeriodMonth', () => {
  it('is this month while it has no period', () => {
    expect(nextPeriodMonth([], '2031-05-20')).toEqual({ year: 2031, month: 5 });
    expect(nextPeriodMonth([period(2031, 4)], '2031-05-20')).toEqual({ year: 2031, month: 5 });
  });

  it('is the first month after this one without a period', () => {
    expect(nextPeriodMonth([period(2031, 5)], '2031-05-20')).toEqual({ year: 2031, month: 6 });
    expect(nextPeriodMonth([period(2031, 5), period(2031, 6), period(2031, 8)], '2031-05-01')).toEqual({ year: 2031, month: 7 });
  });

  it('goes into next year past December', () => {
    expect(nextPeriodMonth([period(2031, 12)], '2031-12-31')).toEqual({ year: 2032, month: 1 });
    expect(nextPeriodMonth([period(2031, 11), period(2031, 12), period(2032, 1)], '2031-11-02')).toEqual({ year: 2032, month: 2 });
  });

  it('falls back to this month when the whole coming year has periods', () => {
    const all = Array.from({ length: 13 }, (_, ahead) => period(2031 + Math.floor((4 + ahead) / 12), ((4 + ahead) % 12) + 1));
    expect(nextPeriodMonth(all, '2031-05-20')).toEqual({ year: 2031, month: 5 });
  });
});

describe('missingNextMonth', () => {
  it('is the month after the period shown, while the ledger has no period for it', () => {
    expect(missingNextMonth([period(2031, 11)], period(2031, 11))).toEqual({ year: 2031, month: 12 });
    // Not the month after the newest period: a gap after the one shown is what the stepper can't reach.
    expect(missingNextMonth([period(2031, 5), period(2031, 7)], period(2031, 5))).toEqual({ year: 2031, month: 6 });
  });

  it('goes into next year past December', () => {
    expect(missingNextMonth([period(2031, 12)], period(2031, 12))).toEqual({ year: 2032, month: 1 });
    expect(missingNextMonth([period(2031, 12), period(2032, 1)], period(2031, 12))).toBeNull();
  });

  it('is none when the next month has a period, whatever the date and the later months', () => {
    expect(missingNextMonth([period(2031, 5), period(2031, 6)], period(2031, 5))).toBeNull();
    expect(missingNextMonth([period(2031, 5), period(2031, 6)], period(2031, 6))).toEqual({ year: 2031, month: 7 });
  });

  it("counts an archived period: it still holds its month", () => {
    const archived = { ...period(2031, 6), archived_at: '2031-06-20T12:00:00.000Z' };
    expect(missingNextMonth([period(2031, 5), archived], period(2031, 5))).toBeNull();
  });
});

describe('monthName', () => {
  it('is the month by its number', () => {
    expect(monthName(1)).toBe('January');
    expect(monthName(12)).toBe('December');
    expect(monthName(13)).toBe('');
  });
});
