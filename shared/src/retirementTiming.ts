import { monthIndexOf } from './retirementDates.js';
import type { RetirementMilestone, RetirementModel, RetirementModelCashFlow, RetirementModelPerson } from './retirementModel.js';
import { DEFAULT_RETIREMENT_SETTINGS, type RetirementPlanSettings } from './retirementSettings.js';
import type { EarningsYear } from './socialSecurityEarnings.js';
import { hasWages, jobChangeOf, type JobChange } from './retirementWork.js';

/**
 * When things happen in a projection: each person's retirement and death, the household's
 * retirement, a milestone's month, and a cash flow's cents in a year. One definition, which the
 * engine (retirementEngine.ts) pays by and a person's Social Security earnings record is credited
 * by (partTimeEarnings, retirementWork.ts), so the two agree year for year.
 */

/** A retirement age to try in place of one person's plan age (the engine's `retirement_override`). */
export interface TimingOverride {
  person_uuid: string;
  age_months: number;
}

export interface PersonTiming {
  in_plan: boolean;
  birthIndex: number;
  /** In the plan with a retirement age and wages (personWorks). */
  works: boolean;
  /** The first month not worked: their retirement (or death, when sooner); a month before the start when not working. */
  retireIndex: number;
  /** The first month after the year they die in (their death age, else their planning age). */
  endIndex: number;
}

export interface ModelTiming {
  startIndex: number;
  startYear: number;
  people: Map<string, PersonTiming>;
  /** When the last in-plan person who works retires; the start when no one does. */
  householdRetireIndex: number;
}

/** The first month after a person's death: the January after the year they reach their death age. */
const endIndexOf = (person: Pick<RetirementModelPerson, 'birth_date' | 'planning_age_years' | 'death_age_years'>): number =>
  (Number(person.birth_date.slice(0, 4)) + (person.death_age_years ?? person.planning_age_years) + 1) * 12;

/** A model's timing, as the projection counts it (`override`: one person's retirement age under test). */
export function modelTiming(model: Pick<RetirementModel, 'start_date' | 'people'> & Partial<Pick<RetirementModel, 'cash_flows'>>, override?: TimingOverride | null): ModelTiming {
  const startIndex = monthIndexOf(model.start_date);
  const people = new Map<string, PersonTiming>();
  for (const person of model.people) {
    const birthIndex = monthIndexOf(person.birth_date);
    const months = override && override.person_uuid === person.uuid ? override.age_months : person.retirement_age_months;
    const endIndex = endIndexOf(person);
    const works = person.in_plan && months !== null && hasWages(model, person);
    // Already retired, or not working: a month before the start. A death before the retirement ends the work.
    const retireIndex = works && months !== null ? Math.min(birthIndex + months, endIndex) : startIndex - 1;
    people.set(person.uuid, { in_plan: person.in_plan, birthIndex, works, retireIndex, endIndex });
  }
  // The latest, not the earliest: while one adult still works the household is still earning.
  const working = [...people.values()].filter((p) => p.in_plan && p.works);
  const householdRetireIndex = working.length ? Math.max(startIndex, ...working.map((p) => p.retireIndex)) : startIndex;
  return { startIndex, startYear: Math.floor(startIndex / 12), people, householdRetireIndex };
}

/** A milestone's month index: null is the household's retirement, as is a `retirement` with no person (or one not in the plan). */
export function milestoneMonthIndex(timing: ModelTiming, milestone: RetirementMilestone | null): number {
  if (milestone === null) return timing.householdRetireIndex;
  switch (milestone.kind) {
    case 'retirement': {
      const who = milestone.person_uuid === null ? undefined : timing.people.get(milestone.person_uuid);
      return who?.in_plan ? who.retireIndex : timing.householdRetireIndex;
    }
    case 'person_age': {
      const who = timing.people.get(milestone.person_uuid);
      return who ? who.birthIndex + milestone.age_years * 12 : Number.POSITIVE_INFINITY;
    }
    case 'date':
      return monthIndexOf(milestone.date);
  }
}

/** A flow's first month and the first month after it ends. */
export function flowSpan(timing: ModelTiming, flow: RetirementModelCashFlow): { from: number; to: number } {
  return {
    from: flow.start.kind === 'now' ? timing.startIndex : milestoneMonthIndex(timing, flow.start),
    to: flow.end === null || flow.end.kind === 'never' ? Number.POSITIVE_INFINITY : milestoneMonthIndex(timing, flow.end),
  };
}

/** The real growth a year of an inflation class, or of a nominal COLA. */
export function realRate(settings: RetirementPlanSettings, inflationClass: RetirementModelCashFlow['inflation_class'], colaPercent: number | null = null): number {
  const i = settings.inflation_percent / 100;
  if (colaPercent !== null) return (1 + colaPercent / 100) / (1 + i) - 1;
  switch (inflationClass) {
    case 'general':
      return 0;
    case 'healthcare':
      return (1 + i + settings.healthcare_extra_inflation_percent / 100) / (1 + i) - 1;
    case 'education':
      return (1 + i + settings.education_extra_inflation_percent / 100) / (1 + i) - 1;
    case 'none':
      return 1 / (1 + i) - 1;
  }
}

/** A flow's real growth a year: an income's COLA when it has one, else its inflation class. */
export const flowRealRate = (settings: RetirementPlanSettings, flow: RetirementModelCashFlow): number =>
  realRate(settings, flow.inflation_class, flow.direction === 'income' ? flow.cola_percent : null);

/** Months of [from, to) inside [yearStart, yearEnd). */
const overlap = (yearStart: number, yearEnd: number, from: number, to: number): number => Math.max(0, Math.min(yearEnd, to) - Math.max(yearStart, from));

/**
 * A flow's cents in a calendar year (unrounded): the months it runs for monthly and annual, its
 * lumps for once and every N years (a lump before the plan's start never happens). An expense's
 * growth counts from the plan's start; an income's from its own start (its amount is today's
 * dollars at the start, and a COLA, or a fixed amount's shrinking, runs from it).
 */
export function flowYearCents(flow: RetirementModelCashFlow, span: { from: number; to: number }, rate: number, year: number, timing: Pick<ModelTiming, 'startIndex' | 'startYear'>): number {
  const { from, to } = span;
  const { startIndex, startYear } = timing;
  const yearStart = Math.max(year * 12, startIndex);
  const yearEnd = (year + 1) * 12;
  const growthFrom = flow.direction === 'income' && Number.isFinite(from) ? Math.max(startYear, Math.floor(from / 12)) : startYear;
  const growth = (1 + rate) ** Math.max(0, year - growthFrom);
  if (flow.frequency === 'monthly') return flow.amount_cents * overlap(yearStart, yearEnd, from, to) * growth;
  const every = flow.every_n_years !== null && flow.every_n_years >= 1 ? flow.every_n_years : null;
  if (flow.frequency === 'annual' && every === null) return ((flow.amount_cents * overlap(yearStart, yearEnd, from, to)) / 12) * growth;
  if (!Number.isFinite(from)) return 0;
  const firstYear = Math.floor(from / 12);
  if (year < firstYear) return 0;
  if (every === null ? year !== firstYear : (year - firstYear) % every !== 0) return 0;
  const occurs = from + (year - firstYear) * 12;
  return occurs >= startIndex && occurs < to ? flow.amount_cents * growth : 0;
}

/** What a person's earnings record is read from: the plan's people, start, cash flows and settings (the default settings without). */
export type PlanOfPerson = Pick<RetirementModel, 'people' | 'start_date'> & Partial<Pick<RetirementModel, 'cash_flows' | 'settings'>>;

/**
 * A person's part-time pay by calendar year, as the engine pays it: each part-time income flow of
 * theirs, its cents a year by flowYearCents with its real growth, from the plan's start year
 * until their death (part-time work stops at it), its milestones timed as the projection times
 * them (a `retirement` with no person is the household's). What their Social Security earnings
 * record is credited with beyond a salary (socialSecurityEarnings.ts). `override`: a retirement
 * age under test, as the engine's.
 */
export function partTimeEarnings(model: PlanOfPerson, person: RetirementModelPerson, override?: TimingOverride | null): EarningsYear[] {
  const timing = modelTiming(model, override);
  const own = timing.people.get(person.uuid);
  const endIndex = own?.endIndex ?? endIndexOf(person);
  const settings = model.settings ?? DEFAULT_RETIREMENT_SETTINGS;
  const out: EarningsYear[] = [];
  const flows = (model.cash_flows ?? []).filter((flow) => flow.direction === 'income' && flow.kind === 'part_time' && flow.owner_person_uuid === person.uuid);
  if (flows.length === 0) return out;
  const spans = flows.map((flow) => flowSpan(timing, flow));
  const rates = flows.map((flow) => flowRealRate(settings, flow));
  // The engine pays it while its owner lives: year × 12 before the first month after their death.
  for (let year = timing.startYear; year * 12 < endIndex; year += 1) {
    let cents = 0;
    flows.forEach((flow, i) => {
      cents += Math.round(flowYearCents(flow, spans[i] ?? { from: timing.startIndex, to: Number.POSITIVE_INFINITY }, rates[i] ?? 0, year, timing));
    });
    if (cents > 0) out.push({ year, cents });
  }
  return out;
}

/** A person with their part-time pay, and the plan's layoff of them, attached, as their earnings record reads them. */
export function withPartTimeEarnings<P extends RetirementModelPerson>(model: PlanOfPerson, person: P, override?: TimingOverride | null): P & { part_time_earnings: EarningsYear[]; job_change: JobChange | null } {
  return { ...person, part_time_earnings: partTimeEarnings(model, person, override), job_change: jobChangeOf(model.settings, person.uuid) };
}
