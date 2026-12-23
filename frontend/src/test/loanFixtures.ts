import { loanResponseSchema, type Loan } from '@nuggets/shared';
import { uuidFor } from './fixtures';

const STAMP = '2026-01-05T12:00:00.000Z';

/** A made-up mortgage: $200,000 owed of $250,000 at 6%, paid $1,700 a month with $200 of escrow. */
export const loan = (overrides: Partial<Loan> = {}): Loan =>
  loanResponseSchema.parse({
    uuid: uuidFor(70, 1),
    name: 'Cabin mortgage',
    kind: 'mortgage',
    status: 'active',
    original_amount: 250000,
    start_date: '2016-02-01',
    term_months: 360,
    escrow_amount: 200,
    image_path: null,
    website: 'https://lender.example/',
    notes: null,
    instructions: null,
    created_at: STAMP,
    updated_at: STAMP,
    rate: 6,
    rates: [{ effective_date: '2016-02-01', rate: 6 }],
    account: { uuid: uuidFor(71, 1), name: 'Cabin loan', account_type: 'mortgage', institution_name: 'Example Bank', closed: false, synced: false, balance_as_of: '2026-11-10' },
    bill: { uuid: uuidFor(72, 1), name: 'Cabin payment', monthly_amount: 1700, next_payment_date: '2026-12-01', due_day: 1, archived: false },
    owed: 200000,
    paid_off: false,
    paid_percent: 20,
    outlook: { monthly_payment: 1700, payoff_date: '2044-08-01', months: 213, interest: 118000, covers_interest: true },
    schedule: { payoff_date: '2046-02-01', owed: 209000, months_ahead: 18 },
    plans: [],
    ...overrides,
  });
