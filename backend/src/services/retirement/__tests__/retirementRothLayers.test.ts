import { describe, expect, it } from 'vitest';
import { projectRetirement, retirementModelWarnings, type ProjectionYear, type RetirementModelAccount, type RetirementModelRothLayers } from '@nuggets/shared';
import { account, federalModel, model, person, spendingItem } from './retirementFixtures.js';

/**
 * Roth withdrawals by layer (retirementEngine.ts): an IRA's ordering rules, a workplace plan's pro
 * rata share, the five-year clocks, and the exceptions of a workplace plan. Hand-computed in the
 * flat tax mode (traditional 15%, Roth 0%): taxable earnings are taxed at the traditional rate, and
 * the 10% is on top. Every account grows at a real 0, so the balances move only by the withdrawals.
 */

const yearOf = (years: readonly ProjectionYear[], year: number): ProjectionYear => {
  const row = years.find((y) => y.year === year);
  if (!row) throw new Error(`no ${year}`);
  return row;
};

// A 47-year-old in 2027, retired, spending $36,000 a year.
const early = person({ birth_date: '1980-01-15' });
const spending = [spendingItem({ monthly_cents: 300_000 })];
const layers = (over: Partial<RetirementModelRothLayers> = {}): RetirementModelRothLayers => ({ ordering: 'ira', first_tax_year: 2015, contributions_cents: 0, conversions: [], ...over });
const rothIra = (over: Partial<RetirementModelAccount> = {}) =>
  account({ uuid: 'roth', name: 'Roth IRA', tax_treatment: 'roth', balance_cents: 10_000_000, contribution_limit: 'ira', rule_of_55: false, ...over });

describe('a Roth IRA’s ordering rules, taken early', () => {
  it('takes contributions first, free of tax and the 10%', () => {
    const years = projectRetirement(model({ people: [early], accounts: [rothIra({ roth_layers: layers({ contributions_cents: 5_000_000 }) })], spending })).years;
    const y2027 = yearOf(years, 2027);
    expect(y2027.withdrawals.roth).toBe(3_600_000);
    expect(y2027.taxes_cents).toBe(0);
    expect(y2027.roth_layers).toEqual({ contributions_cents: 3_600_000, conversions_cents: 0, earnings_cents: 0, taxable_earnings_cents: 0, penalty_cents: 0 });
  });

  it('then earnings, taxed as income and owing the 10%, once the contributions are out', () => {
    const years = projectRetirement(model({ people: [early], accounts: [rothIra({ roth_layers: layers({ contributions_cents: 5_000_000 }) })], spending })).years;
    // 2028: the $14,000 of contributions left, then earnings at 15% + 10% for the other $22,000: a gross of 22,000 / 0.75.
    const y2028 = yearOf(years, 2028);
    expect(y2028.roth_layers).toEqual({ contributions_cents: 1_400_000, conversions_cents: 0, earnings_cents: 2_933_333, taxable_earnings_cents: 2_933_333, penalty_cents: 293_333 });
    expect(y2028.withdrawals.roth).toBe(4_333_333);
    expect(y2028.tax.early_withdrawal_penalty_cents).toBe(293_333);
    expect(y2028.taxes_cents).toBe(733_333);
    expect(y2028.shortfall_cents).toBe(0);
  });

  it('charges the 10% on a conversion inside its five years (the 3-year-old one), not on an older one', () => {
    const run = (taxYear: number) =>
      yearOf(projectRetirement(model({ people: [early], accounts: [rothIra({ roth_layers: layers({ conversions: [{ tax_year: taxYear, cents: 5_000_000 }] }) })], spending })).years, 2027);
    // Converted in 2025: 2027 is its third tax year. $36,000 at 10%: a gross of 36,000 / 0.9, no income tax.
    const young = run(2025);
    expect(young.withdrawals.roth).toBe(4_000_000);
    expect(young.roth_layers).toMatchObject({ conversions_cents: 4_000_000, earnings_cents: 0, penalty_cents: 400_000, taxable_earnings_cents: 0 });
    expect(young.taxes_cents).toBe(400_000);
    // Converted in 2022: 2027 is its sixth, so it is free.
    const old = run(2022);
    expect(old.withdrawals.roth).toBe(3_600_000);
    expect(old.taxes_cents).toBe(0);
  });

  it('takes the conversions oldest first', () => {
    const y2027 = yearOf(
      projectRetirement(
        model({ people: [early], accounts: [rothIra({ roth_layers: layers({ conversions: [{ tax_year: 2026, cents: 5_000_000 }, { tax_year: 2020, cents: 2_000_000 }] }) })], spending }),
      ).years,
      2027,
    );
    // $20,000 of the 2020 conversion free, then $16,000 net of the 2026 one at 10%: 16,000 / 0.9 = 17,777.78.
    expect(y2027.roth_layers).toMatchObject({ conversions_cents: 2_000_000 + 1_777_778, penalty_cents: 177_778 });
  });
});

describe('the five-year clock of the earnings after 59½', () => {
  // 67 in 2027: past 59½, so no 10%; the first Roth contribution in 2024, so the earnings are qualified from 2029.
  const older = person({ birth_date: '1960-01-15' });
  const years = projectRetirement(model({ people: [older], accounts: [rothIra({ balance_cents: 30_000_000, roth_layers: layers({ first_tax_year: 2024 }) })], spending })).years;

  it('taxes the earnings as income until five tax years have passed', () => {
    const y2027 = yearOf(years, 2027);
    // At 15%: a gross of 36,000 / 0.85.
    expect(y2027.withdrawals.roth).toBe(4_235_294);
    expect(y2027.roth_layers).toMatchObject({ earnings_cents: 4_235_294, taxable_earnings_cents: 4_235_294, penalty_cents: 0 });
    expect(y2027.tax.early_withdrawal_penalty_cents).toBe(0);
    expect(yearOf(years, 2028).roth_layers?.taxable_earnings_cents).toBeGreaterThan(0);
  });

  it('takes them free from the fifth year after the first contribution’s', () => {
    const y2029 = yearOf(years, 2029);
    expect(y2029.withdrawals.roth).toBe(3_600_000);
    expect(y2029.taxes_cents).toBe(0);
    expect(y2029.roth_layers?.taxable_earnings_cents).toBe(0);
  });
});

describe('a conversion’s taxable part (26 USC 408A(d)(3)(F))', () => {
  // 50 in 2027: under 59½. A conversion of 2026 is in its second tax year.
  const fifty = person({ birth_date: '1977-01-15' });
  const run = (conversion: { tax_year: number; cents: number; taxable_cents?: number }) =>
    yearOf(projectRetirement(model({ people: [fifty], accounts: [rothIra({ roth_layers: layers({ conversions: [conversion] }) })], spending })).years, 2027);

  it('charges nothing on a backdoor conversion: after-tax money was never taxable', () => {
    const y = run({ tax_year: 2026, cents: 9_000_000, taxable_cents: 0 });
    expect(y.withdrawals.roth).toBe(3_600_000);
    expect(y.roth_layers?.penalty_cents).toBe(0);
    expect(y.taxes_cents).toBe(0);
  });

  it('charges the 10% on a pre-tax conversion, all of it taxable when it was converted', () => {
    expect(run({ tax_year: 2026, cents: 9_000_000, taxable_cents: 9_000_000 }).roth_layers?.penalty_cents).toBe(400_000);
    // Without a taxable part said, all of it is.
    expect(run({ tax_year: 2026, cents: 9_000_000 }).roth_layers?.penalty_cents).toBe(400_000);
  });

  it('takes a conversion’s taxable part first (Treas. Reg. 1.408A-6, Q&A 8)', () => {
    // 20,000 of it taxable: 20,000 at 10% nets 18,000, then 18,000 of the rest free: a gross of 38,000, 2,000 of the 10%.
    const y = run({ tax_year: 2026, cents: 9_000_000, taxable_cents: 2_000_000 });
    expect(y.roth_layers?.penalty_cents).toBe(200_000);
    expect(y.withdrawals.roth).toBe(3_800_000);
  });
});

describe('the withdrawal order of costly Roth money', () => {
  it('draws free money (a 529’s, here) before Roth earnings that owe tax and the 10%', () => {
    const plan529 = account({ uuid: '529', name: '529', tax_treatment: '529', balance_cents: 10_000_000 });
    const y = yearOf(projectRetirement(model({ people: [early], accounts: [rothIra({ roth_layers: layers() }), plan529], spending })).years, 2027);
    expect(y.withdrawals['529']).toBe(3_600_000);
    expect(y.withdrawals.roth).toBe(0);
  });

  it('draws a Roth’s free basis in its own place and only the costly rest after a 529', () => {
    // 1,000 of contributions left, then earnings: the 1,000 comes out first (cash and taxable before
    // Roth, 529 after), the earnings after the 529.
    const plan529 = account({ uuid: '529', name: '529', tax_treatment: '529', balance_cents: 10_000_000 });
    for (const mode of ['flat', 'federal'] as const) {
      const make = mode === 'flat' ? model : federalModel;
      const y = yearOf(projectRetirement(make({ people: [early], accounts: [rothIra({ roth_layers: layers({ contributions_cents: 100_000 }) }), plan529], spending })).years, 2027);
      expect(y.withdrawals.roth, mode).toBe(100_000);
      expect(y.roth_layers, mode).toMatchObject({ contributions_cents: 100_000, earnings_cents: 0, penalty_cents: 0 });
      expect(y.withdrawals['529'], mode).toBe(3_500_000);
    }
  });

  it('still draws free basis in its normal place, before a 529', () => {
    const plan529 = account({ uuid: '529', name: '529', tax_treatment: '529', balance_cents: 10_000_000 });
    const y = yearOf(projectRetirement(model({ people: [early], accounts: [rothIra({ roth_layers: layers({ contributions_cents: 5_000_000 }) }), plan529], spending })).years, 2027);
    expect(y.withdrawals.roth).toBe(3_600_000);
    expect(y.withdrawals['529']).toBe(0);
  });

  it('keeps a 401(k) the rule of 55 frees before penalized Roth earnings', () => {
    const leftAt56 = person({ birth_date: '1970-01-15', retirement_age_months: 56 * 12 });
    const k401 = account({ uuid: 'k401', name: '401(k)', tax_treatment: 'traditional', balance_cents: 10_000_000, contribution_limit: 'workplace' });
    const y = yearOf(projectRetirement(model({ people: [leftAt56], accounts: [rothIra({ roth_layers: layers() }), k401], spending })).years, 2027);
    expect(y.withdrawals.traditional).toBeGreaterThan(0);
    expect(y.withdrawals.roth).toBe(0);
    expect(y.tax.early_withdrawal_penalty_cents).toBe(0);
  });
});

describe('a Roth 401(k), pro rata', () => {
  const roth401k = (over: Partial<RetirementModelAccount> = {}) =>
    account({ uuid: 'roth401k', name: 'Roth 401(k)', tax_treatment: 'roth', balance_cents: 10_000_000, contribution_limit: 'workplace', roth_layers: layers({ ordering: 'pro_rata', contributions_cents: 4_000_000 }), ...over });

  it('takes basis and earnings in proportion: 40% basis, 60% earnings at 15% + 10%', () => {
    const y2027 = yearOf(projectRetirement(model({ people: [early], accounts: [roth401k()], spending })).years, 2027);
    // The whole take at 0.6 × 25% = 15%: a gross of 36,000 / 0.85; 40% of it basis.
    expect(y2027.withdrawals.roth).toBe(4_235_294);
    expect(y2027.roth_layers).toEqual({ contributions_cents: 1_694_118, conversions_cents: 0, earnings_cents: 2_541_176, taxable_earnings_cents: 2_541_176, penalty_cents: 254_118 });
    expect(y2027.taxes_cents).toBe(635_294);
  });

  it('frees its Roth money from the 10% by the rule of 55, but not an IRA’s', () => {
    // Retired at 56 in 2026, in the year they turned 56: the rule of 55 applies to a workplace plan.
    const leftAt56 = person({ birth_date: '1970-01-15', retirement_age_months: 56 * 12 });
    const y2027 = yearOf(projectRetirement(model({ people: [leftAt56], accounts: [roth401k()], spending })).years, 2027);
    // The earnings' 15% only: 0.6 × 15% = 9%, a gross of 36,000 / 0.91.
    expect(y2027.withdrawals.roth).toBe(3_956_044);
    expect(y2027.roth_layers?.penalty_cents).toBe(0);
    expect(y2027.roth_layers?.taxable_earnings_cents).toBeGreaterThan(0);
    const ira = yearOf(projectRetirement(model({ people: [leftAt56], accounts: [roth401k({ contribution_limit: 'ira', rule_of_55: false })], spending })).years, 2027);
    expect(ira.roth_layers?.penalty_cents).toBeGreaterThan(0);
  });

  it('never charges a 457(b)’s Roth money the 10%', () => {
    const y2027 = yearOf(projectRetirement(model({ people: [early], accounts: [roth401k({ early_withdrawal_exempt: true })], spending })).years, 2027);
    expect(y2027.roth_layers?.penalty_cents).toBe(0);
    expect(y2027.withdrawals.roth).toBe(3_956_044);
  });
});

describe('new Roth contributions', () => {
  it('add to the contributions, which come out first', () => {
    // Works through 2027 on $45,000 a year, paying $5,000 into the Roth IRA: the year's need is more than the pay.
    const worker = person({ birth_date: '1980-01-15', retirement_age_months: 60 * 12, annual_salary_cents: 4_500_000 });
    const y2027 = yearOf(
      projectRetirement(model({ people: [worker], accounts: [rothIra({ annual_contribution_cents: 500_000, roth_layers: layers() })], spending })).years,
      2027,
    );
    // The pay after tax and payroll tax less 36,000 spent and 5,000 paid in is short by more than
    // the 5,000: the contribution just made comes out first, free, then earnings.
    expect(y2027.contributions_cents).toBe(500_000);
    expect(y2027.withdrawals.roth).toBeGreaterThan(500_000);
    expect(y2027.roth_layers).toMatchObject({ contributions_cents: 500_000, earnings_cents: y2027.withdrawals.roth - 500_000 });
  });
});

describe('the flat mode’s proportional order', () => {
  it('takes no more than the year needs from a Roth IRA whose contributions come out first', () => {
    const ira = account({ uuid: 'ira', name: 'IRA', tax_treatment: 'traditional', balance_cents: 30_000_000, contribution_limit: 'ira', rule_of_55: false });
    const roth = rothIra({ balance_cents: 40_000_000, roth_layers: layers({ contributions_cents: 8_000_000 }) });
    const savings = account({ uuid: 'cash', name: 'Savings', tax_treatment: 'cash', balance_cents: 0 });
    const years = projectRetirement(model({ people: [person({ birth_date: '1983-01-15' })], accounts: [ira, roth, savings], spending, settings: { withdrawal_order: 'proportional' } })).years;
    const y2027 = yearOf(years, 2027);
    expect(y2027.shortfall_cents).toBe(0);
    // A few cents of rounding at most are saved: not the over-take an average rate gave.
    expect(y2027.balances.cash).toBeLessThan(100);
  });
});

describe('in the federal tax mode', () => {
  it('counts the 10% on a young conversion in the year’s early-withdrawal tax, and no income tax on it', () => {
    const y2027 = yearOf(
      projectRetirement(federalModel({ people: [early], accounts: [rothIra({ roth_layers: layers({ conversions: [{ tax_year: 2026, cents: 10_000_000 }] }) })], spending })).years,
      2027,
    );
    expect(y2027.roth_layers?.penalty_cents).toBe(400_000);
    expect(y2027.tax.early_withdrawal_penalty_cents).toBe(400_000);
    expect(y2027.tax.federal_ordinary_cents).toBe(0);
    expect(y2027.withdrawals.roth).toBe(4_000_000);
  });

  it('taxes unqualified earnings as ordinary income', () => {
    const y2027 = yearOf(projectRetirement(federalModel({ people: [early], accounts: [rothIra({ roth_layers: layers() })], spending })).years, 2027);
    expect(y2027.roth_layers?.taxable_earnings_cents).toBe(y2027.withdrawals.roth);
    expect(y2027.tax.federal_ordinary_cents).toBeGreaterThan(0);
    expect(y2027.tax.early_withdrawal_penalty_cents).toBe(Math.round(y2027.withdrawals.roth * 0.1));
  });
});

describe('without layers', () => {
  const plain = rothIra();

  it('projects exactly as before: all of it free, no breakdown', () => {
    const before = projectRetirement(model({ people: [early], accounts: [plain], spending }));
    const nulled = projectRetirement(model({ people: [early], accounts: [{ ...plain, roth_layers: null }], spending }));
    expect(nulled).toEqual(before);
    expect(yearOf(before.years, 2027).withdrawals.roth).toBe(3_600_000);
    expect(yearOf(before.years, 2027).taxes_cents).toBe(0);
    expect(before.years.every((y) => y.roth_layers === undefined)).toBe(true);
  });

  it('says the plan takes Roth money before 59½ with no basis recorded (ROTH_BASIS_MISSING)', () => {
    const warning = retirementModelWarnings(model({ people: [early], accounts: [plain], spending })).find((w) => w.code === 'ROTH_BASIS_MISSING');
    expect(warning?.account_uuid).toBe('roth');
    expect(retirementModelWarnings(model({ people: [early], accounts: [rothIra({ roth_layers: layers({ contributions_cents: 1 }) })], spending })).some((w) => w.code === 'ROTH_BASIS_MISSING')).toBe(false);
    // Past 59½: nothing to say.
    expect(retirementModelWarnings(model({ people: [person({ birth_date: '1950-01-15' })], accounts: [plain], spending })).some((w) => w.code === 'ROTH_BASIS_MISSING')).toBe(false);
  });

  it('says an account has deposits with no source (ROTH_UNTAGGED)', () => {
    const warnings = retirementModelWarnings(model({ people: [early], accounts: [rothIra({ untagged_transactions: { count: 3, cents: 150_000 } })], spending }));
    expect(warnings.find((w) => w.code === 'ROTH_UNTAGGED')?.message).toMatch(/3 deposits and withdrawals \(\$1,500\)/);
  });
});
