import { monthIndexOf } from './retirementDates.js';
import type { RetirementModelWarning } from './retirementApi.js';
import type { RetirementModel } from './retirementModel.js';
import { deathMonthIndex, marriedCouple } from './retirementSocialSecurity.js';
import { fullRetirementAgeMonths } from './socialSecurity.js';
import { takesSocialSecurityStatement } from './socialSecurityStatementApi.js';

/**
 * What the model itself says may not be meant, as warnings beside the ones the model's build
 * makes (an account left out, say): the projection runs either way, as the engine reads the plan.
 *
 * - **DEATH_AGE_PASSED:** an in-plan person whose death age (their planning age without one) is
 *   at or below the age they reach in the start year (the engine counts by calendar year). The engine has a person die at the end of the year they
 *   reach it, so they die at the end of the plan's first year, or are dead in every year of it;
 *   with everyone so, the plan's one year has no income, spending or tax (retirementEngine.ts).
 * - **SS_BENEFIT_ASSUMES_WORK:** an in-plan adult with a typed Social Security benefit (no
 *   statement) who stops work more than {@link EARLY_STOP_YEARS} years before claiming. The figure on
 *   SSA's Statement assumes work goes on at the latest earnings until the claim, so years of no
 *   earnings would lower it; the plan pays the figure as typed. Uploading the statement has the plan
 *   compute it from the earnings record.
 * - **PENSION_SURVIVOR_UNSET:** a pension or annuity owned by one of a married couple with no
 *   `survivor_percent`. The engine reads that as single-life: it stops at the owner's death, so the
 *   survivor's years go without it. A joint-and-survivor pension needs its percent set.
 */
/** Years between the end of work and the claim past which a typed benefit is said to be overstated. */
export const EARLY_STOP_YEARS = 2;

export function retirementModelWarnings(model: RetirementModel): RetirementModelWarning[] {
  const warnings: RetirementModelWarning[] = [];
  const startIndex = monthIndexOf(model.start_date);
  const startYear = Math.floor(startIndex / 12);
  for (const person of model.people) {
    if (!person.in_plan) continue;
    // By calendar year, as the engine counts: the age they reach in the start year.
    const age = startYear - Number(person.birth_date.slice(0, 4));
    const deathAge = person.death_age_years ?? person.planning_age_years;
    if (deathAge > age) continue;
    const deathYear = startYear - age + deathAge;
    const which = person.death_age_years === null ? 'planning age' : 'death age';
    const when =
      deathYear < startYear
        ? `the plan has them die at the end of ${deathYear}, before it starts, so they are in none of its years`
        : `the plan has them die at the end of ${deathYear}, its first year`;
    warnings.push({
      code: 'DEATH_AGE_PASSED',
      account_uuid: null,
      person_uuid: person.uuid,
      message: `${person.name}’s ${which}, ${deathAge}, isn’t past the age they reach this year, ${age}: ${when}. Set a later ${which} for them.`,
    });
  }
  for (const person of model.people) {
    if (!person.in_plan || person.ss_earnings || !takesSocialSecurityStatement(person.relationship)) continue;
    if (person.retirement_age_months === null || !person.ss_benefit_at_fra_cents) continue;
    const claim = person.ss_claim_age_months ?? fullRetirementAgeMonths(person.birth_date);
    const gap = claim - person.retirement_age_months;
    if (gap <= EARLY_STOP_YEARS * 12) continue;
    const years = Math.floor(gap / 12);
    warnings.push({
      code: 'SS_BENEFIT_ASSUMES_WORK',
      account_uuid: null,
      person_uuid: person.uuid,
      message: `${person.name}’s Social Security benefit is the figure typed, and SSA’s Statement works it out as if they keep earning until they claim. They stop work about ${years} ${years === 1 ? 'year' : 'years'} before claiming, so the benefit is likely smaller. Add their Social Security statement on the People tab and the plan works it out from their earnings record.`,
    });
  }
  const couple = marriedCouple(model);
  // An owner who died before the start: the plan has no year of theirs to lose the pension in.
  const deadAtStart = new Set(model.people.filter((p) => deathMonthIndex(p) <= startIndex).map((p) => p.uuid));
  const deathOf = new Map(model.people.map((p) => [p.uuid, deathMonthIndex(p)]));
  const outlives = (survivor: string | undefined, owner: string): boolean =>
    survivor !== undefined && !deadAtStart.has(survivor) && (deathOf.get(survivor) ?? 0) > (deathOf.get(owner) ?? 0);
  if (couple) {
    const nameOf = new Map(model.people.map((p) => [p.uuid, p.name]));
    for (const flow of model.cash_flows) {
      if (flow.direction !== 'income' || (flow.kind !== 'pension' && flow.kind !== 'annuity')) continue;
      if (flow.survivor_percent !== null || flow.owner_person_uuid === null || !couple.includes(flow.owner_person_uuid) || deadAtStart.has(flow.owner_person_uuid)) continue;
      // Only when the spouse outlives the owner: with no survivor years, the pension stopping costs nothing.
      if (!outlives(couple.find((uuid) => uuid !== flow.owner_person_uuid), flow.owner_person_uuid)) continue;
      const owner = nameOf.get(flow.owner_person_uuid) ?? 'its owner';
      warnings.push({
        code: 'PENSION_SURVIVOR_UNSET',
        account_uuid: null,
        cash_flow_uuid: flow.uuid,
        person_uuid: flow.owner_person_uuid,
        message: `${flow.name} stops at ${owner}’s death: it has no survivor percent, so the plan treats it as a single-life ${flow.kind}. If it is a joint-and-survivor ${flow.kind}, set the percent that goes on to the survivor; if it is single-life, set 0.`,
      });
    }
  }
  return warnings;
}
