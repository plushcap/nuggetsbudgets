import { z } from 'zod';
import {
  LOAN_ACCOUNT_TYPES,
  LOAN_KINDS,
  MAX_LOAN_TERM_MONTHS,
  isCalendarDay,
  loanAccountType,
  loanKind,
  websiteUrlProblem,
  type Loan,
  type LoanAccountType,
  type LoanCreateRequest,
  type LoanKind,
  type LoanUpdateRequest,
} from '@nuggets/shared';
import { refuseAmountPastColumn } from '../forms/optionalAmount';

/** The loan form's values: amounts are 0 and text is '' when left empty. */
export interface LoanFormData {
  name: string;
  kind: LoanKind;
  website: string;
  account_mode: 'existing' | 'new';
  account_uuid: string;
  account_name: string;
  account_type: LoanAccountType;
  owed: number;
  bill_mode: 'existing' | 'new' | 'none';
  bill_uuid: string;
  bill_name: string;
  bill_amount: number;
  bill_category_id: number | null;
  next_payment_date: string;
  /** The first counts from the loan's start; each other is a change on its day. */
  rates: { effective_date: string; rate: string }[];
  original_amount: number;
  start_date: string;
  term_months: string;
  escrow_amount: number;
  notes: string;
}

/** The type a loan's new account starts with: a mortgage's own, else a loan's. */
export const accountTypeOf = (kind: LoanKind): LoanAccountType => (kind === loanKind.enum.mortgage ? loanAccountType.enum.mortgage : loanAccountType.enum.loan);

/** The form a loan opens with, or a new loan's. */
export const loanFormOf = (loan?: Loan): LoanFormData => ({
  name: loan?.name ?? '',
  kind: loan?.kind ?? loanKind.enum.mortgage,
  website: loan?.website ?? '',
  account_mode: loan ? 'existing' : 'new',
  account_uuid: loan?.account.uuid ?? '',
  account_name: '',
  account_type: accountTypeOf(loan?.kind ?? loanKind.enum.mortgage),
  owed: 0,
  bill_mode: loan ? (loan.bill ? 'existing' : 'none') : 'new',
  bill_uuid: loan?.bill?.uuid ?? '',
  bill_name: '',
  bill_amount: 0,
  bill_category_id: null,
  next_payment_date: '',
  rates: loan ? loan.rates.map(({ effective_date, rate }) => ({ effective_date, rate: String(rate) })) : [{ effective_date: '', rate: '' }],
  original_amount: loan?.original_amount ?? 0,
  start_date: loan?.start_date ?? '',
  term_months: loan?.term_months == null ? '' : String(loan.term_months),
  escrow_amount: loan?.escrow_amount ?? 0,
  notes: loan?.notes ?? '',
});

const amount = z.number().min(0, 'Enter an amount of 0 or more.').superRefine(refuseAmountPastColumn);
const optionalDay = z.string().refine((day) => day === '' || isCalendarDay(day), 'Correct the date');

export const loanFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Name the loan.'),
    kind: z.enum(LOAN_KINDS),
    website: z.string().superRefine((website, context) => {
      const problem = website.trim() === '' ? null : websiteUrlProblem(website).problem;
      if (problem) context.addIssue({ code: 'custom', message: problem });
    }),
    account_mode: z.enum(['existing', 'new']),
    account_uuid: z.string(),
    account_name: z.string().trim(),
    account_type: z.enum(LOAN_ACCOUNT_TYPES),
    owed: amount,
    bill_mode: z.enum(['existing', 'new', 'none']),
    bill_uuid: z.string(),
    bill_name: z.string().trim(),
    bill_amount: amount,
    bill_category_id: z.number().nullable(),
    next_payment_date: optionalDay,
    rates: z.array(
      z.object({
        effective_date: optionalDay,
        rate: z
          .string()
          .trim()
          .regex(/^\d{1,3}(\.\d{1,3})?$/, 'Give the rate as a percent, like 6.5.')
          .refine((rate) => !(Number(rate) > 100), 'A rate is at most 100 percent.'),
      }),
    ),
    original_amount: amount,
    start_date: optionalDay,
    term_months: z
      .string()
      .trim()
      .refine((term) => term === '' || (/^\d{1,3}$/.test(term) && Number(term) >= 1 && Number(term) <= MAX_LOAN_TERM_MONTHS), `A term is 1 to ${MAX_LOAN_TERM_MONTHS} months.`),
    escrow_amount: amount,
    notes: z.string(),
  })
  .superRefine((loan, context) => {
    const refuse = (path: (string | number)[], message: string) => context.addIssue({ code: 'custom', path, message });
    if (loan.account_mode === 'existing' && loan.account_uuid === '') refuse(['account_uuid'], 'Choose the loan’s account.');
    if (loan.account_mode === 'new' && loan.owed === 0) refuse(['owed'], 'Enter what you owe today.');
    if (loan.bill_mode === 'existing' && loan.bill_uuid === '') refuse(['bill_uuid'], 'Choose the bill that pays the loan.');
    if (loan.bill_mode === 'new') {
      if (loan.bill_amount === 0) refuse(['bill_amount'], 'Enter the payment.');
      else if (loan.escrow_amount >= loan.bill_amount) refuse(['escrow_amount'], 'Escrow is only part of the payment.');
      if (loan.next_payment_date === '') refuse(['next_payment_date'], 'Pick the day the next payment is due.');
    }
    const days = new Set<string>();
    loan.rates.forEach(({ effective_date: day }, at) => {
      if (at > 0 && day === '') refuse(['rates', at, 'effective_date'], 'Pick the day the rate changes.');
      // The first's day isn't shown, and moves before any change.
      if (at > 0 && day !== '' && days.has(day)) refuse(['rates', at, 'effective_date'], 'Two rates start on the same day.');
      if (at > 0) days.add(day);
    });
  });

/** What both a new loan and an edit send of the form. */
const fieldsOf = (values: LoanFormData, today: string) => {
  // The first rate counts from before its day too, so any day before the changes will do; the day it has stays unless a change comes before it.
  const changes = values.rates.slice(1).map((rate) => rate.effective_date);
  const from = [values.start_date || today, ...changes].sort()[0] ?? today;
  const first = values.rates[0];
  const own = first?.effective_date ?? '';
  const firstDay = own !== '' && changes.every((day) => day > own) ? own : changes.includes(from) ? '1900-01-01' : from;
  return {
    name: values.name.trim(),
    kind: values.kind,
    website: values.website.trim() || null,
    rates: values.rates.map((rate) => ({
      effective_date: rate === first ? firstDay : rate.effective_date,
      rate: rate.rate.trim(),
    })),
    original_amount: values.original_amount || null,
    start_date: values.start_date || null,
    term_months: values.term_months.trim() === '' ? null : Number(values.term_months),
    escrow_amount: values.escrow_amount,
    notes: values.notes.trim() || null,
    ...(values.bill_mode === 'new'
      ? {
          new_bill: {
            name: values.bill_name.trim() || values.name.trim(),
            amount: values.bill_amount,
            next_payment_date: values.next_payment_date,
            category_id: values.bill_category_id,
          },
        }
      : { bill_uuid: values.bill_mode === 'existing' ? values.bill_uuid : null }),
  };
};

export const createRequestOf = (values: LoanFormData, today: string): LoanCreateRequest => ({
  ...fieldsOf(values, today),
  ...(values.account_mode === 'existing'
    ? { account_uuid: values.account_uuid }
    : { new_account: { name: values.account_name.trim() || values.name.trim(), account_type: values.account_type, owed: values.owed } }),
});

export const updateRequestOf = (values: LoanFormData, today: string): LoanUpdateRequest => ({ ...fieldsOf(values, today), account_uuid: values.account_uuid });
