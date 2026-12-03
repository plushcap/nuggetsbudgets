import { describe, it, expect } from 'vitest';
import {
  toCents, readCents, fitsAmount, invalidAmountAnswer, centsToAmount, centsToNumber, numericToCents, MAX_AMOUNT_CENTS,
} from '../money.js';
import { DECIMAL_TEXT_MAX_LENGTH, readDecimal } from '@nuggets/shared';

describe('money', () => {
  it('reads numbers and decimal strings as exact cents', () => {
    expect(toCents(45.67)).toBe(4567);
    expect(toCents(-45.67)).toBe(-4567);
    expect(toCents('-45.67')).toBe(-4567);
    expect(toCents('45.670')).toBe(4567);
    expect(toCents(' 12 ')).toBe(1200);
    expect(toCents('12.')).toBe(1200);
    expect(toCents('.5')).toBe(50);
    expect(toCents('+3.10')).toBe(310);
    expect(toCents('-0.00')).toBe(0);
    expect(Object.is(toCents(-0), 0)).toBe(true);
    // Amounts whose x100 isn't a whole number as a float still read exactly.
    expect(19.99 * 100).not.toBe(1999);
    expect(toCents(19.99)).toBe(1999);
    expect(toCents(0.29)).toBe(29);
    expect(toCents(1000.01)).toBe(100001);
  });

  it('refuses more than 2 decimals rather than rounding them', () => {
    expect(toCents(33.333)).toBeNull();
    expect(toCents('33.333')).toBeNull();
    expect(toCents(0.1 + 0.2)).toBeNull(); // 0.30000000000000004
    expect(toCents(1e-7)).toBeNull();
  });

  it('refuses what is not an amount or does not fit DECIMAL(12,2)', () => {
    for (const bad of [null, undefined, '', ' ', '.', '-', 'abc', '1,000.00', '1e2', NaN, Infinity, true, {}, []]) {
      expect(toCents(bad)).toBeNull();
    }
    expect(toCents('9999999999.99')).toBe(MAX_AMOUNT_CENTS);
    expect(toCents('-9999999999.99')).toBe(-MAX_AMOUNT_CENTS);
    expect(toCents('10000000000.00')).toBeNull();
    expect(toCents(1e21)).toBeNull();
  });

  it('refuses text longer than DECIMAL_TEXT_MAX_LENGTH unread, in a few milliseconds even a megabyte of it', () => {
    // "0." + "0" × n + "1": /0+$/ took time quadratic in n to strip the zeros (n = 150,000 took seconds).
    for (const text of ['0.' + '0'.repeat(1_000_000) + '1', '1.' + '0'.repeat(1_000_000), '0'.repeat(1_000_000) + '5']) {
      const start = performance.now();
      expect(readCents(text)).toEqual({ problem: 'format' });
      expect(performance.now() - start).toBeLessThan(50);
    }
    const atMost = '12.' + '0'.repeat(DECIMAL_TEXT_MAX_LENGTH - 3);
    expect(readCents(atMost)).toEqual({ cents: 1200 });
    expect(readCents(`${atMost}0`)).toEqual({ problem: 'format' });
    expect(readCents(`${' '.repeat(100)}12.34 `)).toEqual({ cents: 1234 });
  });

  it('says whether a refused value is not an amount or too large for one', () => {
    for (const bad of [null, 'abc', '1e2', '0x10', 12.345, '12.3400000000000001', 1e-7, NaN, Infinity]) {
      expect(readCents(bad), String(bad)).toEqual({ problem: 'format' });
    }
    for (const big of [1e10, -1e10, 1e21, '10000000000', '-10000000000.00', '12345678901.5']) {
      expect(readCents(big), String(big)).toEqual({ problem: 'range' });
    }
    expect(readCents('9999999999.99')).toEqual({ cents: MAX_AMOUNT_CENTS });
    expect(readCents(-9999999999.99)).toEqual({ cents: -MAX_AMOUNT_CENTS });
    expect(fitsAmount(MAX_AMOUNT_CENTS)).toBe(true);
    expect(fitsAmount(-MAX_AMOUNT_CENTS - 1)).toBe(false);
    expect(invalidAmountAnswer('amount', 'range')).toEqual({
      error: 'amount must be between -9,999,999,999.99 and 9,999,999,999.99',
      code: 'INVALID_AMOUNT',
    });
    expect(invalidAmountAnswer('amount', 'format')).toEqual({
      error: 'amount must be a number with at most 2 decimal places',
      code: 'INVALID_AMOUNT',
    });
  });

  it('adds exactly where floats drift', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(centsToNumber((toCents(0.1) as number) + (toCents(0.2) as number))).toBe(0.3);
    // The issue's example: three -33.33 splits are 1 cent off -100.00, which the old
    // float tolerance of 0.01 couldn't decide reliably (the gap is 0.010000000000005).
    expect(Math.abs(-33.33 * 3 + 100)).toBeGreaterThan(0.01);
    expect([-33.33, -33.33, -33.33].reduce((s, v) => s + (toCents(v) as number), 0)).toBe(-9999);
    let float = 0;
    let cents = 0;
    for (let i = 0; i < 100_000; i++) {
      float += 19.99;
      cents += toCents(19.99) as number;
    }
    expect(float).not.toBe(1999000);
    expect(centsToNumber(cents)).toBe(1999000);
  });

  it('writes cents back as an exact decimal string', () => {
    expect(centsToAmount(4567)).toBe('45.67');
    expect(centsToAmount(-4567)).toBe('-45.67');
    expect(centsToAmount(5)).toBe('0.05');
    expect(centsToAmount(-5)).toBe('-0.05');
    expect(centsToAmount(0)).toBe('0.00');
    expect(centsToAmount(-0)).toBe('0.00');
    expect(centsToAmount(MAX_AMOUNT_CENTS)).toBe('9999999999.99');
    expect(centsToNumber(-9999)).toBe(-99.99);
  });

  it('reads a database sum, larger than one column holds, in cents', () => {
    expect(numericToCents('123456789012.34')).toBe(12345678901234);
    expect(numericToCents('-0.10')).toBe(-10);
    expect(numericToCents(null)).toBe(0);
  });
});

/**
 * readCents and shared readDecimal(value, 2, 12) read money the same way, and say why the same
 * way once readDecimal's `scale` (too many decimals) is read as readCents's `format`: but for a
 * JSON number of 1e10 or more with more than two decimals, which readCents calls out of range
 * (it checks a number's size first) and readDecimal calls too precise. So readCents stays: the
 * two answer a request differently there (invalidAmountAnswer's text follows the problem).
 */
describe('readCents and readDecimal(value, 2, 12)', () => {
  const asReadCents = (value: unknown) => {
    const read = readDecimal(value, 2, 12);
    if ('units' in read) return { cents: Number(read.units) };
    return { problem: read.problem === 'scale' ? 'format' : read.problem };
  };

  it('answer alike for every kind of input but a large number with more than two decimals', () => {
    const inputs: unknown[] = [
      // Numbers: plain, at and past the column's bounds, past 1e21 (written with an exponent),
      // tiny ones written with an exponent, and those that aren't finite.
      0, -0, 1, -1, 0.5, 0.05, 0.005, 12.34, -12.34, 12.345, 0.1 + 0.2, 9999999999.99, -9999999999.99,
      9999999999.999, 1e10, -1e10, 12345678901.23, 1e15, 1e20, 1e21, 1e22, 1.5e300,
      Number.MAX_SAFE_INTEGER, Number.MAX_VALUE, 1e-7, 1.5e-7, -1e-7, 1e-6, 5e-324, NaN, Infinity, -Infinity,
      // Text: signs, a leading or trailing point, whitespace, zeros, exponents, other notations.
      '0', '-0', '+0', '00', '0.0', '.5', '5.', '.', '', ' ', '+', '-', '+.5', '-.5', '+5', ' 12.34 ', '\t12.34\n',
      ' 12 ', '12​', '12.340', '12.345', '12.3400000000000001', '1e2', '1E2', '0x10', '1_000',
      '1,000', 'abc', '12.34.56', '--1', '+-1', '١٢', '9999999999.99', '9999999999.999', '99999999999.999',
      '10000000000', '-10000000000', '1234567890123.4', '0000000000009999999999.99',
      // Text at and past DECIMAL_TEXT_MAX_LENGTH, which neither reads.
      '1'.padEnd(DECIMAL_TEXT_MAX_LENGTH, '0'), '1'.padEnd(DECIMAL_TEXT_MAX_LENGTH + 1, '0'),
      ` ${'1'.padEnd(DECIMAL_TEXT_MAX_LENGTH, '0')} `, '12.3'.padEnd(DECIMAL_TEXT_MAX_LENGTH, '0'),
      `${'0'.repeat(DECIMAL_TEXT_MAX_LENGTH - 1)}1`,
      // Not a number or text.
      true, false, null, undefined, {}, [], [1], 5n, new Number(5), new String('5'), { valueOf: () => 5 }, () => 1,
    ];
    for (const value of inputs) {
      expect(readCents(value), String(value)).toEqual(asReadCents(value));
    }
  });

  it('differ on a number of 1e10 or more with more than two decimals: out of range, or too precise', () => {
    for (const value of [12345678901.234, -12345678901.234, 1e10 + 0.125, 99999999999.999]) {
      expect(readCents(value), String(value)).toEqual({ problem: 'range' });
      expect(readDecimal(value, 2, 12), String(value)).toEqual({ problem: 'scale' });
    }
    // As text, both find the decimals first.
    expect(readCents('12345678901.234')).toEqual({ problem: 'format' });
    expect(readDecimal('12345678901.234', 2, 12)).toEqual({ problem: 'scale' });
  });
});
