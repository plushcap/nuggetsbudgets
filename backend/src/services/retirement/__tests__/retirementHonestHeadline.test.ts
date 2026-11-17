import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MEDICARE_MONTHLY_CENTS,
  acaAgeFactor,
  defaultPre65MonthlyCents,
  earliestRetirement,
  projectRetirement,
  realRate,
  retirementConfidence,
  retirementModelWarnings,
  simulateRetirement,
  steadyJointRetirement,
  type ProjectionYear,
  type RetirementReturnRisk,
} from '@nuggets/shared';
import { account, federalModel, model, person, spendingItem } from './retirementFixtures.js';

/**
 * The honest headline's engine: the early-withdrawal tax (and the withdrawal order that avoids
 * it), the plan's own healthcare, the HSA paying medical costs first, a benefit already in
 * payment, contributions as a percent of salary with a match, Social Security off, the shortfall's
 * size and timing, and the earliest retirement at the target confidence, alone and together.
 */

const yearOf = (years: readonly ProjectionYear[], year: number): ProjectionYear => {
  const row = years.find((y) => y.year === year);
  if (!row) throw new Error(`no ${year}`);
  return row;
};

/** No volatility: every path is the steady-returns one. */
const STEADY: RetirementReturnRisk = { volatility_percent: { stock: 0, bond: 0, cash: 0 }, correlation: { stock_bond: 0, stock_cash: 0, bond_cash: 0 } };

// A 47-year-old, retired, living off a traditional account.
const early = person({ birth_date: '1980-01-15' });
const ira = account({ uuid: 'ira', name: 'IRA', tax_treatment: 'traditional', balance_cents: 100_000_000 });

describe('the 10% additional tax on early withdrawals', () => {
  it('charges 10% of traditional money taken before 59½, and stops at 59½', () => {
    const years = projectRetirement(federalModel({ people: [early], accounts: [ira], spending: [spendingItem({ monthly_cents: 300_000 })] })).years;
    const y2027 = yearOf(years, 2027);
    expect(y2027.withdrawals.traditional).toBeGreaterThan(3_600_000);
    expect(y2027.tax.early_withdrawal_penalty_cents).toBe(Math.round(y2027.withdrawals.traditional * 0.1));
    expect(y2027.taxes_cents).toBe(y2027.tax.total_cents);
    expect(y2027.tax.total_cents).toBeGreaterThanOrEqual(y2027.tax.federal_ordinary_cents + y2027.tax.early_withdrawal_penalty_cents);
    // 59½ in July 2039: half that year, none after.
    const y2039 = yearOf(years, 2039);
    expect(y2039.tax.early_withdrawal_penalty_cents).toBe(Math.round(y2039.withdrawals.traditional * 0.05));
    expect(yearOf(years, 2040).tax.early_withdrawal_penalty_cents).toBe(0);
  });

  it('charges it in the flat tax mode too, on top of the flat rate', () => {
    const years = projectRetirement(model({ people: [early], accounts: [ira], spending: [spendingItem({ monthly_cents: 300_000 })] })).years;
    const y2027 = yearOf(years, 2027);
    expect(y2027.tax.early_withdrawal_penalty_cents).toBe(Math.round(y2027.withdrawals.traditional * 0.1));
    // The need, $36,000, at 15% + 10%: a gross of 36,000 / 0.75.
    expect(y2027.withdrawals.traditional).toBe(4_800_000);
  });

  it('takes the penalty-free money first: Roth before traditional while the 10% applies', () => {
    const roth = account({ uuid: 'roth', name: 'Roth IRA', tax_treatment: 'roth', balance_cents: 10_000_000 });
    const years = projectRetirement(federalModel({ people: [early], accounts: [ira, roth], spending: [spendingItem({ monthly_cents: 300_000 })] })).years;
    expect(yearOf(years, 2027).withdrawals.roth).toBe(3_600_000);
    expect(yearOf(years, 2027).withdrawals.traditional).toBe(0);
    // Past 59½ traditional comes before Roth again (the conventional order).
    expect(yearOf(years, 2041).withdrawals.roth).toBe(0);
  });

  it('frees a workplace plan by the rule of 55, but not an IRA, nor a plan left before 55', () => {
    const worker = (age: number) => person({ birth_date: '1975-01-15', retirement_age_months: age * 12, annual_salary_cents: 5_000_000 });
    const run = (age: number, limit: 'workplace' | 'ira') =>
      projectRetirement(federalModel({ people: [worker(age)], accounts: [account({ ...ira, contribution_limit: limit })], spending: [spendingItem({ monthly_cents: 300_000 })] })).years;
    // Retires at 56 (2031): a 401(k) pays out free of the 10% from then.
    expect(yearOf(run(56, 'workplace'), 2032).tax.early_withdrawal_penalty_cents).toBe(0);
    expect(yearOf(run(56, 'ira'), 2032).tax.early_withdrawal_penalty_cents).toBeGreaterThan(0);
    expect(yearOf(run(54, 'workplace'), 2032).tax.early_withdrawal_penalty_cents).toBeGreaterThan(0);
  });

  it('never charges a 457(b)', () => {
    const years = projectRetirement(federalModel({ people: [early], accounts: [{ ...ira, early_withdrawal_exempt: true }], spending: [spendingItem({ monthly_cents: 300_000 })] })).years;
    expect(years.every((y) => y.tax.early_withdrawal_penalty_cents === 0)).toBe(true);
  });

  it('warns with the total and the years', () => {
    const warning = retirementModelWarnings(federalModel({ people: [early], accounts: [ira], spending: [spendingItem({ monthly_cents: 300_000 })] })).find((w) => w.code === 'EARLY_WITHDRAWAL_PENALTY');
    expect(warning?.message).toMatch(/^The plan pays \$[\d,]+ of the additional tax on early withdrawals from 2027 to 2039/);
  });
});

describe('the HSA pays medical costs first', () => {
  const hsa = account({ uuid: 'hsa', name: 'HSA', tax_treatment: 'hsa', balance_cents: 5_000_000 });
  const cash = account({ uuid: 'cash', name: 'Savings', tax_treatment: 'cash', balance_cents: 10_000_000 });
  const doctor = spendingItem({ budget_item_uuid: 'doctor', name: 'Doctor', monthly_cents: 50_000, inflation_class: 'healthcare' });

  it('takes the year’s medical spending from the HSA before cash, tax-free', () => {
    const y2027 = yearOf(projectRetirement(federalModel({ people: [early], accounts: [cash, hsa], spending: [spendingItem({ monthly_cents: 200_000 }), doctor] })).years, 2027);
    expect(y2027.spending.medical_cents).toBe(600_000);
    expect(y2027.withdrawals.hsa).toBe(600_000);
    expect(y2027.withdrawals.cash).toBe(2_400_000);
    expect(y2027.tax.early_withdrawal_penalty_cents).toBe(0);
  });

  it('charges no 20% on the medical money in the flat mode’s proportional order either', () => {
    const y2027 = yearOf(projectRetirement(model({ people: [early], accounts: [cash, hsa], spending: [doctor], settings: { withdrawal_order: 'proportional' } })).years, 2027);
    expect(y2027.withdrawals.hsa).toBeGreaterThan(0);
    expect(y2027.withdrawals.hsa).toBeLessThanOrEqual(600_000);
    expect(y2027.tax.early_withdrawal_penalty_cents).toBe(0);
  });

  it('charges 20% on HSA money for other costs before 65, as income', () => {
    const y2027 = yearOf(projectRetirement(federalModel({ people: [early], accounts: [hsa], spending: [spendingItem({ monthly_cents: 100_000 })] })).years, 2027);
    expect(y2027.withdrawals.hsa).toBeGreaterThan(1_200_000);
    expect(y2027.tax.early_withdrawal_penalty_cents).toBe(Math.round(y2027.withdrawals.hsa * 0.2));
  });
});

describe('the plan’s own healthcare', () => {
  const retired = (over = {}) => person({ birth_date: '1970-06-15', healthcare: { pre65_monthly_cents: null, medicare_monthly_cents: null }, ...over });
  const cash = account({ tax_treatment: 'cash', balance_cents: 500_000_000 });

  it('buys a Marketplace plan at the age curve before 65, then Medicare, at healthcare’s inflation', () => {
    const plan = model({ people: [retired()], accounts: [cash] });
    const years = projectRetirement(plan).years;
    expect(yearOf(years, 2027).spending.healthcare_cents).toBe(12 * defaultPre65MonthlyCents(57));
    expect(yearOf(years, 2027).spending.essential_cents).toBe(yearOf(years, 2027).spending.healthcare_cents);
    // Turns 65 in June 2035: five months of the Marketplace plan, seven of Medicare.
    const rate = (1 + realRate(plan.settings, 'healthcare')) ** 8;
    expect(yearOf(years, 2035).spending.healthcare_cents).toBe(Math.round((5 * defaultPre65MonthlyCents(65) + 7 * DEFAULT_MEDICARE_MONTHLY_CENTS) * rate));
    // An HSA may pay Medicare's Parts B and D, not the Medigap plan (nor a Marketplace premium before 65).
    expect(yearOf(years, 2040).spending.medical_cents).toBe(Math.round(12 * (20_290 + 3_899) * (1 + realRate(plan.settings, 'healthcare')) ** 13));
    expect(yearOf(years, 2027).spending.medical_cents).toBe(0);
  });

  it('cites the national figures: $625 at 40, three times the age-21 premium at 64, Medicare $435.89', () => {
    expect(defaultPre65MonthlyCents(40)).toBe(62_500);
    expect(acaAgeFactor(64)).toBe(3);
    expect(acaAgeFactor(70)).toBe(3);
    expect(DEFAULT_MEDICARE_MONTHLY_CENTS).toBe(43_589);
  });

  it('uses the person’s own figures, buys nothing for a person left out, and starts when work ends', () => {
    const own = projectRetirement(model({ people: [retired({ healthcare: { pre65_monthly_cents: 80_000, medicare_monthly_cents: 30_000 } })], accounts: [cash] })).years;
    expect(yearOf(own, 2027).spending.healthcare_cents).toBe(960_000);
    expect(projectRetirement(model({ people: [retired({ healthcare: null })], accounts: [cash] })).years.every((y) => y.spending.healthcare_cents === 0)).toBe(true);
    // Working to 60 (June 2030): employer cover until then.
    const working = projectRetirement(model({ people: [retired({ retirement_age_months: 720, annual_salary_cents: 9_000_000 })], accounts: [cash] })).years;
    expect(yearOf(working, 2029).spending.healthcare_cents).toBe(0);
    expect(yearOf(working, 2030).spending.healthcare_cents).toBeGreaterThan(0);
    expect(yearOf(working, 2030).spending.healthcare_cents).toBeLessThan(yearOf(working, 2031).spending.healthcare_cents);
  });

  it('stops at the person’s death and isn’t cut to the survivor share', () => {
    const spouse = person({ uuid: 'person-b', name: 'Blake', relationship: 'spouse', birth_date: '1970-06-15', death_age_years: 70, healthcare: { pre65_monthly_cents: null, medicare_monthly_cents: null } });
    const plan = model({ people: [retired(), spouse], accounts: [cash] });
    const years = projectRetirement(plan).years;
    // Blake dies at the end of 2040: from 2041 Alex's alone, a year's healthcare inflation on.
    expect(yearOf(years, 2041).spending.healthcare_cents).toBeCloseTo((yearOf(years, 2040).spending.healthcare_cents / 2) * (1 + realRate(plan.settings, 'healthcare')), -1);
  });
});

describe('a Social Security benefit already in payment', () => {
  it('pays as typed from the start, no claim factor, and nothing with Social Security off', () => {
    const paid = person({ birth_date: '1955-05-15', ss_claim_age_months: 62 * 12, ss_benefit_at_fra_cents: 300_000, ss_benefit_in_payment_cents: 210_000 });
    const plan = model({ people: [paid], accounts: [account({ balance_cents: 100_000_000 })] });
    expect(yearOf(projectRetirement(plan).years, 2027).income.social_security_cents).toBe(12 * 210_000);
    const off = model({ ...plan, people: [paid], accounts: plan.accounts, settings: { social_security_enabled: false } });
    expect(projectRetirement(off).years.every((y) => y.income.social_security_cents === 0)).toBe(true);
  });
});

describe('contributions as a percent of salary, with a match', () => {
  it('pays the percent of the salary as it grows, and the match up to its cap', () => {
    const worker = person({ birth_date: '1985-01-15', retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000, salary_growth_percent: 2 });
    const k = account({ tax_treatment: 'traditional', contribution_percent: 10, employer_match: { percent: 50, up_to_percent: 6 } });
    const years = projectRetirement(model({ people: [worker], accounts: [k, account({ uuid: 'cash' })] })).years;
    // 10% of $100,000, and 50% of the first 6% of salary: $10,000 + $3,000.
    expect(yearOf(years, 2027).contributions_cents).toBe(1_300_000);
    expect(yearOf(years, 2028).contributions_cents).toBe(Math.round(10_200_000 * 0.1) + Math.round(Math.round(10_200_000 * 0.06) * 0.5));
    // A match on a smaller contribution matches only what is paid in.
    const small = projectRetirement(model({ people: [worker], accounts: [{ ...k, contribution_percent: 4 }, account({ uuid: 'cash' })] })).years;
    expect(yearOf(small, 2027).contributions_cents).toBe(400_000 + 200_000);
  });

  it('stays capped by the IRS limits', () => {
    const rich = person({ birth_date: '1985-01-15', retirement_age_months: 65 * 12, annual_salary_cents: 100_000_000 });
    const k = account({ tax_treatment: 'traditional', contribution_percent: 50 });
    const y2027 = yearOf(projectRetirement(model({ people: [rich], accounts: [k, account({ uuid: 'cash' })] })).years, 2027);
    expect(y2027.contributions_cents).toBeLessThan(5_000_000);
  });
});

describe('the shortfall’s size and timing', () => {
  it('says the median total short and first year among the failing paths, and the chance before 85', () => {
    const plan = model({ people: [person({ birth_date: '1960-06-15' })], accounts: [account({ balance_cents: 10_000_000 })], spending: [spendingItem({ monthly_cents: 100_000 })] });
    const run = simulateRetirement(plan, { paths: 100, risk: STEADY, solve_spending: false });
    const steady = projectRetirement(plan);
    expect(run.shortfall_chance).toBe(1);
    expect(run.shortfall.median_total_cents).toBe(steady.summary.total_shortfall_cents);
    expect(run.shortfall.median_first_year).toBe(steady.summary.depletion_year);
    // Runs out in 2035, at 75: before 85 on every path.
    expect(run.shortfall.median_first_age).toBe(75);
    expect(run.shortfall.before_age_chance).toBe(1);
    expect(run.shortfall.early_age).toBe(85);
  });

  it('has none when no path falls short', () => {
    const run = simulateRetirement(model({ accounts: [account({ balance_cents: 1_000_000_000 })], spending: [spendingItem()] }), { paths: 100, risk: STEADY, solve_spending: false });
    expect(run.shortfall).toMatchObject({ median_total_cents: null, median_first_year: null, before_age_chance: 0 });
  });
});

// Each solve runs a few hundred market paths per candidate month: seconds of CPU, more on a busy machine.
describe('the earliest retirement at the target confidence', { timeout: 60_000 }, () => {
  const alex = person({ birth_date: '1980-04-15', retirement_age_months: 62 * 12, annual_salary_cents: 12_000_000, ss_benefit_at_fra_cents: 250_000 });
  const blake = person({ uuid: 'person-b', name: 'Blake', relationship: 'spouse', birth_date: '1982-06-15', retirement_age_months: 60 * 12, annual_salary_cents: 7_000_000, ss_benefit_at_fra_cents: 180_000 });
  const couple = model({
    people: [alex, blake],
    accounts: [
      account({ uuid: 'k', tax_treatment: 'traditional', balance_cents: 40_000_000, annual_contribution_cents: 2_000_000, allocation: { stock: 0.6, bond: 0.4, cash: 0 }, expected_return_percent: null }),
      account({ uuid: 't', tax_treatment: 'taxable', balance_cents: 20_000_000, allocation: { stock: 0.6, bond: 0.4, cash: 0 }, expected_return_percent: null }),
    ],
    spending: [spendingItem({ monthly_cents: 600_000 })],
  });

  it('with no volatility is the steady-returns answer, each person’s and together', () => {
    const answer = retirementConfidence(couple, { paths: 100, risk: STEADY });
    expect(answer.basis).toBe('simulation');
    expect(answer.earliest.map((e) => e.age_months)).toEqual(earliestRetirement(couple).map((e) => e.age_months));
    expect(answer.joint?.date).toBe(answer.steady.joint?.date);
  });

  it('finds the first month both can retire together, the same month for each', () => {
    const joint = steadyJointRetirement(couple);
    expect(joint).not.toBeNull();
    const month = Number(joint?.date?.slice(0, 4)) * 12 + Number(joint?.date?.slice(5, 7)) - 1;
    const at = (m: number) =>
      projectRetirement({ ...couple, people: couple.people.map((p) => ({ ...p, retirement_age_months: m - (Number(p.birth_date.slice(0, 4)) * 12 + Number(p.birth_date.slice(5, 7)) - 1) })) }).summary.success;
    expect(at(month)).toBe(true);
    expect(at(month - 1)).toBe(false);
    expect(joint?.people.map((p) => p.age_months)).toEqual([month - (1980 * 12 + 3), month - (1982 * 12 + 5)]);
  });

  it('is later than the steady-returns date at 85% with the markets’ ups and downs, and holds there', () => {
    const answer = retirementConfidence(couple, { paths: 300 });
    expect(answer.basis).toBe('simulation');
    expect(answer.paths).toBe(300);
    const [first] = answer.earliest;
    const [steadyFirst] = answer.steady.earliest;
    expect(first?.age_months).not.toBeNull();
    expect(first?.age_months ?? 0).toBeGreaterThanOrEqual(steadyFirst?.age_months ?? 0);
    expect(answer.success_rate).toBeGreaterThanOrEqual(0);
    // At the answer, at least 85% of the same paths succeed.
    const atAnswer = retirementConfidence({ ...couple, people: [{ ...alex, retirement_age_months: first?.age_months ?? 0 }, blake] }, { paths: 300 });
    expect(atAnswer.success_rate ?? 0).toBeGreaterThanOrEqual(0.85);
  });

  it('falls back to the steady-returns dates, said so, when the plan is too large to simulate', () => {
    const answer = retirementConfidence(couple, { work_budget: 1 });
    expect(answer).toMatchObject({ basis: 'steady_returns', paths: 0, success_rate: null });
    expect(answer.earliest).toEqual(answer.steady.earliest);
  });

  it('has no joint answer for one working person', () => {
    expect(retirementConfidence(model({ people: [alex], accounts: couple.accounts, spending: couple.spending }), { paths: 100, risk: STEADY }).joint).toBeNull();
  });
});
