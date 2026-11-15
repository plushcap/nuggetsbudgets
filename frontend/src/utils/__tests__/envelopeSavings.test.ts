import { describe, it, expect } from 'vitest';
import { SAVING_MONTHS_CASES } from '@nuggets/shared';
import { monthlyToTarget, monthsToSaveIn, requiredMonthlySavings } from '../envelopeSavings';
import { toCents } from '../currency';

describe('requiredMonthlySavings', () => {
  const today = new Date(2026, 9, 25); // 25 October 2026

  it('spreads what is left over the months until the target date', () => {
    expect(requiredMonthlySavings(175, 0, '2027-10-01', today)).toEqual({ amount: 14.59, remaining: 175, months: 12 });
    expect(requiredMonthlySavings(175, 25, '2027-04-30', today)).toEqual({ amount: 25, remaining: 150, months: 6 });
  });

  it('asks for everything left when the target is this month or already past', () => {
    expect(requiredMonthlySavings(175, 0, '2026-10-31', today)?.months).toBe(1);
    expect(requiredMonthlySavings(175, 0, '2026-01-01', today)).toEqual({ amount: 175, remaining: 175, months: 1 });
  });

  it('needs nothing once the balance has reached the target', () => {
    expect(requiredMonthlySavings(175, 200, '2027-04-01', today)).toEqual({ amount: 0, remaining: 0, months: 6 });
  });

  describe('rounds up in whole cents, so an exact amount stays exact', () => {
    // Math.ceil(x * 100) / 100 asked for 150.31 of 150.30 (150.3 * 100 is 15030.000000000002 in
    // floats), and 0.08 of 0.07.
    it('asks for the amount itself when it is due this month', () => {
      expect(requiredMonthlySavings(150.3, 0, '2026-10-31', today)?.amount).toBe(150.3);
      expect(requiredMonthlySavings(0.07, 0, '2026-10-31', today)?.amount).toBe(0.07);
      expect(requiredMonthlySavings(1000, 849.7, '2026-10-31', today)).toEqual({ amount: 150.3, remaining: 150.3, months: 1 });
    });

    it('asks for each amount up to $2,000 exactly, over one month', () => {
      const off: number[] = [];
      for (let cents = 1; cents <= 200_000; cents++) {
        const target = cents / 100;
        if (requiredMonthlySavings(target, 0, '2026-10-31', today)?.amount !== target) off.push(target);
      }
      expect(off).toEqual([]);
    });

    it('asks for the least whole cent a month that gets there, over several', () => {
      // 100.00 over 3 months is 33.34 (33.33 three times falls a cent short).
      expect(requiredMonthlySavings(100, 0, '2027-01-15', today)).toEqual({ amount: 33.34, remaining: 100, months: 3 });
      for (let cents = 1; cents <= 20_000; cents += 7) {
        const monthly = Math.round((requiredMonthlySavings(cents / 100, 0, '2027-01-15', today)?.amount ?? NaN) * 100);
        expect(monthly * 3).toBeGreaterThanOrEqual(cents);
        expect((monthly - 1) * 3).toBeLessThan(cents);
      }
    });
  });

  it('has nothing to check without a target date or amount', () => {
    expect(requiredMonthlySavings(175, 0, null, today)).toBeNull();
    expect(requiredMonthlySavings(175, 0, '', today)).toBeNull();
    expect(requiredMonthlySavings(0, 0, '2027-04-01', today)).toBeNull();
  });
});

describe('monthsToSaveIn', () => {
  it('counts the calendar months from today\'s to the target\'s, whatever the days', () => {
    expect(monthsToSaveIn('2026-10-25', '2027-01-15')).toBe(3);
    expect(monthsToSaveIn('2026-10-01', '2027-01-31')).toBe(3);
    expect(monthsToSaveIn('2026-10-31', '2027-01-01')).toBe(3);
    expect(monthsToSaveIn('2026-10-25', '2027-10-25')).toBe(12);
    expect(monthsToSaveIn('2026-12-31', '2028-02-01')).toBe(14);
  });

  it('is one month for a target later this month or any day of the next', () => {
    expect(monthsToSaveIn('2026-10-25', '2026-10-25')).toBe(1);
    expect(monthsToSaveIn('2026-10-25', '2026-10-31')).toBe(1);
    expect(monthsToSaveIn('2026-10-25', '2026-11-01')).toBe(1);
    expect(monthsToSaveIn('2026-10-25', '2026-11-30')).toBe(1);
    expect(monthsToSaveIn('2026-12-31', '2027-01-01')).toBe(1);
  });

  it('is never less than one, even for a month gone by', () => {
    expect(monthsToSaveIn('2026-10-25', '2026-03-01')).toBe(1);
  });
});

describe('monthlyToTarget', () => {
  const today = '2026-10-25';

  it('divides what is left by the months, rounded up to the cent', () => {
    expect(monthlyToTarget(1000, 400, '2027-04-30', today)).toEqual({ state: 'needed', remaining: 600, targetDate: '2027-04-30', months: 6, amount: 100 });
    // 100.00 over 3 months: 33.33 three times falls a cent short, 33.34 gets there.
    expect(monthlyToTarget(100, 0, '2027-01-15', today)).toMatchObject({ state: 'needed', months: 3, amount: 33.34 });
    expect(monthlyToTarget(175, 0, '2027-10-01', today)).toMatchObject({ state: 'needed', months: 12, amount: 14.59 });
  });

  it('reads the day of a date sent as an ISO timestamp', () => {
    expect(monthlyToTarget(100, 0, '2027-01-15T00:00:00.000Z', today)).toMatchObject({ state: 'needed', targetDate: '2027-01-15', months: 3 });
  });

  it('asks for everything left when the target is today or later this month', () => {
    expect(monthlyToTarget(150.3, 0, '2026-10-25', today)).toMatchObject({ state: 'needed', months: 1, amount: 150.3 });
    expect(monthlyToTarget(1000, 849.7, '2026-10-31', today)).toMatchObject({ state: 'needed', months: 1, amount: 150.3, remaining: 150.3 });
  });

  it('has no monthly amount for a date before today, a day or a year back', () => {
    expect(monthlyToTarget(1000, 400, '2026-10-24', today)).toEqual({ state: 'past', remaining: 600, targetDate: '2026-10-24' });
    expect(monthlyToTarget(1000, 400, '2025-10-25', today)).toEqual({ state: 'past', remaining: 600, targetDate: '2025-10-25' });
  });

  it('is funded once the target is saved, to the cent, whatever the date', () => {
    expect(monthlyToTarget(1000, 1000, '2027-04-30', today)).toEqual({ state: 'funded', remaining: 0 });
    expect(monthlyToTarget(1000, 1200, '2027-04-30', today)).toEqual({ state: 'funded', remaining: 0 });
    expect(monthlyToTarget(1000, 1000, '2020-01-01', today)).toEqual({ state: 'funded', remaining: 0 });
    expect(monthlyToTarget(1000, 1000, null, today)).toEqual({ state: 'funded', remaining: 0 });
    // 0.1 + 0.2 is 0.30000000000000004: by its cents it is the 0.30 asked for.
    expect(monthlyToTarget(0.3, 0.1 + 0.2, '2027-04-30', today)).toEqual({ state: 'funded', remaining: 0 });
    // A cent short is not funded.
    expect(monthlyToTarget(1000, 999.99, '2027-04-30', today)).toMatchObject({ state: 'needed', remaining: 0.01, months: 6, amount: 0.01 });
  });

  it('asks a whole cent a month for a remainder smaller than a cent a month', () => {
    // 1¢ over 12 months, 7¢ over 6: the least whole cent, and the last months need nothing.
    expect(monthlyToTarget(0.01, 0, '2027-10-01', today)).toMatchObject({ state: 'needed', months: 12, amount: 0.01 });
    expect(monthlyToTarget(0.07, 0, '2027-04-01', today)).toMatchObject({ state: 'needed', months: 6, amount: 0.02 });
    // A cent over an even split rounds the whole month's amount up by one.
    expect(monthlyToTarget(600.01, 0, '2027-04-01', today)).toMatchObject({ months: 6, amount: 100.01 });
    expect(monthlyToTarget(600, 0, '2027-04-01', today)).toMatchObject({ months: 6, amount: 100 });
  });

  it('asks the least whole cent a month that gets there, for every remainder', () => {
    for (const [target, months] of [['2026-11-15', 1], ['2027-01-15', 3], ['2027-05-15', 7], ['2027-10-15', 12]] as const) {
      for (let cents = 1; cents <= 30_000; cents += 7) {
        const plan = monthlyToTarget(cents / 100, 0, target, today);
        if (plan.state !== 'needed') throw new Error(`${cents}¢ by ${target}: ${plan.state}`);
        const monthly = toCents(plan.amount);
        expect(plan.months).toBe(months);
        expect(Number.isInteger(monthly)).toBe(true);
        expect(monthly * months).toBeGreaterThanOrEqual(cents);
        expect((monthly - 1) * months).toBeLessThan(cents);
      }
    }
  });

  it('counts what is saved below zero as more to save', () => {
    expect(monthlyToTarget(100, -50, '2027-01-15', today)).toMatchObject({ state: 'needed', remaining: 150, amount: 50 });
  });

  it('counts nothing saved for a saved amount that is missing or not a number', () => {
    expect(monthlyToTarget(90, null, '2027-01-15', today)).toMatchObject({ remaining: 90, amount: 30 });
    expect(monthlyToTarget(90, undefined, '2027-01-15', today)).toMatchObject({ remaining: 90, amount: 30 });
    expect(monthlyToTarget(90, NaN, '2027-01-15', today)).toMatchObject({ remaining: 90, amount: 30 });
  });

  it('has nothing to reach without a target above zero', () => {
    for (const target of [null, undefined, 0, -10, 0.004, NaN, Infinity]) {
      expect(monthlyToTarget(target, 0, '2027-01-15', today)).toEqual({ state: 'no-target' });
    }
  });

  it('says what is left when there is no date, or one that is not a day', () => {
    for (const date of [null, undefined, '', 'soon', '2027-02-30']) {
      expect(monthlyToTarget(1000, 400, date, today)).toEqual({ state: 'no-date', remaining: 600 });
    }
  });

  it('counts from the day it is given: a new month is one month fewer', () => {
    expect(monthlyToTarget(600, 0, '2027-01-15', '2026-10-31')).toMatchObject({ months: 3, amount: 200 });
    expect(monthlyToTarget(600, 0, '2027-01-15', '2026-11-01')).toMatchObject({ months: 2, amount: 300 });
  });
});

// The cases the server's goal projection is tested against too (@nuggets/shared): one count of
// months, for a goal and an envelope, in the browser and on the server.
describe('the shared month count', () => {
  it.each(SAVING_MONTHS_CASES)('$today to $target ($why): $months, passed $passed', ({ today, target, months, passed }) => {
    expect(monthsToSaveIn(today, target)).toBe(months);
    const plan = monthlyToTarget(1000, 400, target, today);
    if (passed) expect(plan).toEqual({ state: 'past', remaining: 600, targetDate: target });
    else expect(plan).toEqual({ state: 'needed', remaining: 600, targetDate: target, months, amount: Math.ceil(60000 / months) / 100 });
  });

  it('counts a goal\'s months as an envelope\'s: Jan 1 from Nov 15 is two, November and December', () => {
    expect(monthlyToTarget(1000, 800, '2027-01-01', '2026-11-15')).toMatchObject({ state: 'needed', months: 2, amount: 100 });
    expect(monthlyToTarget(1000, 800, '2027-01-31', '2026-11-15')).toMatchObject({ state: 'needed', months: 2, amount: 100 });
    expect(monthlyToTarget(1000, 800, '2026-12-14', '2026-11-15')).toMatchObject({ state: 'needed', months: 1, amount: 200 });
  });

  it('asks an amount whose months of contributions are no more than the months left', () => {
    const today = '2026-11-15';
    for (const date of ['2026-11-20', '2026-12-01', '2027-01-14', '2027-03-31', '2027-11-15', '2029-02-28']) {
      for (let cents = 1; cents <= 30_000; cents += 11) {
        const plan = monthlyToTarget(cents / 100, 0, date, today);
        if (plan.state !== 'needed') throw new Error(`${cents}¢ by ${date}: ${plan.state}`);
        const monthly = toCents(plan.amount);
        expect(plan.months).toBe(monthsToSaveIn(today, date));
        // The contributions it takes at that amount, as the server counts them, fit the months;
        // a cent a month less would not.
        expect(Math.ceil(cents / monthly)).toBeLessThanOrEqual(plan.months);
        expect((monthly - 1) * plan.months).toBeLessThan(cents);
      }
    }
  });
});
