import { describe, expect, it } from 'vitest';
import { loanCreateSchema, loanUpdateSchema } from '@nuggets/shared';
import { loan } from '../../../test/loanFixtures';
import { createRequestOf, loanFormOf, loanFormSchema, updateRequestOf, type LoanFormData } from '../loanFormData';

const TODAY = '2026-11-15';
const filled = (overrides: Partial<LoanFormData> = {}): LoanFormData => ({
  ...loanFormOf(),
  name: ' Car loan ',
  owed: 9000,
  bill_amount: 300,
  next_payment_date: '2026-12-03',
  rates: [{ effective_date: '', rate: '6.5' }],
  ...overrides,
});
const problems = (values: LoanFormData) => loanFormSchema.safeParse(values).error?.issues.map((issue) => issue.path.join('.')) ?? [];

describe('loanFormSchema', () => {
  it('asks for what each choice of account and bill needs', () => {
    expect(problems(filled())).toEqual([]);
    expect(problems(filled({ owed: 0, bill_amount: 0, next_payment_date: '' }))).toEqual(['owed', 'bill_amount', 'next_payment_date']);
    expect(problems(filled({ account_mode: 'existing', bill_mode: 'existing' }))).toEqual(['account_uuid', 'bill_uuid']);
    expect(problems(filled({ bill_mode: 'none', bill_amount: 0, next_payment_date: '' }))).toEqual([]);
  });

  it('refuses a rate it can’t read, a rate change with no day, and escrow as high as the payment', () => {
    expect(problems(filled({ rates: [{ effective_date: '', rate: 'six' }] }))).toEqual(['rates.0.rate']);
    expect(problems(filled({ rates: [{ effective_date: '', rate: '6' }, { effective_date: '', rate: '7' }] }))).toEqual(['rates.1.effective_date']);
    expect(problems(filled({ escrow_amount: 300 }))).toEqual(['escrow_amount']);
    expect(problems(filled({ website: 'javascript:alert(1)' }))).toEqual(['website']);
  });
});

describe('the requests', () => {
  it('make the account and the bill with the loan, named for it, as the server takes them', () => {
    const request = createRequestOf(filled(), TODAY);
    expect(loanCreateSchema.safeParse(request).error).toBeUndefined();
    expect(request).toMatchObject({
      name: 'Car loan',
      rates: [{ effective_date: TODAY, rate: '6.5' }],
      new_account: { name: 'Car loan', account_type: 'mortgage', owed: 9000 },
      new_bill: { name: 'Car loan', amount: 300, next_payment_date: '2026-12-03', category_id: null },
      original_amount: null,
      term_months: null,
    });
    expect(request).not.toHaveProperty('account_uuid');
    expect(request).not.toHaveProperty('bill_uuid');
  });

  it('start the first rate before any change of it', () => {
    const rates = (values: Partial<LoanFormData>) => createRequestOf(filled(values), TODAY).rates.map((rate) => rate.effective_date);
    expect(rates({ start_date: '2020-01-01', rates: [{ effective_date: '', rate: '3' }, { effective_date: '2025-01-01', rate: '6' }] })).toEqual(['2020-01-01', '2025-01-01']);
    const [first, change] = rates({ rates: [{ effective_date: '', rate: '3' }, { effective_date: '2025-01-01', rate: '6' }] });
    expect(change).toBe('2025-01-01');
    expect(first! < change!).toBe(true);
    // A saved loan's first rate, on the day it was added, moves before a change dated earlier.
    expect(rates({ rates: [{ effective_date: TODAY, rate: '6.5' }, { effective_date: '2026-06-01', rate: '5' }] })).toEqual(['1900-01-01', '2026-06-01']);
    expect(rates({ rates: [{ effective_date: TODAY, rate: '6.5' }, { effective_date: '2027-06-01', rate: '5' }] })).toEqual([TODAY, '2027-06-01']);
    expect(problems(filled({ rates: [{ effective_date: TODAY, rate: '6.5' }, { effective_date: TODAY, rate: '5' }] }))).toEqual([]);
  });

  it('send an edit back unchanged, and none for the bill taken off', () => {
    const request = updateRequestOf(loanFormOf(loan()), TODAY);
    expect(loanUpdateSchema.safeParse(request).error).toBeUndefined();
    expect(request).toMatchObject({ name: 'Cabin mortgage', account_uuid: loan().account.uuid, bill_uuid: loan().bill!.uuid, term_months: 360, escrow_amount: 200, rates: [{ effective_date: '2016-02-01', rate: '6' }] });
    expect(updateRequestOf({ ...loanFormOf(loan()), bill_mode: 'none' }, TODAY).bill_uuid).toBeNull();
  });
});
