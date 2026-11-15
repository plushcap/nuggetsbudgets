import { describe, it, expect } from 'vitest';
import { buyEventConfig, corporateActionConfig, dividendEventConfig, feeEventConfig, priceConfig, sellEventConfig } from '../investmentEventConfigs';
import { ACCOUNT_LEVEL_FEE } from '../../../types/forms';

const SECURITY = '0190a6f2-7c1e-7b3a-9f00-000000000001';
const ACCOUNT = '0190a6f2-7c1e-7b3a-9f00-000000000002';

// A position's Buy, Sell and Dividend links carry its security, and its account when it has one.
describe('an event form opened from a position', () => {
  for (const config of [buyEventConfig, sellEventConfig, dividendEventConfig]) {
    it(`${config.id}: starts with the security and account the address names`, () => {
      const values = config.defaults(new URLSearchParams(`security=${SECURITY}&account=${ACCOUNT}`));
      expect(values.security_uuid).toBe(SECURITY);
      expect(values.account_uuid).toBe(ACCOUNT);
    });

    it(`${config.id}: takes the security alone, leaving the account to choose`, () => {
      const values = config.defaults(new URLSearchParams(`security=${SECURITY}`));
      expect(values.security_uuid).toBe(SECURITY);
      expect(values.account_uuid).toBe('');
    });

    it(`${config.id}: chooses nothing without them`, () => {
      const values = config.defaults(new URLSearchParams());
      expect(values.security_uuid).toBe('');
      expect(values.account_uuid).toBe('');
    });
  }
});

// The event-type tabs keep the address's query string, and each form keeps its account and
// security there: the next type's form starts with what the last one had.
describe('an event form opened from another event type', () => {
  const carried = new URLSearchParams(`security=${SECURITY}&account=${ACCOUNT}`);

  it('fee: takes the account, and stays a fee on the account as a whole', () => {
    const values = feeEventConfig.defaults(carried);
    expect(values.account_uuid).toBe(ACCOUNT);
    expect(values.security_uuid).toBe(ACCOUNT_LEVEL_FEE);
    expect(feeEventConfig.defaults(new URLSearchParams()).account_uuid).toBe('');
  });

  it('price and corporate action: take the security', () => {
    expect(priceConfig.defaults(carried).security_uuid).toBe(SECURITY);
    expect(corporateActionConfig.defaults(carried).security_uuid).toBe(SECURITY);
    expect(corporateActionConfig.defaults(new URLSearchParams()).security_uuid).toBe('');
  });

  it('each form names for the address only the choices it has', () => {
    const both = { account: ACCOUNT, security: SECURITY };
    expect(buyEventConfig.address?.(buyEventConfig.defaults(carried))).toEqual(both);
    expect(sellEventConfig.address?.(sellEventConfig.defaults(carried))).toEqual(both);
    expect(dividendEventConfig.address?.(dividendEventConfig.defaults(carried))).toEqual(both);
    // A fee's own security (often none) isn't the one a buy or a price is for.
    expect(feeEventConfig.address?.(feeEventConfig.defaults(carried))).toEqual({ account: ACCOUNT });
    expect(priceConfig.address?.(priceConfig.defaults(carried))).toEqual({ security: SECURITY });
    expect(corporateActionConfig.address?.(corporateActionConfig.defaults(carried))).toEqual({ security: SECURITY });
  });
});
