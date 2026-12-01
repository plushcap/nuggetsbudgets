import { describe, it, expect } from 'vitest';
import { PAYCHECK_COUNTS_AS, countsAsFor, type PaycheckCategoryTree, type PaycheckCountsAs } from '@nuggets/shared';
import { COUNTS_AS_KIND, COUNTS_AS_LABELS, countsAsByKind, startingCategories } from '../paychecks';

/** A tree of one group holding categories that count as `values`, each its own uuid. */
const treeOf = (values: readonly (PaycheckCountsAs | null)[]): PaycheckCategoryTree =>
  ({ groups: [{ uuid: 'group', categories: values.map((counts_as, i) => ({ uuid: `category-${i}`, counts_as })) }] }) as unknown as PaycheckCategoryTree;

describe('what a paycheck category counts as, in the categories dialog', () => {
  it('names every meaning, and lists each under a heading', () => {
    for (const value of PAYCHECK_COUNTS_AS) {
      expect(COUNTS_AS_LABELS[value], value).toBeTruthy();
      expect(COUNTS_AS_KIND[value], value).toBeTruthy();
    }
  });

  it('lists the choices of a group that comes off net pay under their headings, the kinds before the broad value', () => {
    const grouped = countsAsByKind(countsAsFor('comes_off_net'));
    expect(grouped.map((g) => g.kind)).toEqual(['Income taxes', 'Payroll taxes', 'Retirement', 'Health & benefits']);
    expect(grouped[0]?.choices).toEqual(['federal_income_tax', 'state_income_tax', 'local_income_tax', 'income_tax']);
    expect(grouped[1]?.choices).toEqual(['social_security_tax', 'medicare_tax', 'state_disability_tax', 'payroll_tax']);
    expect(grouped[3]?.choices).toEqual(['hsa_contribution', 'health_fsa_contribution', 'dependent_care_fsa_contribution', 'fsa_contribution', 'health_premium']);
    // Every choice is listed once.
    expect(grouped.flatMap((g) => g.choices).sort()).toEqual([...countsAsFor('comes_off_net')].sort());
  });

  it('leaves out a heading with no choices', () => {
    expect(countsAsByKind(countsAsFor('adds_to_gross')).map((g) => g.kind)).toEqual(['Pay']);
    expect(countsAsByKind(countsAsFor('no_effect')).map((g) => g.kind)).toEqual(['Paid by the employer']);
  });
});

describe('the categories a new paycheck starts with', () => {
  it('starts with regular pay and federal income tax', () => {
    expect(startingCategories(treeOf(['medicare_tax', 'federal_income_tax', 'regular_pay', 'income_tax']))).toEqual(['category-2', 'category-1']);
  });

  it('takes income tax of any kind where the ledger has no federal income tax, else state, else local', () => {
    expect(startingCategories(treeOf(['state_income_tax', 'income_tax', 'regular_pay']))).toEqual(['category-2', 'category-1']);
    expect(startingCategories(treeOf(['local_income_tax', 'state_income_tax', 'regular_pay']))).toEqual(['category-2', 'category-1']);
    expect(startingCategories(treeOf(['local_income_tax', 'regular_pay']))).toEqual(['category-1', 'category-0']);
  });

  it('leaves out what the ledger has none of', () => {
    expect(startingCategories(treeOf(['medicare_tax', null]))).toEqual([]);
    expect(startingCategories(undefined)).toEqual([]);
  });
});
