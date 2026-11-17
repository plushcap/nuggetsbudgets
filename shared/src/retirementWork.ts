import type { RetirementModel, RetirementModelPerson } from './retirementModel.js';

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
