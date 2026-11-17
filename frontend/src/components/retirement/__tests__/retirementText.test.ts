import { describe, expect, it } from 'vitest';
import { DEFAULT_RETIREMENT_SETTINGS, RETIREMENT_RETURN_SETS, type RetirementModel, type RetirementModelPerson } from '@nuggets/shared';
import { balanceSummaryText, csvWholeAmount, lastSurvivor, projectedMoney, returnSetLabel } from '../retirementText';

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

describe('projected money in whole units', () => {
  it('rounds to the dollar on a page and in a CSV, half a dollar away from zero', () => {
    expect(projectedMoney(123_456_789)).toBe('$1,234,568');
    expect(projectedMoney(-149)).toBe('($1)');
    expect(csvWholeAmount(123_456_749)).toBe('1234567');
    expect(csvWholeAmount(150)).toBe('2');
    expect(csvWholeAmount(-150)).toBe('-2');
    expect(csvWholeAmount(-49)).toBe('0');
    expect(csvWholeAmount(null)).toBe('');
  });
});

describe('returnSetLabel', () => {
  it('names a set by its label, which says whose figures are the source’s', () => {
    expect(returnSetLabel('jpm_2027')).toBe(RETIREMENT_RETURN_SETS.jpm_2027.label);
    expect(returnSetLabel('custom')).toBe('My own returns');
  });
});

describe('lastSurvivor', () => {
  const person = (over: Partial<RetirementModelPerson>): RetirementModelPerson =>
    ({ uuid: 'a', name: 'Morgan', birth_date: '1970-03-15', relationship: 'self', in_plan: true, planning_age_years: 95, death_age_years: null, ...over }) as RetirementModelPerson;
  const model = (people: RetirementModelPerson[]) => ({ people, settings: DEFAULT_RETIREMENT_SETTINGS }) as unknown as RetirementModel;

  it('takes the in-plan adult who lives the latest, by a death age set or the planning age', () => {
    // Sasha, five years younger, lives to 95 after Morgan's 95.
    expect(lastSurvivor(model([person({}), person({ uuid: 'b', name: 'Sasha', birth_date: '1975-01-01', relationship: 'spouse' })]))).toEqual({ name: 'Sasha', age: 95 });
    // A scenario's death at 70 makes Morgan the survivor.
    expect(lastSurvivor(model([person({}), person({ uuid: 'b', name: 'Sasha', birth_date: '1975-01-01', relationship: 'spouse', death_age_years: 70 })]))).toEqual({ name: 'Morgan', age: 95 });
    // A child in the plan isn't who it lasts to; no one in the plan is no one.
    expect(lastSurvivor(model([person({}), person({ uuid: 'c', name: 'Ava', birth_date: '2015-01-01', relationship: 'child' })]))).toEqual({ name: 'Morgan', age: 95 });
    expect(lastSurvivor(model([person({ in_plan: false })]))).toBeNull();
  });
});
