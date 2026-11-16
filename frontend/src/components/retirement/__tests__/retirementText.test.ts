import { describe, expect, it } from 'vitest';
import { balanceSummaryText } from '../retirementText';

describe('balanceSummaryText', () => {
  const at = (year: number, total: string) => ({ year, total });

  it('names a peak between the first year and the last', () => {
    expect(balanceSummaryText(at(2027, '$100'), at(2050, '$900'), at(2077, '$400'))).toBe(
      'From $100 at the end of 2027, peaking at $900 in 2050, to $400 in 2077, in today’s dollars.',
    );
  });

  it('says rising when the peak is the last year, and falling when it is the first', () => {
    expect(balanceSummaryText(at(2027, '$100'), at(2077, '$900'), at(2077, '$900'))).toBe('From $100 at the end of 2027, rising to $900 in 2077, in today’s dollars.');
    expect(balanceSummaryText(at(2027, '$900'), at(2027, '$900'), at(2077, '$100'))).toBe('From $900 at the end of 2027, falling to $100 in 2077, in today’s dollars.');
  });
});
