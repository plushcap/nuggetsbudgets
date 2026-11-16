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
