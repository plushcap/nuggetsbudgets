import { CHILD_HEALTHCARE_RELATIONSHIPS, type RetirementModel, type RetirementModelPerson, type RetirementProjection } from '@nuggets/shared';
import { firstRetiredYear } from './RetirementSpending';

/**
 * The Healthcare tab's figures, read off the projection (the engine's `healthcare_by_person`),
 * never worked out again: what the plan pays for each person's cover, and when.
 */

const ADULTS: ReadonlySet<string> = new Set(['self', 'spouse', 'partner']);

/** The plan's adults, whose cover runs from the end of work to 65, then Medicare. */
export const healthcareAdults = (model: RetirementModel): RetirementModelPerson[] => model.people.filter((p) => p.in_plan && ADULTS.has(p.relationship));

/** The household's children and dependents, in the plan or not: the plan may buy their cover until an age. */
export const healthcareChildren = (model: RetirementModel): RetirementModelPerson[] => model.people.filter((p) => CHILD_HEALTHCARE_RELATIONSHIPS.has(p.relationship));

/** A person's cover over the whole projection: months and cents of a Marketplace premium, and of Medicare. */
export interface PersonCoverTotal {
  pre65Months: number;
  pre65Cents: number;
  medicareMonths: number;
  medicareCents: number;
  /** The first and last projection years with a Marketplace premium; null with none. */
  pre65From: number | null;
  pre65To: number | null;
}

const NONE: PersonCoverTotal = { pre65Months: 0, pre65Cents: 0, medicareMonths: 0, medicareCents: 0, pre65From: null, pre65To: null };

/** Each person's cover over the projection, by uuid. */
export function coverTotals(projection: RetirementProjection): Map<string, PersonCoverTotal> {
  const out = new Map<string, PersonCoverTotal>();
  for (const y of projection.years) {
    for (const p of y.healthcare_by_person) {
      const was = out.get(p.person_uuid) ?? NONE;
      const pre65 = p.pre65_months > 0;
      out.set(p.person_uuid, {
        pre65Months: was.pre65Months + p.pre65_months,
        pre65Cents: was.pre65Cents + p.pre65_cents,
        medicareMonths: was.medicareMonths + p.medicare_months,
        medicareCents: was.medicareCents + p.medicare_cents,
        pre65From: pre65 && was.pre65From === null ? y.year : was.pre65From,
        pre65To: pre65 ? y.year : was.pre65To,
      });
    }
  }
  return out;
}

export const coverOf = (totals: Map<string, PersonCoverTotal>, uuid: string): PersonCoverTotal => totals.get(uuid) ?? NONE;

/** Months as years: "7 years", "6 years 5 months", "5 months", "None". */
export function monthsText(months: number): string {
  if (months <= 0) return 'None';
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const y = years === 0 ? '' : `${years} ${years === 1 ? 'year' : 'years'}`;
  const m = rest === 0 ? '' : `${rest} ${rest === 1 ? 'month' : 'months'}`;
  return [y, m].filter(Boolean).join(' ');
}

/** Cover in a projection year, a month: the year, the cents a month, and each person's share of it. */
export interface CoverYear {
  year: number;
  monthlyCents: number;
  people: { person_uuid: string; monthlyCents: number }[];
}

/**
 * Cover in the first whole year of the household's retirement, a month: the projection's year for
 * it (the last when the plan ends first); with no one working, the plan's first year. Null with no years.
 */
export function firstRetiredCover(model: RetirementModel, projection: RetirementProjection): CoverYear | null {
  const retireYear = firstRetiredYear(model);
  const { years } = projection;
  const y = retireYear === null ? years[0] : (years.find((x) => x.year >= retireYear && x.months === 12) ?? years[years.length - 1]);
  if (!y) return null;
  return {
    year: y.year,
    monthlyCents: Math.round(y.spending.healthcare_cents / y.months),
    people: y.healthcare_by_person.map((p) => ({ person_uuid: p.person_uuid, monthlyCents: Math.round((p.pre65_cents + p.medicare_cents) / y.months) })),
  };
}

/**
 * Medicare a year: the first whole projection year every covered adult alive is on Medicare all
 * year, and each one's Medicare cents in it. Null when no adult is covered, or none reaches it.
 */
export function medicareYear(model: RetirementModel, projection: RetirementProjection): { year: number; cents: number; people: { person_uuid: string; cents: number }[] } | null {
  const covered = healthcareAdults(model).filter((p) => p.healthcare);
  if (covered.length === 0) return null;
  for (const y of projection.years) {
    if (y.months !== 12) continue;
    const alive = covered.filter((p) => y.alive.find((a) => a.person_uuid === p.uuid)?.alive);
    if (alive.length === 0) continue;
    const rows = alive.map((p) => y.healthcare_by_person.find((h) => h.person_uuid === p.uuid));
    if (rows.every((r) => r !== undefined && r.medicare_months === 12)) {
      const people = rows.flatMap((r) => (r ? [{ person_uuid: r.person_uuid, cents: r.medicare_cents }] : []));
      return { year: y.year, cents: people.reduce((sum, p) => sum + p.cents, 0), people };
    }
  }
  return null;
}
