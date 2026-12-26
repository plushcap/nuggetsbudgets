import {
  fullRetirementAgeMonths,
  inputStale,
  personWorks,
  type ProjectionYear,
  type RetirementModel,
  type RetirementModelAnswer,
  type RetirementModelPerson,
  type RetirementModelWarning,
  type RetirementSimulation,
  type RetirementWays,
  joinNames,
} from '@nuggets/shared';
import { addMonthsToDay, ageOfDay, monthYear, percentText, SPLIT_STALE_DAYS } from './retirementText';
import type { RetirementTab } from './types';

/**
 * The Overview's figures, worked out from the answers they come from (the projection, the market
 * simulation, the ways solve) and nothing else, so a figure and the numbers its info icon shows
 * always agree: the band, the "doesn't hold" section and Things to check read these.
 */

/** An age in months, short for a band: "62", "62 and 3 mo". */
export function ageShort(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest === 0 ? String(years) : `${years} and ${rest} mo`;
}

/** The in-plan people who work, with a retirement age: whose retirement the plan sets. */
export const workingPeople = (model: RetirementModel): RetirementModelPerson[] =>
  model.people.filter((p) => p.in_plan && personWorks(model, p) && p.retirement_age_months !== null);

/** "Alex 62 · Sam 60": each working person's age, by name. */
export const agesLine = (people: readonly { name: string; months: number }[]): string => people.map((p) => `${p.name} ${ageShort(p.months)}`).join(' · ');

/** The ages alone, for a sentence: "58 and 57". */
export const agesWords = (months: readonly number[]): string => joinNames(months.map(ageShort));

/**
 * Whether the plan as set meets the target: the paths it lasts in against the paths needed,
 * counted as the solvers count them (0.57 × 100 is 56.99…, which would call a plan that meets
 * 57% short of it).
 */
export function meetsTarget(successRate: number, paths: number, target: number): boolean {
  if (paths <= 0) return successRate * 100 >= target - 1e-9;
  const needed = Math.max(1, Math.ceil((target / 100) * paths - 1e-9));
  return Math.round(successRate * paths) >= needed;
}

/** A share as a whole percent: "87%"; "under 1%" and "over 99%" rather than 0% or 100% unless it is. */
export function shareText(share: number): string {
  const percent = share * 100;
  if (percent > 0 && percent < 1) return 'under 1%';
  if (percent < 100 && percent > 99) return 'over 99%';
  return `${Math.round(percent)}%`;
}

/** The band's Plan holds: the simulation's share, the paths held and not, and whether it meets the target. */
export interface PlanHolds {
  rate: number;
  paths: number;
  held: number;
  target: number;
  holds: boolean;
}

export function planHolds(run: RetirementSimulation): PlanHolds {
  const held = Math.round(run.success_rate * run.paths);
  return { rate: run.success_rate, paths: run.paths, held, target: run.target_success_percent, holds: meetsTarget(run.success_rate, run.paths, run.target_success_percent) };
}

/** The band's Money lasts, from the simulation's middle market: "Past 95" (its value), and whose age it is said by. */
export interface MoneyLasts {
  value: string;
  note: string;
  /** The rows of its calculation. */
  rows: { label: string; value: string; total?: boolean }[];
}

export function moneyLasts(model: RetirementModel, run: RetirementSimulation): MoneyLasts {
  const nameOf = (uuid: string | null) => model.people.find((p) => p.uuid === uuid)?.name ?? null;
  const d = run.depletion;
  const planning = model.people.filter((p) => p.in_plan).map((p) => p.death_age_years ?? p.planning_age_years);
  const rows: MoneyLasts['rows'] = [
    { label: 'Markets simulated', value: run.paths.toLocaleString('en-US') },
    { label: 'Markets that run out', value: shareText(d.depleted_share) },
    { label: 'Half run out by', value: d.median_year === null ? 'Fewer than half do' : `${d.median_year}${d.median_age !== null ? ` (${nameOf(d.median_person_uuid) ?? ''} ${d.median_age})` : ''}` },
    { label: '1 in 10 run out by', value: d.p10_year === null ? 'Fewer than 1 in 10 do' : `${d.p10_year}${d.p10_age !== null ? ` (${nameOf(d.p10_person_uuid) ?? ''} ${d.p10_age})` : ''}` },
  ];
  if (d.median_year === null || d.median_age === null) {
    const past = planning.length === 0 ? '' : String(Math.max(...planning));
    const value = past ? `Past ${past}` : 'The whole plan';
    return { value, note: planning.length > 1 ? 'Both planning ages' : 'The planning age', rows: [...rows, { label: 'In the middle market', value, total: true }] };
  }
  const name = nameOf(d.median_person_uuid);
  const value = `To age ${d.median_age}`;
  return { value, note: `${name ? `${name}, ` : ''}in a typical market`, rows: [...rows, { label: 'In the middle market', value, total: true }] };
}

/** The household's earliest ages that hold, everyone moved the same months: the band's note ("4 years sooner each"). */
export function shiftText(shiftMonths: number, people: number): string {
  if (shiftMonths === 0) return 'The ages planned';
  const months = Math.abs(shiftMonths);
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const yearsText = `${years} ${years === 1 ? 'year' : 'years'}`;
  const amount = rest === 0 ? yearsText : years === 0 ? `${rest} ${rest === 1 ? 'month' : 'months'}` : `${yearsText} and ${rest} ${rest === 1 ? 'month' : 'months'}`;
  return `${amount} ${shiftMonths < 0 ? 'sooner' : 'later'}${people > 1 ? ' each' : ''}`;
}

// ---------------------------------------------------------------------------
// Things to check

export interface CheckItem {
  key: string;
  label: string;
  detail: string;
  tone: 'amber' | 'gray';
  /**
   * The tab that fixes it; an account's facts on Edit account's tab for them (its tax treatment,
   * owner and split on Taxes & retirement, its mix and look-through on Investments); or the
   * account's page (its transactions).
   */
  fix: { tab: RetirementTab } | { account: string; on: 'taxes' | 'investments' } | { accountPage: string };
  /** The link's words: "Social Security", "Account". */
  where: string;
}

/** Each warning's title, in a Things to check row. */
export const WARNING_TITLES: Record<RetirementModelWarning['code'], string> = {
  BALANCE_UNAVAILABLE: 'Left out of the plan',
  TAX_SPLIT_INVALID: 'Left out of the plan',
  CASH_FLOW_INVALID: 'Left out of the plan',
  SETTINGS_INVALID: 'The base plan’s phases are used',
  ASSET_MIX_MISSING: 'A mix is assumed',
  DEATH_AGE_PASSED: 'A death age has passed',
  PENSION_SURVIVOR_UNSET: 'A pension stops at a death',
  SURPLUS_NO_ACCOUNT: 'No account to save in',
  NEGATIVE_BALANCE: 'A balance is below zero',
  CONTRIBUTION_CAPPED: 'Contributions over the limit',
  PLAN_TOO_LARGE: 'Too large to project',
  SALARY_WITHOUT_RETIREMENT_AGE: 'A salary is left out',
  SS_BENEFIT_ASSUMES_WORK: 'Social Security may be overstated',
  WARNINGS_UNAVAILABLE: 'Some checks are missing',
  PLAN_ACCOUNT_LIMIT: 'Too many accounts included',
  EARLY_WITHDRAWAL_PENALTY: 'An early-withdrawal tax is paid',
  SPENDING_UNDERSTATED: 'Spending may be understated',
  HEALTHCARE_DOUBLE_COUNTED: 'Healthcare may be counted twice',
  SS_BENEFIT_MISSING: 'No Social Security entered',
  NO_CONTRIBUTIONS: 'Nothing saved while working',
  LOAN_END_UNSET: 'A loan payment never ends',
  NOT_US_CURRENCY: 'The plan’s rules are US federal',
  INPUT_STALE: 'A figure is out of date',
  SS_EARNINGS_TEST: 'Benefits withheld while working',
  STOCK_PRICE_MISSING: 'A stock has no price',
  STOCK_GRANTS_NOT_WORKING: 'Shares still to vest left out',
};

/** The tab that fixes each warning, where one does. */
export const WARNING_TABS: Partial<Record<RetirementModelWarning['code'], RetirementTab>> = {
  SURPLUS_NO_ACCOUNT: 'accounts',
  NEGATIVE_BALANCE: 'accounts',
  CONTRIBUTION_CAPPED: 'accounts',
  PLAN_ACCOUNT_LIMIT: 'accounts',
  NO_CONTRIBUTIONS: 'accounts',
  EARLY_WITHDRAWAL_PENALTY: 'accounts',
  DEATH_AGE_PASSED: 'people',
  SALARY_WITHOUT_RETIREMENT_AGE: 'people',
  SS_BENEFIT_MISSING: 'social-security',
  SS_BENEFIT_ASSUMES_WORK: 'social-security',
  SS_EARNINGS_TEST: 'social-security',
  PENSION_SURVIVOR_UNSET: 'events',
  CASH_FLOW_INVALID: 'events',
  SPENDING_UNDERSTATED: 'spending',
  HEALTHCARE_DOUBLE_COUNTED: 'healthcare',
  LOAN_END_UNSET: 'spending',
  NOT_US_CURRENCY: 'assumptions',
  SETTINGS_INVALID: 'spending',
  STOCK_PRICE_MISSING: 'work',
  STOCK_GRANTS_NOT_WORKING: 'people',
};

/** Warnings about an account's own facts, and the edit account tab that sets each: fixed on the account. */
const ACCOUNT_FACT_WARNINGS: Partial<Record<RetirementModelWarning['code'], 'taxes' | 'investments'>> = { ASSET_MIX_MISSING: 'investments', TAX_SPLIT_INVALID: 'taxes' };

/** Where a warning is fixed: an account's facts on the account, its balance on its page, a stale figure on its own tab, else its code's tab. */
export function warningFix(warning: RetirementModelWarning): CheckItem['fix'] | null {
  const on = ACCOUNT_FACT_WARNINGS[warning.code];
  if (warning.account_uuid && on) return { account: warning.account_uuid, on };
  if (warning.account_uuid && warning.code === 'BALANCE_UNAVAILABLE') return { accountPage: warning.account_uuid };
  if (warning.code === 'INPUT_STALE') return { tab: warning.account_uuid ? 'accounts' : 'people' };
  const tab = WARNING_TABS[warning.code];
  return tab ? { tab } : null;
}

const TAB_WORDS: Record<RetirementTab, string> = {
  overview: 'Overview',
  people: 'People',
  'social-security': 'Social Security',
  healthcare: 'Healthcare',
  spending: 'Spending',
  events: 'Income & events',
  accounts: 'Accounts',
  work: 'Job & stock',
  assumptions: 'Assumptions',
};
export const tabWords = (tab: RetirementTab): string => TAB_WORDS[tab];

/** A Social Security statement older than this asks for a new one (a year). */
export const STATEMENT_STALE_DAYS = 365;

/**
 * Things to check: one list in place of the setup guide's steps and the warnings, each leading to
 * its fix. What the plan lacks first (no one, no account, no spending), then each adult's
 * statement over a year old, each included account's mix or split typed from an old statement,
 * the model's warnings, a missing state tax, a ledger not in US dollars.
 */
export function thingsToCheck(answer: RetirementModelAnswer, today: string): CheckItem[] {
  const { model } = answer;
  const items: CheckItem[] = [];
  const inPlan = model.people.filter((p) => p.in_plan);
  if (inPlan.length === 0)
    items.push({ key: 'no-people', label: 'No one is in the plan', detail: 'Add the people who work and retire: the plan’s years run to their planning age.', tone: 'amber', fix: { tab: 'people' }, where: 'People' });
  if (!model.accounts.some((a) => a.included))
    items.push({ key: 'no-accounts', label: 'No account is in the plan', detail: 'Include the accounts the savings are in, and what goes into them each year.', tone: 'amber', fix: { tab: 'accounts' }, where: 'Accounts' });
  if (model.spending.length === 0)
    items.push({ key: 'no-spending', label: 'No spending in the plan', detail: 'The plan’s spending comes from the budget’s expense items.', tone: 'amber', fix: { tab: 'spending' }, where: 'Spending' });

  // A person's out-of-date figures, each on the tab that sets it (the model's INPUT_STALE for a
  // person says the same; it is said once, here).
  for (const person of inPlan) {
    if (person.annual_salary_cents > 0 && inputStale(person.salary_as_of, today))
      items.push({
        key: `salary-${person.uuid}`,
        label: `${person.name}’s salary was last set ${monthYear(person.salary_as_of)}`,
        detail: 'More than a year ago: a raise since would change the answer.',
        tone: 'amber',
        fix: { tab: 'people' },
        where: 'People',
      });
    const asOf = person.ss_earnings?.statement_date;
    if (asOf) {
      const age = ageOfDay(asOf, today);
      if (age.days > STATEMENT_STALE_DAYS)
        items.push({
          key: `statement-${person.uuid}`,
          label: `${person.name}’s Social Security statement is ${age.text}`,
          detail: `From ${monthYear(asOf)}. A new one adds the earnings since, which changes the answer most.`,
          tone: 'amber',
          fix: { tab: 'social-security' },
          where: 'Social Security',
        });
    } else if ((person.ss_benefit_at_fra_cents !== null || (person.ss_benefit_in_payment_cents ?? null) !== null) && inputStale(person.ss_benefit_as_of, today)) {
      items.push({
        key: `benefit-${person.uuid}`,
        label: `${person.name}’s Social Security benefit was last set ${monthYear(person.ss_benefit_as_of)}`,
        detail: 'More than a year ago: check it against their latest statement or payment notice.',
        tone: 'amber',
        fix: { tab: 'social-security' },
        where: 'Social Security',
      });
    }
  }

  const modelOf = new Map(model.accounts.map((a) => [a.uuid, a]));
  for (const meta of answer.accounts) {
    const account = modelOf.get(meta.account_uuid);
    if (!meta.in_model || !account?.included) continue;
    if (meta.allocation_source === 'account' && meta.allocation_as_of && ageOfDay(meta.allocation_as_of, today).days >= SPLIT_STALE_DAYS) {
      items.push({
        key: `mix-${meta.account_uuid}`,
        label: `${meta.name} uses a mix typed from ${monthYear(meta.allocation_as_of)}`,
        detail: meta.has_holdings ? 'Its holdings could be looked through instead.' : 'No holdings recorded, so its mix won’t move with markets: read it off a recent statement.',
        tone: 'amber',
        fix: { account: meta.account_uuid, on: 'investments' },
        where: 'Account',
      });
    }
    if (account.tax_treatment === 'mixed' && (!account.tax_split_as_of || ageOfDay(account.tax_split_as_of, today).days >= SPLIT_STALE_DAYS)) {
      items.push({
        key: `split-${meta.account_uuid}`,
        label: `${meta.name}’s split by source is ${account.tax_split_as_of ? `from ${monthYear(account.tax_split_as_of)}` : 'undated'}`,
        detail: 'Contributions and growth move it: read it off a recent statement.',
        tone: 'amber',
        fix: { account: meta.account_uuid, on: 'taxes' },
        where: 'Account',
      });
    }
  }

  for (const warning of answer.warnings) {
    // A person's out-of-date figure is said above.
    if (warning.code === 'INPUT_STALE' && !warning.account_uuid) continue;
    const fix = warningFix(warning);
    items.push({
      key: `${warning.code}-${warning.account_uuid ?? ''}-${warning.cash_flow_uuid ?? ''}-${warning.person_uuid ?? ''}`,
      label: WARNING_TITLES[warning.code],
      detail: warning.message,
      tone: 'amber',
      fix: fix ?? { tab: 'overview' },
      where: fix ? ('tab' in fix ? tabWords(fix.tab) : 'Account') : '',
    });
  }

  const { settings } = model;
  if (settings.tax_mode === 'federal' && settings.state_tax_percent === 0)
    items.push({ key: 'state-tax', label: 'No state tax rate set', detail: 'Withdrawals are taxed federally only.', tone: 'gray', fix: { tab: 'assumptions' }, where: 'Assumptions' });
  if (!answer.money.us && !answer.warnings.some((w) => w.code === 'NOT_US_CURRENCY'))
    items.push({
      key: 'not-us',
      label: WARNING_TITLES.NOT_US_CURRENCY,
      detail: `This ledger’s currency is ${answer.money.currency}, and the plan’s tax and Social Security follow US federal rules. Use flat tax rates and turn Social Security off.`,
      tone: 'amber',
      fix: { tab: 'assumptions' },
      where: 'Assumptions',
    });
  return items;
}

// ---------------------------------------------------------------------------
// Year by year: the key years

/**
 * The first year lived off savings: no salary in it or in any later one, so a gap between jobs
 * isn't taken for retirement. Undefined when no year is.
 */
export function firstRetiredYear(years: readonly ProjectionYear[]): ProjectionYear | undefined {
  const lastPaid = years.reduce((last, y) => (y.income.salary_cents > 0 ? y.year : last), 0);
  return years.find((y) => y.year > lastPaid && y.withdrawals_total_cents > 0);
}

/**
 * The years the table shows before "Show every year": the first two, the last year of work before
 * the first retirement, the first retirement year, the first year of Social Security, and the
 * first year short (when there is one); the first five of them, in order.
 */
export function keyYears(model: RetirementModel, years: readonly ProjectionYear[]): number[] {
  if (years.length <= 5) return years.map((y) => y.year);
  const wanted = new Set<number>();
  const add = (year: number | null | undefined) => {
    if (year !== null && year !== undefined && years.some((y) => y.year === year)) wanted.add(year);
  };
  add(years[0]?.year);
  add(years[1]?.year);
  const retireYears = workingPeople(model).map((p) => Number(addMonthsToDay(p.birth_date, p.retirement_age_months ?? 0).slice(0, 4)));
  if (retireYears.length > 0) {
    const first = Math.min(...retireYears);
    add(first - 1);
    add(first);
  }
  add(years.find((y) => y.income.social_security_cents > 0 && y.year > (years[0]?.year ?? 0))?.year);
  add(years.find((y) => y.shortfall_cents > 0)?.year);
  for (const y of years) {
    if (wanted.size >= 5) break;
    add(y.year);
  }
  return [...wanted].sort((a, b) => a - b).slice(0, 5);
}

// ---------------------------------------------------------------------------
// The "doesn't hold" section's words

/** "Retiring at 58 and 57 runs short in 29% of markets." */
export function shortHeading(model: RetirementModel, holds: PlanHolds): string {
  const ages = workingPeople(model).map((p) => p.retirement_age_months ?? 0);
  const who = ages.length === 0 ? 'The plan' : `Retiring at ${agesWords(ages)}`;
  return `${who} runs short in ${shareText(1 - holds.rate)} of markets`;
}

/** The why, in a sentence or two: the gap years and what is drawn then, then how long the money lasts in a typical and a weak market. */
export function shortWhy(model: RetirementModel, ways: RetirementWays | null, run: RetirementSimulation, money: (cents: number) => string): string {
  const nameOf = (uuid: string | null) => model.people.find((p) => p.uuid === uuid)?.name ?? null;
  const parts: string[] = [];
  const short = ways?.shortfall;
  if (short?.gap && short.first_retirement) {
    const first = nameOf(short.first_retirement.person_uuid);
    const claim = nameOf(short.gap.claim.person_uuid);
    const drawn = short.drawn ? `, so about ${money(short.drawn.drawn_cents)} a year comes out of savings for ${short.gap.years} ${short.gap.years === 1 ? 'year' : 'years'}` : '';
    parts.push(
      `From ${short.gap.from_year}, when ${first ?? 'the first of you'} is ${short.first_retirement.age_years}, to ${short.gap.claim.year}, when ${claim ?? 'the first'}’s Social Security starts at ${short.gap.claim.age_years}, the household has no Social Security${drawn}.`,
    );
  }
  const d = run.depletion;
  if (d.median_age !== null && d.median_person_uuid !== null) {
    parts.push(`In a typical market the money lasts to ${nameOf(d.median_person_uuid)}’s ${d.median_age}${d.p10_age !== null ? `; in a weak one, to ${d.p10_age}` : ''}.`);
  } else if (d.p10_age !== null) {
    parts.push(`In a typical market the money lasts the plan; in a weak one, to ${nameOf(d.p10_person_uuid) ?? ''}’s ${d.p10_age}.`);
  }
  parts.push(`The plan needs ${percentText(run.target_success_percent)} of markets to hold.`);
  return parts.join(' ');
}

/** Each working person's claim year: the first year their own benefit can start (for the gap's popover). */
export const claimMonths = (person: RetirementModelPerson): number => person.ss_claim_age_months ?? fullRetirementAgeMonths(person.birth_date);
