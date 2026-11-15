import { describe, it, expect } from 'vitest';
import { createPeriodLabel, monthName, nextPeriodMonth } from '../CreatePeriodDialog';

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

describe('createPeriodLabel', () => {
  it('names the month the dialog opens on', () => {
    expect(createPeriodLabel([period(2031, 11)], '2031-11-14')).toBe('Create December period');
    expect(createPeriodLabel([], '2031-11-14')).toBe('Create November period');
  });

  it('names no month when the one it would open on is taken', () => {
    const all = Array.from({ length: 13 }, (_, ahead) => period(2031 + Math.floor((4 + ahead) / 12), ((4 + ahead) % 12) + 1));
    expect(createPeriodLabel(all, '2031-05-20')).toBe('Create period');
  });
});

describe('monthName', () => {
  it('is the month by its number', () => {
    expect(monthName(1)).toBe('January');
    expect(monthName(12)).toBe('December');
    expect(monthName(13)).toBe('');
  });
});
