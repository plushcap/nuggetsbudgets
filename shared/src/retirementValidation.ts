import { isAdultRelationship } from './retirementModel.js';
import { SCENARIO_FIELD_GROUPS, type ScenarioRowKind } from './retirementScenario.js';

/**
 * The retirement planner's checks that the server and the page's forms both make, and the names
 * the page gives a plan row's fields, so a refusal or a badge says "Retirement age", never
 * `retirement_age_months`. The server's refusals name the body's key in `field`; a page rewrites
 * its message with {@link retirementFieldLabel}.
 */

/** The largest amount a plan's money column (numeric(12,2)) holds, and how a message says it. */
export const RETIREMENT_AMOUNT_MAX = 9_999_999_999.99;
export const RETIREMENT_AMOUNT_MAX_TEXT = '9,999,999,999.99';

/** Why an amount a form holds (a number, or null when it is empty) can't be saved: below zero, or more than the column holds; null when it can. */
export function retirementAmountProblem(label: string, value: number | null): string | null {
  if (value === null) return null;
  if (!Number.isFinite(value) || value < 0) return `${label} must be zero or more`;
  if (value > RETIREMENT_AMOUNT_MAX) return `${label} must be at most ${RETIREMENT_AMOUNT_MAX_TEXT}`;
  return null;
}

/** The most a salary may grow above inflation, in percent a year, and the least (a fall). */
export const RETIREMENT_SALARY_GROWTH_MAX_PERCENT = 10;
export const RETIREMENT_SALARY_GROWTH_MIN_PERCENT = -50;

/** The youngest a household's self, spouse or partner may be on the household's today: an adult of the plan. */
export const RETIREMENT_ADULT_MIN_AGE_YEARS = 16;

/** A refusal of one field: the body's key, and what to say. */
export interface RetirementFieldProblem {
  field: string;
  message: string;
}

/** Whole months from a birth date to a day, both 'YYYY-MM-DD' (never through a Date): an age in months. */
export function ageInMonths(birthDate: string, today: string): number {
  const months = (Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4))) * 12 + Number(today.slice(5, 7)) - Number(birthDate.slice(5, 7));
  return Number(today.slice(8, 10)) < Number(birthDate.slice(8, 10)) ? months - 1 : months;
}

/** An age in months as a page says it: "46", "46 and 3 months". */
function ageText(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest === 0 ? String(years) : `${years} and ${rest} month${rest === 1 ? '' : 's'}`;
}

/**
 * Why a plan person's ages don't fit together on `today` (the household's), or null: a retirement
 * age below their age today (null is "already retired, or not working", always fine) or above
 * their plan-to age, and a plan-to age at or below their age today. `sent`, when given, is the
 * write's keys: only the checks a sent age takes part in are made, so a row stored before the
 * checks isn't refused for an unrelated change (a form leaves it out: it checks everything).
 */
export function planPersonAgeProblem(
  person: { birth_date: string; retirement_age_months: number | null; planning_age_years: number },
  today: string,
  sent?: readonly string[],
): RetirementFieldProblem | null {
  const sends = (field: string) => sent === undefined || sent.includes(field);
  const age = ageInMonths(person.birth_date, today);
  const retirement = person.retirement_age_months;
  const planTo = person.planning_age_years * 12;
  if (retirement !== null && sends('retirement_age_months') && retirement < age) {
    return {
      field: 'retirement_age_months',
      message: `Retirement age can’t be below their age today (${ageText(age)}). If they have already stopped working, mark them as not working instead.`,
    };
  }
  if (sends('planning_age_years') && planTo <= age) {
    return { field: 'planning_age_years', message: `Plan to age must be above their age today (${ageText(age)}).` };
  }
  if (retirement !== null && retirement > planTo && (sends('retirement_age_months') || sends('planning_age_years'))) {
    const field = sends('retirement_age_months') ? 'retirement_age_months' : 'planning_age_years';
    return {
      field,
      message: field === 'retirement_age_months' ? `Retirement age must be at most the Plan to age (${person.planning_age_years}).` : `Plan to age must be at least the Retirement age (${ageText(retirement)}).`,
    };
  }
  return null;
}

/**
 * Why a household person can't have this birth date and relationship on `today` (the household's),
 * or null: a self, spouse or partner is at least RETIREMENT_ADULT_MIN_AGE_YEARS old.
 */
export function adultAgeProblem(birthDate: string, relationship: string, today: string): RetirementFieldProblem | null {
  if (!isAdultRelationship(relationship)) return null;
  if (ageInMonths(birthDate, today) >= RETIREMENT_ADULT_MIN_AGE_YEARS * 12) return null;
  const who = relationship === 'self' ? 'You (Self)' : relationship === 'spouse' ? 'A spouse' : 'A partner';
  return { field: 'birth_date', message: `${who} must be at least ${RETIREMENT_ADULT_MIN_AGE_YEARS} years old: check the Birth date, or choose another Relationship.` };
}

/**
 * The page's name for each field of a plan's rows (every field a scenario can override, of all four
 * kinds, and the other fields a refusal can name), as the forms label them.
 */
export const RETIREMENT_FIELD_LABELS: Readonly<Record<string, string>> = {
  // A plan's people.
  in_plan: 'In the plan',
  retirement_age_months: 'Retirement age',
  annual_salary: 'Salary',
  salary_growth_percent: 'Raises above inflation',
  ss_benefit_at_fra: 'Social Security at full retirement age',
  ss_claim_age_months: 'Claims Social Security at',
  planning_age_years: 'Plan to age',
  death_age_years: 'Dies at age',
  ss_benefit_in_payment: 'Already receiving Social Security',
  healthcare_included: 'Healthcare after work',
  healthcare_pre65_monthly: 'Healthcare before 65',
  healthcare_medicare_monthly: 'Medicare from 65',
  salary_as_of: 'Salary as of',
  ss_benefit_as_of: 'Benefit as of',
  ss_survivor_claim_age_months: 'Survivor benefit from',
  healthcare_cover_until_age: 'Covered until age',
  // A plan's accounts.
  included: 'Included in the plan',
  annual_contribution: 'Contributions',
  contribution_percent: 'Contributions, a percent of salary',
  annual_employer_contribution: 'Employer contributions',
  annual_after_tax_contribution: 'After-tax contributions',
  after_tax_to_roth: 'After-tax money converted to Roth',
  contribution_split: 'Contribution split',
  employer_contribution_treatment: 'Employer money',
  expected_return_percent: 'Expected return',
  employer_match_percent: 'Employer match',
  employer_match_limit_percent: 'Match on contributions up to',
  contributions_as_of: 'Contributions as of',
  // A plan's spending.
  fate: 'In retirement it',
  change_percent: 'Changes by',
  milestone_kind: 'When',
  milestone_person_id: 'Whose',
  milestone_age_years: 'Age',
  milestone_date: 'Date',
  milestone_account_id: 'Loan',
  milestone_account_uuid: 'Loan',
  amount_basis: 'Amount',
  custom_monthly_amount: 'Custom amount',
  inflation_class: 'Grows with',
  follows_curve: 'Follows the spending curve',
  include_one_offs: 'Count the one-off months',
  // A plan's cash flows.
  name: 'Name',
  direction: 'Income or expense',
  kind: 'Kind',
  amount: 'Amount',
  frequency: 'How often',
  every_n_years: 'Every N years',
  start_kind: 'Starts',
  start_person_id: 'Starts: whose',
  start_age_years: 'Starts at age',
  start_date: 'Starts on',
  end_kind: 'Ends',
  end_person_id: 'Ends: whose',
  end_age_years: 'Ends at age',
  end_date: 'Ends on',
  cola_percent: 'Cost-of-living raise',
  essential: 'Essential',
  owner_person_id: 'Owner',
  taxable: 'Taxable',
  survivor_percent: 'Paid on after the owner’s death',
  excluded: 'Left out of this scenario',
  overrides_cash_flow_id: 'Base plan’s cash flow',
  // A household person.
  birth_date: 'Birth date',
  relationship: 'Relationship',
  // A plan's stock grant and layoff settings, whose keys alone say too little.
  'stock_grants.count': 'Shares still to vest',
  'stock_grants.count_until': 'Vests counted until',
  'stock_grants.last_days': 'Last day at the job',
  'stock_grants.price': 'Share price',
  'stock_grants.own_prices': 'Own share prices',
  'stock_grants.after_vest': 'After a vest',
  'stock_grants.price_drops': 'A fall in a share price',
  'simulation.single_stock_swings': 'Single stocks’ own swings',
  'layoff.enabled': 'A layoff',
  'layoff.person_uuid': 'Who is laid off',
  'layoff.last_day': 'Layoff’s last day',
  'layoff.severance': 'Severance',
  'layoff.months_without_pay': 'Months without pay',
  'layoff.next_salary': 'Next job’s pay',
};

/**
 * The page's name for a field a refusal or a scenario's change names ("Retirement age"); a key it
 * doesn't know ("settings.phases.no_go_age"), its last part in words ("No go age").
 */
export function retirementFieldLabel(field: string): string {
  const known = RETIREMENT_FIELD_LABELS[field];
  if (known !== undefined) return known;
  const last = field.split('.').pop() ?? field;
  const words = last.replace(/_/g, ' ').trim();
  return words.length === 0 ? field : words.charAt(0).toUpperCase() + words.slice(1);
}

/** Every field a scenario can override, of every kind (for a check that each has its label). */
export function scenarioFieldsOfEveryKind(): string[] {
  return (Object.keys(SCENARIO_FIELD_GROUPS) as ScenarioRowKind[]).flatMap((kind) => (SCENARIO_FIELD_GROUPS[kind] as readonly (readonly string[])[]).flat());
}
