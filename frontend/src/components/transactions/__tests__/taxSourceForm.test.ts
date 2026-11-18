import { describe, expect, it } from 'vitest';
import type { TransactionBasisAnswer } from '@nuggets/shared';
import { partOf, partsFor, remainderNote, taxSourceBody, taxSourceFormOf, taxSourceTotals, taxYearChoices, type TaxSourceRow } from '../taxSourceForm';

const basis = (amount: string, entries: TransactionBasisAnswer['entries'] = []): TransactionBasisAnswer => ({
  transaction_uuid: 't',
  account_uuid: 'a',
  account_name: '401(k)',
  eligible: true,
  ineligible_reason: null,
  workplace: true,
  amount,
  transaction_date: '2026-03-10',
  entries,
  rule: null,
});
const row = (part: TaxSourceRow['part'], amount: number | null, taxYear = '2026', taxable: number | null = null): TaxSourceRow => ({ part, taxYear, amount, taxable });

describe('the Tax source form', () => {
  it('starts a transaction with no entries on one Roth part of its year', () => {
    expect(taxSourceFormOf(basis('500.00')).rows).toEqual([row('roth', null)]);
    expect(partsFor(basis('-80.00')).map((p) => p.value)).not.toContain('roth_conversion');
    expect(partOf({ kind: 'conversion', source: 'roth' })).toBe('roth_conversion');
    expect(partOf({ kind: 'contribution', source: 'employer' })).toBe('employer');
    expect(taxYearChoices(basis('1.00'), [])).toEqual(['2026', '2025']);
  });

  it('says what is left of the amount, amber with a remainder, and refuses more than it', () => {
    const b = basis('500.00');
    const rows = [row('pre_tax', 300), row('employer', 150.5)];
    expect(taxSourceTotals(b, rows)).toEqual({ totalCents: 50_000, usedCents: 45_050, leftCents: 4_950 });
    expect(remainderNote(b, rows).tone).toBe('amber');
    expect(taxSourceBody(b, { rows })).toEqual({
      body: {
        entries: [
          { kind: 'contribution', source: 'pre_tax', tax_year: 2026, amount: '300.00' },
          { kind: 'contribution', source: 'employer', tax_year: 2026, amount: '150.50' },
        ],
      },
    });
    expect(taxSourceBody(b, { rows: [row('pre_tax', 600)] })).toEqual({ problem: 'The parts add up to more than the transaction.' });
    expect(remainderNote(b, [row('pre_tax', 600)]).tone).toBe('red');
    expect(taxSourceBody(b, { rows: [row('pre_tax', 100, '26')] })).toHaveProperty('problem');
  });

  it('says what a whole conversion counts as, green', () => {
    const note = remainderNote(basis('6500.00'), [row('roth_conversion', 6500)]);
    expect(note).toEqual({ tone: 'green', text: 'Counts toward the Roth basis as a 2026 conversion, free of the 10% from Jan 1, 2031.' });
    expect(taxSourceBody(basis('6500.00'), { rows: [row('roth_conversion', 6500)] })).toEqual({
      body: { entries: [{ kind: 'conversion', source: 'roth', tax_year: 2026, amount: '6500.00' }] },
    });
  });

  it('sends a backdoor conversion with no taxable part, and says it never owes the 10%', () => {
    const rows = [row('roth_conversion', 6500, '2026', 0)];
    expect(taxSourceBody(basis('6500.00'), { rows })).toEqual({
      body: { entries: [{ kind: 'conversion', source: 'roth', tax_year: 2026, amount: '6500.00', taxable_amount: '0.00' }] },
    });
    expect(remainderNote(basis('6500.00'), rows).text).toMatch(/after-tax money, never owing the 10%/);
  });

  it('keeps a conversion’s partial taxable part from the entries through a save, and refuses one above the amount', () => {
    const b = basis('1000.00', [
      {
        uuid: 'e',
        account_uuid: 'a',
        transaction_uuid: 't',
        transaction_description: null,
        transaction_amount: '1000.00',
        entry_date: '2026-03-10',
        kind: 'conversion',
        source: 'roth',
        tax_year: 2026,
        amount: '1000.00',
        taxable_amount: '300.00',
        origin: 'member',
        rule_uuid: null,
        rule_name: null,
        needs_confirmation: false,
        opening: false,
        stale: false,
        notes: null,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const form = taxSourceFormOf(b);
    expect(form.rows).toEqual([row('roth_conversion', 1000, '2026', 300)]);
    expect(taxSourceBody(b, form)).toEqual({ body: { entries: [{ kind: 'conversion', source: 'roth', tax_year: 2026, amount: '1000.00', taxable_amount: '300.00' }] } });
    expect(taxSourceBody(b, { rows: [row('roth_conversion', 1000, '2026', 1200)] })).toHaveProperty('problem');
  });

  it('makes a withdrawal’s parts distributions below 0', () => {
    expect(taxSourceBody(basis('-80.00'), { rows: [row('roth', 80)] })).toEqual({ body: { entries: [{ kind: 'distribution', source: 'roth', tax_year: 2026, amount: '-80.00' }] } });
  });
});
