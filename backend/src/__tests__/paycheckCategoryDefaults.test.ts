import { describe, it, expect } from 'vitest';
import {
  PAYCHECK_CATEGORY_DEFAULTS,
  PAYCHECK_COUNTS_AS,
  PAYCHECK_COUNTS_AS_EFFECT,
  PAYCHECK_DEFERRAL_COUNTS_AS,
  PAYCHECK_EFFECTS,
  countsAsFor,
  fixedTreatment,
  paycheckTotals,
  paycheckTotalsMatch,
  treatmentAllowed,
} from '@nuggets/shared';
import { paycheckDefaultsSeedParameter } from '../services/paychecks/defaults.js';

/**
 * The default paycheck categories (@nuggets/shared paycheckCategoryDefaults.ts) keep the rules
 * every ledger's rows are held to, so seeding them never fails: each category's counts-as fits
 * its group's effect, a treatment only where the group comes off net pay and the one its
 * counts-as fixes; names unique among siblings; keys unique and without digits (a key's name
 * holding a code with digits reads to the secret scan as a credential). And the behaviour lists
 * they are checked by: every counts-as fits one effect, and the totals' arithmetic by effect.
 */
describe('the default paycheck categories', () => {
  const categories = PAYCHECK_CATEGORY_DEFAULTS.flatMap((group) => group.categories.map((category) => ({ ...category, group })));

  it('have unique keys, without digits, and unique names among their siblings', () => {
    const keys = [...PAYCHECK_CATEGORY_DEFAULTS.map((g) => g.default_key), ...categories.map((c) => c.default_key)];
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key, key).toMatch(/^[a-z_]+$/);
    const groupNames = PAYCHECK_CATEGORY_DEFAULTS.map((g) => g.name.toLowerCase());
    expect(new Set(groupNames).size).toBe(groupNames.length);
    for (const group of PAYCHECK_CATEGORY_DEFAULTS) {
      const names = group.categories.map((c) => c.name.toLowerCase());
      expect(new Set(names).size, group.name).toBe(names.length);
      for (const name of [group.name, ...group.categories.map((c) => c.name)]) expect(name.length).toBeLessThanOrEqual(100);
    }
  });

  it('fit their groups: counts-as to the effect, a treatment only off net pay, and the one counts-as fixes', () => {
    for (const { default_key, counts_as, tax_treatment, group } of categories) {
      if (counts_as !== null) expect(PAYCHECK_COUNTS_AS_EFFECT[counts_as], default_key).toBe(group.effect);
      if (tax_treatment !== null) expect(treatmentAllowed(group.effect), default_key).toBe(true);
      const fixed = fixedTreatment(counts_as);
      if (fixed !== undefined) expect(tax_treatment, default_key).toBe(fixed);
    }
  });

  it('have a category for each meaning the retirement plan reads', () => {
    const meanings = new Set(categories.map((c) => c.counts_as));
    for (const value of ['regular_pay', 'irregular_pay', 'commission_pay', 'employer_retirement_match', 'health_premium', ...PAYCHECK_DEFERRAL_COUNTS_AS] as const) {
      expect(meanings.has(value), value).toBe(true);
    }
  });

  it('are what a new ledger is seeded with', () => {
    expect(JSON.parse(paycheckDefaultsSeedParameter())).toEqual(PAYCHECK_CATEGORY_DEFAULTS);
  });
});

describe('what a paycheck category counts as', () => {
  it('fits one effect each, and every value is one of the list', () => {
    expect(Object.keys(PAYCHECK_COUNTS_AS_EFFECT).sort()).toEqual([...PAYCHECK_COUNTS_AS].sort());
    expect(PAYCHECK_EFFECTS.flatMap((effect) => countsAsFor(effect)).sort()).toEqual([...PAYCHECK_COUNTS_AS].sort());
    expect(countsAsFor('adds_to_gross')).toEqual(['regular_pay', 'irregular_pay', 'commission_pay', 'stock_vest_pay']);
    expect(countsAsFor('no_effect')).toEqual(['employer_retirement_match', 'employer_hsa_contribution']);
  });

  it('fixes the treatment of taxes (none), Roth and after-tax deferrals, a loan repayment, pre-tax deferrals, HSA and FSA contributions', () => {
    expect(fixedTreatment('income_tax')).toBeNull();
    expect(fixedTreatment('payroll_tax')).toBeNull();
    expect(fixedTreatment('roth_retirement_deferral')).toBe('after_tax');
    expect(fixedTreatment('after_tax_retirement_deferral')).toBe('after_tax');
    expect(fixedTreatment('retirement_loan_repayment')).toBe('after_tax');
    expect(fixedTreatment('pretax_retirement_deferral')).toBe('pre_tax');
    expect(fixedTreatment('hsa_contribution')).toBe('pre_tax');
    expect(fixedTreatment('fsa_contribution')).toBe('pre_tax');
    for (const free of ['health_premium', 'regular_pay', 'employer_retirement_match'] as const) expect(fixedTreatment(free)).toBeUndefined();
    expect(fixedTreatment(null)).toBeUndefined();
  });
});

describe('a paycheck’s totals', () => {
  it('are gross pay from what adds to it, net pay from gross less what comes off it, and nothing of what has no effect', () => {
    const items = [
      { effect: 'adds_to_gross', amount: '1000.10' },
      { effect: 'adds_to_gross', amount: 99.9 },
      { effect: 'comes_off_net', amount: '-250.05' },
      { effect: 'no_effect', amount: '75.00' },
    ] as const;
    expect(paycheckTotals(items)).toEqual({ effectCents: { adds_to_gross: 110_000, comes_off_net: -25_005, no_effect: 7_500 }, grossCents: 110_000, netCents: 84_995 });
    expect(paycheckTotalsMatch({ gross_pay: '1100.00', net_pay: 849.95 }, items)).toBe(true);
    expect(paycheckTotalsMatch({ gross_pay: '1100.00', net_pay: 924.95 }, items)).toBe(false);
  });
});
