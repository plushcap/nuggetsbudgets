import { describe, expect, it } from 'vitest';
import type { BasisEntry, BasisRule, RetirementBasisAnswer } from '@nuggets/shared';
import { entryRows, layerRows, nothingRecorded, rothSummary, ruleSentence, untaggedText } from '../rothBasisView';

/** The Roth basis tab's figures and words, from made-up answers. */

const entry = (over: Partial<BasisEntry>): BasisEntry => ({
  uuid: 'e',
  account_uuid: 'a',
  transaction_uuid: null,
  transaction_description: null,
  transaction_amount: null,
  entry_date: '2025-01-01',
  kind: 'contribution',
  source: 'roth',
  tax_year: 2025,
  amount: '100.00',
  taxable_amount: null,
  origin: 'member',
  rule_uuid: null,
  rule_name: null,
  needs_confirmation: false,
  opening: false,
  stale: false,
  notes: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  ...over,
});

const answer = (over: Partial<RetirementBasisAnswer['layers']> = {}, entries: BasisEntry[] = [], extra: Partial<RetirementBasisAnswer> = {}): RetirementBasisAnswer => ({
  account: { uuid: 'a', name: 'Roth IRA', tax_treatment: 'roth', workplace: false },
  as_of: '2026-11-18',
  layers: {
    ordering: 'ira',
    first_tax_year: 2019,
    first_tax_year_set: null,
    contributions_cents: 300_000,
    contribution_years: { first: 2019, last: 2025 },
    conversions: [
      { tax_year: 2020, cents: 100_000, taxable_cents: 100_000 },
      { tax_year: 2024, cents: 50_000, taxable_cents: 50_000 },
    ],
    basis_cents: 450_000,
    after_tax_basis_cents: 0,
    pre_tax_recorded_cents: 0,
    roth_balance_cents: 500_000,
    earnings_cents: 50_000,
    basis_over_balance_cents: 0,
    untagged: { count: 0, cents: 0 },
    to_confirm: 0,
    stale: 0,
    entry_count: entries.length,
    opening_recorded: true,
    ...over,
  },
  untagged_transactions: [],
  entries,
  rules: [],
  ...extra,
});

describe('the Roth basis view', () => {
  it('sums up a Roth account, and a basis above its balance as negative earnings', () => {
    expect(rothSummary(answer(), null)).toMatchObject({ rothBalanceCents: 500_000, rothBalanceNote: 'The whole account', impliedEarningsCents: 50_000 });
    expect(rothSummary(answer({ basis_cents: 600_000, basis_over_balance_cents: 100_000 }), null).impliedEarningsCents).toBe(-100_000);
    const mixed = answer({ roth_balance_cents: 100_000 }, [], { account: { uuid: 'a', name: '401(k)', tax_treatment: 'mixed', workplace: true } });
    expect(rothSummary(mixed, 400_000).rothBalanceNote).toMatch(/^25% of \$4,000\.00$/);
  });

  it('lists the layers with each conversion’s five-year date', () => {
    const rows = layerRows(answer(), 2026);
    expect(rows.map((r) => r.label)).toEqual(['Contributions (2019–2025)', 'Conversion · 2020', 'Conversion · 2024', 'Earnings']);
    expect(rows[1]).toMatchObject({ status: 'Free of the 10% since Jan 1, 2025', tone: 'free' });
    expect(rows[2]).toMatchObject({ status: 'Free of the 10% from Jan 1, 2029', tone: 'waiting' });
    expect(rows[3]?.status).toBe('First Roth year 2019: tax-free after 59½ (five years met in 2024)');
  });

  it('shows the Roth entries, the opening basis as one row, and where each came from', () => {
    const rows = entryRows(
      answer({}, [
        entry({ uuid: 'o1', opening: true, kind: 'opening', amount: '3000.00', entry_date: '2023-12-31' }),
        entry({ uuid: 'o2', opening: true, kind: 'conversion', tax_year: 2020, amount: '1000.00', entry_date: '2023-12-31' }),
        entry({ uuid: 'r', transaction_uuid: 't', origin: 'rule', rule_name: 'From checking', entry_date: '2025-03-03' }),
        entry({ uuid: 'p', source: 'pre_tax', transaction_uuid: 't2', entry_date: '2025-04-04' }),
      ]),
    );
    expect(rows.map((r) => [r.kind, r.from])).toEqual([
      ['Contribution', 'Rule: From checking'],
      ['Opening basis', 'Typed: $3,000.00 contributions + 2020 conversion $1,000.00'],
    ]);
    expect(rows[1]?.cents).toBe(400_000);
  });

  it('is empty with nothing recorded', () => {
    expect(nothingRecorded(answer({ opening_recorded: false }))).toBe(true);
    expect(nothingRecorded(answer({ opening_recorded: false }, [entry({})]))).toBe(false);
  });

  it('says a rule and the untagged deposits in words', () => {
    const rule: BasisRule = {
      uuid: 'r',
      account_uuid: 'a',
      name: 'x',
      priority: 0,
      is_active: true,
      direction: 'in',
      counterpart_account_uuid: 'c',
      counterpart_account_name: 'Family Checking',
      match_method: null,
      match_text: null,
      result_kind: 'contribution',
      result_source: 'roth',
      tax_year_rule: 'ask_if_before_april_15',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    expect(ruleSentence(rule)).toEqual({ sentence: 'A transfer from Family Checking is a contribution', detail: 'Jan 1–Apr 15 asks which tax year' });
    const withDeposits = answer({ untagged: { count: 2, cents: 125_000 } }, [], {
      untagged_transactions: [
        { transaction_uuid: '1', transaction_date: '2026-11-01', amount: '500.00', from_account_name: 'Family Checking' },
        { transaction_uuid: '2', transaction_date: '2026-10-02', amount: '750.00', from_account_name: 'Family Checking' },
      ],
    });
    expect(untaggedText(withDeposits, (d) => d)).toBe('2026-11-01 ($500.00) and 2026-10-02 ($750.00), both from Family Checking.');
  });
});
