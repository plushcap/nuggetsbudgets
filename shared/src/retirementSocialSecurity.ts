import { monthIndexOf, previousDay } from './retirementDates.js';
import type { RetirementModel, RetirementModelPerson } from './retirementModel.js';
import { hasWages } from './retirementWork.js';
import { modelTiming, partTimeEarnings, withPartTimeEarnings, type PlanOfPerson } from './retirementTiming.js';
import {
  SS_MIN_CLAIM_AGE_MONTHS,
  SS_SURVIVOR_MIN_AGE_MONTHS,
  claimFactor,
  fullRetirementAgeMonths,
  monthlyBenefitCents,
  spousalFactor,
  survivorBenefitCents,
  survivorFullRetirementAgeMonths,
  type DeceasedRecord,
} from './socialSecurity.js';
import { benefitAtFraCents, benefitSummary, ssaFiguresOn, type BenefitSummary, type RetirementAgeOverride } from './socialSecurityEarnings.js';
import { CHILD_BENEFIT_END_AGE, CHILD_BENEFIT_SHARE, earningsTestExempt, earningsTestWithholding, familyMaximumCents } from './socialSecurityFamily.js';

/**
 * Each in-plan person's Social Security over their life in the plan, as the projection pays it: their
 * own benefit, a spousal top-up, a survivor benefit, a divorced spouse's benefit, the children's
 * benefits paid on their record, and what the earnings test withholds (42 USC 402, 403). Deterministic:
 * each person dies at the end of the year they reach their death age (`death_age_years`, else their
 * planning age).
 *
 * - **Married** is one in-plan `self` and one in-plan `spouse`: only a spouse has spousal and survivor
 *   benefits. A `partner` has none (Social Security pays them only on a marriage); the answer says so.
 * - **Own benefit:** the benefit at full retirement age × the claim factor, from the claim month (see
 *   the engine), to their death. The benefit at full retirement age is the one computed from their
 *   SSA Statement's earnings record at the retirement age under test when they have one
 *   (`benefitAtFraCents`, socialSecurityEarnings.ts: so a plan that stops work early, or the
 *   earliest-retirement search, gets the smaller benefit), else the figure typed. The spousal and
 *   survivor benefits below read the same figure for the worker.
 * - **Spousal top-up:** from the later of their own claim and the worker's (deemed filing: never before
 *   their own claim), while both are alive, max(0, ½ worker's benefit at full retirement age − own),
 *   reduced for a start before their full retirement age (25/36 % a month for 36 months, 5/12 %
 *   beyond), with no delayed credits. A person with no benefit of their own files at their claim age.
 * - **Survivor:** from the month after their spouse's death, or from their survivor claim age when that
 *   is later (`ss_survivor_claim_age_months`, 60 to 70; without one, their own claim age), the survivor
 *   benefit (survivorBenefitCents: the deceased's with their delayed credits, the 82.5% floor of an
 *   early claimer, reduced for a survivor under their survivor full retirement age). Deemed filing
 *   doesn't reach a survivor benefit, so a survivor may take it alone before their own claim (reduced,
 *   to 71.5% at 60) and switch to their own later, or take their own first and the survivor benefit
 *   at their survivor full retirement age. Once both are paid, the survivor part is the excess over
 *   their own; the spousal top-up ends with the death. Own + spousal + survivor is what is paid.
 * - **Children** (`child` people of the household, children of its adults): under 18, or 19 while
 *   still in high school (`in_high_school`), 50% of a parent's benefit at full retirement age while
 *   the parent receives retirement benefits, 75% after the parent's death, on whichever parent's
 *   record pays more; no age reduction. Paid on the parent's record (their row's `children_cents`).
 * - **The family maximum** of each record (familyMaximumCents): while the worker receives benefits,
 *   the spouse's and the children's benefits on their record share the maximum less the worker's own
 *   benefit at full retirement age; after the worker's death, the survivor's and the children's share
 *   all of it. Past it each is cut in proportion to its full rate (½ or ¾ of the PIA, the survivor's
 *   whole amount), before the spouse's age reduction and the part their own benefit offsets; what a
 *   spouse's own benefit offsets of their share goes to the children (up to their full rate). A
 *   spouse whose own benefit is at least half the worker's isn't on the record at all.
 * - **A divorced spouse** (`former_spouse`, a marriage of 10 years or more, and no spouse in the plan):
 *   while the former spouse lives, a divorced spouse's benefit as a spouse's (from 62 and the former
 *   spouse's 62, two years after the divorce, with deemed filing); after the former spouse's death, a
 *   surviving divorced spouse's benefit as a survivor's (from 60), the former spouse taken as having
 *   died before claiming (their benefit at full retirement age as typed). Neither counts against the
 *   former spouse's family maximum (42 USC 403(a)(3)), nor is cut by it.
 * - **The earnings test** (socialSecurityFamily.ts), on each person's salary and part-time pay as the
 *   engine pays them, in the years from their claim to their full retirement age: what it withholds
 *   comes off what they are paid (own, spousal, survivor and their children's on their record) in the
 *   months before full retirement age, at most what those months pay. In their first year with a
 *   month off work after claiming (SSA's grace year), a month without wages is paid whatever the
 *   year's earnings. At full retirement age the reduction of their own and spousal benefits is
 *   recomputed for the whole months withheld (as if claimed that much later), so they rise from then;
 *   a survivor benefit likewise from their survivor full retirement age. Approximations: a month is
 *   counted only when wholly withheld (SSA withholds whole months and refunds the excess), and a part
 *   first year's withholding is the year's months' share, not taken from January.
 *   In a part first year the test reads the calendar year's earnings (the salary from January) and
 *   withholds the share of what is due that the year's months in the plan are.
 *
 * Left out: a spouse's benefit while caring for a child under 16 before 62 and a mother's or father's
 * benefit (both "child in care"), a disabled adult child's benefit (from a disability before 22, at
 * any age), the earnings test's withholding from a spouse's benefit on a working worker's record,
 * the redistribution of what a survivor's
 * own benefit offsets, more than one former spouse, and the reduced-survivor limit for a survivor
 * already on a reduced benefit of their own.
 */

export type SpouseEligibility = 'spouse' | 'partner_not_eligible' | null;

/** One stretch of a benefit a person is paid: from `start_index` to before `end_index`, a month. */
export interface SsPayment {
  /** `children`: what their record pays the household's children. */
  kind: 'own' | 'spousal' | 'survivor' | 'children';
  start_index: number;
  end_index: number;
  monthly_cents: number;
}

/** What the earnings test withholds in a year, in cents (the plan's cut not yet applied), and the whole months that is. */
export interface SsWithholding {
  year: number;
  /** The year's earnings it counts (in the year of full retirement age, the months before it), in cents. */
  earnings_cents: number;
  cents: number;
  /** The whole months withheld (SSA withholds from the year's first months on; a month part paid isn't counted). */
  months: number;
  /** Of them, the months their own benefit, a spousal benefit and a survivor benefit was due in: what is recomputed at full retirement age. */
  own_months: number;
  spousal_months: number;
  survivor_months: number;
}

/** The months withheld that are recomputed at full retirement age, by benefit. */
interface WithheldMonths {
  own: number;
  spousal: number;
  survivor: number;
}

/** A child's benefit on a person's record. */
export interface SsChildBenefit {
  child_uuid: string;
  /** `worker`: while the parent receives benefits (50%); `survivor`: after their death (75%). */
  as: 'worker' | 'survivor';
  start_index: number;
  end_index: number;
  /** A month, in cents, at the start (the family maximum may change it later). */
  monthly_cents: number;
}

export interface PersonSocialSecurityPlan {
  person_uuid: string;
  /** The month index their own benefit starts (months since year 0). */
  claim_index: number;
  /** The claim age the plan uses, in months: theirs, else full retirement age. */
  claim_age_months: number;
  /** Their own benefit a month, in cents (0 without one), before any recomputation for months the earnings test withheld. */
  own_monthly_cents: number;
  /** The first month after their death. */
  death_index: number;
  /** The age they die at, in years: the death age, else the planning age. */
  death_age_years: number;
  /** `spouse` when married in the plan; `partner_not_eligible` for a self or partner of an unmarried couple; else null. */
  eligibility: SpouseEligibility;
  /** The other person of the couple (married or not), when in the plan. */
  spouse_uuid: string | null;
  /** The spousal top-up: from `start_index` (the age it starts, in months) to `end_index`, a month at its start; null when none is due. */
  spousal: { start_index: number; start_age_months: number; end_index: number; monthly_cents: number } | null;
  /**
   * The survivor benefit after the spouse's death (null when none is due: not married, the spouse
   * outlives them, or their own benefit is as large): the whole benefit a month from `start_index`
   * as it starts, and its excess over their own once both are paid (the survivor top-up), after the
   * survivor benefit's recomputation for months the earnings test withheld (earnings_test's
   * survivor_monthly_from_fra_cents).
   */
  survivor: { start_index: number; start_age_months: number; monthly_cents: number; top_up_cents: number } | null;
  /** Their survivor claim age as set (months), or null: their own claim age. */
  survivor_claim_age_months: number | null;
  /** A divorced spouse's (`spousal`) or surviving divorced spouse's (`survivor`) benefit on a former spouse's record: the whole benefit a month at its start. */
  divorced: { kind: 'spousal' | 'survivor'; start_index: number; start_age_months: number; monthly_cents: number } | null;
  /** Why a former spouse's record pays them nothing: `married_in_plan` (remarried), `marriage_too_short` (under 10 years); null otherwise. */
  divorced_ineligible: 'married_in_plan' | 'marriage_too_short' | null;
  /** The children's benefits on their record. */
  children: SsChildBenefit[];
  /** Their record's family maximum a month, in cents; null without a benefit of their own. */
  family_maximum_cents: number | null;
  /** Whether the family maximum cuts the benefits on their record in any month. */
  family_maximum_applied: boolean;
  /** What the earnings test withholds, by year (empty when nothing is), and their own benefit from full retirement age once recomputed for it. */
  /**
   * What the earnings test withholds, by year (empty when nothing is): their own benefit from full
   * retirement age once recomputed for it; a survivor benefit's whole amount as it started and from
   * their survivor full retirement age once recomputed (null without one); what all the
   * recomputations add a month (own, spousal and survivor); and whether they live to their full
   * retirement age (else nothing is paid back).
   */
  earnings_test: {
    withheld: SsWithholding[];
    total_cents: number;
    months: number;
    own_monthly_from_fra_cents: number;
    survivor_monthly_cents: number | null;
    survivor_monthly_from_fra_cents: number | null;
    recomputed_rise_cents: number;
    alive_at_fra: boolean;
  } | null;
  /** Every stretch they are paid, by kind (the children's on their record included). */
  payments: SsPayment[];
}

const ADULTS = new Set(['self', 'spouse', 'partner']);

/** The last element that matches. */
function lastOf<T>(list: readonly T[], test: (item: T) => boolean): T | undefined {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const item = list[i];
    if (item !== undefined && test(item)) return item;
  }
  return undefined;
}

/** A person's birth-day adjustment: SSA pays from the birthday month for a birth on the 1st or 2nd, else from the next. */
const dayAdjustment = (birthDate: string): number => (Number(birthDate.slice(8, 10)) <= 2 ? 0 : 1);

/** The month a person attains `years` (SSA: the day before the birthday): a 1st-of-the-month birth attains it the month before. */
const attainIndex = (birthDate: string, years: number): number => monthIndexOf(birthDate) + years * 12 - (Number(birthDate.slice(8, 10)) === 1 ? 1 : 0);

/** The first month after a person's death: the January after the year they reach their death age. */
export function deathMonthIndex(person: Pick<RetirementModelPerson, 'birth_date' | 'planning_age_years' | 'death_age_years'>): number {
  return (Number(person.birth_date.slice(0, 4)) + (person.death_age_years ?? person.planning_age_years) + 1) * 12;
}

/** The household's couple among the in-plan people: the first self with the first spouse (married) or partner. */
function coupleOf(people: readonly RetirementModelPerson[]): { a: RetirementModelPerson; b: RetirementModelPerson; married: boolean } | null {
  const self = people.find((p) => p.relationship === 'self');
  if (!self) return null;
  const spouse = people.find((p) => p.relationship === 'spouse');
  if (spouse) return { a: self, b: spouse, married: true };
  const partner = people.find((p) => p.relationship === 'partner');
  return partner ? { a: self, b: partner, married: false } : null;
}

/** Whether the model's in-plan people include a married couple (self and spouse). */
export function marriedCouple(model: Pick<RetirementModel, 'people'>): [string, string] | null {
  const couple = coupleOf(model.people.filter((p) => p.in_plan));
  return couple?.married ? [couple.a.uuid, couple.b.uuid] : null;
}

/** The share of the full spousal excess a spousal benefit started at `ageMonths` pays, in whole dollars of cents. */
const spousalPayable = (excessCents: number, birthDate: string, ageMonths: number): number => Math.floor((excessCents * spousalFactor(birthDate, ageMonths)) / 100 + 1e-9) * 100;

/** What one person's Social Security reads, worked out once. */
interface Earner {
  person: RetirementModelPerson;
  birthIndex: number;
  /** The benefit at full retirement age (the PIA) the plan uses, in cents; 0 without one. */
  pia: number;
  /** A benefit in payment, as typed; null when none. */
  paid: number | null;
  claimAge: number;
  claimIndex: number;
  deathIndex: number;
  fra: number;
  /** The month their full retirement age starts paying (SSA's claim-month rule). */
  fraIndex: number;
  /** The first month they don't work (their retirement); a month before the start when not working. */
  retireIndex: number;
  /** The year their family maximum's bend points are of: they turn 62, or die before 62. */
  eligibilityYear: number;
}

/**
 * `override`: a retirement age under test for one person (the engine's `retirement_override`), which
 * changes their benefit when it is computed from their earnings record, and their earnings.
 */
export function socialSecurityPlans(
  model: Pick<RetirementModel, 'people' | 'start_date'> & Partial<Pick<RetirementModel, 'cash_flows' | 'settings'>>,
  override?: RetirementAgeOverride | null,
): PersonSocialSecurityPlan[] {
  const inPlan = model.people.filter((p) => p.in_plan);
  const couple = coupleOf(inPlan);
  const startIndex = monthIndexOf(model.start_date);
  const startYear = Math.floor(startIndex / 12);
  const timing = modelTiming(model, override);
  const figures = ssaFiguresOn(model.start_date);

  // Each in-plan person's figures. A benefit already in payment is paid as it is; its
  // full-retirement-age figure (for a spouse's or a survivor's benefit) is read back through the
  // claim age's factor.
  const earners = new Map<string, Earner>();
  for (const person of inPlan) {
    const paid = person.ss_benefit_in_payment_cents ?? null;
    const claimAge = person.ss_claim_age_months ?? fullRetirementAgeMonths(person.birth_date);
    let pia: number;
    if (paid === null) pia = planBenefitAtFraCents(model, person, override) ?? 0;
    else {
      const factor = claimFactor(person.birth_date, claimAge);
      pia = factor > 0 ? Math.round(paid / factor) : paid;
    }
    const birthIndex = monthIndexOf(person.birth_date);
    const claimFrom = birthIndex + claimAge + dayAdjustment(person.birth_date);
    const deathIndex = deathMonthIndex(person);
    const fra = fullRetirementAgeMonths(person.birth_date);
    const birthYear = Number(previousDay(person.birth_date).slice(0, 4));
    earners.set(person.uuid, {
      person,
      birthIndex,
      pia: Math.max(0, pia),
      paid,
      claimAge,
      claimIndex: paid !== null ? Math.min(startIndex, claimFrom) : claimFrom,
      deathIndex,
      fra,
      fraIndex: birthIndex + fra + dayAdjustment(person.birth_date),
      retireIndex: timing.people.get(person.uuid)?.retireIndex ?? startIndex - 1,
      eligibilityYear: Math.min(birthYear + 62, Math.floor(deathIndex / 12) - 1),
    });
  }
  const familyMax = new Map([...earners.values()].map((e) => [e.person.uuid, e.pia > 0 ? familyMaximumCents(e.pia, e.eligibilityYear, figures) : 0]));
  const ageAt = (e: Earner, index: number): number => index - e.birthIndex - dayAdjustment(e.person.birth_date);
  /** The month a person's survivor full retirement age starts paying (the claim-month rule). */
  const survivorFraIndex = (e: Earner): number => e.birthIndex + survivorFullRetirementAgeMonths(e.person.birth_date) + dayAdjustment(e.person.birth_date);
  /** Their own benefit a month as claimed: in payment as typed, else the benefit at full retirement age × the claim factor. */
  const ownMonthlyOf = (e: Earner): number => (e.paid !== null ? e.paid : e.pia > 0 ? monthlyBenefitCents(e.pia, e.person.birth_date, e.claimAge) : 0);
  /**
   * Their own benefit from full retirement age, recomputed for `months` withheld before it as if
   * claimed that much later (to full retirement age at most). A benefit in payment is raised by the
   * same factors, its claim age the plan's (none without one: then it stays as typed).
   */
  const ownFromFra = (e: Earner, months: number): number => {
    if (months <= 0 || e.claimAge >= e.fra) return ownMonthlyOf(e);
    const later = Math.min(e.fra, e.claimAge + months);
    if (e.paid !== null) {
      if ((e.person.ss_claim_age_months ?? null) === null) return e.paid;
      return Math.floor((e.paid * claimFactor(e.person.birth_date, later)) / claimFactor(e.person.birth_date, e.claimAge) / 100) * 100;
    }
    return e.pia > 0 ? monthlyBenefitCents(e.pia, e.person.birth_date, later) : 0;
  };

  // The couple, married: each one's spousal start and survivor start on the other's record.
  interface Pairing {
    self: Earner;
    other: Earner;
    spousalStart: number;
    spousalEnd: number;
    /** The month the survivor benefit starts, when the other dies first; else null. */
    survivorStart: number | null;
    /** The survivor benefit's whole amount at that start (before the family maximum), cents. */
    survivorAmount: number;
    /** The full rate it counts at against the family maximum: the same benefit unreduced for the survivor's age. */
    survivorFullRate: number;
    /** The deceased's record, to recompute the survivor benefit at the survivor's full retirement age for months withheld. */
    survivorRecord: DeceasedRecord | null;
  }
  const pairings: Pairing[] = [];
  if (couple?.married) {
    for (const [selfPerson, otherPerson] of [
      [couple.a, couple.b],
      [couple.b, couple.a],
    ] as const) {
      const self = earners.get(selfPerson.uuid);
      const other = earners.get(otherPerson.uuid);
      if (!self || !other) continue;
      const survivorAge = self.person.ss_survivor_claim_age_months ?? null;
      let survivorStart: number | null = null;
      let survivorAmount = 0;
      let survivorFullRate = 0;
      let survivorRecord: DeceasedRecord | null = null;
      if (other.pia > 0 && other.deathIndex < self.deathIndex) {
        const at =
          survivorAge === null
            ? Math.max(other.deathIndex, self.claimIndex)
            : Math.max(other.deathIndex, self.birthIndex + Math.max(SS_SURVIVOR_MIN_AGE_MONTHS, survivorAge) + dayAdjustment(self.person.birth_date));
        if (at < self.deathIndex) {
          const claimed = other.claimIndex < other.deathIndex;
          const record = {
            benefit_at_fra_cents: other.pia,
            birth_date: other.person.birth_date,
            claim_age_months: claimed ? other.claimAge : null,
            death_age_months: other.deathIndex - other.birthIndex - dayAdjustment(other.person.birth_date),
          };
          survivorStart = at;
          survivorAmount = survivorBenefitCents(record, self.person.birth_date, ageAt(self, at));
          survivorFullRate = survivorBenefitCents(record, self.person.birth_date, 120 * 12);
          survivorRecord = record;
        }
      }
      pairings.push({
        self,
        other,
        spousalStart: Math.max(self.claimIndex, other.claimIndex),
        spousalEnd: Math.min(self.deathIndex, other.deathIndex),
        survivorStart,
        survivorAmount,
        survivorFullRate,
        survivorRecord,
      });
    }
  }
  const pairingOf = new Map(pairings.map((p) => [p.self.person.uuid, p]));

  // Children: the household's, of its adults in the plan.
  const parents = [...earners.values()].filter((e) => ADULTS.has(e.person.relationship));
  const children = model.people
    .filter((p) => p.relationship === 'child')
    .map((child) => ({
      child,
      from: monthIndexOf(child.birth_date),
      to: attainIndex(child.birth_date, child.in_high_school ? CHILD_BENEFIT_END_AGE.in_high_school : CHILD_BENEFIT_END_AGE.default),
    }))
    .filter((c) => c.to > startIndex && parents.length > 0);

  // Divorced spouses: an adult with a former spouse of a 10-year marriage, and no spouse in the plan.
  interface Divorced {
    self: Earner;
    kind: 'spousal' | 'survivor';
    start: number;
    /** For a survivor's: the whole benefit; for a spouse's: the excess before the age reduction. */
    amount: number;
    /** For a survivor's: the former spouse's record, to recompute it for months withheld. */
    record?: DeceasedRecord;
  }
  const divorced = new Map<string, Divorced>();
  const divorcedIneligible = new Map<string, 'married_in_plan' | 'marriage_too_short'>();
  for (const self of earners.values()) {
    const former = self.person.former_spouse;
    if (!former || !ADULTS.has(self.person.relationship)) continue;
    if (pairingOf.has(self.person.uuid) || (couple?.married && (couple.a.uuid === self.person.uuid || couple.b.uuid === self.person.uuid))) {
      divorcedIneligible.set(self.person.uuid, 'married_in_plan');
      continue;
    }
    if (former.marriage_years < 10) {
      divorcedIneligible.set(self.person.uuid, 'marriage_too_short');
      continue;
    }
    const formerBirthIndex = monthIndexOf(former.birth_date);
    if (former.death_date === null) {
      const twoYears = former.divorce_date === null ? Number.NEGATIVE_INFINITY : monthIndexOf(former.divorce_date) + 24;
      const start = Math.max(self.claimIndex, formerBirthIndex + SS_MIN_CLAIM_AGE_MONTHS + dayAdjustment(former.birth_date), twoYears);
      const excess = Math.max(0, Math.floor(former.benefit_at_fra_cents / 2) - self.pia);
      if (excess > 0 && start < self.deathIndex) divorced.set(self.person.uuid, { self, kind: 'spousal', start, amount: excess });
    } else {
      const survivorAge = self.person.ss_survivor_claim_age_months ?? null;
      const ownAt = survivorAge === null ? self.claimIndex : self.birthIndex + Math.max(SS_SURVIVOR_MIN_AGE_MONTHS, survivorAge) + dayAdjustment(self.person.birth_date);
      const start = Math.max(monthIndexOf(former.death_date) + 1, ownAt, self.birthIndex + SS_SURVIVOR_MIN_AGE_MONTHS + dayAdjustment(self.person.birth_date));
      if (start < self.deathIndex && former.benefit_at_fra_cents > 0) {
        const record: DeceasedRecord = {
          benefit_at_fra_cents: former.benefit_at_fra_cents,
          birth_date: former.birth_date,
          claim_age_months: null,
          death_age_months: monthIndexOf(former.death_date) - formerBirthIndex - dayAdjustment(former.birth_date),
        };
        const amount = survivorBenefitCents(record, self.person.birth_date, ageAt(self, start));
        if (amount > 0) divorced.set(self.person.uuid, { self, kind: 'survivor', start, amount, record });
      }
    }
  }

  // The months anything changes: each a stretch with the same benefits.
  const lastIndex = Math.max(startIndex, ...[...earners.values()].map((e) => e.deathIndex));
  const marks = new Set<number>([startIndex, lastIndex]);
  for (const e of earners.values()) for (const index of [e.claimIndex, e.deathIndex, e.fraIndex, survivorFraIndex(e)]) marks.add(index);
  for (const p of pairings) {
    marks.add(p.spousalStart);
    marks.add(p.spousalEnd);
    if (p.survivorStart !== null) marks.add(p.survivorStart);
  }
  for (const c of children) {
    marks.add(c.from);
    marks.add(c.to);
  }
  for (const d of divorced.values()) marks.add(d.start);
  const edges = [...marks].filter((m) => m >= startIndex && m <= lastIndex).sort((a, b) => a - b);

  type Kinds = Record<SsPayment['kind'], number>;
  const zero = (): Kinds => ({ own: 0, spousal: 0, survivor: 0, children: 0 });

  /** Each stretch's benefits by person, with the months withheld so far recomputed from full retirement age (`arf`). */
  const stretches = (arf: ReadonlyMap<string, WithheldMonths>) => {
    /**
     * A survivor benefit at `t`: as it started, or from the survivor's full retirement age recomputed
     * for the months withheld before it, as if taken that much later (to their survivor full
     * retirement age at most).
     */
    const survivorAt = (self: Earner, start: number, amount: number, record: DeceasedRecord | null, t: number): number => {
      const months = arf.get(self.person.uuid)?.survivor ?? 0;
      if (months <= 0 || record === null || t < survivorFraIndex(self)) return amount;
      const fra = survivorFullRetirementAgeMonths(self.person.birth_date);
      return survivorBenefitCents(record, self.person.birth_date, Math.min(fra, ageAt(self, start) + months));
    };
    const out: { from: number; to: number; paid: Map<string, Kinds>; childPaid: Map<string, { record: string; as: 'worker' | 'survivor'; cents: number }>; capped: Set<string> }[] = [];
    for (let i = 0; i + 1 < edges.length; i += 1) {
      const from = edges[i] ?? 0;
      const to = edges[i + 1] ?? from;
      if (to <= from) continue;
      const t = from;
      const paid = new Map<string, Kinds>([...earners.keys()].map((uuid) => [uuid, zero()]));
      const alive = (e: Earner): boolean => t < e.deathIndex;
      const claimed = (e: Earner): boolean => t >= e.claimIndex && alive(e);
      const ownAt = (e: Earner): number => {
        if (!claimed(e)) return 0;
        const months = arf.get(e.person.uuid)?.own ?? 0;
        return t >= e.fraIndex ? ownFromFra(e, months) : ownMonthlyOf(e);
      };
      for (const e of earners.values()) {
        const row = paid.get(e.person.uuid);
        if (row) row.own = ownAt(e);
      }
      // Each record's auxiliaries at `t`: the spouse or survivor, and the children choosing it.
      const childPaid = new Map<string, { record: string; as: 'worker' | 'survivor'; cents: number }>();
      const capped = new Set<string>();
      const childChoice = new Map<string, { record: Earner; as: 'worker' | 'survivor'; rate: number }>();
      for (const c of children) {
        if (t < c.from || t >= c.to) continue;
        let best: { record: Earner; as: 'worker' | 'survivor'; rate: number } | null = null;
        for (const parent of parents) {
          if (parent.pia <= 0) continue;
          const as = alive(parent) ? (claimed(parent) ? 'worker' : null) : t >= parent.deathIndex ? 'survivor' : null;
          if (as === null) continue;
          const rate = Math.floor(parent.pia * CHILD_BENEFIT_SHARE[as]);
          if (best === null || rate > best.rate) best = { record: parent, as, rate };
        }
        if (best) childChoice.set(c.child.uuid, best);
      }
      for (const worker of earners.values()) {
        if (worker.pia <= 0) continue;
        const living = alive(worker);
        if (living && !claimed(worker)) continue;
        const kids = [...childChoice.entries()].filter(([, choice]) => choice.record === worker);
        // The spouse (while both live) or the survivor (after the worker's death) on this record.
        const partner = pairings.find((p) => p.other === worker);
        let spouseFull = 0;
        let spouseOffset = 0;
        let survivorWhole = 0;
        let survivorFull = 0;
        if (partner && living && t >= partner.spousalStart && t < partner.spousalEnd) {
          const half = Math.floor(worker.pia / 2);
          if (half > partner.self.pia) {
            spouseFull = half;
            spouseOffset = partner.self.pia;
          }
        }
        const survivorNow = partner && partner.survivorStart !== null ? survivorAt(partner.self, partner.survivorStart, partner.survivorAmount, partner.survivorRecord, t) : 0;
        if (partner && !living && partner.survivorStart !== null && t >= partner.survivorStart && alive(partner.self) && survivorNow > ownAt(partner.self)) {
          survivorWhole = survivorNow;
          survivorFull = partner.survivorFullRate;
        }
        const kidFull = kids.reduce((sum, [, choice]) => sum + choice.rate, 0);
        const available = Math.max(0, (familyMax.get(worker.person.uuid) ?? 0) - (living ? worker.pia : 0));
        const fullTotal = spouseFull + survivorFull + kidFull;
        const scale = fullTotal > available && fullTotal > 0 ? available / fullTotal : 1;
        if (scale < 1) capped.add(worker.person.uuid);
        // The spouse's share, less what their own benefit offsets; that offset goes to the children.
        let spare = 0;
        if (partner && spouseFull > 0) {
          const share = Math.floor(spouseFull * scale);
          const excess = Math.max(0, share - spouseOffset);
          spare = scale < 1 ? share - excess : 0;
          const row = paid.get(partner.self.person.uuid);
          if (row) {
            const months = arf.get(partner.self.person.uuid)?.spousal ?? 0;
            const startAge = ageAt(partner.self, partner.spousalStart);
            const age = months > 0 && t >= partner.self.fraIndex ? Math.min(partner.self.fra, startAge + months) : startAge;
            row.spousal += spousalPayable(excess, partner.self.person.birth_date, age);
          }
        }
        if (partner && survivorWhole > 0) {
          const whole = Math.floor((survivorWhole * scale) / 100) * 100;
          const row = paid.get(partner.self.person.uuid);
          if (row) row.survivor += Math.max(0, whole - row.own);
        }
        const record = paid.get(worker.person.uuid);
        for (const [childUuid, choice] of kids) {
          const share = choice.rate * scale + (kidFull > 0 ? (spare * choice.rate) / kidFull : 0);
          const cents = Math.floor(Math.min(choice.rate, share) / 100) * 100;
          if (record) record.children += cents;
          childPaid.set(childUuid, { record: worker.person.uuid, as: choice.as, cents });
        }
      }
      // A divorced spouse's benefit, outside any family maximum.
      for (const d of divorced.values()) {
        if (t < d.start || !alive(d.self)) continue;
        const row = paid.get(d.self.person.uuid);
        if (!row) continue;
        if (d.kind === 'spousal') {
          if (!claimed(d.self)) continue;
          const months = arf.get(d.self.person.uuid)?.spousal ?? 0;
          const startAge = ageAt(d.self, d.start);
          const age = months > 0 && t >= d.self.fraIndex ? Math.min(d.self.fra, startAge + months) : startAge;
          row.spousal += spousalPayable(d.amount, d.self.person.birth_date, age);
        } else {
          row.survivor += Math.max(0, survivorAt(d.self, d.start, d.amount, d.record ?? null, t) - row.own);
        }
      }
      out.push({ from, to, paid, childPaid, capped });
    }
    return out;
  };

  // The earnings test: what each person's wages withhold, year by year, from the months before their
  // full retirement age.
  const earningsTest = (runs: ReturnType<typeof stretches>): Map<string, SsWithholding[]> => {
    const result = new Map<string, SsWithholding[]>();
    for (const e of earners.values()) {
      // From the first month they are paid anything: their own, or a survivor's benefit before it.
      const entitled = runs.find((run) => {
        const row = run.paid.get(e.person.uuid);
        return row !== undefined && row.own + row.spousal + row.survivor + row.children > 0;
      })?.from;
      if (entitled === undefined || entitled >= e.fraIndex) continue;
      const person = e.person;
      const workedTo = timing.people.get(person.uuid)?.works ? e.retireIndex : startIndex - 1;
      const partTime = hasWages(model, person) ? new Map(partTimeEarnings(model, person, override).map((y) => [y.year, y.cents])) : new Map<number, number>();
      if (workedTo < startIndex && partTime.size === 0) continue;
      const firstYear = Math.max(startYear, Math.floor(entitled / 12));
      const fraYear = Math.floor(e.fraIndex / 12);
      const withheld: SsWithholding[] = [];
      let graceUsed = false;
      for (let year = firstYear; year <= fraYear; year += 1) {
        const yearStart = Math.max(year * 12, startIndex);
        const yearEnd = Math.min((year + 1) * 12, e.fraIndex, e.deathIndex);
        if (yearEnd <= yearStart) continue;
        const inFraYear = year === fraYear;
        // A part first year (the plan starts in November, say): the test is on the calendar year's
        // earnings, so the salary counts from January as the plan pays it, the part-time pay is made
        // a year's, and what is due is the share of the year's months in the plan (the months before
        // the start being the past's).
        const partFirst = year === startYear && startIndex > year * 12;
        const earnFrom = partFirst ? year * 12 : yearStart;
        const planMonths = (year + 1) * 12 - yearStart;
        // Earnings counted: the salary to the retirement (in the year of full retirement age, the months before it), and the part-time pay's share.
        const salaryMonths = Math.max(0, Math.min(inFraYear ? yearEnd : (year + 1) * 12, workedTo, e.deathIndex) - earnFrom);
        const salary = Math.round((person.annual_salary_cents * (1 + person.salary_growth_percent / 100) ** (year - startYear) * salaryMonths) / 12);
        const partYear = partFirst ? Math.round(((partTime.get(year) ?? 0) * 12) / planMonths) : (partTime.get(year) ?? 0);
        const partCounted = inFraYear ? Math.round((partYear * Math.max(0, e.fraIndex - year * 12)) / 12) : partYear;
        const earnings = salary + partCounted;
        // The months whose benefits it may withhold: those claimed, before full retirement age; in the
        // grace year (the first with a month off work after claiming), only the months worked.
        const partTimeSubstantial = partYear / 12 > earningsTestExempt(year).lower_cents / 12;
        const firstMonth = Math.max(yearStart, entitled);
        const hasMonthOff = !partTimeSubstantial && Math.max(firstMonth, workedTo) < yearEnd;
        const grace = hasMonthOff && !graceUsed;
        if (hasMonthOff) graceUsed = true;
        const due = partFirst ? Math.floor((earningsTestWithholding(earnings, year, inFraYear) * planMonths) / 12) : earningsTestWithholding(earnings, year, inFraYear);
        if (due <= 0) continue;
        const monthsOpen = grace ? Math.max(0, Math.min(yearEnd, workedTo) - firstMonth) : Math.max(0, yearEnd - firstMonth);
        const lastOpen = firstMonth + monthsOpen;
        // Withheld from the first open month on, whole months; which benefits were due in each.
        let payable = 0;
        const monthsDue: { row: Kinds; month: number }[] = [];
        for (let month = firstMonth; month < lastOpen; month += 1) {
          const row = runs.find((run) => month >= run.from && month < run.to)?.paid.get(person.uuid);
          if (!row) continue;
          payable += row.own + row.spousal + row.survivor + row.children;
          monthsDue.push({ row, month });
        }
        const cents = Math.min(payable, due);
        if (cents <= 0) continue;
        let left = cents;
        let months = 0;
        let ownMonths = 0;
        let spousalMonths = 0;
        let survivorMonths = 0;
        // A survivor benefit's months count only before the survivor's own full retirement age (which,
        // for births 1957 to 1961, comes before their retirement one): after it there is no reduction to recompute.
        const survivorFra = survivorFraIndex(e);
        for (const { row, month } of monthsDue) {
          const total = row.own + row.spousal + row.survivor + row.children;
          if (total <= 0) continue;
          if (left < total) break;
          left -= total;
          months += 1;
          if (row.own > 0) ownMonths += 1;
          if (row.spousal > 0) spousalMonths += 1;
          if (row.survivor > 0 && month < survivorFra) survivorMonths += 1;
        }
        withheld.push({ year, earnings_cents: earnings, cents, months, own_months: ownMonths, spousal_months: spousalMonths, survivor_months: survivorMonths });
      }
      if (withheld.length > 0) result.set(person.uuid, withheld);
    }
    return result;
  };

  const first = stretches(new Map());
  const withheld = earningsTest(first);
  // At full retirement age the reduction is recomputed for the whole months withheld.
  const arf = new Map<string, WithheldMonths>(
    [...withheld.entries()].map(([uuid, years]) => [
      uuid,
      { own: years.reduce((sum, y) => sum + y.own_months, 0), spousal: years.reduce((sum, y) => sum + y.spousal_months, 0), survivor: years.reduce((sum, y) => sum + y.survivor_months, 0) },
    ]),
  );
  const runs = [...arf.values()].some((m) => m.own > 0 || m.spousal > 0 || m.survivor > 0) ? stretches(arf) : first;

  return [...earners.values()].map((e) => {
    const uuid = e.person.uuid;
    const payments: SsPayment[] = [];
    for (const run of runs) {
      const row = run.paid.get(uuid);
      if (!row) continue;
      for (const kind of ['own', 'spousal', 'survivor', 'children'] as const) {
        const cents = row[kind];
        if (cents <= 0) continue;
        const last = lastOf(payments, (p) => p.kind === kind);
        if (last && last.end_index === run.from && last.monthly_cents === cents) last.end_index = run.to;
        else payments.push({ kind, start_index: run.from, end_index: run.to, monthly_cents: cents });
      }
    }
    const pairing = pairingOf.get(uuid);
    const spousalPay = pairing ? payments.find((p) => p.kind === 'spousal' && p.start_index >= pairing.spousalStart && p.start_index < pairing.spousalEnd) : undefined;
    const survivorPay = pairing?.survivorStart != null ? payments.find((p) => p.kind === 'survivor' && p.start_index >= (pairing.survivorStart ?? 0)) : undefined;
    const ownMonthly = e.paid !== null ? e.paid : e.pia > 0 ? monthlyBenefitCents(e.pia, e.person.birth_date, e.claimAge) : 0;
    const childBenefits: SsChildBenefit[] = [];
    for (const run of runs) {
      for (const [childUuid, pay] of run.childPaid) {
        if (pay.record !== uuid || pay.cents <= 0) continue;
        const last = lastOf(childBenefits, (c) => c.child_uuid === childUuid && c.as === pay.as);
        if (last && last.end_index === run.from) last.end_index = run.to;
        else childBenefits.push({ child_uuid: childUuid, as: pay.as, start_index: run.from, end_index: run.to, monthly_cents: pay.cents });
      }
    }
    const years = withheld.get(uuid) ?? [];
    const months = years.reduce((sum, y) => sum + y.months, 0);
    const d = divorced.get(uuid);
    // What the recomputation at full retirement age makes of each benefit (the family maximum aside).
    const recomputed = ((): { survivor: number | null; survivorBefore: number | null; rise: number } => {
      const months = arf.get(uuid) ?? { own: 0, spousal: 0, survivor: 0 };
      const survivorOf = (start: number, amount: number, record: DeceasedRecord | null) => {
        if (record === null) return { before: amount, after: amount };
        const fra = survivorFullRetirementAgeMonths(e.person.birth_date);
        return { before: amount, after: months.survivor > 0 ? survivorBenefitCents(record, e.person.birth_date, Math.min(fra, ageAt(e, start) + months.survivor)) : amount };
      };
      const survivor =
        pairing && pairing.survivorStart !== null
          ? survivorOf(pairing.survivorStart, pairing.survivorAmount, pairing.survivorRecord)
          : d && d.kind === 'survivor'
            ? survivorOf(d.start, d.amount, d.record ?? null)
            : null;
      let spousalRise = 0;
      if (months.spousal > 0) {
        const of = (excess: number, start: number) => {
          const age = ageAt(e, start);
          return spousalPayable(excess, e.person.birth_date, Math.min(e.fra, age + months.spousal)) - spousalPayable(excess, e.person.birth_date, age);
        };
        if (pairing) spousalRise = of(Math.max(0, Math.floor(pairing.other.pia / 2) - e.pia), pairing.spousalStart);
        else if (d && d.kind === 'spousal') spousalRise = of(d.amount, d.start);
      }
      const ownRise = ownFromFra(e, months.own) - ownMonthlyOf(e);
      return { survivor: survivor?.after ?? null, survivorBefore: survivor?.before ?? null, rise: ownRise + spousalRise + (survivor ? survivor.after - survivor.before : 0) };
    })();
    const divorcedPay = d ? payments.find((p) => p.kind === (d.kind === 'spousal' ? 'spousal' : 'survivor') && p.start_index >= d.start) : undefined;
    return {
      person_uuid: uuid,
      claim_index: e.claimIndex,
      claim_age_months: e.claimAge,
      own_monthly_cents: ownMonthly,
      death_index: e.deathIndex,
      death_age_years: e.person.death_age_years ?? e.person.planning_age_years,
      eligibility: couple && (couple.a.uuid === uuid || couple.b.uuid === uuid) ? (couple.married ? 'spouse' : 'partner_not_eligible') : null,
      spouse_uuid: couple ? (couple.a.uuid === uuid ? couple.b.uuid : couple.b.uuid === uuid ? couple.a.uuid : null) : null,
      spousal:
        spousalPay && pairing
          ? { start_index: spousalPay.start_index, start_age_months: ageAt(e, spousalPay.start_index), end_index: pairing.spousalEnd, monthly_cents: spousalPay.monthly_cents }
          : null,
      survivor:
        survivorPay && pairing && pairing.survivorStart !== null
          ? {
              start_index: pairing.survivorStart,
              start_age_months: ageAt(e, pairing.survivorStart),
              monthly_cents: pairing.survivorAmount,
              // The excess over their own once both are paid (their latest own benefit; none without
              // one), the survivor benefit recomputed for any months the earnings test withheld.
              top_up_cents: Math.max(0, (recomputed.survivor ?? pairing.survivorAmount) - (lastOf(payments, (p) => p.kind === 'own')?.monthly_cents ?? 0)),
            }
          : null,
      survivor_claim_age_months: e.person.ss_survivor_claim_age_months ?? null,
      divorced: d && divorcedPay ? { kind: d.kind, start_index: d.start, start_age_months: ageAt(e, d.start), monthly_cents: d.kind === 'survivor' ? d.amount : divorcedPay.monthly_cents } : null,
      divorced_ineligible: divorcedIneligible.get(uuid) ?? null,
      children: childBenefits,
      family_maximum_cents: e.pia > 0 ? (familyMax.get(uuid) ?? null) : null,
      family_maximum_applied: runs.some((r) => r.capped.has(uuid)),
      earnings_test:
        years.length > 0
          ? {
              withheld: years,
              total_cents: years.reduce((sum, y) => sum + y.cents, 0),
              months,
              own_monthly_from_fra_cents: ownFromFra(e, arf.get(uuid)?.own ?? 0),
              survivor_monthly_cents: recomputed.survivorBefore,
              survivor_monthly_from_fra_cents: recomputed.survivor,
              recomputed_rise_cents: recomputed.rise,
              alive_at_fra: e.deathIndex > e.fraIndex,
            }
          : null,
      payments,
    };
  });
}

export type { PlanOfPerson } from './retirementTiming.js';

/**
 * A person's benefit at full retirement age as the plan pays it (benefitAtFraCents): with their
 * part-time pay on their earnings record, and no more years for one who doesn't work in the plan
 * (retirementWork.ts). The projection, the People tab and the statement panel all read it so.
 */
export function planBenefitAtFraCents(model: PlanOfPerson, person: RetirementModelPerson, override?: RetirementAgeOverride | null): number | null {
  return benefitAtFraCents(withPartTimeEarnings(model, person, override), model.start_date, override, hasWages(model, person));
}

/** benefitSummary as the plan reads it (planBenefitAtFraCents). */
export function planBenefitSummary(model: PlanOfPerson, person: RetirementModelPerson): BenefitSummary {
  return benefitSummary(withPartTimeEarnings(model, person), model.start_date, hasWages(model, person));
}
