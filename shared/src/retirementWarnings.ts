import { monthIndexOf } from './retirementDates.js';
import { personWorks, projectRetirement, type ProjectionReport } from './retirementEngine.js';
import type { RetirementModelWarning } from './retirementApi.js';
import type { RetirementModel } from './retirementModel.js';
import { deathMonthIndex, marriedCouple } from './retirementSocialSecurity.js';
import { fullRetirementAgeMonths } from './socialSecurity.js';
import { takesSocialSecurityStatement } from './socialSecurityStatementApi.js';

/** Years between the end of work and the claim past which a typed benefit is said to be overstated. */
export const EARLY_STOP_YEARS = 2;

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
 * - **SALARY_WITHOUT_RETIREMENT_AGE:** an in-plan person with a salary and no retirement age:
 *   the engine counts them as not working, so the salary isn't paid (the plan-person PUT refuses
 *   to store such a row; one stored before it did is said).
 * - **NEGATIVE_BALANCE:** an included account below 0 (an overdrawn account, say): the engine
 *   treats it as a debt, paid first out of a surplus or the withdrawal, which doesn't grow.
 * - **SURPLUS_NO_ACCOUNT:** the projection saves a surplus but the plan has no taxable or cash
 *   account of its own (a mixed account's parts don't count), so the engine keeps it in an
 *   implicit "Unallocated savings" bucket at the cash return. Including a savings account says where.
 * - **CONTRIBUTION_CAPPED:** an account's contributions in the plan's first year (its first whole
 *   year when the first is a part one) are more than the IRS limits or the person's wages allow,
 *   so the engine pays in less (retirementContributionLimits.ts).
 *
 * The last two run the projection once, to see what it does.
 */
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
    if (!person.in_plan || person.annual_salary_cents <= 0 || person.retirement_age_months !== null) continue;
    warnings.push({
      code: 'SALARY_WITHOUT_RETIREMENT_AGE',
      account_uuid: null,
      person_uuid: person.uuid,
      message: `${person.name} has a salary but no retirement age, so the plan counts them as not working and leaves the salary out. Give them a retirement age, or set the salary to 0.`,
    });
  }
  for (const person of model.people) {
    if (!person.in_plan || person.ss_earnings || !takesSocialSecurityStatement(person.relationship)) continue;
    // Only for someone who works and stops early: a person the plan pays no wages has no "stop" to speak of.
    if (!personWorks(model, person) || person.retirement_age_months === null || !person.ss_benefit_at_fra_cents) continue;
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
  const accountName = new Map(model.accounts.map((a) => [a.uuid, a.name]));
  for (const account of model.accounts) {
    if (!account.included || account.balance_cents >= 0) continue;
    warnings.push({
      code: 'NEGATIVE_BALANCE',
      account_uuid: account.uuid,
      message: `${account.name} is below zero (${dollars(account.balance_cents)}), so the plan treats it as a debt: it is paid off first, out of the first surplus or withdrawal. If it is a loan or a card, mark the account a liability, which keeps it out of the plan.`,
    });
  }

  const report: ProjectionReport = { unallocated_saved_cents: 0, capped: [] };
  projectRetirement(model, { report });
  if (report.unallocated_saved_cents > 0) {
    warnings.push({
      code: 'SURPLUS_NO_ACCOUNT',
      account_uuid: null,
      message: 'The plan saves money in some years but has no savings account to put it in (a taxable or cash account of its own), so it keeps it as “Unallocated savings” at the cash return. Include a savings or brokerage account in the plan to say where it goes.',
    });
  }
  // The first year with a cap; a part first year's contributions are its months' share, so the
  // first whole year says it better when it is capped too.
  const firstYear = report.capped[0]?.year;
  const partFirst = firstYear === startYear && startIndex % 12 !== 0;
  const whole = report.capped.filter((c) => firstYear !== undefined && c.year === firstYear + 1);
  const shown = partFirst && whole.length > 0 ? whole : report.capped.filter((c) => c.year === firstYear);
  const nameOfPerson = new Map(model.people.map((p) => [p.uuid, p.name]));
  for (const cap of shown) {
    const name = accountName.get(cap.account_uuid) ?? 'An account';
    const who = cap.person_uuid === null ? 'the household' : (nameOfPerson.get(cap.person_uuid) ?? 'its owner');
    const why = cap.reason === 'wages' ? `more than ${who}’s wages that year` : `more than the IRS limits allow ${who} that year`;
    warnings.push({
      code: 'CONTRIBUTION_CAPPED',
      account_uuid: cap.account_uuid,
      ...(cap.person_uuid !== null && { person_uuid: cap.person_uuid }),
      message: `${name}’s contributions in ${cap.year}, ${dollars(cap.asked_cents)} with the employer’s, are ${why}, so the plan pays in ${dollars(cap.paid_cents)}. Lower them on the Accounts tab.`,
    });
  }
  // An account whose in-plan owner isn't working (no salary or part-time pay, or no retirement
  // age) gets no contributions at all: said, as the engine drops them.
  const personOf = new Map(model.people.map((p) => [p.uuid, p]));
  for (const account of model.accounts) {
    if (!account.included || account.annual_contribution_cents + account.annual_employer_contribution_cents <= 0) continue;
    const owner = account.owner_person_uuid === null ? undefined : personOf.get(account.owner_person_uuid);
    if (account.contribution_limit === 'inherited') {
      warnings.push({
        code: 'CONTRIBUTION_CAPPED',
        account_uuid: account.uuid,
        message: `${account.name} is an inherited account, which takes no contributions, so the plan pays nothing into it. Move the contribution to an account of the owner’s own.`,
      });
      continue;
    }
    if (!owner?.in_plan || personWorks(model, owner)) continue;
    warnings.push({
      code: 'CONTRIBUTION_CAPPED',
      account_uuid: account.uuid,
      person_uuid: owner.uuid,
      message: `${account.name} belongs to ${owner.name}, who isn’t working in the plan (no salary or part-time pay, or no retirement age), so the plan pays nothing into it. Give ${owner.name} a salary and a retirement age, or move the contribution to an earner’s account.`,
    });
  }
  return warnings;
}

/** Whole dollars, as a warning says an amount. */
const dollars = (cents: number): string => `${cents < 0 ? '−' : ''}$${Math.round(Math.abs(cents) / 100).toLocaleString('en-US')}`;
