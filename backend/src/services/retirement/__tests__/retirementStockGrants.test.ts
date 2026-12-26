import { describe, expect, it } from 'vitest';
import {
  KEPT_STOCK_UUID,
  accountsAfterDrops,
  assumedForYou,
  modelTiming,
  plannedVests,
  projectRetirement,
  projectionAnswer,
  retirementModelWarnings,
  retirementPlanSettingsPatchSchema,
  stockVestPlan,
  withAllStockGrants,
  withNoStockGrants,
  type ProjectionYear,
  type RetirementModel,
  type RetirementModelSingleStock,
  type RetirementModelStockGrants,
  type RetirementModelStockPrice,
  type RetirementPlanSettingsPatch,
} from '@nuggets/shared';
import { account, federalModel, model, person, projectionAnswer as answerOf, spendingItem } from './retirementFixtures.js';

/** Stock grants (RSUs) and a layoff in a plan. Two people at two employers, each with its own stock. Made-up figures. */

const ALEX = '01a00000-0000-7000-8000-00000000000a';
const SAM = '01a00000-0000-7000-8000-00000000000b';
const ACME = '01a00000-0000-7000-8000-0000000000c1';
const GLOBEX = '01a00000-0000-7000-8000-0000000000c2';

const price = (latest: number, median: number, average: number): RetirementModelStockPrice => ({ latest_cents: latest, latest_date: '2026-12-31', median_cents: median, average_cents: average, closes: 250, since: '2025-12-31' });

/** ACME: $50 today, $40 in the middle of the year, $42 on average. GLOBEX: $20, $30 and $25. */
const grants = (over: Partial<RetirementModelStockGrants> = {}): RetirementModelStockGrants => ({
  securities: [
    { uuid: ACME, ticker: 'ACME', name: 'Acme', price: price(5_000, 4_000, 4_200) },
    { uuid: GLOBEX, ticker: 'GLBX', name: 'Globex', price: price(2_000, 3_000, 2_500) },
  ],
  vests: [
    { person_uuid: ALEX, security_uuid: ACME, vest_date: '2027-05-15', shares: 100 },
    { person_uuid: SAM, security_uuid: GLOBEX, vest_date: '2027-08-20', shares: 50 },
    { person_uuid: ALEX, security_uuid: ACME, vest_date: '2028-05-15', shares: 100 },
  ],
  ...over,
});

/** What the accounts hold of one of the stocks (or of one nobody was granted). */
const held = (uuid: string, ticker: string, holdings: RetirementModelSingleStock['holdings']): RetirementModelSingleStock => ({ uuid, ticker, name: ticker, volatility_percent: null, holdings });

const alex = (over = {}) => person({ uuid: ALEX, birth_date: '1980-01-10', retirement_age_months: 60 * 12, annual_salary_cents: 12_000_000, planning_age_years: 90, ...over });
const sam = (over = {}) => person({ uuid: SAM, name: 'Sam', relationship: 'spouse', birth_date: '1981-01-10', retirement_age_months: 60 * 12, annual_salary_cents: 6_000_000, planning_age_years: 90, ...over });

const household = (settings: RetirementPlanSettingsPatch = {}, over: Partial<Omit<RetirementModel, 'settings'>> = {}): RetirementModel =>
  model({ people: [alex(), sam()], accounts: [account({ uuid: 'cash' })], stock_grants: grants(), ...over, settings });

const yearOf = (m: RetirementModel, year: number): ProjectionYear => {
  const row = projectRetirement(m).years.find((y) => y.year === year);
  if (!row) throw new Error(`no ${year}`);
  return row;
};
const leftOut = (m: RetirementModel) => stockVestPlan(m, modelTiming(m)).map((row) => row.left_out);
const counted = (m: RetirementModel) => plannedVests(m, modelTiming(m)).map((vest) => vest.cents);

describe('stock grants in a plan', () => {
  it('counts none by default: the plan is as if there were no grants', () => {
    const { stock_grants: _none, ...without } = household();
    expect(projectRetirement(household())).toEqual(projectRetirement(without));
    expect(leftOut(household())).toEqual(['not_counted', 'not_counted', 'not_counted']);
  });

  it('counts a vest as wages in its year, at the lower of the median and today, for each person and stock', () => {
    const m = household({ stock_grants: { count: 'all' } });
    // 100 ACME at $40 and 50 GLOBEX at $20, then 100 ACME again.
    expect(counted(m)).toEqual([400_000, 100_000, 400_000]);
    const first = yearOf(m, 2027);
    expect(first.income).toMatchObject({ salary_cents: 18_000_000, stock_vests_cents: 500_000, total_cents: 18_500_000 });
    // The flat salary rate, 22%, on the salary and the vests.
    expect(first.taxes_cents).toBe(4_070_000);
    expect(yearOf(m, 2028).income.stock_vests_cents).toBe(400_000);
    expect(yearOf(m, 2029).income).not.toHaveProperty('stock_vests_cents');
  });

  it('prices a share as the settings say, one’s own price by stock and the default for a stock without one', () => {
    const at = (stock_grants: RetirementPlanSettingsPatch['stock_grants']) => counted(household({ stock_grants: { count: 'all', ...stock_grants } })).slice(0, 2);
    expect(at({ price: 'median' })).toEqual([400_000, 150_000]);
    expect(at({ price: 'average' })).toEqual([420_000, 125_000]);
    expect(at({ price: 'today' })).toEqual([500_000, 100_000]);
    expect(at({ price: 'own', own_prices: { [ACME]: '10.5' } })).toEqual([105_000, 100_000]);
  });

  it('counts vests until a date, and none after a last day, a retirement or a layoff', () => {
    expect(leftOut(household({ stock_grants: { count: 'until', count_until: '2027-05-15' } }))).toEqual([null, 'after_date', 'after_date']);
    // The last day is one person's: the other's vests go on.
    expect(leftOut(household({ stock_grants: { count: 'all', last_days: { [ALEX]: '2027-05-14' } } }))).toEqual(['after_last_day', null, 'after_last_day']);
    expect(leftOut(household({ stock_grants: { count: 'all' } }, { people: [alex({ retirement_age_months: 48 * 12 }), sam()] }))).toEqual([null, null, 'after_last_day']);
    expect(leftOut(household({ stock_grants: { count: 'all' }, layoff: { enabled: true, person_uuid: ALEX, last_day: '2027-05-15' } }))).toEqual([null, null, 'after_last_day']);
  });

  it('puts the money of sold vests with the year’s surplus, and of kept ones, less the withholding, in stock', () => {
    const saved = (after_vest: 'sell' | 'keep') => yearOf(household({ stock_grants: { count: 'all', after_vest } }), 2027).balances;
    const sold = saved('sell');
    const kept = saved('keep');
    expect(sold.taxable).toBe(0);
    // $5,000 less 23.45%, grown a year at the stock return: more than was put in, less than 10% more.
    expect(kept.taxable).toBeGreaterThan(382_750);
    expect(kept.taxable).toBeLessThan(382_750 * 1.1);
    expect(sold.cash - kept.cash).toBe(382_750);
    expect(KEPT_STOCK_UUID).toBe('kept-stock');
  });

  it('takes a fall in one stock off its shares, held and to vest, the gain first', () => {
    const m = household(
      { stock_grants: { count: 'all', price_drops: { [ACME]: 50 } } },
      {
        accounts: [
          account({ uuid: 'brokerage', tax_treatment: 'taxable', balance_cents: 1_000_000, gains_fraction: 0.4 }),
          account({ uuid: 'ira', tax_treatment: 'roth', balance_cents: 300_000 }),
        ],
        single_stocks: [held(ACME, 'ACME', [{ account_uuid: 'brokerage', value_cents: 400_000 }]), held(GLOBEX, 'GLBX', [{ account_uuid: 'brokerage', value_cents: 600_000 }])],
      },
    );
    expect(counted(m)).toEqual([200_000, 100_000, 200_000]);
    const [brokerage, ira] = accountsAfterDrops(m);
    // $2,000 off, all of it gain: $2,000 of $8,000 is left as gain.
    expect(brokerage).toMatchObject({ balance_cents: 800_000, gains_fraction: 0.25 });
    expect(ira).toMatchObject({ balance_cents: 300_000 });
  });

  it('never takes an account below zero for a fall', () => {
    const m = household(
      { stock_grants: { price_drops: { [ACME]: 100 } } },
      { accounts: [account({ uuid: 'margin', tax_treatment: 'taxable', balance_cents: 100_000, gains_fraction: 0.5 })], single_stocks: [held(ACME, 'ACME', [{ account_uuid: 'margin', value_cents: 400_000 }])] },
    );
    expect(accountsAfterDrops(m)[0]).toMatchObject({ balance_cents: 0, gains_fraction: 0 });
  });

  it('takes a fall in a stock that is held but was never granted, with no grant recorded', () => {
    const { stock_grants: _none, ...m } = household(
      { stock_grants: { price_drops: { bought: 25 } } },
      { accounts: [account({ uuid: 'ira', tax_treatment: 'roth', balance_cents: 1_000_000 })], single_stocks: [held('bought', 'BUY', [{ account_uuid: 'ira', value_cents: 400_000 }])] },
    );
    expect(accountsAfterDrops(m)[0]).toMatchObject({ balance_cents: 900_000 });
  });

  it('taxes a vest whole in a part first year: payroll tax on the vest itself, not on a year of them', () => {
    const at = (count: 'none' | 'all') =>
      yearOf(
        federalModel({
          start_date: '2027-11-01',
          people: [alex()],
          stock_grants: grants({ vests: [{ person_uuid: ALEX, security_uuid: ACME, vest_date: '2027-11-15', shares: 100 }] }),
          settings: { stock_grants: { count } },
        }),
        2027,
      );
    // $4,000: 6.2% and 1.45%.
    expect(at('all').tax.payroll_cents - at('none').tax.payroll_cents).toBe(30_600);
  });

  it('answers with all of them, or none, whatever the plan counts', () => {
    const until = household({ stock_grants: { count: 'until', count_until: '2027-06-01' } });
    expect(counted(withAllStockGrants(until))).toHaveLength(3);
    expect(counted(withNoStockGrants(until))).toHaveLength(0);
    const answer = projectionAnswer(answerOf(until), 'summary');
    expect(answer.stock_grants).toMatchObject({ count: 'until', counted_total: '4000.00', with_all: { counted_total: '9000.00' } });
    expect(answer.stock_grants?.vests.map((v) => [v.ticker, v.counted])).toEqual([
      ['ACME', '4000.00'],
      ['GLBX', null],
      ['ACME', null],
    ]);
    expect(projectionAnswer(answerOf(household({}, { stock_grants: undefined })), 'summary').stock_grants).toBeNull();
  });

  it('warns of a stock without a price and of someone not working, only when the plan counts vests', () => {
    const codes = (m: RetirementModel) => retirementModelWarnings(m).map((w) => w.code).filter((code) => code.startsWith('STOCK_'));
    const over = { people: [alex(), sam({ retirement_age_months: null })], stock_grants: grants({ securities: [{ uuid: ACME, ticker: 'ACME', name: 'Acme', price: null }, grants().securities[1]!] }) };
    expect(codes(household({}, over))).toEqual([]);
    expect(codes(household({ stock_grants: { count: 'all' } }, over))).toEqual(['STOCK_PRICE_MISSING', 'STOCK_GRANTS_NOT_WORKING']);
    // A private company's stock, priced by hand.
    expect(codes(household({ stock_grants: { count: 'all', price: 'own', own_prices: { [ACME]: '12' } } }, over))).toEqual(['STOCK_GRANTS_NOT_WORKING']);
  });

  it('says among the assumptions that they aren’t counted', () => {
    const keys = (m: RetirementModel) => assumedForYou(answerOf(m)).map((item) => item.key);
    expect(keys(household())).toContain('stock_grants');
    expect(keys(household({ stock_grants: { count: 'all' } }))).not.toContain('stock_grants');
    expect(keys(household({}, { stock_grants: undefined }))).not.toContain('stock_grants');
  });
});

describe('a layoff in a plan', () => {
  const laidOff = (layoff: RetirementPlanSettingsPatch['layoff'], over: Partial<Omit<RetirementModel, 'settings'>> = {}) =>
    household({ layoff: { enabled: true, person_uuid: ALEX, last_day: '2027-03-31', months_without_pay: 3, ...layoff } }, over);

  it('stops the pay after the last day, pays the severance, and starts the next job’s after the gap', () => {
    // Alex: 3 months of $120,000, a $10,000 severance, then 6 months of $60,000. Sam works on.
    const m = laidOff({ severance: '10000', next_salary: '60000' });
    expect(yearOf(m, 2027).income.salary_cents).toBe(3_000_000 + 1_000_000 + 3_000_000 + 6_000_000);
    expect(yearOf(m, 2028).income.salary_cents).toBe(12_000_000);
  });

  it('takes the same salary, or no next job at all', () => {
    expect(yearOf(laidOff({ next_salary: null }), 2027).income.salary_cents).toBe(9_000_000 + 6_000_000);
    expect(yearOf(laidOff({ next_salary: '0' }), 2028).income.salary_cents).toBe(6_000_000);
  });

  it('pays the severance of someone laid off as they retire', () => {
    // Alex retires at 48, in January 2028, and is laid off on the last day of 2027.
    const people = [alex({ retirement_age_months: 48 * 12 }), sam()];
    const pay = (m: RetirementModel) => yearOf(m, 2027).income.salary_cents + yearOf(m, 2028).income.salary_cents;
    expect(pay(laidOff({ last_day: '2027-12-31', severance: '10000', next_salary: '0' }, { people })) - pay(household({}, { people }))).toBe(1_000_000);
  });

  it('is nothing while it is off, or without a person or a day', () => {
    const as = projectRetirement(household());
    expect(projectRetirement(laidOff({ enabled: false }))).toEqual(as);
    expect(projectRetirement(laidOff({ last_day: null }))).toEqual(as);
    expect(projectRetirement(laidOff({ person_uuid: null }))).toEqual(as);
  });

  it('ends the contributions of the person laid off for good, and nobody else’s', () => {
    const accounts = [
      account({ uuid: 'cash' }),
      account({ uuid: 'alex-401k', tax_treatment: 'traditional', owner_person_uuid: ALEX, annual_contribution_cents: 1_200_000 }),
      account({ uuid: 'sam-401k', tax_treatment: 'traditional', owner_person_uuid: SAM, annual_contribution_cents: 600_000 }),
    ];
    const m = laidOff({ next_salary: null }, { accounts });
    expect(yearOf(m, 2027).contributions_cents).toBe(300_000 + 600_000);
    expect(yearOf(m, 2028).contributions_cents).toBe(600_000);
  });

  it('buys healthcare for the months without a job, for them, and the family only when nobody else works', () => {
    const cover = { healthcare: { pre65_monthly_cents: 100_000, medicare_monthly_cents: 0 } };
    const of = (people: RetirementModel['people']) => yearOf(laidOff({}, { people }), 2027).spending.healthcare_cents;
    expect(of([alex(cover), sam(cover)])).toBe(300_000);
    expect(of([alex(cover), sam({ ...cover, retirement_age_months: null, annual_salary_cents: 0 })])).toBe(600_000);
  });

  it('credits Social Security with the pay the person has, not the one they lost', () => {
    const ss_earnings = { statement_date: '2026-06-01', fra_estimate_cents: null, earnings: Array.from({ length: 20 }, (_, i) => ({ year: 2006 + i, cents: 8_000_000 })) };
    const people = [alex({ ss_earnings }), sam()];
    const benefit = (m: RetirementModel) => yearOf(m, 2060).income.social_security_cents;
    const as = benefit(household({}, { people }));
    const lower = benefit(laidOff({ next_salary: '30000' }, { people }));
    const none = benefit(laidOff({ next_salary: '0' }, { people }));
    expect(none).toBeGreaterThan(0);
    expect(lower).toBeGreaterThan(none);
    expect(as).toBeGreaterThan(lower);
  });

  it('lowers the plan’s chances: less is left at the end', () => {
    const over = { spending: [spendingItem({ monthly_cents: 100_000 })] };
    const end = (m: RetirementModel) => projectRetirement(m).summary.ending_balance_cents;
    expect(end(laidOff({}, over))).toBeLessThan(end(household({}, over)));
  });
});

describe('the settings of both', () => {
  const problem = (patch: unknown) => !retirementPlanSettingsPatchSchema.safeParse(patch).success;
  it('takes what the page sends, and refuses a bad day, price, fall or key', () => {
    expect(problem({ stock_grants: { count: 'until', count_until: '2028-12-31', last_days: { [ALEX]: '2027-06-30' }, price: 'own', own_prices: { [ACME]: '12.3456' }, price_drops: { [ACME]: 40 } } })).toBe(false);
    expect(problem({ layoff: { enabled: true, person_uuid: ALEX, last_day: '2027-06-30', severance: '1000.00', months_without_pay: 6, next_salary: null } })).toBe(false);
    expect(problem({ stock_grants: { count_until: '2028-02-30' } })).toBe(true);
    expect(problem({ stock_grants: { own_prices: { [ACME]: '0' } } })).toBe(true);
    expect(problem({ stock_grants: { own_prices: { acme: '10' } } })).toBe(true);
    expect(problem({ stock_grants: { price_drops: { [ACME]: 101 } } })).toBe(true);
    expect(problem({ layoff: { severance: '-5' } })).toBe(true);
    expect(problem({ layoff: { pay: 1 } })).toBe(true);
  });
});
