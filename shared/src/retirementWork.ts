import { monthIndexOf } from './retirementDates.js';
import type { RetirementMilestone, RetirementModel, RetirementModelPerson } from './retirementModel.js';
import type { EarningsYear } from './socialSecurityEarnings.js';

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

/** A milestone's month index for part-time pay (a month index: months since year 0). */
function milestoneMonth(model: Pick<RetirementModel, 'people' | 'start_date'>, owner: RetirementModelPerson, milestone: RetirementMilestone): number {
  switch (milestone.kind) {
    case 'date':
      return monthIndexOf(milestone.date);
    case 'person_age': {
      const who = model.people.find((p) => p.uuid === milestone.person_uuid);
      return who ? monthIndexOf(who.birth_date) + milestone.age_years * 12 : Number.POSITIVE_INFINITY;
    }
    case 'retirement': {
      // A person's retirement; the household's read as the owner's own (the engine's waits for the
      // last who works: close enough for when part-time work starts or ends).
      const who = (milestone.person_uuid === null ? owner : model.people.find((p) => p.uuid === milestone.person_uuid)) ?? owner;
      return who.retirement_age_months === null ? monthIndexOf(model.start_date) : monthIndexOf(who.birth_date) + who.retirement_age_months;
    }
  }
}

/**
 * A person's part-time pay by calendar year, as their part-time income flows run it from the plan's
 * start to their death (in today's dollars, no COLA): what their Social Security earnings record is
 * credited with beyond a salary (socialSecurityEarnings.ts). A monthly flow's months, an annual one's
 * share of its months, a once or every-N-years one's lumps.
 */
export function partTimeEarnings(model: Pick<RetirementModel, 'people' | 'start_date'> & Partial<Pick<RetirementModel, 'cash_flows'>>, person: RetirementModelPerson): EarningsYear[] {
  const startIndex = monthIndexOf(model.start_date);
  const deathIndex = (Number(person.birth_date.slice(0, 4)) + (person.death_age_years ?? person.planning_age_years) + 1) * 12;
  const byYear = new Map<number, number>();
  const add = (year: number, cents: number): void => {
    if (cents > 0) byYear.set(year, (byYear.get(year) ?? 0) + cents);
  };
  for (const flow of model.cash_flows ?? []) {
    if (flow.direction !== 'income' || flow.kind !== 'part_time' || flow.owner_person_uuid !== person.uuid) continue;
    const from = Math.max(startIndex, flow.start.kind === 'now' ? startIndex : milestoneMonth(model, person, flow.start));
    const to = Math.min(deathIndex, flow.end === null || flow.end.kind === 'never' ? Number.POSITIVE_INFINITY : milestoneMonth(model, person, flow.end));
    if (!Number.isFinite(from)) continue;
    const every = flow.every_n_years !== null && flow.every_n_years >= 1 ? flow.every_n_years : null;
    if (flow.frequency === 'monthly' || (flow.frequency === 'annual' && every === null)) {
      for (let year = Math.floor(from / 12); year * 12 < to; year += 1) {
        const months = Math.max(0, Math.min(to, (year + 1) * 12) - Math.max(from, year * 12));
        add(year, Math.round(flow.frequency === 'monthly' ? flow.amount_cents * months : (flow.amount_cents * months) / 12));
      }
    } else {
      // A lump at its start, and every N years after while it runs.
      for (let at = from; at < to; at += (every ?? Number.POSITIVE_INFINITY) * 12) {
        add(Math.floor(at / 12), flow.amount_cents);
        if (every === null) break;
      }
    }
  }
  return [...byYear].sort((a, b) => a[0] - b[0]).map(([year, cents]) => ({ year, cents }));
}

/** A person with their part-time pay attached, as their earnings record reads them. */
export function withPartTimeEarnings<P extends RetirementModelPerson>(model: Pick<RetirementModel, 'people' | 'start_date'> & Partial<Pick<RetirementModel, 'cash_flows'>>, person: P): P & { part_time_earnings: EarningsYear[] } {
  return { ...person, part_time_earnings: partTimeEarnings(model, person) };
}
