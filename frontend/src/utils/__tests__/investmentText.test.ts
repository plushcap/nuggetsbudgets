import { describe, it, expect } from 'vitest';
import { ageInDays, holdingEventLabel, instantAge, isLongTermOn, refreshPrompt, signedEventAmount } from '../investmentText';

describe('holdingEventLabel', () => {
  it("names an event by its type's label", () => {
    expect(holdingEventLabel({ event_type: 'dividend_reinvest', fee_type: null })).toBe('Dividend reinvested');
  });

  it("adds a fee's kind", () => {
    expect(holdingEventLabel({ event_type: 'fee', fee_type: 'advisory' })).toBe('Fee · Advisory');
  });

  it('shows a type it does not know as stored', () => {
    expect(holdingEventLabel({ event_type: 'from_before', fee_type: null })).toBe('from_before');
  });
});

describe('signedEventAmount', () => {
  it('shows what a buy or a fee paid as negative', () => {
    expect(signedEventAmount({ event_type: 'buy', total_amount: 120.5 })).toBe(-120.5);
    expect(signedEventAmount({ event_type: 'fee', total_amount: 3 })).toBe(-3);
  });

  it('leaves money received, and events that move no cash, as recorded', () => {
    expect(signedEventAmount({ event_type: 'sell', total_amount: 80 })).toBe(80);
    expect(signedEventAmount({ event_type: 'dividend', total_amount: 4.2 })).toBe(4.2);
    expect(signedEventAmount({ event_type: 'dividend_reinvest', total_amount: 4.2 })).toBe(4.2);
    expect(signedEventAmount({ event_type: 'transfer_in', total_amount: 900 })).toBe(900);
  });

  it('keeps no amount as none', () => {
    expect(signedEventAmount({ event_type: 'split', total_amount: null })).toBeNull();
  });
});

describe('ageInDays', () => {
  it('puts an age in words', () => {
    expect(ageInDays(0)).toBe('Today');
    expect(ageInDays(1)).toBe('1 day');
    expect(ageInDays(41)).toBe('41 days');
    expect(ageInDays(null)).toBe('—');
  });
});

describe('instantAge', () => {
  // Local noon, so the instant falls on the same local day in any time zone the tests run in.
  const at = (day: string) => new Date(`${day}T12:00:00`).toISOString();

  it('counts local calendar days, not 24-hour spans', () => {
    expect(instantAge(at('2026-03-10'), '2026-03-10')).toBe('Today');
    expect(instantAge(at('2026-03-09'), '2026-03-10')).toBe('Yesterday');
    expect(instantAge(at('2026-03-01'), '2026-03-10')).toBe('9 days ago');
  });

  it('has nothing to say without an instant', () => {
    expect(instantAge(null, '2026-03-10')).toBeNull();
    expect(instantAge('not a time', '2026-03-10')).toBeNull();
  });
});

describe('isLongTermOn', () => {
  it('is long-term from the day after the one-year anniversary', () => {
    expect(isLongTermOn('2025-03-01', '2026-03-01')).toBe(false);
    expect(isLongTermOn('2025-03-01', '2026-03-02')).toBe(true);
  });

  it("takes Feb 28 as a Feb 29 start's anniversary", () => {
    expect(isLongTermOn('2024-02-29', '2025-02-28')).toBe(false);
    expect(isLongTermOn('2024-02-29', '2025-03-01')).toBe(true);
  });

  it('does not guess from something that is not a date', () => {
    expect(isLongTermOn('', '2026-03-02')).toBeNull();
  });
});

describe('refreshPrompt', () => {
  const uuid = '0190a6f2-7c1e-7b3a-9f00-000000000001';

  it('lists each kind of stale data with its tickers, and leaves out a kind with none', () => {
    const prompt = refreshPrompt({
      stale_prices: [
        { security_uuid: uuid, ticker: 'AAA', is_held: true, market_value: 10, price_age_days: 4, never_recorded: false },
        { security_uuid: uuid, ticker: 'BBB', is_held: false, market_value: 0, price_age_days: null, never_recorded: true },
      ],
      stale_compositions: [],
      missing_expense_ratios: [{ security_uuid: uuid, ticker: 'CCC' }],
      summary: { stale_price_count: 2, stale_composition_count: 0, missing_expense_ratio_count: 1 },
    });
    expect(prompt).toBe(
      ['Please refresh stale Nuggets investment data via the MCP tools:', '- Prices (2): AAA, BBB', '- Expense ratios (1): CCC'].join('\n'),
    );
  });
});
