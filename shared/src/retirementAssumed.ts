import type { RetirementModelAnswer } from './retirementApi.js';
import { marriedCouple } from './retirementSocialSecurity.js';
import { monthIndexOf } from './retirementDates.js';
import { accountContributes, isAdultRelationship } from './retirementModel.js';
import { CHILD_HEALTHCARE_RELATIONSHIPS, DEFAULT_CHILD_COVER_UNTIL_AGE } from './retirementHealthcare.js';
import { DEFAULT_RETIREMENT_SETTINGS } from './retirementSettings.js';
import { hasWages, personWorks } from './retirementWork.js';

/**
 * "Assumed for you": every default in force that drives a plan's answer, the figures nobody chose,
 * each with the tab that changes it. The Overview lists them (collapsed), the "no date found"
 * answer points at them, and the projection answer carries them for assistants. Pure: read off a
 * model answer.
 */

/** The tab of the Retirement page that changes an assumption. */
export type RetirementAssumedTab = 'people' | 'healthcare' | 'accounts' | 'spending' | 'events' | 'work' | 'assumptions';

export interface RetirementAssumedItem {
  /** A stable key: the kind, and the person's or account's uuid when it is theirs. */
  key: string;
  text: string;
  tab: RetirementAssumedTab;
}

export function assumedForYou(answer: Pick<RetirementModelAnswer, 'model' | 'accounts'>): RetirementAssumedItem[] {
  const { model } = answer;
  const { settings } = model;
  const out: RetirementAssumedItem[] = [];
  const adults = model.people.filter((p) => p.in_plan && isAdultRelationship(p.relationship));
  const included = model.accounts.filter((a) => a.included);

  for (const meta of answer.accounts) {
    const account = included.find((a) => a.uuid === meta.account_uuid);
    if (!account || meta.allocation_source !== 'default' || account.tax_treatment === 'cash') continue;
    out.push({ key: `mix:${account.uuid}`, text: `${account.name}: 60% stock and 40% bonds, as it has no mix of its own.`, tab: 'accounts' });
  }
  if (settings.tax_mode === 'federal' && included.some((a) => (a.tax_treatment === 'taxable' || (a.tax_split?.taxable ?? 0) > 0) && a.gains_fraction === null)) {
    out.push({
      key: 'gains_share',
      text: `${settings.taxable_gains_share_percent}% of each withdrawal from a taxable account is a long-term gain, for the accounts with no tax lots to say${settings.taxable_gains_share_percent === DEFAULT_RETIREMENT_SETTINGS.taxable_gains_share_percent ? ' (the default)' : ''}.`,
      tab: 'assumptions',
    });
  }
  if (settings.tax_mode === 'federal' && settings.state_tax_percent === 0) {
    out.push({ key: 'state_tax', text: 'No state income tax: the plan’s state rate is 0%.', tab: 'assumptions' });
  }
  if (marriedCouple(model) !== null || adults.length > 1) {
    out.push({ key: 'survivor_spending', text: `After a death, the household spends ${settings.survivor_spending_percent}% of what it did.`, tab: 'assumptions' });
  }
  for (const person of adults) {
    if (person.death_age_years === null) out.push({ key: `planning_age:${person.uuid}`, text: `${person.name} lives to ${person.planning_age_years}.`, tab: 'people' });
    if (!hasWages(model, person)) out.push({ key: `salary:${person.uuid}`, text: `${person.name} has no salary or part-time pay in the plan.`, tab: 'people' });
    if (settings.social_security_enabled !== false && person.ss_benefit_at_fra_cents === null && !person.ss_earnings && (person.ss_benefit_in_payment_cents ?? null) === null) {
      out.push({ key: `ss:${person.uuid}`, text: `${person.name} gets no Social Security: no benefit, statement or payment is entered.`, tab: 'people' });
    }
    if (personWorks(model, person)) {
      const own = included.filter((a) => a.owner_person_uuid === person.uuid || a.owner_person_uuid === null);
      const pays = own.some(accountContributes);
      if (!pays) out.push({ key: `contributions:${person.uuid}`, text: `${person.name} saves nothing into an account while working: no contributions are entered.`, tab: 'accounts' });
    }
    if (person.healthcare && (person.healthcare.pre65_monthly_cents === null || person.healthcare.medicare_monthly_cents === null)) {
      out.push({
        key: `healthcare:${person.uuid}`,
        text: `${person.name}’s healthcare after work: the national average premiums (a Marketplace plan before 65, then Medicare), not a quote.`,
        tab: 'healthcare',
      });
    }
  }
  for (const child of model.people.filter((p) => p.in_plan && CHILD_HEALTHCARE_RELATIONSHIPS.has(p.relationship) && p.healthcare)) {
    const until = child.healthcare_cover_until_age ?? DEFAULT_CHILD_COVER_UNTIL_AGE;
    // Already past it (an older dependent): the plan buys them nothing, so assumes nothing.
    // By month, as the engine stops the cover: the month they reach it.
    if (monthIndexOf(model.start_date) >= monthIndexOf(child.birth_date) + until * 12) continue;
    const defaults = [...(child.healthcare?.pre65_monthly_cents === null ? ['the national average premium for their age, not a quote'] : []), ...((child.healthcare_cover_until_age ?? null) === null ? [`to ${until}, the ACA’s limit`] : [])];
    if (defaults.length > 0) out.push({ key: `healthcare:${child.uuid}`, text: `${child.name}’s cover once no one works: ${defaults.join(', ')}.`, tab: 'healthcare' });
  }
  if (settings.social_security_enabled !== false && settings.ss_cut.enabled) {
    out.push({ key: 'ss_cut', text: `Social Security is cut ${settings.ss_cut.percent}% from ${settings.ss_cut.from_year}, the trust fund’s shortfall.`, tab: 'assumptions' });
  }
  if ((model.stock_grants?.vests.length ?? 0) > 0 && settings.stock_grants.count === 'none') {
    out.push({ key: 'stock_grants', text: 'Shares that haven’t vested aren’t counted: they are only yours once they do.', tab: 'work' });
  }
  out.push({
    key: 'return_horizon',
    text: settings.return_set === 'custom' ? 'Your own returns, the same in every year of the plan.' : 'The return set is a 10-year outlook, used for every year of the plan.',
    tab: 'assumptions',
  });
  return out;
}
