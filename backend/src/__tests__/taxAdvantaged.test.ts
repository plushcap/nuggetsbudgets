import { describe, expect, it } from 'vitest';
import { TAX_ADVANTAGED_TREATMENTS, TAX_TREATMENTS, isTaxAdvantaged } from '@nuggets/shared';

// The one rule the investment reports read: whether a sale in an account owes capital-gains tax.
describe('isTaxAdvantaged', () => {
  it('counts traditional, roth, hsa, 529 and pension as tax-advantaged, and nothing else', () => {
    const advantaged = TAX_TREATMENTS.filter((treatment) => isTaxAdvantaged({ tax_treatment: treatment }));
    expect(advantaged).toEqual(['traditional', 'roth', 'hsa', '529', 'pension']);
    expect([...TAX_ADVANTAGED_TREATMENTS].sort()).toEqual([...advantaged].sort());
  });

  it('reads mixed, taxable, cash and none as taxable: mixed may hold after-tax money', () => {
    for (const treatment of ['mixed', 'taxable', 'cash', 'none'] as const) {
      expect(isTaxAdvantaged({ tax_treatment: treatment, account_type: 'investment', subtype: 'Roth IRA' }), treatment).toBe(false);
    }
  });

  it('uses the suggestion while no treatment is set', () => {
    expect(isTaxAdvantaged({ tax_treatment: null, type: 'Asset', account_type: 'investment', subtype: 'Roth IRA' })).toBe(true);
    expect(isTaxAdvantaged({ type: 'Asset', account_type: 'retirement', subtype: '401k' })).toBe(true);
    expect(isTaxAdvantaged({ tax_treatment: null, type: 'Asset', account_type: 'investment', subtype: 'HSA' })).toBe(true);
    expect(isTaxAdvantaged({ tax_treatment: null, type: 'Asset', account_type: 'investment', subtype: null })).toBe(false);
    expect(isTaxAdvantaged({ tax_treatment: null, type: 'Asset', account_type: 'investment', subtype: 'Stocks' })).toBe(false);
    expect(isTaxAdvantaged({ tax_treatment: null, type: 'Liability', account_type: 'credit_card' })).toBe(false);
  });

  it('lets a treatment the member set win over the suggestion', () => {
    expect(isTaxAdvantaged({ tax_treatment: 'taxable', account_type: 'investment', subtype: 'IRA' })).toBe(false);
    expect(isTaxAdvantaged({ tax_treatment: 'roth', account_type: 'investment', subtype: 'Stocks' })).toBe(true);
  });

  it('reads a stored value it does not know as taxable', () => {
    expect(isTaxAdvantaged({ tax_treatment: 'something-else', account_type: 'investment', subtype: 'IRA' })).toBe(false);
  });
});
