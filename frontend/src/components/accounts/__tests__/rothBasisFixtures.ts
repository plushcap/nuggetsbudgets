import type { BasisEntry, RetirementBasisAnswer, TransactionBasisAnswer } from '@nuggets/shared';

/** Made-up Roth basis answers for the component tests. */

export const ACCOUNT_UUID = '0193a1b2-0000-7000-8000-0000000000a1';
export const TRANSACTION_UUID = '0193a1b2-0000-7000-8000-0000000000b1';

export const basisEntry = (over: Partial<BasisEntry> = {}): BasisEntry => ({
  uuid: '0193a1b2-0000-7000-8000-0000000000c1',
  account_uuid: ACCOUNT_UUID,
  transaction_uuid: null,
  transaction_description: null,
  transaction_amount: null,
  entry_date: '2025-03-03',
  kind: 'contribution',
  source: 'roth',
  tax_year: 2025,
  amount: '400.00',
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

export const basisAnswer = (layers: Partial<RetirementBasisAnswer['layers']> = {}, over: Partial<RetirementBasisAnswer> = {}): RetirementBasisAnswer => ({
  account: { uuid: ACCOUNT_UUID, name: 'Test Roth', tax_treatment: 'roth', workplace: false },
  as_of: '2026-11-18',
  layers: {
    ordering: 'ira',
    first_tax_year: 2018,
    first_tax_year_set: 2018,
    contributions_cents: 210_000,
    contribution_years: { first: 2018, last: 2025 },
    conversions: [{ tax_year: 2023, cents: 90_000, taxable_cents: 90_000 }],
    basis_cents: 300_000,
    after_tax_basis_cents: 0,
    pre_tax_recorded_cents: 0,
    roth_balance_cents: 410_000,
    earnings_cents: 110_000,
    basis_over_balance_cents: 0,
    untagged: { count: 0, cents: 0 },
    to_confirm: 0,
    stale: 0,
    entry_count: 2,
    opening_recorded: true,
    ...layers,
  },
  untagged_transactions: [],
  entries: [basisEntry(), basisEntry({ uuid: '0193a1b2-0000-7000-8000-0000000000c2', opening: true, kind: 'opening', entry_date: '2024-12-31', tax_year: 2024, amount: '1700.00' })],
  rules: [],
  ...over,
});

export const transactionBasis = (over: Partial<TransactionBasisAnswer> = {}): TransactionBasisAnswer => ({
  transaction_uuid: TRANSACTION_UUID,
  account_uuid: ACCOUNT_UUID,
  account_name: 'Test 401(k)',
  eligible: true,
  ineligible_reason: null,
  workplace: true,
  amount: '700.00',
  transaction_date: '2026-10-09',
  entries: [],
  rule: null,
  ...over,
});
