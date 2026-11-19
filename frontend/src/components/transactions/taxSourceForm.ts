import type { BasisEntry, BasisRuleKind, BasisSource, BasisTransactionEntriesBody, TransactionBasisAnswer } from '@nuggets/shared';
import { centsOf, toCents } from '../../utils/currency';

/**
 * The Tax source card's form, as pure functions, so the card can be laid out anew without touching
 * what it saves: the parts a transaction's entries start it with, what is left of the amount, the
 * words under the split, and the replace body the parts make.
 */

/** A part's source as the card names it: each is an entry's kind and source. */
export type TaxSourcePart = 'pre_tax' | 'roth' | 'roth_conversion' | 'roth_rollover' | 'employer' | 'after_tax';

export const PART_ENTRY: Record<TaxSourcePart, { kind: BasisRuleKind; source: BasisSource }> = {
  pre_tax: { kind: 'contribution', source: 'pre_tax' },
  roth: { kind: 'contribution', source: 'roth' },
  roth_conversion: { kind: 'conversion', source: 'roth' },
  roth_rollover: { kind: 'rollover_in', source: 'roth' },
  employer: { kind: 'contribution', source: 'employer' },
  after_tax: { kind: 'contribution', source: 'after_tax' },
};

/** The parts a deposit offers, in order, by name; a withdrawal takes the sources only. */
export const DEPOSIT_PARTS: readonly { value: TaxSourcePart; label: string }[] = [
  { value: 'pre_tax', label: 'Pre-tax deferral' },
  { value: 'roth', label: 'Roth' },
  { value: 'roth_conversion', label: 'Roth · conversion' },
  { value: 'roth_rollover', label: 'Roth · rollover' },
  { value: 'employer', label: 'Employer match' },
  { value: 'after_tax', label: 'After-tax' },
];
export const WITHDRAWAL_PARTS: readonly { value: TaxSourcePart; label: string }[] = [
  { value: 'pre_tax', label: 'Pre-tax' },
  { value: 'roth', label: 'Roth' },
  { value: 'employer', label: 'Employer (pre-tax)' },
  { value: 'after_tax', label: 'After-tax' },
];

export interface TaxSourceRow {
  part: TaxSourcePart;
  taxYear: string;
  /** The part's size, in dollars, as a positive figure: its sign is the transaction's. */
  amount: number | null;
  /**
   * A conversion part: the part, in dollars, that was taxable when converted (only that owes the
   * 10% within its five years); 0 for after-tax money converted (a backdoor Roth); null: all of it.
   */
  taxable: number | null;
}
export interface TaxSourceForm {
  rows: TaxSourceRow[];
}

export const isDeposit = (basis: TransactionBasisAnswer): boolean => centsOf(basis.amount) > 0;

export const partsFor = (basis: TransactionBasisAnswer) => (isDeposit(basis) ? DEPOSIT_PARTS : WITHDRAWAL_PARTS);

/** An entry's part: its kind and source as the card names them. */
export function partOf(entry: Pick<BasisEntry, 'kind' | 'source'>): TaxSourcePart {
  if (entry.source === 'roth') return entry.kind === 'conversion' ? 'roth_conversion' : entry.kind === 'rollover_in' ? 'roth_rollover' : 'roth';
  return entry.source;
}

/** The tax years a part may count for: the transaction's year and the one before (a contribution before the filing deadline), and any year already said. */
export function taxYearChoices(basis: TransactionBasisAnswer, rows: readonly TaxSourceRow[]): string[] {
  const year = Number(basis.transaction_date.slice(0, 4));
  const years = new Set([String(year), String(year - 1), ...rows.map((r) => r.taxYear).filter((y) => /^\d{4}$/.test(y))]);
  return [...years].sort((a, b) => Number(b) - Number(a));
}

/** A new part, of the transaction's year. */
export const newTaxSourceRow = (basis: TransactionBasisAnswer, part: TaxSourcePart, amount: number | null): TaxSourceRow => ({
  part,
  taxYear: basis.transaction_date.slice(0, 4),
  amount,
  taxable: null,
});

/** The form a transaction's entries start it with; one Roth part with no amount when it has none. */
export const taxSourceFormOf = (basis: TransactionBasisAnswer): TaxSourceForm =>
  basis.entries.length > 0
    ? {
        rows: basis.entries.map((e) => ({
          part: partOf(e),
          taxYear: String(e.tax_year),
          amount: Math.abs(Number(e.amount)),
          taxable: e.kind === 'conversion' && e.taxable_amount !== null ? Number(e.taxable_amount) : null,
        })),
      }
    : { rows: [newTaxSourceRow(basis, 'roth', null)] };

const rowCents = (row: TaxSourceRow): number => (row.amount === null || Number.isNaN(row.amount) ? 0 : toCents(Math.abs(row.amount)));

/** The transaction's size, what the parts split of it, and what is left (below 0: more than it), in cents. */
export function taxSourceTotals(basis: TransactionBasisAnswer, rows: readonly TaxSourceRow[]): { totalCents: number; usedCents: number; leftCents: number } {
  const totalCents = Math.abs(centsOf(basis.amount));
  const usedCents = rows.reduce((sum, row) => sum + rowCents(row), 0);
  return { totalCents, usedCents, leftCents: totalCents - usedCents };
}

/** A conversion is free of the 10% from January 1 of the fifth tax year after its own. */
const CONVERSION_FREE_YEARS = 5;

/** The words under the split: what a whole split counts as, or that a remainder may be saved. */
export function remainderNote(basis: TransactionBasisAnswer, rows: readonly TaxSourceRow[]): { tone: 'green' | 'amber' | 'red'; text: string } {
  const { leftCents } = taxSourceTotals(basis, rows);
  if (leftCents < 0) return { tone: 'red', text: 'The parts add up to more than the transaction.' };
  if (leftCents > 0) return { tone: 'amber', text: 'You can save with a remainder; it shows as untagged on the Roth basis tab until it’s split.' };
  const parts = rows.filter((row) => rowCents(row) > 0);
  const only = parts.length === 1 ? parts[0] : undefined;
  if (only?.part === 'roth_conversion' && only.taxable === 0) return { tone: 'green', text: `Counts toward the Roth basis as a ${only.taxYear} conversion of after-tax money, never owing the 10%.` };
  if (only?.part === 'roth_conversion' && /^\d{4}$/.test(only.taxYear)) {
    const year = Number(only.taxYear);
    return { tone: 'green', text: `Counts toward the Roth basis as a ${year} conversion, free of the 10% from Jan 1, ${year + CONVERSION_FREE_YEARS}.` };
  }
  if (only?.part === 'roth' || only?.part === 'roth_rollover') return { tone: 'green', text: `Counts toward the Roth basis as a ${only.taxYear} contribution.` };
  return { tone: 'green', text: 'Every dollar of it is said.' };
}

/** A rollover from a Roth 401(k) brings its earnings along: only its basis belongs in the Roth basis. */
export const ROLLOVER_NOTE = 'A rollover from a Roth 401(k) brings its earnings along: enter only its basis (the contributions the plan reports), or the earnings count as basis.';

/** Whether any part is a Roth rollover, which takes ROLLOVER_NOTE. */
export const hasRollover = (rows: readonly TaxSourceRow[]): boolean => rows.some((row) => row.part === 'roth_rollover');

/** The replace body of the parts with an amount, each in the transaction's sign; or the problem that stops it. A remainder may be saved. */
export function taxSourceBody(basis: TransactionBasisAnswer, form: TaxSourceForm): { body: BasisTransactionEntriesBody } | { problem: string } {
  const sign = isDeposit(basis) ? 1 : -1;
  const parts = form.rows.filter((row) => rowCents(row) !== 0);
  if (parts.some((row) => !/^\d{4}$/.test(row.taxYear.trim()))) return { problem: 'Each part takes its tax year, like 2026.' };
  if (taxSourceTotals(basis, parts).leftCents < 0) return { problem: 'The parts add up to more than the transaction.' };
  if (parts.some((row) => row.part === 'roth_conversion' && row.taxable !== null && (Number.isNaN(row.taxable) || row.taxable < 0 || toCents(row.taxable) > rowCents(row)))) {
    return { problem: 'A conversion’s taxable part is from 0 to its amount.' };
  }
  return {
    body: {
      entries: parts.map((row) => {
        const entry = PART_ENTRY[row.part];
        return {
          kind: sign < 0 ? 'distribution' : entry.kind,
          source: entry.source,
          tax_year: Number(row.taxYear.trim()),
          amount: ((sign * rowCents(row)) / 100).toFixed(2),
          // A conversion's taxable part, kept as said (0 for a backdoor conversion); unsaid, all of it.
          ...(sign > 0 && row.part === 'roth_conversion' && row.taxable !== null ? { taxable_amount: (toCents(row.taxable) / 100).toFixed(2) } : {}),
        };
      }),
    },
  };
}
