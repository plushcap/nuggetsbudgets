import { describe, expect, it } from 'vitest';
import {
  claimFactor,
  computePia,
  fullRetirementAgeMonths,
  maxSustainableSpending,
  monthlyBenefitCents,
  projectRetirement,
  returnTax,
  spousalFactor,
  ssaBendPoints,
  ssaFiguresOn,
  survivorFactor,
  taxYearParams,
  taxableSocialSecurity,
  FEDERAL_FIXED_AMOUNTS,
  FEDERAL_TAX_TABLES,
  type EarningsYear,
  type ProjectionYear,
  type RetirementFilingStatus,
} from '@nuggets/shared';
import { account, cashFlow, federalModel, model, person, spendingItem } from './retirementFixtures.js';

/**
 * Reference tests: the shared retirement code against figures published by SSA and the IRS, and
 * against closed-form arithmetic. Each block names its source. The households are made up; the
 * published figures are copied from the sources as cited.
 */

const D = 100; // cents in a dollar

const yearOf = (years: readonly ProjectionYear[], year: number): ProjectionYear => {
  const row = years.find((y) => y.year === year);
  if (!row) throw new Error(`no ${year}`);
  return row;
};

// ---------------------------------------------------------------------------
// 1. The PIA from earnings, against SSA's published maximum-earner examples.

/**
 * SSA, Office of the Chief Actuary, "Workers with Maximum-Taxable Earnings"
 * (https://www.ssa.gov/oact/cola/examplemax.html) and "Social Security Benefit Amounts"
 * (https://www.ssa.gov/oact/cola/Benefits.html); SSA FAQ "What is the maximum Social Security
 * retirement benefit payable?" (https://www.ssa.gov/faqs/en/questions/KA-01897.html). SSA's stated
 * assumptions: earnings at the taxable maximum every year from age 22, retirement in January of
 * the year named; its "age 62" column is age 62 and 1 month. Published figures used:
 * - retiring at 62 in 2026: AIME $14,358, PIA $4,216.90 (bend points $1,286 and $7,749), benefit
 *   $2,969;
 * - retiring at 62 in 2027: AIME $14,966, benefit $3,094;
 * - the 2026 maximum at full retirement age $4,152, at 70 $5,181.
 * The 2027 bend points ($1,340 and $8,077, from $1,339.96 and $8,076.98) are from "Cost-of-Living
 * Increase and Other Determinations for 2027", Federal Register document 2026-21796
 * (https://public-inspection.federalregister.gov/2026-21796.pdf), section "Computing the PIA".
 * (SSA's pages refuse automated fetches; the 2026 and 2027 figures were read in the search
 * engines' copies of those pages and agree with AARP's "maximum benefit" FAQ,
 * https://www.aarp.org/social-security/faq/maximum-benefit/.)
 */
describe('the PIA against SSA’s maximum-earner examples', () => {
  /** The taxable maximum every year from `from` to `to`: earnings far over the cap, which computePia caps. */
  const maxEarnings = (from: number, to: number): EarningsYear[] => Array.from({ length: to - from + 1 }, (_, i) => ({ year: from + i, cents: 1_000_000 * D }));

  it('reproduces the 2026 retiree at 62: AIME $14,358, PIA $4,216.90, $2,969 at 62 and 1 month', () => {
    // Born January 2, 1964 (62 in 2026, SSA's day-before rule leaves them in 1964), 22 in 1986,
    // earnings at the maximum 1986–2025, retiring January 2026: the 2026 formula (AWI of 2024).
    const birth = '1964-01-02';
    const r = computePia(maxEarnings(1986, 2025), birth, ssaFiguresOn('2026-01-15'));
    expect(r.eligibility_year).toBe(2026);
    expect(r.indexing_year).toBe(2024);
    expect(r.bend_points).toEqual([1_286, 7_749]);
    expect(r.aime_dollars).toBe(14_358);
    // 90% × 1,286 + 32% × (7,749 − 1,286) + 15% × (14,358 − 7,749) = 1,157.40 + 2,068.16 + 991.35
    // = 4,216.91, rounded down to a dime.
    expect(r.pia_cents).toBe(4_216_90);
    // 62 and 1 month with full retirement age 67: 59 months early, 36 × 5/9 % + 23 × 5/12 % = 29.583%;
    // 4,216.90 × 0.704167 = 2,969.40, rounded down to a dollar.
    expect(monthlyBenefitCents(r.pia_cents, birth, 62 * 12 + 1)).toBe(2_969 * D);
  });

  it('reproduces the 2027 retiree at 62: AIME $14,966, $3,094, by the 2027 bend points', () => {
    const birth = '1965-01-02';
    const figures = ssaFiguresOn('2027-01-15');
    // The notice's bend points: $180 and $1,085 × 72,800.33 / 9,779.44, rounded.
    expect(ssaBendPoints(2027, figures)).toEqual([1_340, 8_077]);
    const r = computePia(maxEarnings(1987, 2026), birth, figures);
    expect(r.aime_dollars).toBe(14_966);
    // 1,206 + 2,155.84 + 1,033.35 = 4,395.19 → 4,395.10; × 0.704167 = 3,094.90 → 3,094.
    expect(r.pia_cents).toBe(4_395_10);
    expect(monthlyBenefitCents(r.pia_cents, birth, 62 * 12 + 1)).toBe(3_094 * D);
  });

  it('reproduces the 2026 maximum at full retirement age, $4,152: bend points of 2021 and five COLAs', () => {
    // Born March 2, 1959: full retirement age 66 and 10 months, reached January 1, 2026. Eligible in
    // 2021 (bend points from the 2019 AWI, $996 and $6,002), earnings indexed to 2019 and counted as
    // they are from 2019 on; the COLAs of December 2021 to December 2025 (5.9, 8.7, 3.2, 2.5, 2.8%).
    const birth = '1959-03-02';
    expect(fullRetirementAgeMonths(birth)).toBe(66 * 12 + 10);
    const r = computePia(maxEarnings(1981, 2025), birth, ssaFiguresOn('2026-01-15'));
    expect(r.eligibility_year).toBe(2021);
    expect(r.bend_points).toEqual([996, 6_002]);
    expect(monthlyBenefitCents(r.pia_cents, birth, 66 * 12 + 10)).toBe(4_152 * D);
  });

  it('reproduces the 2026 maximum at 70, $5,181: the delayed credits on a PIA with COLAs from 2018', () => {
    // Born January 2, 1956: full retirement age 66 and 4 months; 70 in January 2026, 44 months of
    // delayed credits at 2/3 % = 29.333%.
    const birth = '1956-01-02';
    const r = computePia(maxEarnings(1978, 2025), birth, ssaFiguresOn('2026-01-15'));
    expect(r.eligibility_year).toBe(2018);
    expect(claimFactor(birth, 70 * 12)).toBeCloseTo(1 + 44 * (2 / 3) / 100, 12);
    expect(monthlyBenefitCents(r.pia_cents, birth, 70 * 12)).toBe(5_181 * D);
  });
});

// ---------------------------------------------------------------------------
// 2. Claim-age factors against SSA's published tables.

/**
 * SSA, "Starting your retirement benefits early" age-reduction table
 * (https://www.ssa.gov/benefits/retirement/planner/agereduction.html; the same factors as
 * https://www.ssa.gov/oact/quickcalc/earlyretire.html): at 62, by year of birth, the retirement
 * benefit is 75% (1943–54), 74.2% (1955), 72.5% (1957), 70.8% (1959), 70% (1960 and later), and the
 * spouse's benefit 35%, 34.6%, 33.8%, 32.9%, 32.5% of the worker's PIA (a spousal factor of twice
 * that). Full retirement age 67 for 1960 and later: 75% at 63, 80% at 64, 86.7% at 65, 93.3% at 66;
 * the spouse 35%, 37.5%, 41.7%, 45.8%. 20 CFR 404.410 (5/9 of 1% a month for the first 36 months,
 * 5/12 of 1% beyond; 25/36 of 1% for a spouse). SSA, "Delayed retirement credits"
 * (https://www.ssa.gov/benefits/retirement/planner/delayret.html): 8% a year (2/3 of 1% a month)
 * for births from 1943, to 70: 132% (FRA 66), 130 2/3% (1955), 128% (1957), 125 1/3% (1959), 124%
 * (1960 and later). SSA, "Survivors benefits: reduction" (71.5% at 60). SSA: "If you were born on
 * January 1st, you should refer to the previous year."
 */
describe('claim factors against SSA’s tables', () => {
  const rows: { birth: string; at62: number; spouse62: number; at70: number }[] = [
    { birth: '1950-06-15', at62: 75, spouse62: 35, at70: 132 },
    { birth: '1955-06-15', at62: 74.2, spouse62: 34.6, at70: 130 + 2 / 3 },
    { birth: '1957-06-15', at62: 72.5, spouse62: 33.8, at70: 128 },
    { birth: '1959-06-15', at62: 70.8, spouse62: 32.9, at70: 125 + 1 / 3 },
    { birth: '1964-06-15', at62: 70, spouse62: 32.5, at70: 124 },
  ];
  for (const row of rows) {
    it(`match the published percentages for a birth in ${row.birth.slice(0, 4)}`, () => {
      // SSA rounds to a tenth of a percent: within 0.05 of it.
      expect(Math.abs(claimFactor(row.birth, 62 * 12) * 100 - row.at62)).toBeLessThan(0.05);
      expect(Math.abs(spousalFactor(row.birth, 62 * 12) * 50 - row.spouse62)).toBeLessThan(0.05);
      expect(claimFactor(row.birth, 70 * 12) * 100).toBeCloseTo(row.at70, 10);
      expect(claimFactor(row.birth, fullRetirementAgeMonths(row.birth))).toBe(1);
      expect(spousalFactor(row.birth, fullRetirementAgeMonths(row.birth))).toBe(1);
    });
  }

  it('match the full-retirement-age-67 table year by year', () => {
    const birth = '1964-06-15';
    const retirement = [70, 75, 80, 86.7, 93.3, 100, 108, 116, 124];
    const spouse = [32.5, 35, 37.5, 41.7, 45.8, 50, 50, 50, 50];
    retirement.forEach((percent, i) => {
      expect(Math.abs(claimFactor(birth, (62 + i) * 12) * 100 - percent)).toBeLessThan(0.05);
      expect(Math.abs(spousalFactor(birth, (62 + i) * 12) * 50 - (spouse[i] ?? 0))).toBeLessThan(0.05);
    });
  });

  it('read a January 1 birth as the year before, and give a survivor 71.5% at 60', () => {
    expect(fullRetirementAgeMonths('1960-01-01')).toBe(66 * 12 + 10);
    expect(fullRetirementAgeMonths('1960-01-02')).toBe(67 * 12);
    expect(survivorFactor('1964-06-15', 60 * 12)).toBeCloseTo(0.715, 12);
    expect(survivorFactor('1964-06-15', 67 * 12)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 3. Taxable Social Security against IRS Publication 915's Worksheet 1 examples.

/**
 * IRS Publication 915, "Social Security and Equivalent Railroad Retirement Benefits", for use in
 * preparing 2025 returns (https://www.irs.gov/publications/p915), its filled-in Worksheet 1
 * examples. The worksheet's line 3 plus lines 4 and 5 less line 7 is the other income
 * taxableSocialSecurity takes; the base amounts are 26 USC 86's ($25,000 / $34,000 single,
 * $32,000 / $44,000 joint).
 */
describe('taxable Social Security against Publication 915', () => {
  const [singleBase, singleAdjusted] = FEDERAL_FIXED_AMOUNTS.social_security.single;
  const [jointBase, jointAdjusted] = FEDERAL_FIXED_AMOUNTS.social_security.married;
  const single = (benefits: number, other: number): number => taxableSocialSecurity(benefits * D, other * D, singleBase * D, singleAdjusted * D);
  const joint = (benefits: number, other: number): number => taxableSocialSecurity(benefits * D, other * D, jointBase * D, jointAdjusted * D);

  it('example 1 (single): benefits $5,980, other income $28,990, taxable $2,990', () => {
    // L6 31,980; L8 31,980 over 25,000: L10 6,980; L13 6,980, L14 3,490; L15 = min(2,990, 3,490).
    expect(single(5_980, 28_990)).toBe(2_990 * D);
  });

  it('the Hopkins (joint): benefits $5,600, line 3 $29,750 less an IRA deduction of $1,000, nothing taxable', () => {
    // L8 31,550, not over 32,000.
    expect(joint(5_600, 29_750 - 1_000)).toBe(0);
  });

  it('the Johnsons (joint): benefits $10,000, other income $40,500, taxable $6,275', () => {
    // L8 45,500: L10 13,500, L12 1,500, L14 6,000, L15 5,000, L16 1,275, L17 6,275, L18 8,500.
    expect(joint(10_000, 40_500)).toBe(6_275 * D);
  });

  it('Terry Jackson (single), by the regular method: benefits $11,000, other income $25,500, taxable $3,000', () => {
    expect(single(11_000, 25_500)).toBe(3_000 * D);
  });
});

// ---------------------------------------------------------------------------
// 4. Two hand-worked 2026 returns.

/**
 * The 2026 figures, from IRS Rev. Proc. 2025-32 (https://www.irs.gov/pub/irs-drop/rp-25-32.pdf):
 * section 4.01, the rate tables (Table 1, joint: 10% to $24,800, 12% to $100,800, 22% to $211,400, …;
 * Table 3, single: 10% to $12,400, 12% to $50,400, 22% to $105,700, …); section 4.03, the maximum
 * zero rate amount for long-term gains ($98,900 joint, $49,450 single) and the maximum 15% rate
 * amount ($613,700, $545,500); section 4.14, the standard deduction ($32,200 joint, $16,100 single)
 * and the additional amount for the aged ($1,650, or $2,050 unmarried). The senior deduction, 26 USC
 * 151(d)(5)(C) as P.L. 119-21 added it, tax years 2025–2028: $6,000 for each filer 65 or older, each
 * reduced by 6% of modified AGI over $75,000 ($150,000 joint) (IRS, "Check your eligibility for the
 * new enhanced deduction for seniors",
 * https://www.irs.gov/newsroom/check-your-eligibility-for-the-new-enhanced-deduction-for-seniors; the
 * reduction applies to each spouse's $6,000, as Schedule 1-A works it).
 */
describe('hand-worked 2026 returns', () => {
  const params = (status: RetirementFilingStatus) => taxYearParams(2026, 2026, 2.4, status);

  it('ship the Rev. Proc. 2025-32 figures', () => {
    const t = FEDERAL_TAX_TABLES.find((table) => table.year === 2026);
    expect(t?.brackets.married).toEqual([[0, 10], [24_800, 12], [100_800, 22], [211_400, 24], [403_550, 32], [512_450, 35], [768_700, 37]]);
    expect(t?.brackets.single).toEqual([[0, 10], [12_400, 12], [50_400, 22], [105_700, 24], [201_775, 32], [256_225, 35], [640_600, 37]]);
    expect(t?.standard_deduction).toEqual({ married: 32_200, single: 16_100 });
    expect(t?.additional_65).toEqual({ married: 1_650, single: 2_050 });
    expect(t?.capital_gains).toEqual({ married: { zero_max: 98_900, fifteen_max: 613_700 }, single: { zero_max: 49_450, fifteen_max: 545_500 } });
    expect(FEDERAL_FIXED_AMOUNTS.senior_deduction).toMatchObject({ amount: 6_000, first_year: 2025, last_year: 2028, phase_out_percent: 6, threshold: { married: 150_000, single: 75_000 } });
  });

  it('a married couple, both 65 or older: $40,000 pension, $60,000 IRA, $50,000 Social Security, $30,000 long-term gains', () => {
    // Pub 915 Worksheet 1: L1 50,000; L2 25,000; L3 130,000 (100,000 ordinary + 30,000 gains);
    // L8 155,000; L10 155,000 − 32,000 = 123,000; L11 12,000; L12 155,000 − 44,000 = 111,000;
    // L13 12,000; L14 6,000; L15 min(25,000, 6,000) = 6,000; L16 85% × 111,000 = 94,350;
    // L17 100,350; L18 85% × 50,000 = 42,500; L19 = 42,500 taxable.
    // AGI = 100,000 + 30,000 + 42,500 = 172,500.
    // Deduction: 32,200 + 2 × 1,650 = 35,500; senior: 172,500 − 150,000 = 22,500, × 6% = 1,350 off
    // each 6,000: 2 × 4,650 = 9,300. Total 44,800.
    // Taxable income 172,500 − 44,800 = 127,700; ordinary part 127,700 − 30,000 = 97,700.
    // Ordinary tax: 10% × 24,800 = 2,480, + 12% × (97,700 − 24,800 = 72,900) = 8,748: 11,228.
    // Gains on top: 0% from 97,700 to 98,900 (1,200), 15% on the other 28,800 = 4,320.
    // NIIT: modified AGI 172,500 is under 250,000: none. Federal tax 15,548.
    const t = returnTax({ ordinary: 100_000 * D, social_security: 50_000 * D, gains: 30_000 * D, filers_65: 2 }, params('married'), 0);
    expect(t.taxable_social_security).toBe(42_500 * D);
    expect(t.agi).toBe(172_500 * D);
    expect(t.deduction).toBe(44_800 * D);
    expect(t.taxable_income).toBe(127_700 * D);
    expect(t.federal_ordinary).toBe(11_228 * D);
    expect(t.capital_gains).toBe(4_320 * D);
    expect(t.niit).toBe(0);
    expect(t.marginal_rate_percent).toBe(12);
    expect(t.total).toBe(15_548 * D);
  });

  it('a single filer 65 or older: $24,000 pension, $10,000 IRA, $30,000 Social Security, $20,000 long-term gains', () => {
    // Worksheet 1: L2 15,000; L3 54,000; L8 69,000; L10 69,000 − 25,000 = 44,000; L11 9,000;
    // L12 69,000 − 34,000 = 35,000; L13 9,000; L14 4,500; L15 4,500; L16 85% × 35,000 = 29,750;
    // L17 34,250; L18 85% × 30,000 = 25,500; L19 = 25,500 taxable.
    // AGI = 34,000 + 20,000 + 25,500 = 79,500.
    // Deduction: 16,100 + 2,050 + (6,000 − 6% × (79,500 − 75,000) = 6,000 − 270 = 5,730) = 23,880.
    // Taxable income 55,620; ordinary part 35,620: 1,240 + 12% × 23,220 = 2,786.40 → 4,026.40.
    // Gains: 0% from 35,620 to 49,450 (13,830), 15% on the other 6,170 = 925.50. Total 4,951.90.
    const t = returnTax({ ordinary: 34_000 * D, social_security: 30_000 * D, gains: 20_000 * D, filers_65: 1 }, params('single'), 0);
    expect(t.taxable_social_security).toBe(25_500 * D);
    expect(t.agi).toBe(79_500 * D);
    expect(t.deduction).toBe(23_880 * D);
    expect(t.taxable_income).toBe(55_620 * D);
    expect(t.federal_ordinary).toBe(4_026_40);
    expect(t.capital_gains).toBe(925_50);
    expect(t.total).toBe(4_951_90);
  });

  /** A household already drawing its benefits, with a pension and other taxable income as flows: the engine's first year, 2026. */
  const retiredHousehold = (people: ReturnType<typeof person>[], pension: number, other: number) =>
    federalModel({
      start_date: '2026-01-01',
      people,
      accounts: [account({ balance_cents: 100_000 * D })],
      spending: [spendingItem({ monthly_cents: 2_000 * D })],
      cash_flows: [
        cashFlow({ uuid: 'pension', name: 'Pension', direction: 'income', kind: 'pension', amount_cents: pension * D }),
        cashFlow({ uuid: 'ira', name: 'IRA distributions', direction: 'income', kind: 'other', amount_cents: other * D }),
      ],
    });

  it('the engine charges the couple’s return as worked by hand: $100,000 ordinary income and $51,000 of benefits', () => {
    // Worksheet 1: L2 25,500; L8 125,500; L10 93,500; L12 81,500; L13 12,000; L14 6,000; L15 6,000;
    // L16 85% × 81,500 = 69,275; L17 75,275; L18 43,350: taxable 43,350. AGI 143,350, under 150,000:
    // the deduction is 32,200 + 3,300 + 12,000 = 47,500. Taxable income 95,850:
    // 2,480 + 12% × 71,050 = 8,526: 11,006.
    const m = retiredHousehold(
      [
        person({ uuid: 'a', birth_date: '1958-06-15', ss_benefit_in_payment_cents: 2_500 * D }),
        person({ uuid: 'b', name: 'Blair', relationship: 'spouse', birth_date: '1959-06-15', ss_benefit_in_payment_cents: 1_750 * D }),
      ],
      40_000,
      60_000,
    );
    const row = yearOf(projectRetirement(m).years, 2026);
    expect(row.filing_status).toBe('married');
    expect(row.income.social_security_cents).toBe(51_000 * D);
    expect(row.tax.taxable_social_security_cents).toBe(43_350 * D);
    expect(row.tax.agi_cents).toBe(143_350 * D);
    expect(row.tax.taxable_income_cents).toBe(95_850 * D);
    expect(row.tax.federal_ordinary_cents).toBe(11_006 * D);
    expect(row.tax.payroll_cents).toBe(0);
    expect(row.taxes_cents).toBe(11_006 * D);
  });

  it('the engine charges the single retiree’s return as worked by hand: $34,000 ordinary income and $30,000 of benefits', () => {
    // Worksheet 1: L2 15,000; L8 49,000; L10 24,000; L11 9,000; L12 15,000; L13 9,000; L14 4,500;
    // L15 4,500; L16 12,750; L17 17,250; L18 25,500: taxable 17,250. AGI 51,250. Deduction
    // 16,100 + 2,050 + 6,000 = 24,150. Taxable income 27,100: 1,240 + 12% × 14,700 = 1,764: 3,004.
    const m = retiredHousehold([person({ birth_date: '1959-06-15', ss_benefit_in_payment_cents: 2_500 * D })], 24_000, 10_000);
    const row = yearOf(projectRetirement(m).years, 2026);
    expect(row.filing_status).toBe('single');
    expect(row.tax.taxable_social_security_cents).toBe(17_250 * D);
    expect(row.tax.agi_cents).toBe(51_250 * D);
    expect(row.tax.taxable_income_cents).toBe(27_100 * D);
    expect(row.tax.federal_ordinary_cents).toBe(3_004 * D);
    expect(row.taxes_cents).toBe(3_004 * D);
  });
});

// ---------------------------------------------------------------------------
// 5. A closed-form drawdown.

/**
 * One untaxed account (a Roth, at the flat mode's 0% Roth rate), a constant real return r, a constant
 * real withdrawal W, no Social Security or other income, starting January 1 so every year is whole.
 * The engine withdraws first and grows the rest over the year (an annuity due), so the balance after
 * n years is B_n = B_0 (1 + r)^n − W (1 + r) ((1 + r)^n − 1) / r (with r = 0, B_0 − nW), and the first
 * shortfall is in the first year whose opening balance is below W. The level withdrawal that ends
 * at exactly 0 after N years is W* = B_0 r / ((1 + r)(1 − (1 + r)^−N)).
 */
describe('a closed-form drawdown', () => {
  const INFLATION = 2.4;
  /** The nominal return whose real return is `real` at the default inflation. */
  const nominalFor = (real: number): number => ((1 + real) * (1 + INFLATION / 100) - 1) * 100;
  const drawdown = (balance: number, monthly: number, real: number) =>
    model({
      people: [person()],
      accounts: [account({ tax_treatment: 'roth', balance_cents: balance, expected_return_percent: nominalFor(real) })],
      spending: [spendingItem({ monthly_cents: monthly })],
    });
  const closedForm = (b0: number, w: number, r: number, n: number): number => (r === 0 ? b0 - n * w : b0 * (1 + r) ** n - (w * (1 + r) * ((1 + r) ** n - 1)) / r);

  for (const real of [0, 0.04]) {
    it(`follows B_n year by year and runs out when it says, at a real return of ${real * 100}%`, () => {
      const b0 = 1_000_000 * D;
      const w = 60_000 * D;
      const { years, summary } = projectRetirement(drawdown(b0, w / 12, real));
      expect(years[0]?.year).toBe(2027);
      // The engine's own real rate: (1 + nominal) / (1 + inflation) − 1, as close to `real` as floats get.
      const r = (1 + nominalFor(real) / 100) / (1 + INFLATION / 100) - 1;
      let depletion: number | null = null;
      years.forEach((row, n) => {
        expect(row.months).toBe(12);
        const opening = closedForm(b0, w, r, n);
        if (depletion === null && opening < w) depletion = row.year;
        if (depletion !== null) return;
        // Each year rounds its growth to the cent: at most half a cent a year, compounded.
        const bound = 0.5 * (r === 0 ? n + 1 : ((1 + r) ** (n + 1) - 1) / r) + 1;
        expect(Math.abs(row.total_balance_cents - closedForm(b0, w, r, n + 1))).toBeLessThanOrEqual(bound);
        expect(row.withdrawals.roth).toBe(w);
        expect(row.taxes_cents).toBe(0);
        expect(row.shortfall_cents).toBe(0);
      });
      expect(depletion).not.toBeNull();
      expect(summary.depletion_year).toBe(depletion);
      // The depletion year pays what is left and is short by the rest.
      const row = yearOf(years, depletion ?? 0);
      const opening = closedForm(b0, w, r, (depletion ?? 0) - 2027);
      expect(Math.abs(row.shortfall_cents - (w - opening))).toBeLessThanOrEqual(40);
      expect(row.total_balance_cents).toBe(0);
    });
  }

  it('finds the level spending that lasts exactly to the end: W* by the annuity-due formula', () => {
    // Born 1967, planning age 95: 2027 to 2062, N = 36 years.
    const b0 = 1_000_000 * D;
    const real = 0.04;
    const r = (1 + nominalFor(real) / 100) / (1 + INFLATION / 100) - 1;
    const years = 2062 - 2027 + 1;
    const wStar = (b0 * r) / ((1 + r) * (1 - (1 + r) ** -years));
    const answer = maxSustainableSpending(drawdown(b0, 5_000 * D, real));
    expect(answer.achievable).toBe(true);
    expect(answer.capped).toBe(false);
    // The search stops within a dollar of the year's spending: within $2 a year of W* (about $49,800).
    expect(Math.abs(answer.multiplier * 60_000 * D - wStar)).toBeLessThan(2 * D);
    expect(Math.abs(answer.monthly_spending_cents * 12 - wStar)).toBeLessThan(2 * D + 12 * 50);
  });
});
