import { monthIndexOf } from './retirementDates.js';
import type { RetirementModel, RetirementModelPerson } from './retirementModel.js';
import type { RetirementPlanSettings } from './retirementSettings.js';

/**
 * Who works in a plan, as the engine (retirementEngine.ts) and Social Security's earnings record
 * (retirementSocialSecurity.ts) read it: one place, so a person the projection doesn't pay wages
 * isn't credited future earnings either.
 */

/** Whether a person has wages to retire from: a salary, or part-time work of their own (`cash_flows` absent: a salary only). */
export function hasWages(model: Partial<Pick<RetirementModel, 'cash_flows'>>, person: Pick<RetirementModelPerson, 'uuid' | 'annual_salary_cents'>): boolean {
  return (
    person.annual_salary_cents > 0 ||
    (model.cash_flows ?? []).some((flow) => flow.direction === 'income' && flow.kind === 'part_time' && flow.owner_person_uuid === person.uuid)
  );
}

/**
 * Whether an in-plan person works, so has a retirement the household waits for: a retirement age,
 * and wages to retire from (a salary above 0, or a part-time cash flow of their own). An adult with
 * a retirement age but no wages (at home, say) is not working: they don't hold back the household's
 * retirement, their accounts take no contributions, and their earnings record gains no more years.
 */
export function personWorks(model: Pick<RetirementModel, 'cash_flows'>, person: RetirementModelPerson): boolean {
  return person.in_plan && person.retirement_age_months !== null && hasWages(model, person);
}

/** Cents from a decimal amount in the settings ('1234.5'). */
export function settingsCents(text: string): number {
  const [whole = '0', fraction = ''] = text.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
}

/**
 * A layoff in the plan (`settings.layoff`): the salary of the job goes on through the month of its
 * last day, stops for the months without pay, then is the next job's until retirement.
 */
export interface JobChange {
  last_day: string;
  /** The first month without the old job's pay: the month after the last day's. */
  left_index: number;
  /** The first month of the next job; Infinity when there is none. */
  resumes_index: number;
  /** The next job's pay a year in cents, today's dollars; null: the same salary as before. */
  next_salary_cents: number | null;
}

/** The plan's layoff of a person, or null. */
export function jobChangeOf(settings: Pick<RetirementPlanSettings, 'layoff'> | undefined, personUuid: string): JobChange | null {
  const layoff = settings?.layoff;
  if (!layoff?.enabled || layoff.person_uuid !== personUuid || layoff.last_day === null) return null;
  const left = monthIndexOf(layoff.last_day) + 1;
  const next = layoff.next_salary === null ? null : settingsCents(layoff.next_salary);
  return { last_day: layoff.last_day, left_index: left, resumes_index: next === 0 ? Number.POSITIVE_INFINITY : left + layoff.months_without_pay, next_salary_cents: next };
}

/**
 * A person's salary for the months from `from` up to `to` of one calendar year, in cents
 * (unrounded): theirs, with its real growth from the plan's start year, and across a layoff the
 * next job's, growing from the year it starts.
 */
export function salaryForMonths(person: { annual_salary_cents: number; salary_growth_percent?: number | undefined }, change: JobChange | null | undefined, year: number, from: number, to: number, startYear: number): number {
  const growth = 1 + (person.salary_growth_percent ?? 0) / 100;
  const pay = person.annual_salary_cents * growth ** Math.max(0, year - startYear);
  if (!change) return (pay * Math.max(0, to - from)) / 12;
  const before = Math.max(0, Math.min(to, change.left_index) - from);
  const after = Number.isFinite(change.resumes_index) ? Math.max(0, to - Math.max(from, change.resumes_index)) : 0;
  const next = change.next_salary_cents === null ? pay : change.next_salary_cents * growth ** Math.max(0, year - Math.floor(change.resumes_index / 12));
  return (pay * before + next * after) / 12;
}
