import { monthIndexOf } from './retirementDates.js';
import type { RetirementModel, RetirementModelPerson } from './retirementModel.js';
import { hasWages } from './retirementWork.js';
import { withPartTimeEarnings, type PlanOfPerson } from './retirementTiming.js';
import { claimFactor, fullRetirementAgeMonths, monthlyBenefitCents, spousalTopUpCents, survivorBenefitCents } from './socialSecurity.js';
import { benefitAtFraCents, benefitSummary, type BenefitSummary, type RetirementAgeOverride } from './socialSecurityEarnings.js';

/**
 * Each in-plan person's Social Security over their life in the plan, as the projection pays it: their
 * own benefit, a spousal top-up and a survivor benefit (42 USC 402(b)/(c), 402(e)/(f)). Deterministic:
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
 * - **Survivor:** from the month after their spouse's death, or from their own claim when that is
 *   later (the model has them take the survivor benefit when they claim, never earlier), the larger of
 *   their own and the survivor benefit (survivorBenefitCents: the deceased's with their delayed
 *   credits, the 82.5% floor of an early claimer, reduced for a survivor under their survivor full
 *   retirement age). The spousal top-up ends with the death. The survivor's top-up is the excess
 *   over their own, so own + spousal + survivor is what is paid.
 *
 * Left out: switching strategies (a survivor taking the survivor benefit at 60 and their own at 70,
 * or the reverse), the earnings test, the family maximum, children's benefits, divorced spouses, and
 * the reduced-survivor limit for a survivor already on a reduced benefit of their own.
 */

export type SpouseEligibility = 'spouse' | 'partner_not_eligible' | null;

export interface PersonSocialSecurityPlan {
  person_uuid: string;
  /** The month index their own benefit starts (months since year 0). */
  claim_index: number;
  /** The claim age the plan uses, in months: theirs, else full retirement age. */
  claim_age_months: number;
  /** Their own benefit a month, in cents (0 without one). */
  own_monthly_cents: number;
  /** The first month after their death. */
  death_index: number;
  /** The age they die at, in years: the death age, else the planning age. */
  death_age_years: number;
  /** `spouse` when married in the plan; `partner_not_eligible` for a self or partner of an unmarried couple; else null. */
  eligibility: SpouseEligibility;
  /** The other person of the couple (married or not), when in the plan. */
  spouse_uuid: string | null;
  /** The spousal top-up: from `start_index` (the age it starts, in months) to `end_index`, a month; null when none is due. */
  spousal: { start_index: number; start_age_months: number; end_index: number; monthly_cents: number } | null;
  /**
   * The survivor benefit after the spouse's death (null when none is due: not married, the spouse
   * outlives them, or their own benefit is as large): the total a month from `start_index` to their own death, and
   * its excess over their own (the survivor top-up).
   */
  survivor: { start_index: number; start_age_months: number; monthly_cents: number; top_up_cents: number } | null;
}

/** A person's birth-day adjustment: SSA pays from the birthday month for a birth on the 1st or 2nd, else from the next. */
const dayAdjustment = (birthDate: string): number => (Number(birthDate.slice(8, 10)) <= 2 ? 0 : 1);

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

/**
 * `override`: a retirement age under test for one person (the engine's `retirement_override`), which
 * changes their benefit when it is computed from their earnings record.
 */
export function socialSecurityPlans(
  model: Pick<RetirementModel, 'people' | 'start_date'> & Partial<Pick<RetirementModel, 'cash_flows'>>,
  override?: RetirementAgeOverride | null,
): PersonSocialSecurityPlan[] {
  const inPlan = model.people.filter((p) => p.in_plan);
  const couple = coupleOf(inPlan);
  // A person who doesn't work in the plan (no salary or part-time pay) earns no more years on their record.
  // A benefit already in payment is paid as it is; its full-retirement-age figure (for a spouse's
  // or a survivor's benefit) is read back through the claim age's factor.
  const startIndex = monthIndexOf(model.start_date);
  const inPayment = (person: RetirementModelPerson): number | null => (person.ss_benefit_in_payment_cents ?? null);
  const benefitOf = new Map(
    inPlan.map((person) => {
      const paid = inPayment(person);
      if (paid === null) return [person.uuid, planBenefitAtFraCents(model, person, override)];
      const factor = claimFactor(person.birth_date, person.ss_claim_age_months ?? fullRetirementAgeMonths(person.birth_date));
      return [person.uuid, factor > 0 ? Math.round(paid / factor) : paid];
    }),
  );
  const base = new Map(
    inPlan.map((person) => {
      const benefit = benefitOf.get(person.uuid) ?? null;
      const birthIndex = monthIndexOf(person.birth_date);
      const claimAge = person.ss_claim_age_months ?? fullRetirementAgeMonths(person.birth_date);
      const paid = inPayment(person);
      const plan: PersonSocialSecurityPlan = {
        person_uuid: person.uuid,
        claim_index: paid !== null ? Math.min(startIndex, birthIndex + claimAge + dayAdjustment(person.birth_date)) : birthIndex + claimAge + dayAdjustment(person.birth_date),
        claim_age_months: claimAge,
        own_monthly_cents: paid !== null ? paid : benefit === null ? 0 : monthlyBenefitCents(benefit, person.birth_date, claimAge),
        death_index: deathMonthIndex(person),
        death_age_years: person.death_age_years ?? person.planning_age_years,
        eligibility: null,
        spouse_uuid: null,
        spousal: null,
        survivor: null,
      };
      return [person.uuid, plan] as const;
    }),
  );
  if (couple) {
    for (const [self, other] of [
      [couple.a, couple.b],
      [couple.b, couple.a],
    ] as const) {
      const plan = base.get(self.uuid);
      const otherPlan = base.get(other.uuid);
      if (!plan || !otherPlan) continue;
      plan.spouse_uuid = other.uuid;
      plan.eligibility = couple.married ? 'spouse' : 'partner_not_eligible';
      if (!couple.married) continue;
      const birthIndex = monthIndexOf(self.birth_date);
      const ageAt = (index: number): number => index - birthIndex - dayAdjustment(self.birth_date);
      const own = benefitOf.get(self.uuid) ?? 0;
      const worker = benefitOf.get(other.uuid) ?? 0;
      // Spousal: from the later claim, while both live.
      const spousalStart = Math.max(plan.claim_index, otherPlan.claim_index);
      const spousalEnd = Math.min(plan.death_index, otherPlan.death_index);
      if (worker > 0 && spousalStart < spousalEnd) {
        const monthly = spousalTopUpCents(own, worker, self.birth_date, ageAt(spousalStart));
        if (monthly > 0) plan.spousal = { start_index: spousalStart, start_age_months: ageAt(spousalStart), end_index: spousalEnd, monthly_cents: monthly };
      }
      // Survivor: the other dies first, with a record.
      const survivorStart = Math.max(otherPlan.death_index, plan.claim_index);
      if (worker > 0 && otherPlan.death_index < plan.death_index && survivorStart < plan.death_index) {
        const otherBirthIndex = monthIndexOf(other.birth_date);
        const claimed = otherPlan.claim_index < otherPlan.death_index;
        const amount = survivorBenefitCents(
          {
            benefit_at_fra_cents: worker,
            birth_date: other.birth_date,
            claim_age_months: claimed ? otherPlan.claim_age_months : null,
            death_age_months: otherPlan.death_index - otherBirthIndex - dayAdjustment(other.birth_date),
          },
          self.birth_date,
          ageAt(survivorStart),
        );
        // Only when it is the larger: else their own goes on.
        if (amount > plan.own_monthly_cents) {
          plan.survivor = { start_index: survivorStart, start_age_months: ageAt(survivorStart), monthly_cents: amount, top_up_cents: amount - plan.own_monthly_cents };
        }
      }
    }
  }
  return [...base.values()];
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
