import { describe, it, expect } from 'vitest';
import { accountNumberTail, withAccountNumber } from '../accountNumber';

describe('accountNumberTail', () => {
  it('shows the last four characters behind two dots', () => {
    expect(accountNumberTail('1009')).toBe('••1009');
    expect(accountNumberTail('4111111111111009')).toBe('••1009');
    expect(accountNumberTail('1234-5678 9012')).toBe('••9012');
    expect(accountNumberTail('  77 ')).toBe('••77');
  });

  // Four characters, never half of one: an emoji is one, a zero-width space none.
  it('counts characters, and leaves out the invisible ones', () => {
    expect(accountNumberTail('😀😀1')).toBe('••😀😀1');
    expect(accountNumberTail('12 34\u200B56')).toBe('••3456');
  });

  it('is null without a number', () => {
    expect(accountNumberTail(null)).toBeNull();
    expect(accountNumberTail(undefined)).toBeNull();
    expect(accountNumberTail('')).toBeNull();
    expect(accountNumberTail(' - ')).toBeNull();
  });
});

describe('withAccountNumber', () => {
  it('puts the number after the name', () => {
    expect(withAccountNumber('Amex - Platinum', '1009')).toBe('Amex - Platinum ••1009');
  });

  it('leaves the name alone without a number', () => {
    expect(withAccountNumber('Cash tin', null)).toBe('Cash tin');
  });

  // Names written before the number was shown often end with it already.
  it("doesn't repeat the number a name already ends with", () => {
    expect(withAccountNumber('Amex - Platinum *1009', '1009')).toBe('Amex - Platinum *1009');
    expect(withAccountNumber('Amex (1009)', '3782-1009')).toBe('Amex (1009)');
    expect(withAccountNumber('Card ab12', 'AB12')).toBe('Card ab12');
  });

  // Only four characters standing on their own are the number: anything less is chance.
  it('shows it when the name only seems to end with it', () => {
    expect(withAccountNumber('BET - 911', '0911')).toBe('BET - 911 ••0911');
    expect(withAccountNumber('Card 21009', '1009')).toBe('Card 21009 ••1009');
    expect(withAccountNumber('Checking 2017', '7')).toBe('Checking 2017 ••7');
    expect(withAccountNumber('Route 77', '77')).toBe('Route 77 ••77');
  });
});
