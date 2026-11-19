import { describe, expect, it } from 'vitest';
import { projectRetirement, type ModelTaxTreatment, type ProjectionYear, type RetirementModelAccount } from '@nuggets/shared';
import { account, federalModel, model, person, spendingItem } from './retirementFixtures.js';

/**
 * Properties of the projection with Roth layers, over generated plans in all four modes (flat and
 * federal, conventional and proportional): no balance ever goes below 0, a layered Roth bucket's
 * breakdown adds up to what it gave, and its 10% is at most 10% of what it gave. Made-up plans
 * from a fixed seed, so a failure repeats.
 */

let seed = 777;
const rnd = (): number => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const pick = <T,>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)] as T;

const generated = (mode: 'flat' | 'federal', order: 'conventional' | 'proportional') => {
  const people = [person({ uuid: 'p1', birth_date: pick(['1960-01-15', '1967-12-15', '1971-03-01', '1980-01-15']) })];
  const accounts: RetirementModelAccount[] = [];
  const others = 1 + Math.floor(rnd() * 4);
  for (let i = 0; i < others; i += 1) {
    accounts.push(
      account({ uuid: `a${i}`, name: `A${i}`, tax_treatment: pick<ModelTaxTreatment>(['traditional', 'taxable', 'cash', 'hsa', '529']), balance_cents: Math.floor(rnd() * 30_000_000), rule_of_55: rnd() < 0.3 }),
    );
  }
  const balance = Math.floor(rnd() * 20_000_000);
  accounts.splice(
    Math.floor(rnd() * (accounts.length + 1)),
    0,
    account({
      uuid: 'roth',
      name: 'Roth',
      tax_treatment: 'roth',
      balance_cents: balance,
      contribution_limit: 'ira',
      rule_of_55: false,
      roth_layers: {
        ordering: pick(['ira', 'pro_rata'] as const),
        first_tax_year: pick([2015, 2024]),
        contributions_cents: Math.floor(rnd() * balance),
        conversions: rnd() < 0.5 ? [{ tax_year: pick([2023, 2025, 2026]), cents: Math.floor((rnd() * balance) / 2), ...(rnd() < 0.5 ? {} : { taxable_cents: 0 }) }] : [],
      },
    }),
  );
  const make = mode === 'flat' ? model : federalModel;
  return make({ people, accounts, spending: [spendingItem({ monthly_cents: 100_000 + Math.floor(rnd() * 1_500_000) })], settings: { withdrawal_order: order } });
};

const problemsOf = (years: readonly ProjectionYear[]): string[] => {
  const problems: string[] = [];
  for (const y of years) {
    for (const [treatment, cents] of Object.entries(y.balances)) if (cents < 0) problems.push(`${y.year}: ${treatment} balance ${cents}`);
    const layers = y.roth_layers;
    if (!layers) continue;
    const parts = layers.contributions_cents + layers.conversions_cents + layers.earnings_cents;
    if (parts !== y.withdrawals.roth) problems.push(`${y.year}: layers ${parts} ≠ Roth withdrawals ${y.withdrawals.roth}`);
    if (layers.penalty_cents > Math.round(y.withdrawals.roth * 0.1) + 1) problems.push(`${y.year}: a 10% of ${layers.penalty_cents} on ${y.withdrawals.roth}`);
    if (layers.penalty_cents > y.tax.early_withdrawal_penalty_cents) problems.push(`${y.year}: the Roth's 10% above the year's`);
  }
  return problems;
};

describe('the projection with Roth layers, over generated plans', () => {
  for (const mode of ['flat', 'federal'] as const) {
    for (const order of ['conventional', 'proportional'] as const) {
      it(`keeps every balance at 0 or above and the layers adding up (${mode}, ${order})`, () => {
        seed = mode === 'flat' ? (order === 'conventional' ? 777 : 778) : order === 'conventional' ? 779 : 780;
        const failures: string[] = [];
        for (let n = 0; n < 60; n += 1) {
          const problems = problemsOf(projectRetirement(generated(mode, order)).years);
          if (problems.length > 0) failures.push(`plan ${n}: ${problems.slice(0, 3).join('; ')}`);
        }
        expect(failures).toEqual([]);
      });
    }
  }

  it('never overdraws a layered Roth IRA when its free part and its costly rest are both drawn (the review’s case)', () => {
    const roth = account({ uuid: 'roth', name: 'Roth IRA', tax_treatment: 'roth', balance_cents: 10_000_000, contribution_limit: 'ira', rule_of_55: false, roth_layers: { ordering: 'ira', first_tax_year: 2015, contributions_cents: 5_000_000, conversions: [] } });
    const ira = account({ uuid: 'trad', name: 'IRA', tax_treatment: 'traditional', balance_cents: 50_000_000, rule_of_55: false });
    const hsa = account({ uuid: 'hsa', name: 'HSA', tax_treatment: 'hsa', balance_cents: 50_000_000 });
    const years = projectRetirement(federalModel({ people: [person({ birth_date: '1980-01-15' })], accounts: [roth, ira, hsa], spending: [spendingItem({ monthly_cents: 1_500_000 })] })).years;
    const y = years.find((row) => row.year === 2027) as ProjectionYear;
    expect(y.withdrawals.roth).toBeLessThanOrEqual(10_000_000);
    expect(y.balances.roth).toBeGreaterThanOrEqual(0);
    expect(problemsOf(years)).toEqual([]);
  });
});
