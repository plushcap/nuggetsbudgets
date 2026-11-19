import {
  type CashFlowEndKind,
  type CashFlowFrequency,
  type CashFlowKind,
  type CashFlowStartKind,
  type HouseholdRelationship,
  type InflationClass,
  type MilestoneKind,
  type RetirementMilestone,
  type RetirementModel,
  type RetirementModelCashFlow,
  type RetirementModelPerson,
  type RetirementReturnSetId,
  type RetirementSpendingCurve,
  type RetirementTaxMode,
  type RetirementWithdrawalOrder,
  type SpendingAmountBasis,
  type SpendingFate,
  type TaxTreatment,
  type CashFlowStart,
  type CashFlowEnd,
  RETIREMENT_RETURN_SETS,
} from '@nuggets/shared';
import { calendarDaysBetween, formatCalendarDate } from '../../utils/dateUtils';
import { centsToAmount } from '../../utils/currency';
import { ledgerMoney } from '../LedgerMoneyFormat';

const pad = (n: number, width: number): string => String(n).padStart(width, '0');

/** A calendar day plus whole months ('YYYY-MM-DD'), its day of the month kept or the month's last (Jan 31 + 1 is Feb 28), as the engine counts. */
export function addMonthsToDay(day: string, months: number): string {
  const index = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(Math.min(Number(day.slice(8, 10)), last), 2)}`;
}

/** The words the retirement pages use for the plan's values (the server's are the keys). */

export const TREATMENT_LABELS: Record<TaxTreatment, string> = {
  taxable: 'Taxable',
  traditional: 'Traditional (pre-tax)',
  roth: 'Roth',
  hsa: 'HSA',
  '529': '529',
  cash: 'Cash',
  pension: 'Pension',
  mixed: 'Mixed (several sources)',
  none: 'Not in plans',
};

/** The short form, for a chart's legend and a table's column. */
export const TREATMENT_SHORT: Record<TaxTreatment, string> = { ...TREATMENT_LABELS, traditional: 'Traditional', mixed: 'Mixed', none: 'None' };

export const RELATIONSHIP_LABELS: Record<HouseholdRelationship, string> = {
  self: 'Self',
  spouse: 'Spouse',
  partner: 'Partner',
  child: 'Child',
  dependent: 'Dependent',
  other: 'Other',
};

/** The relationships a new plan models: the adults who work and retire. */
/** Where the household's people are edited: names, birth dates and relationships, read by every plan and by Edit account's owner. */
export const HOUSEHOLD_PEOPLE_PATH = '/settings/household-people';

export const PLAN_RELATIONSHIPS: readonly HouseholdRelationship[] = ['self', 'spouse', 'partner'];

export const FATE_LABELS: Record<SpendingFate, string> = {
  continues: 'Continues',
  changes: 'Changes',
  ends: 'Ends',
  starts: 'Starts',
  excluded: 'Left out',
};

export const BASIS_LABELS: Record<SpendingAmountBasis, string> = {
  actual: 'Actual (last 12 months)',
  planned: 'Planned (budget amount)',
  custom: 'Custom amount',
};

export const INFLATION_LABELS: Record<InflationClass, string> = {
  general: 'General inflation',
  healthcare: 'Healthcare (faster)',
  education: 'Education (faster)',
  none: 'Fixed in dollars',
};

export const MILESTONE_LABELS: Record<MilestoneKind, string> = {
  retirement: 'At retirement',
  person_age: 'At an age',
  date: 'On a date',
};

export const START_LABELS: Record<CashFlowStartKind, string> = { now: 'Now', ...MILESTONE_LABELS };
export const END_LABELS: Record<CashFlowEndKind, string> = { never: 'Never', ...MILESTONE_LABELS };

export const CASH_FLOW_KIND_LABELS: Record<CashFlowKind, string> = {
  expense: 'Expense',
  pension: 'Pension',
  annuity: 'Annuity',
  rental: 'Rental income',
  part_time: 'Part-time work',
  windfall: 'Windfall',
  other: 'Other',
};

export const FREQUENCY_LABELS: Record<CashFlowFrequency, string> = { once: 'Once', monthly: 'A month', annual: 'A year' };

export const TAX_MODE_LABELS: Record<RetirementTaxMode, string> = {
  federal: 'Federal brackets, with required distributions',
  flat: 'Flat effective rates',
};

export const WITHDRAWAL_ORDER_LABELS: Record<RetirementWithdrawalOrder, string> = {
  conventional: 'Conventional: cash, taxable, traditional, Roth, HSA last',
  proportional: 'Proportional: from every account by its balance',
};

export const SPENDING_CURVE_LABELS: Record<RetirementSpendingCurve, string> = {
  flat: 'Flat: level in today’s dollars',
  smile: 'Smile: a little less each year, then level',
  phases: 'Phases: less at the slow-go and no-go ages',
};

export const returnSetLabel = (id: RetirementReturnSetId): string => (id === 'custom' ? 'My own returns' : RETIREMENT_RETURN_SETS[id].label);

/** An age in months, in words: "65", "65 and 6 months". */
export function ageText(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest === 0 ? String(years) : `${years} and ${rest} ${rest === 1 ? 'month' : 'months'}`;
}

/** A calendar day as "Jun 2041". */
export const monthYear = (day: string): string => formatCalendarDate(day, 'en-US', { month: 'short', year: 'numeric' });

/** A calendar day as "Jun 3, 2041". */
export const mediumDate = (day: string): string => formatCalendarDate(day, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** A person's age in whole years on `day`, from their birth date. */
export function ageOn(birthDate: string, day: string): number {
  const years = Number(day.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return day.slice(5) < birthDate.slice(5) ? years - 1 : years;
}

/** A percent for people: up to 2 decimals, no trailing zeros ("2.4%", "30%"). */
export const percentText = (value: number): string => `${Number(value.toFixed(2))}%`;

/** How long ago a day was, in words: "8 months old", "3 weeks old". */
export function ageOfDay(day: string, today: string): { text: string; days: number } {
  const days = Math.max(0, calendarDaysBetween(day, today));
  if (days < 14) return { text: days === 0 ? 'today' : `${days} ${days === 1 ? 'day' : 'days'} old`, days };
  if (days < 60) return { text: `${Math.round(days / 7)} weeks old`, days };
  const months = Math.round(days / 30.44);
  if (months < 24) return { text: `${months} months old`, days };
  return { text: `${Math.floor(months / 12)} years old`, days };
}

/** A mixed account's split read off a statement this long ago or more asks for a newer one (about 6 months). */
export const SPLIT_STALE_DAYS = 183;

/** Holdings data older than this (a price, a composition) is flagged: the mix can be set by hand instead. */
export const HOLDINGS_STALE_DAYS = 30;

const personName = (people: readonly RetirementModelPerson[], uuid: string | null): string =>
  (uuid && people.find((p) => p.uuid === uuid)?.name) || 'someone';

/** When a milestone happens, in words: "at Sam's retirement", "when Ava is 18", "on Jun 3, 2030". */
export function milestoneText(milestone: RetirementMilestone | CashFlowStart | CashFlowEnd | null, people: readonly RetirementModelPerson[]): string {
  if (!milestone) return 'at retirement';
  switch (milestone.kind) {
    case 'now':
      return 'now';
    case 'never':
      return 'never';
    case 'retirement':
      return milestone.person_uuid ? `at ${personName(people, milestone.person_uuid)}’s retirement` : 'when the last of us retires';
    case 'person_age':
      return `when ${personName(people, milestone.person_uuid)} is ${milestone.age_years}`;
    case 'date':
      return `on ${mediumDate(milestone.date)}`;
  }
}

/** A flow's timing in words: "Starts now, never ends", "Once, on Jun 3, 2030", "Every 8 years, starting now". */
export function cashFlowTiming(flow: RetirementModelCashFlow, people: readonly RetirementModelPerson[]): string {
  const start = milestoneText(flow.start, people);
  if (flow.frequency === 'once' && flow.every_n_years === null) return `Once, ${start}`;
  const begins = flow.every_n_years !== null ? `Every ${flow.every_n_years} ${flow.every_n_years === 1 ? 'year' : 'years'}, starting ${start}` : `Starts ${start}`;
  const ends = flow.end && flow.end.kind !== 'never' ? `ends ${milestoneText(flow.end, people)}` : 'never ends';
  return `${begins}; ${ends}`;
}

/**
 * The balance chart's summary: where it starts, its peak, where it ends. A peak that is the first
 * or the last year isn't a peak between them: "rising to" or "falling to" says it then.
 */
export function balanceSummaryText(
  first: { year: number; total: string },
  peak: { year: number; total: string },
  last: { year: number; total: string },
): string {
  const start = `From ${first.total} at the end of ${first.year}`;
  if (first.year === last.year) return `${start}, in today’s dollars.`;
  if (peak.year === last.year) return `${start}, rising to ${last.total} in ${last.year}, in today’s dollars.`;
  if (peak.year === first.year) return `${start}, falling to ${last.total} in ${last.year}, in today’s dollars.`;
  return `${start}, peaking at ${peak.total} in ${peak.year}, to ${last.total} in ${last.year}, in today’s dollars.`;
}

/**
 * Projected money, as the result views show it: whole units of the ledger's currency ("$1,235"),
 * since a projection decades out is no more exact than that. The inputs keep their cents.
 */
export const projectedMoney = (cents: number): string => ledgerMoney(centsToAmount(cents), { wholeUnits: true });

/** Projected money in a CSV: whole units, pre-signed, no grouping ("-1235"); half a unit rounds away from zero. */
export function csvWholeAmount(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '';
  const units = Math.round(Math.abs(cents) / 100);
  return units === 0 ? '0' : `${cents < 0 ? '-' : ''}${units}`;
}

/** The adults who work and retire: the plan's own people, not its children. */
const ADULT_RELATIONSHIPS: ReadonlySet<HouseholdRelationship> = new Set(PLAN_RELATIONSHIPS);

/**
 * The in-plan adult who lives longest (their death age, else their planning age): the plan runs
 * to their last year, and "lasts to" is said by their age then. Null with no one in the plan.
 */
export function lastSurvivor(model: RetirementModel): { name: string; age: number } | null {
  const inPlan = model.people.filter((p) => p.in_plan);
  const adults = inPlan.filter((p) => ADULT_RELATIONSHIPS.has(p.relationship));
  let best: { name: string; age: number; year: number } | null = null;
  for (const person of adults.length > 0 ? adults : inPlan) {
    const age = person.death_age_years ?? person.planning_age_years;
    const year = Number(person.birth_date.slice(0, 4)) + age;
    if (!best || year > best.year) best = { name: person.name, age, year };
  }
  return best && { name: best.name, age: best.age };
}

/** Names as a list: "Morgan", "Morgan and Sasha", "Morgan, Sasha and Riley". */
export const namesText = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
