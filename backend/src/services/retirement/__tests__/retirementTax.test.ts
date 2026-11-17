import { describe, expect, it } from 'vitest';
import {
  FEDERAL_TAX_TABLES,
  UNIFORM_LIFETIME_TABLE,
  additionalMedicareTax,
  bracketTax,
  payrollTax,
  projectRetirement,
  requiredDistributionCents,
  returnTax,
  rmdStartAge,
  simulateRetirement,
  taxYearParams,
  taxableSocialSecurity,
  uniformLifetimeDivisor,
  type ProjectionYear,
  type RetirementFilingStatus,
} from '@nuggets/shared';
import { account, federalModel, model, person, spendingItem } from './retirementFixtures.js';

/** Hand-computed federal taxes (2026 and 2027 figures, Rev. Proc. 2025-32 and 2026-35) and required distributions. */

const D = 100; // cents in a dollar: the tax functions work in cents.
const params2026 = (status: RetirementFilingStatus) => taxYearParams(2026, 2026, 2.4, status);
const tax = (status: RetirementFilingStatus, dollars: { ordinary?: number; ss?: number; gains?: number; over65?: number }, year = 2026, state = 0) =>
  returnTax(
    { ordinary: (dollars.ordinary ?? 0) * D, social_security: (dollars.ss ?? 0) * D, gains: (dollars.gains ?? 0) * D, filers_65: dollars.over65 ?? 0 },
    taxYearParams(year, 2026, 2.4, status),
    state,
  );

const yearOf = (years: readonly ProjectionYear[], year: number): ProjectionYear => {
  const row = years.find((y) => y.year === year);
  if (!row) throw new Error(`no ${year}`);
  return row;
};

describe('the brackets', () => {
  it('tax a single filer’s ordinary income after the standard deduction', () => {
    // 60,000 − 16,100 = 43,900: 1,240 + 12% × 31,500 = 5,020.
    const t = tax('single', { ordinary: 60_000 });
    expect(t.taxable_income).toBe(43_900 * D);
    expect(t.federal_ordinary).toBe(5_020 * D);
    expect(t.marginal_rate_percent).toBe(12);
  });

  it('tax a joint return by the joint brackets', () => {
    // 150,000 − 32,200 = 117,800: 11,600 + 22% × 17,000 = 15,340.
    const t = tax('married', { ordinary: 150_000 });
    expect(t.federal_ordinary).toBe(15_340 * D);
    expect(t.marginal_rate_percent).toBe(22);
    // The published cumulative figures, worked out from the bounds.
    const married = params2026('married').brackets;
    expect(bracketTax(768_700 * D, married)).toBeCloseTo(206_583.5 * D, 6);
  });

  it('match the 2027 table’s own cumulative figures', () => {
    const p = taxYearParams(2027, 2027, 2.4, 'single');
    expect(bracketTax(661_375 * D, p.brackets)).toBeCloseTo(199_237.75 * D, 6);
    expect(bracketTax(793_650 * D, taxYearParams(2027, 2027, 2.4, 'married').brackets)).toBeCloseTo(213_290.5 * D, 6);
    expect(FEDERAL_TAX_TABLES.map((t) => t.year)).toEqual([2026, 2027]);
  });

  it('say 0% under the deduction', () => {
    expect(tax('single', { ordinary: 10_000 }).marginal_rate_percent).toBe(0);
  });
});

describe('Social Security’s taxable part', () => {
  it('is nothing at or under the base amount', () => {
    // Provisional income 10,000 + 10,000 = 20,000 ≤ 25,000.
    expect(taxableSocialSecurity(20_000, 10_000, 25_000, 34_000)).toBe(0);
  });

  it('is half the excess over the base amount, up to half the benefits, between the two amounts', () => {
    // 20,000 + 10,000 = 30,000: (30,000 − 25,000) / 2.
    expect(taxableSocialSecurity(20_000, 20_000, 25_000, 34_000)).toBe(2_500);
    // Joint: 25,000 + 15,000 = 40,000: (40,000 − 32,000) / 2.
    expect(taxableSocialSecurity(30_000, 25_000, 32_000, 44_000)).toBe(4_000);
  });

  it('is 85% of the excess over the adjusted base plus the lesser amount, up to 85% of the benefits, above it', () => {
    // 40,000 + 15,000 = 55,000: 0.85 × 21,000 + min(15,000, 4,500) = 22,350.
    expect(taxableSocialSecurity(30_000, 40_000, 25_000, 34_000)).toBeCloseTo(22_350, 6);
    // Joint: 30,000 + 15,000 = 45,000: 0.85 × 1,000 + min(15,000, 6,000) = 6,850.
    expect(taxableSocialSecurity(30_000, 30_000, 32_000, 44_000)).toBeCloseTo(6_850, 6);
    // Capped at 85% of the benefits.
    expect(taxableSocialSecurity(30_000, 100_000, 25_000, 34_000)).toBeCloseTo(25_500, 6);
  });

  it('counts in the return’s income', () => {
    const t = tax('single', { ordinary: 40_000, ss: 30_000, over65: 1 });
    expect(t.taxable_social_security).toBe(22_350 * D);
    // AGI 62,350; deduction 16,100 + 2,050 + the senior 6,000 (AGI under 75,000) = 24,150.
    expect(t.agi).toBe(62_350 * D);
    expect(t.deduction).toBe(24_150 * D);
  });
});

describe('long-term gains', () => {
  it('stack on ordinary income across the 0% breakpoint', () => {
    // AGI 70,000, taxable 53,900, ordinary 23,900; gains 25,550 at 0% (to 49,450) and 4,450 at 15%.
    const t = tax('single', { ordinary: 40_000, gains: 30_000 });
    expect(t.taxable_income).toBe(53_900 * D);
    expect(t.federal_ordinary).toBe(2_620 * D);
    expect(t.capital_gains).toBe(667.5 * D);
    expect(t.niit).toBe(0);
  });

  it('use the deduction against ordinary income first, and go to 20% past the 15% breakpoint', () => {
    // Gains alone, 30,000: 13,900 taxable, all at 0%.
    expect(tax('single', { gains: 30_000 }).capital_gains).toBe(0);
    // Ordinary 600,000 − 16,100 = 583,900, past 545,500: 100,000 of gains all at 20%.
    expect(tax('single', { ordinary: 600_000, gains: 100_000 }).capital_gains).toBe(20_000 * D);
  });

  it('pay the net investment income tax over the threshold', () => {
    // AGI 230,000: 3.8% × min(50,000, 30,000).
    expect(tax('single', { ordinary: 180_000, gains: 50_000 }).niit).toBe(1_140 * D);
    // Joint, AGI 260,000: 3.8% × min(50,000, 10,000).
    expect(tax('married', { ordinary: 210_000, gains: 50_000 }).niit).toBe(380 * D);
  });
});

describe('the deductions for 65 and older', () => {
  it('add the additional amount for each filer 65 or older', () => {
    // Joint, AGI 300,000 (the senior deduction phased out): 32,200 + 1,650.
    expect(tax('married', { ordinary: 300_000, over65: 1 }).deduction).toBe(33_850 * D);
    expect(tax('married', { ordinary: 300_000, over65: 2 }).deduction).toBe(35_500 * D);
    expect(tax('single', { ordinary: 300_000, over65: 1 }).deduction).toBe(18_150 * D);
  });

  it('phase the senior deduction out at 6% over the threshold, for each filer', () => {
    // Single, AGI 95,000: 6,000 − 6% × 20,000 = 4,800; taxable 95,000 − 22,950 = 72,050.
    const single = tax('single', { ordinary: 95_000, over65: 1 });
    expect(single.deduction).toBe(22_950 * D);
    expect(single.federal_ordinary).toBe(10_563 * D);
    // Joint, both 65+, AGI 200,000: each 6,000 − 3,000.
    expect(tax('married', { ordinary: 200_000, over65: 2 }).deduction).toBe((35_500 + 6_000) * D);
    // Gone at 175,000 single.
    expect(tax('single', { ordinary: 175_000, over65: 1 }).deduction).toBe(18_150 * D);
  });

  it('end the senior deduction after 2028', () => {
    expect(taxYearParams(2028, 2026, 0, 'single').senior).not.toBeNull();
    expect(taxYearParams(2029, 2026, 0, 'single').senior).toBeNull();
  });
});

describe('a year’s figures in today’s dollars', () => {
  it('hold the indexed figures in real terms after the last table, and shrink the fixed ones', () => {
    const p = taxYearParams(2030, 2026, 2.4, 'single');
    expect(p.table_year).toBe(2027);
    expect(p.standard_deduction).toBeCloseTo((16_600 * D) / 1.024, 6);
    expect(p.zero_max).toBeCloseTo((51_050 * D) / 1.024, 6);
    expect(p.ss_base).toBeCloseTo((25_000 * D) / 1.024 ** 4, 6);
    expect(p.niit_threshold).toBeCloseTo((200_000 * D) / 1.024 ** 4, 6);
    // The same in 2040: indexed, so constant.
    expect(taxYearParams(2040, 2026, 2.4, 'single').standard_deduction).toBeCloseTo(p.standard_deduction, 6);
    expect(taxYearParams(2040, 2026, 2.4, 'single').ss_base).toBeLessThan(p.ss_base);
  });

  it('add a flat state rate on federal taxable income', () => {
    expect(tax('single', { ordinary: 60_000 }, 2026, 5).state).toBe(2_195 * D);
  });

  it('charge payroll tax to the wage base and the additional Medicare tax over its threshold', () => {
    const p = params2026('single');
    expect(payrollTax(100_000 * D, p)).toBe(7_650 * D);
    // 184,500 × 6.2% + 200,000 × 1.45%.
    expect(payrollTax(200_000 * D, p)).toBe(1_433_900);
    expect(additionalMedicareTax(250_000 * D, p)).toBe(450 * D);
  });
});

describe('required minimum distributions', () => {
  it('start at 72, 73 or 75 by the birth year', () => {
    expect(rmdStartAge(1950)).toBe(72);
    expect(rmdStartAge(1951)).toBe(73);
    expect(rmdStartAge(1959)).toBe(73);
    expect(rmdStartAge(1960)).toBe(75);
  });

  it('divide the prior year-end balance by the Uniform Lifetime period', () => {
    expect(UNIFORM_LIFETIME_TABLE).toHaveLength(49);
    expect(uniformLifetimeDivisor(71)).toBeNull();
    expect(uniformLifetimeDivisor(72)).toBe(27.4);
    expect(uniformLifetimeDivisor(73)).toBe(26.5);
    expect(uniformLifetimeDivisor(90)).toBe(12.2);
    expect(uniformLifetimeDivisor(120)).toBe(2);
    expect(uniformLifetimeDivisor(130)).toBe(2);
    expect(requiredDistributionCents(10_000_000, 75, 1960)).toBe(406_504);
    expect(requiredDistributionCents(10_000_000, 74, 1960)).toBe(0);
    expect(requiredDistributionCents(10_000_000, 73, 1955)).toBe(377_358);
  });

  it('are taken in the projection from the start age, taxed, and the rest saved', () => {
    // Born 1953: 74 in 2027. A million in traditional money at a real 0%, no spending.
    const projection = projectRetirement(
      federalModel({
        people: [person({ birth_date: '1953-03-15', planning_age_years: 80 })],
        accounts: [account({ uuid: 'ira', tax_treatment: 'traditional', balance_cents: 100_000_000 }), account({ uuid: 'brokerage', tax_treatment: 'taxable' })],
      }),
    );
    const first = yearOf(projection.years, 2027);
    // 1,000,000 ÷ 25.5.
    expect(first.tax.rmd_cents).toBe(3_921_569);
    expect(first.withdrawals.traditional).toBe(3_921_569);
    // 39,215.69 − (16,600 + 2,100 + 6,000) = 14,515.69: 1,280 + 12% × 1,715.69 = 1,485.88.
    expect(first.tax.taxable_income_cents).toBe(1_451_569);
    expect(first.tax.federal_ordinary_cents).toBe(148_588);
    expect(first.taxes_cents).toBe(148_588);
    expect(first.surplus_cents).toBe(3_921_569 - 148_588);
    expect(first.balances.taxable).toBe(3_921_569 - 148_588);
    // The next year on the balance after it: 96,078,431 ÷ 24.6 at 75.
    expect(yearOf(projection.years, 2028).tax.rmd_cents).toBe(3_905_627);
  });

  it('wait for the start age, and go by the survivor’s age after a death', () => {
    const alex = person({ uuid: 'alex', birth_date: '1953-03-15', death_age_years: 75, planning_age_years: 90 });
    const blake = person({ uuid: 'blake', name: 'Blake', relationship: 'spouse', birth_date: '1962-03-15', planning_age_years: 90 });
    const projection = projectRetirement(
      federalModel({ people: [alex, blake], accounts: [account({ uuid: 'ira', tax_treatment: 'traditional', balance_cents: 100_000_000, owner_person_uuid: 'alex' })] }),
    );
    expect(yearOf(projection.years, 2028).tax.rmd_cents).toBeGreaterThan(0);
    // Alex dies at the end of 2028 (75); Blake, born 1962, starts at 75, in 2037.
    expect(yearOf(projection.years, 2029).tax.rmd_cents).toBe(0);
    expect(yearOf(projection.years, 2036).tax.rmd_cents).toBe(0);
    expect(yearOf(projection.years, 2037).tax.rmd_cents).toBeGreaterThan(0);
    expect(yearOf(projection.years, 2029).filing_status).toBe('single');
  });

  it('take a mixed account’s traditional part, and none in the flat mode', () => {
    const accounts = [account({ uuid: 'k', tax_treatment: 'mixed', tax_split: { traditional: 0.6, roth: 0.4 }, balance_cents: 100_000_000 })];
    const people = [person({ birth_date: '1950-03-15', planning_age_years: 80 })];
    // 77 in 2027: 600,000 ÷ 22.9.
    expect(yearOf(projectRetirement(federalModel({ people, accounts })).years, 2027).tax.rmd_cents).toBe(2_620_087);
    const flat = yearOf(projectRetirement(model({ people, accounts })).years, 2027);
    expect(flat.tax).toMatchObject({ mode: 'flat', rmd_cents: 0, marginal_rate_percent: null });
    expect(flat.withdrawals.traditional).toBe(0);
  });
});

describe('the withdrawal’s gross-up', () => {
  // Born 1960: 67 in 2027, single, 60,000 a year of spending from traditional money.
  const retiree = person({ birth_date: '1960-03-15', planning_age_years: 70 });
  const spending = [spendingItem({ monthly_cents: 500_000 })];

  it('solves the gross so its net after the tax covers the need, to the cent', () => {
    const year = yearOf(projectRetirement(federalModel({ people: [retiree], spending, accounts: [account({ uuid: 'ira', tax_treatment: 'traditional', balance_cents: 100_000_000 })] })).years, 2027);
    // W − (1,280 + 12% × (W − 24,700 − 12,800)) = 60,000: W = 64,522.73.
    expect(Math.abs(year.withdrawals.traditional - 6_452_273)).toBeLessThanOrEqual(1);
    expect(year.withdrawals.traditional - year.taxes_cents - year.spending.total_cents).toBeGreaterThanOrEqual(0);
    expect(year.withdrawals.traditional - year.taxes_cents - year.spending.total_cents).toBeLessThanOrEqual(1);
    expect(year.shortfall_cents).toBe(0);
    expect(year.tax.marginal_rate_percent).toBe(12);
  });

  it('covers the need in proportion too, across taxed and untaxed money', () => {
    const accounts = [
      account({ uuid: 'ira', tax_treatment: 'traditional', balance_cents: 50_000_000 }),
      account({ uuid: 'roth', tax_treatment: 'roth', balance_cents: 50_000_000 }),
      account({ uuid: 'brokerage', tax_treatment: 'taxable', balance_cents: 50_000_000, gains_fraction: 0.2 }),
    ];
    const year = yearOf(projectRetirement(federalModel({ people: [retiree], spending, accounts, settings: { withdrawal_order: 'proportional' } })).years, 2027);
    const net = year.withdrawals_total_cents - year.taxes_cents - year.spending.total_cents;
    expect(net).toBeGreaterThanOrEqual(0);
    expect(net).toBeLessThanOrEqual(3);
    expect(year.shortfall_cents).toBe(0);
    // A third from each; the brokerage's at its own gains share.
    expect(year.tax.capital_gains_income_cents).toBe(Math.round(year.withdrawals.taxable * 0.2));
  });

  it('takes a taxable account’s gains at the plan’s share when its lots don’t say', () => {
    const accounts = [account({ uuid: 'brokerage', tax_treatment: 'taxable', balance_cents: 100_000_000 })];
    const year = yearOf(projectRetirement(federalModel({ people: [retiree], spending, accounts, settings: { taxable_gains_share_percent: 30 } })).years, 2027);
    expect(year.tax.capital_gains_income_cents).toBe(Math.round(year.withdrawals.taxable * 0.3));
    // 18,000 of gains under a 24,700 deduction: no tax, so the withdrawal is the spending.
    expect(year.taxes_cents).toBe(0);
    expect(year.withdrawals.taxable).toBe(6_000_000);
  });

  it('stops at what the accounts hold, the rest a shortfall', () => {
    const year = yearOf(projectRetirement(federalModel({ people: [retiree], spending, accounts: [account({ uuid: 'ira', tax_treatment: 'traditional', balance_cents: 3_000_000 })] })).years, 2027);
    expect(year.withdrawals.traditional).toBe(3_000_000);
    // 30,000 withdrawn: 30,000 − 24,700 = 5,300 taxable, 530 of tax.
    expect(year.taxes_cents).toBe(53_000);
    expect(year.shortfall_cents).toBe(6_000_000 - 3_000_000 + 53_000);
  });
});

describe('the federal mode in a household', () => {
  it('raises the tax on a survivor filing single for about the same income', () => {
    const alex = person({ uuid: 'alex', birth_date: '1955-03-15', death_age_years: 75, planning_age_years: 85 });
    const blake = person({ uuid: 'blake', name: 'Blake', relationship: 'spouse', birth_date: '1955-03-15', planning_age_years: 85 });
    const projection = projectRetirement(
      federalModel({
        people: [alex, blake],
        accounts: [account({ uuid: 'ira', tax_treatment: 'traditional', balance_cents: 300_000_000 })],
        spending: [spendingItem({ monthly_cents: 800_000 })],
        settings: { survivor_spending_percent: 100 },
      }),
    );
    // Alex is 75 in 2030 and dies at its end.
    const before = yearOf(projection.years, 2030);
    const after = yearOf(projection.years, 2031);
    expect(before.filing_status).toBe('married');
    expect(after.filing_status).toBe('single');
    expect(after.tax.returns).toBe(1);
    expect(Math.abs(after.tax.agi_cents - before.tax.agi_cents)).toBeLessThan(before.tax.agi_cents * 0.1);
    expect(after.taxes_cents).toBeGreaterThan(before.taxes_cents * 1.3);
    // The same income on the two returns, side by side.
    const married = returnTax({ ordinary: 12_000_000, social_security: 0, gains: 0, filers_65: 2 }, taxYearParams(2031, 2027, 2.4, 'married'), 0);
    const single = returnTax({ ordinary: 12_000_000, social_security: 0, gains: 0, filers_65: 1 }, taxYearParams(2031, 2027, 2.4, 'single'), 0);
    expect(single.total).toBeGreaterThan(married.total);
  });

  it('files two single returns for an unmarried couple', () => {
    const projection = projectRetirement(
      federalModel({
        people: [person({ uuid: 'a', birth_date: '1960-03-15', planning_age_years: 70 }), person({ uuid: 'b', name: 'Sam', relationship: 'partner', birth_date: '1960-03-15', planning_age_years: 70 })],
        accounts: [account({ uuid: 'ira', tax_treatment: 'traditional', balance_cents: 100_000_000 })],
        spending: [spendingItem({ monthly_cents: 500_000 })],
      }),
    );
    const year = yearOf(projection.years, 2027);
    expect(year.tax.returns).toBe(2);
    expect(year.filing_status).toBe('single');
  });

  it('taxes wages less pre-tax contributions, with payroll tax on the gross', () => {
    const worker = person({ birth_date: '1980-03-15', retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000, planning_age_years: 70 });
    const year = yearOf(
      projectRetirement(federalModel({ people: [worker], accounts: [account({ uuid: '401k', tax_treatment: 'traditional', annual_contribution_cents: 1_000_000 }), account({ uuid: 'b', tax_treatment: 'taxable' })] })).years,
      2027,
    );
    // 100,000 − 10,000 − 16,600 = 73,400: 5,987 + 22% × 21,375 = 10,689.50; payroll 7,650.
    expect(year.tax.federal_ordinary_cents).toBe(1_068_950);
    expect(year.tax.payroll_cents).toBe(765_000);
    expect(year.taxes_cents).toBe(1_068_950 + 765_000);
  });

  it('taxes a part first year as its months’ share of a whole year at its pace', () => {
    const worker = person({ birth_date: '1980-03-15', retirement_age_months: 65 * 12, annual_salary_cents: 24_000_000, planning_age_years: 70 });
    const accounts = [account({ uuid: 'b', tax_treatment: 'taxable' })];
    const whole = yearOf(projectRetirement(federalModel({ start_date: '2027-01-01', people: [worker], accounts })).years, 2027);
    const part = yearOf(projectRetirement(federalModel({ start_date: '2027-11-01', people: [worker], accounts })).years, 2027);
    expect(part.months).toBe(2);
    expect(part.income.salary_cents).toBe(4_000_000);
    // The same rate as the whole year's, not the 10% and 12% brackets a 40,000 year would have.
    expect(Math.abs(part.tax.federal_ordinary_cents - whole.tax.federal_ordinary_cents / 6)).toBeLessThanOrEqual(1);
    expect(Math.abs(part.tax.payroll_cents - whole.tax.payroll_cents / 6)).toBeLessThanOrEqual(1);
    expect(part.tax.marginal_rate_percent).toBe(whole.tax.marginal_rate_percent);
  });

  it('keeps a required distribution’s excess in cash when there is no taxable or cash account', () => {
    const projection = projectRetirement(
      federalModel({ people: [person({ birth_date: '1950-03-15', planning_age_years: 85 })], accounts: [account({ uuid: 'ira', tax_treatment: 'traditional', balance_cents: 100_000_000 })] }),
    );
    const first = yearOf(projection.years, 2027);
    expect(first.tax.rmd_cents).toBeGreaterThan(0);
    // Nothing spent: the cash holds the distribution less its tax (and the cash return on it), the IRA the rest.
    const kept = first.tax.rmd_cents - first.taxes_cents;
    expect(first.balances.traditional).toBe(100_000_000 - first.tax.rmd_cents);
    expect(first.balances.cash).toBeGreaterThanOrEqual(kept);
    expect(first.balances.cash).toBeLessThan(kept * 1.01);
    // The flat mode, with no required distributions, is as it was.
    expect(yearOf(projectRetirement(model({ people: [person({ birth_date: '1950-03-15', planning_age_years: 85 })], accounts: [account({ uuid: 'ira', tax_treatment: 'traditional', balance_cents: 100_000_000 })] })).years, 2027).balances.cash).toBe(0);
  });

  it('charges no payroll tax on HSA contributions', () => {
    const worker = person({ birth_date: '1980-03-15', retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000, planning_age_years: 70 });
    const year = yearOf(
      projectRetirement(federalModel({ people: [worker], accounts: [account({ uuid: 'hsa', tax_treatment: 'hsa', annual_contribution_cents: 400_000 }), account({ uuid: 'b', tax_treatment: 'taxable' })] })).years,
      2027,
    );
    // 7.65% of 100,000 less 4,000.
    expect(year.tax.payroll_cents).toBe(734_400);
  });

  it('takes HSA contributions off the wages over the wage base only for the Medicare taxes', () => {
    // 300,000 of wages: over the Social Security wage base and the additional Medicare threshold.
    const worker = person({ uuid: 'w', birth_date: '1980-03-15', retirement_age_months: 65 * 12, annual_salary_cents: 30_000_000, planning_age_years: 70 });
    const payrollWith = (hsaCents: number, owner: string | null) =>
      yearOf(
        projectRetirement(
          federalModel({ people: [worker], accounts: [account({ uuid: 'hsa', tax_treatment: 'hsa', owner_person_uuid: owner, annual_contribution_cents: hsaCents }), account({ uuid: 'b', tax_treatment: 'taxable' })] }),
        ).years,
        2027,
      ).tax.payroll_cents;
    // 8,000 less wages saves 1.45% Medicare and 0.9% additional Medicare: 188, not 7.65% (612).
    expect(payrollWith(0, null) - payrollWith(800_000, null)).toBe(18_800);
    expect(payrollWith(0, 'w') - payrollWith(800_000, 'w')).toBe(18_800);
  });

  it('takes an owner’s HSA contributions off their own wages', () => {
    const a = person({ uuid: 'a', birth_date: '1980-03-15', retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000, planning_age_years: 70 });
    const b = person({ uuid: 'b', name: 'Blair', relationship: 'spouse', birth_date: '1980-03-15', retirement_age_months: 65 * 12, annual_salary_cents: 30_000_000, planning_age_years: 70 });
    const payrollWith = (owner: string) =>
      yearOf(
        projectRetirement(
          federalModel({ people: [a, b], accounts: [account({ uuid: 'hsa', tax_treatment: 'hsa', owner_person_uuid: owner, annual_contribution_cents: 800_000 }), account({ uuid: 'cash', tax_treatment: 'taxable' })] }),
        ).years,
        2027,
      ).tax.payroll_cents;
    // Off the 100,000 earner's wages (under the wage base): 7.65%; off the 300,000 earner's: Medicare only,
    // and the joint return's 0.9% (their 400,000 together is over the 250,000 threshold) either way.
    expect(payrollWith('b') - payrollWith('a')).toBe(49_600);
  });

  it('keeps the market simulation the same for the same seed', () => {
    const plan = federalModel({
      people: [person({ birth_date: '1960-03-15', planning_age_years: 90, ss_benefit_at_fra_cents: 250_000 })],
      accounts: [
        account({ uuid: 'ira', tax_treatment: 'traditional', balance_cents: 60_000_000, expected_return_percent: null, allocation: { stock: 0.6, bond: 0.4, cash: 0 } }),
        account({ uuid: 'b', tax_treatment: 'taxable', balance_cents: 30_000_000, expected_return_percent: null, allocation: { stock: 0.6, bond: 0.4, cash: 0 } }),
      ],
      spending: [spendingItem({ monthly_cents: 600_000 })],
    });
    const a = simulateRetirement(plan, { paths: 200, seed: 5 });
    expect(simulateRetirement(plan, { paths: 200, seed: 5 })).toEqual(a);
    expect(simulateRetirement(plan, { paths: 200, seed: 6 }).ending_balance).not.toEqual(a.ending_balance);
  });
});
