import { addMonthsToDay, monthIndexOf } from './retirementDates.js';
import { personWorks, projectRetirement, type ProjectionReport } from './retirementEngine.js';
import type { RetirementModelWarning } from './retirementApi.js';
import type { RetirementModel } from './retirementModel.js';
import { deathMonthIndex, marriedCouple, socialSecurityPlans } from './retirementSocialSecurity.js';
import { fullRetirementAgeMonths } from './socialSecurity.js';
import { takesSocialSecurityStatement } from './socialSecurityStatementApi.js';

/** Years between the end of work and the claim past which a typed benefit is said to be overstated. */
export const EARLY_STOP_YEARS = 2;

/** How old a hand-entered figure may be before the plan says to check it, in months. */
export const INPUT_STALE_MONTHS = 12;

/** Whether a figure set on `asOf` is more than {@link INPUT_STALE_MONTHS} old on `today`. */
export const inputStale = (asOf: string | null | undefined, today: string): asOf is string => !!asOf && addMonthsToDay(asOf, INPUT_STALE_MONTHS) < today;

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
 * - **INPUT_STALE:** a figure typed by hand that was last set more than {@link INPUT_STALE_MONTHS}
 *   months before the plan's start: an in-plan person's salary (`salary_as_of`), their typed Social
 *   Security benefit (`ss_benefit_as_of`; a statement's date when they have one), and an included
 *   account's contributions (`contributions_as_of`). One each, naming it (`person_uuid` or
 *   `account_uuid`: the People or the Accounts tab).
 * - **SS_EARNINGS_TEST:** an in-plan person claims before full retirement age while their wages are
 *   over the earnings test's exempt amount, so some benefits are withheld (and paid back as a larger
 *   benefit from full retirement age): the total, the years and the rise said.
 *
 * - **ROTH_UNTAGGED:** an included account has deposits or withdrawals no tax entry describes (the
 *   model's `untagged_transactions`), so its Roth layers leave them out.
 * - **ROTH_BASIS_MISSING:** the projection takes an account's Roth money while its holder is under
 *   59½ and the account has no layers recorded, so the engine counts it all as contributions.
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
      message: `${person.name}’s Social Security benefit is the figure typed, and SSA’s Statement works it out as if they keep earning until they claim. They stop work about ${years} ${years === 1 ? 'year' : 'years'} before claiming, so the benefit is likely smaller. Add their Social Security statement on the Social Security tab and the plan works it out from their earnings record.`,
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

  // Silent zeros that matter: an adult paid no Social Security with nothing entered for it, and a
  // working adult who saves into no account.
  for (const person of model.people) {
    if (!person.in_plan || !takesSocialSecurityStatement(person.relationship) || model.settings.social_security_enabled === false) continue;
    if (person.ss_benefit_at_fra_cents !== null || person.ss_earnings || (person.ss_benefit_in_payment_cents ?? null) !== null) continue;
    warnings.push({
      code: 'SS_BENEFIT_MISSING',
      account_uuid: null,
      person_uuid: person.uuid,
      message: `${person.name} has no Social Security benefit, statement or payment entered, so the plan pays them none. Add their SSA statement, or the benefit at full retirement age from it, on the Social Security tab (or set it to $0 if they have none).`,
    });
  }
  for (const person of model.people) {
    if (!personWorks(model, person) || !takesSocialSecurityStatement(person.relationship)) continue;
    const pays = model.accounts.some(
      (a) =>
        a.included &&
        (a.owner_person_uuid === person.uuid || a.owner_person_uuid === null) &&
        (a.annual_contribution_cents > 0 || a.annual_employer_contribution_cents > 0 || (a.contribution_percent ?? 0) > 0 || (a.employer_match?.percent ?? 0) > 0),
    );
    if (pays) continue;
    warnings.push({
      code: 'NO_CONTRIBUTIONS',
      account_uuid: null,
      person_uuid: person.uuid,
      message: `${person.name} works in the plan but pays into no account: no contributions are entered, theirs or an employer’s. Pay-cheque deposits are net of a 401(k), so enter them on the Accounts tab (an amount or a percent of salary, and the employer’s match).`,
    });
  }

  // Hand-entered figures not checked for a year.
  const today = model.start_date;
  for (const person of model.people) {
    if (!person.in_plan) continue;
    if (person.annual_salary_cents > 0 && inputStale(person.salary_as_of, today)) {
      warnings.push({
        code: 'INPUT_STALE',
        account_uuid: null,
        person_uuid: person.uuid,
        message: `${person.name}’s salary was last set on ${person.salary_as_of}, more than a year ago. Check it on the People tab: a raise since would change the answer.`,
      });
    }
    if (person.ss_earnings) {
      if (inputStale(person.ss_earnings.statement_date, today)) {
        warnings.push({
          code: 'INPUT_STALE',
          account_uuid: null,
          person_uuid: person.uuid,
          message: `${person.name}’s Social Security statement is from ${person.ss_earnings.statement_date}, more than a year ago. Download a new one from my Social Security and add it on the Social Security tab: it has the latest year’s earnings.`,
        });
      }
    } else if ((person.ss_benefit_at_fra_cents !== null || (person.ss_benefit_in_payment_cents ?? null) !== null) && inputStale(person.ss_benefit_as_of, today)) {
      warnings.push({
        code: 'INPUT_STALE',
        account_uuid: null,
        person_uuid: person.uuid,
        message: `${person.name}’s Social Security benefit was last set on ${person.ss_benefit_as_of}, more than a year ago. Check it against their latest SSA statement or payment notice on the Social Security tab.`,
      });
    }
  }
  for (const account of model.accounts) {
    if (!account.included) continue;
    const contributes = account.annual_contribution_cents > 0 || account.annual_employer_contribution_cents > 0 || (account.contribution_percent ?? 0) > 0 || (account.employer_match?.percent ?? 0) > 0;
    if (!contributes || !inputStale(account.contributions_as_of, today)) continue;
    warnings.push({
      code: 'INPUT_STALE',
      account_uuid: account.uuid,
      message: `${account.name}’s contributions were last set on ${account.contributions_as_of}, more than a year ago. Check them on the Accounts tab: the limits and pay change each year.`,
    });
  }
  // The earnings test: benefits withheld while working before full retirement age.
  if (model.settings.social_security_enabled !== false) {
    const nameOfPlan = new Map(model.people.map((p) => [p.uuid, p.name]));
    for (const plan of socialSecurityPlans(model)) {
      const test = plan.earnings_test;
      if (!test || test.total_cents <= 0) continue;
      const first = test.withheld[0]?.year;
      const last = test.withheld[test.withheld.length - 1]?.year;
      // What the recomputation at full retirement age adds a month: their own, spousal and survivor benefits.
      const rise = test.recomputed_rise_cents;
      const person = model.people.find((p) => p.uuid === plan.person_uuid);
      // A benefit in payment with no claim age: the plan can't recompute it, SSA would (for someone who lives to it).
      const noClaimAge = test.alive_at_fra && person !== undefined && (person.ss_benefit_in_payment_cents ?? null) !== null && person.ss_claim_age_months === null;
      const paidBack = !test.alive_at_fra
        ? ' In this plan they die before full retirement age, so none of it is paid back.'
        : rise > 0
          ? ` It isn’t lost: from full retirement age the benefits are recomputed for the months withheld, ${dollars(rise)} a month more.`
          : '';
      warnings.push({
        code: 'SS_EARNINGS_TEST',
        account_uuid: null,
        person_uuid: plan.person_uuid,
        message: `${nameOfPlan.get(plan.person_uuid) ?? 'Someone'} claims Social Security before full retirement age while still earning, so the earnings test withholds ${dollars(test.total_cents)}${first === undefined ? '' : first === last ? ` in ${first}` : ` from ${first} to ${last}`} (about ${test.months} ${test.months === 1 ? 'month' : 'months'} of benefits).${paidBack}${noClaimAge ? ' SSA raises the benefit at full retirement age for the months withheld; enter the age they claimed at on the Social Security tab and the plan does too.' : ''} Claiming after they stop work avoids it.`,
      });
    }
  }

  // A retirement account's deposits and withdrawals nothing says the source of: the Roth layers leave them out.
  for (const account of model.accounts) {
    const untagged = account.untagged_transactions;
    if (!account.included || !untagged || untagged.count <= 0) continue;
    warnings.push({
      code: 'ROTH_UNTAGGED',
      account_uuid: account.uuid,
      message: `${account.name} has ${untagged.count} ${untagged.count === 1 ? 'deposit or withdrawal' : 'deposits and withdrawals'} (${dollars(untagged.cents)}) with no tax source said (pre-tax, Roth, the employer’s), so its Roth basis leaves ${untagged.count === 1 ? 'it' : 'them'} out. Tag ${untagged.count === 1 ? 'it' : 'them'} on the account’s page, or from Tasks.`,
    });
  }
  const report: ProjectionReport = { unallocated_saved_cents: 0, capped: [] };
  projectRetirement(model, { report });
  if ((report.early_withdrawal_penalty_cents ?? 0) > 0) {
    const years = report.early_withdrawal_years ?? [];
    const first = years[0];
    const last = years[years.length - 1];
    warnings.push({
      code: 'EARLY_WITHDRAWAL_PENALTY',
      account_uuid: null,
      message: `The plan pays ${dollars(report.early_withdrawal_penalty_cents ?? 0)} of the additional tax on early withdrawals${first === undefined ? '' : first === last ? ` in ${first}` : ` from ${first} to ${last}`}: 10% of traditional money taken before 59½ and of Roth money that owes it (a conversion within its five years, earnings), 20% of an HSA’s spent on other than medical costs before 65. It already takes penalty-free money first; working longer, saving more in a taxable account, or a 401(k) left at 55 or later (the rule of 55) would avoid it. 72(t) payments and Roth conversion ladders aren’t modelled.`,
    });
  }
  for (const uuid of report.roth_basis_missing_account_uuids ?? []) {
    const name = accountName.get(uuid) ?? 'An account';
    warnings.push({
      code: 'ROTH_BASIS_MISSING',
      account_uuid: uuid,
      message: `The plan takes Roth money from ${name} before 59½, and the account has no record of what its Roth money is made of, so the plan counts all of it as contributions: free of tax and the 10%. Conversions taken within five years and earnings owe them. Record its Roth basis (its contributions and conversions) on the account’s page.`,
    });
  }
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
