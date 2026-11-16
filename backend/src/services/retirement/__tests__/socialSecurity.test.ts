import { describe, expect, it } from 'vitest';
import { claimFactor, fullRetirementAgeMonths, monthlyBenefitCents } from '@nuggets/shared';

describe('fullRetirementAgeMonths', () => {
  it.each([
    ['1937-06-01', 65 * 12, 'born 1937 or before: 65'],
    ['1940-06-01', 65 * 12 + 6, '1940: 65 and 6 months'],
    ['1950-06-01', 66 * 12, '1943 to 1954: 66'],
    ['1955-06-01', 66 * 12 + 2, '1955: 66 and 2 months'],
    ['1957-08-20', 66 * 12 + 6, '1957: 66 and 6 months'],
    ['1959-12-31', 66 * 12 + 10, '1959: 66 and 10 months'],
    ['1960-01-01', 66 * 12 + 10, 'a Jan 1 birth uses the prior year (the day before the birthday)'],
    ['1960-01-02', 67 * 12, '1960: 67'],
    ['1955-01-01', 66 * 12, 'a Jan 1 1955 birth counts as 1954'],
  ])('%s → %i (%s)', (birthDate, months) => {
    expect(fullRetirementAgeMonths(birthDate)).toBe(months);
  });
});

describe('claimFactor', () => {
  const fra67 = '1965-05-10';
  it.each([
    [62 * 12, 0.7, 'five years early: 36 × 5/9 % + 24 × 5/12 % = 30 %'],
    [64 * 12, 0.8, 'three years early: 36 × 5/9 % = 20 %'],
    [66 * 12, 0.9333, 'a year early'],
    [67 * 12, 1, 'at full retirement age'],
    [68 * 12, 1.08, 'a year late: 8 %'],
    [70 * 12, 1.24, 'at 70: 24 %'],
    [72 * 12, 1.24, 'after 70: no more credit'],
    [60 * 12, 0.7, 'before 62: as at 62'],
  ])('claiming at %i months → %f (%s)', (claimMonths, factor) => {
    expect(claimFactor(fra67, claimMonths)).toBeCloseTo(factor, 4);
  });

  it('is exact at the table values', () => {
    expect(claimFactor(fra67, 744)).toBe(0.7);
    expect(claimFactor(fra67, 840)).toBe(1.24);
  });

  it('counts from a 66 and 6 month full retirement age for 1957', () => {
    // 54 months early: 36 × 5/9 + 18 × 5/12 = 27.5 %.
    expect(claimFactor('1957-08-20', 744)).toBe(0.725);
    // 42 months late: 28 %.
    expect(claimFactor('1957-08-20', 840)).toBe(1.28);
  });
});

describe('monthlyBenefitCents', () => {
  it('rounds the factored benefit down to a whole dollar', () => {
    expect(monthlyBenefitCents(200_050, '1965-05-10', 744)).toBe(140_000); // 2000.50 × 0.7 = 1400.35
    expect(monthlyBenefitCents(200_050, '1965-05-10', 840)).toBe(248_000); // 2000.50 × 1.24 = 2480.62
    expect(monthlyBenefitCents(0, '1965-05-10', 804)).toBe(0);
  });
});
