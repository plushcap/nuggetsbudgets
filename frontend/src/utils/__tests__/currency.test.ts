import { describe, it, expect } from 'vitest';
import { amountCents, centsAmount } from '@nuggets/shared';
import { centsOf, centsToAmount, toCents } from '../currency';

describe('the cents helpers', () => {
  it('turn cents back into an amount with the shared centsAmount', () => {
    expect(centsToAmount).toBe(centsAmount);
    expect(centsToAmount(103031)).toBe(1030.31);
    expect(Object.is(centsToAmount(-0), 0)).toBe(true);
  });

  it('round an amount to whole cents', () => {
    expect(toCents(1030.31)).toBe(103031);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(-12.345)).toBe(-1234);
  });

  it("read the API's amounts as the shared amountCents does, but for infinity and -0", () => {
    for (const value of ['12.34', 12.34, '-0.05', '', 'soon', null, undefined, NaN]) {
      expect(centsOf(value)).toBe(amountCents(value));
    }
    // Where they part: centsOf keeps an infinite amount infinite, and never answers -0.
    expect(centsOf(Infinity)).toBe(Infinity);
    expect(amountCents(Infinity)).toBe(0);
    expect(Object.is(centsOf(-0), 0)).toBe(true);
    expect(Object.is(amountCents(-0), -0)).toBe(true);
  });
});
