import { previousDay } from './retirementDates.js';

/**
 * Social Security's full retirement age and the claim-age factor (SSA: "Benefits by year of
 * birth", "Early or late retirement"). The benefit at full retirement age is a figure the member
 * types from their Statement; the earnings-record estimator is not here.
 *
 * SSA treats a person as reaching an age the day before their birthday, so the year of birth that
 * picks the row is the day before the birth date's: a Jan 1 birth uses the prior year's row.
 */

/** Earliest and latest claim ages, in months. */
export const SS_MIN_CLAIM_AGE_MONTHS = 62 * 12;
export const SS_MAX_CLAIM_AGE_MONTHS = 70 * 12;

/** Full retirement age, in months, for a birth date ('YYYY-MM-DD'). */
export function fullRetirementAgeMonths(birthDate: string): number {
  const year = Number(previousDay(birthDate).slice(0, 4));
  if (year <= 1937) return 65 * 12;
  if (year <= 1942) return 65 * 12 + (year - 1937) * 2; // 1938: 65y2m … 1942: 65y10m
  if (year <= 1954) return 66 * 12;
  if (year <= 1959) return 66 * 12 + (year - 1954) * 2; // 1955: 66y2m … 1959: 66y10m
  return 67 * 12;
}

/**
 * The claim factor's adjustment in 1/3600ths: early, 5/9 % (20/3600) a month for the first 36
 * months and 5/12 % (15/3600) beyond; delayed, 2/3 % (24/3600) a month to 70. Integers, so the
 * factor is exact (0.7, not 0.7000000000000001). The delayed rate is the one for births from 1943;
 * an earlier birth would claim long before any plan starts.
 */
function factorParts(birthDate: string, claimAgeMonths: number): number {
  const fra = fullRetirementAgeMonths(birthDate);
  const claim = Math.min(SS_MAX_CLAIM_AGE_MONTHS, Math.max(SS_MIN_CLAIM_AGE_MONTHS, Math.round(claimAgeMonths)));
  if (claim < fra) {
    const early = fra - claim;
    return 3600 - Math.min(early, 36) * 20 - Math.max(early - 36, 0) * 15;
  }
  return 3600 + (claim - fra) * 24;
}

/** The share of the full-retirement-age benefit a claim at `claimAgeMonths` pays (62 to 70; outside it, clamped). */
export function claimFactor(birthDate: string, claimAgeMonths: number): number {
  return factorParts(birthDate, claimAgeMonths) / 3600;
}

/** The monthly benefit, in cents: the benefit at full retirement age times the factor, rounded down to a whole dollar as SSA does. */
export function monthlyBenefitCents(benefitAtFraCents: number, birthDate: string, claimAgeMonths: number): number {
  const parts = factorParts(birthDate, claimAgeMonths);
  return Math.floor((Math.max(0, benefitAtFraCents) * parts) / 360000) * 100;
}

// ---------------------------------------------------------------------------
// Spouses and survivors (42 USC 402(b)/(c), 402(e)/(f)).

/**
 * The spousal part's adjustment in 1/3600ths for starting it `early` months before full retirement
 * age: 25/36 % (25/3600) a month for the first 36 months and 5/12 % (15/3600) beyond. There are no
 * delayed credits on a spousal benefit: at or after full retirement age it is 3600.
 */
function spousalParts(birthDate: string, startAgeMonths: number): number {
  const fra = fullRetirementAgeMonths(birthDate);
  const start = Math.max(SS_MIN_CLAIM_AGE_MONTHS, Math.round(startAgeMonths));
  const early = Math.max(0, fra - start);
  return 3600 - Math.min(early, 36) * 25 - Math.max(early - 36, 0) * 15;
}

/** The share of the full spousal excess a spousal benefit started at `startAgeMonths` pays (65% at 62 with full retirement age 67). */
export function spousalFactor(birthDate: string, startAgeMonths: number): number {
  return spousalParts(birthDate, startAgeMonths) / 3600;
}

/**
 * The spousal top-up a month, in cents, rounded down to a whole dollar: the excess of half the
 * worker's benefit at full retirement age over the person's own, max(0, ½ worker − own), reduced
 * for a start before the person's full retirement age. Paid on top of their own benefit, so the
 * total is the larger of their own and their own plus the excess.
 */
export function spousalTopUpCents(ownBenefitAtFraCents: number, workerBenefitAtFraCents: number, birthDate: string, startAgeMonths: number): number {
  const excess = Math.max(0, Math.floor(Math.max(0, workerBenefitAtFraCents) / 2) - Math.max(0, ownBenefitAtFraCents));
  return Math.floor((excess * spousalParts(birthDate, startAgeMonths)) / 360000) * 100;
}

/**
 * The survivor's full retirement age, in months (SSA: "Survivors planning: full retirement age"):
 * 65 for births to 1939, rising two months a year to 66 for 1945–1956, then two months a year to
 * 67 for 1962 and later. As for retirement, the year is the day before the birth date's.
 */
export function survivorFullRetirementAgeMonths(birthDate: string): number {
  const year = Number(previousDay(birthDate).slice(0, 4));
  if (year <= 1939) return 65 * 12;
  if (year <= 1944) return 65 * 12 + (year - 1939) * 2; // 1940: 65y2m … 1944: 65y10m
  if (year <= 1956) return 66 * 12;
  if (year <= 1961) return 66 * 12 + (year - 1956) * 2; // 1957: 66y2m … 1961: 66y10m
  return 67 * 12;
}

/** The youngest a (non-disabled) survivor can take a survivor benefit: 60. */
export const SS_SURVIVOR_MIN_AGE_MONTHS = 60 * 12;

/**
 * The share of the survivor amount a survivor taking it at `ageMonths` gets, as a fraction
 * [numerator, denominator] so the cents stay exact: 71.5% at 60, rising in a line to 100% at the
 * survivor's full retirement age (and 100% after it).
 */
function survivorParts(birthDate: string, ageMonths: number): [number, number] {
  const fra = survivorFullRetirementAgeMonths(birthDate);
  const span = fra - SS_SURVIVOR_MIN_AGE_MONTHS;
  const early = Math.min(span, Math.max(0, fra - Math.round(ageMonths)));
  // 1 − 0.285 × early / span, over 1000 × span.
  return [1000 * span - 285 * early, 1000 * span];
}

/** The share of the survivor amount a survivor taking it at `ageMonths` is paid: 0.715 at 60, 1 from their survivor full retirement age. */
export function survivorFactor(birthDate: string, ageMonths: number): number {
  const [numerator, denominator] = survivorParts(birthDate, ageMonths);
  return numerator / denominator;
}

/** What the deceased's record pays a survivor, before the survivor's own age reduction. */
export interface DeceasedRecord {
  /** The deceased's benefit at full retirement age (their PIA), in cents. */
  benefit_at_fra_cents: number;
  birth_date: string;
  /** The age they claimed at, in months, or null when they died before claiming. */
  claim_age_months: number | null;
  /** Their age, in months, at death. */
  death_age_months: number;
}

/**
 * The survivor benefit a month, in cents, rounded down to a whole dollar, for a survivor born
 * `survivorBirthDate` who takes it at `survivorAgeMonths` (402(e)/(f)):
 * - the survivor amount is the deceased's benefit at full retirement age, with the delayed credits
 *   they had earned: claimed at or after full retirement age, their actual benefit; died unclaimed
 *   after it, the credits to their death (to 70); died unclaimed before it, the benefit at full
 *   retirement age;
 * - reduced for the survivor's age (71.5% at 60, to 100% at their survivor full retirement age);
 * - when the deceased had claimed early, limited to the larger of the deceased's own reduced
 *   benefit and 82.5% of their benefit at full retirement age (the widow(er)'s limit, RIB-LIM): the
 *   survivor gets at least 82.5% from their survivor full retirement age.
 */
export function survivorBenefitCents(deceased: DeceasedRecord, survivorBirthDate: string, survivorAgeMonths: number): number {
  const pia = Math.max(0, deceased.benefit_at_fra_cents);
  const fra = fullRetirementAgeMonths(deceased.birth_date);
  const claimed = deceased.claim_age_months;
  let base: number;
  let limit: number | null = null;
  if (claimed !== null && claimed < fra) {
    base = pia;
    const actual = monthlyBenefitCents(pia, deceased.birth_date, claimed);
    limit = Math.max(actual, Math.floor((pia * 825) / 1000));
  } else if (claimed !== null) {
    base = monthlyBenefitCents(pia, deceased.birth_date, claimed);
  } else if (deceased.death_age_months > fra) {
    base = monthlyBenefitCents(pia, deceased.birth_date, Math.min(SS_MAX_CLAIM_AGE_MONTHS, deceased.death_age_months));
  } else {
    base = pia;
  }
  const [numerator, denominator] = survivorParts(survivorBirthDate, survivorAgeMonths);
  const reduced = Math.floor((base * numerator) / denominator);
  const payable = limit === null ? reduced : Math.min(reduced, limit);
  return Math.floor(payable / 100) * 100;
}
