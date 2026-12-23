import { z } from 'zod';
import { accountType, calendarDay, emptyAsUndefined, isNonNegativeDecimal, isPositiveDecimal, moneyInput, queryCalendarDay, queryInt, rowIdInput, wholeNumberInput } from './primitives.js';
import { dayText, instant, nullableDayText, nullableResponseAmount, responseAmount } from './responses.js';
import { amountCents } from './budgetTotals.js';
import { LOAN_PAYOFF_ORDERS, type LoanTerms } from './loanSchedule.js';
import { merchantWebsite } from './merchants.js';
import { budgetExpenseType, budgetItemStatus, loanKind, loanStatus } from './vocabulary.js';

/**
 * Loans: a loan's terms beside the account its balance is in and the bill that pays it.
 *
 * What is owed is always the account's balance, and the payment always the bill's default monthly
 * amount: a loan stores neither, so changing either changes the loan's payoff. The payoff math is
 * loanSchedule.ts. Amounts here are dollars and positive ("$18,420 owed").
 */

/** The account types a loan's balance can be in. A credit card isn't a loan. */
export const LOAN_ACCOUNT_TYPES = ['loan', 'mortgage', 'line_of_credit'] as const;
export const loanAccountType = accountType.extract(LOAN_ACCOUNT_TYPES);
export type LoanAccountType = z.infer<typeof loanAccountType>;

/** The most payoff plans a loan keeps, to compare side by side. */
export const MAX_LOAN_PLANS = 3;
/** The longest a loan's term may be, in months. */
export const MAX_LOAN_TERM_MONTHS = 600;
const MAX_LOAN_RATES = 60;

/** The codes the loan routes and the ones a loan holds back answer with. */
export const LOAN_CODES = {
  /** 409: the account is another loan's (`loan_uuid`, `loan_name`). */
  accountTaken: 'LOAN_ACCOUNT_TAKEN',
  /** 409: the bill pays another loan (`loan_uuid`, `loan_name`). */
  billTaken: 'LOAN_BILL_TAKEN',
  /** 400: not a loan, mortgage or line of credit account. */
  accountType: 'LOAN_ACCOUNT_TYPE',
  /** 400: not an active bill due every month, with an amount and a due date. */
  billNotMonthly: 'LOAN_BILL_NOT_MONTHLY',
  /** 400: the escrow is the whole payment, or more. */
  escrowTooHigh: 'LOAN_ESCROW_TOO_HIGH',
  /** 409: the loan has all the plans it keeps. */
  tooManyPlans: 'LOAN_TOO_MANY_PLANS',
  /** 409: another plan of the loan has the name. */
  planName: 'LOAN_PLAN_NAME_TAKEN',
  /** 409: a plan needs the loan's bill, and it has none. */
  noBill: 'LOAN_HAS_NO_BILL',
  /** 409: the bill or the account can't be changed so, deleted or archived while a loan uses it (`loan_uuid`, `loan_name`). */
  inUse: 'USED_BY_LOAN',
} as const;

const rate = z
  .union([z.number(), z.string().trim().regex(/^\d{1,3}(\.\d{1,3})?$/, 'Give the rate as a percent, like 6.5.').transform(Number)], { error: 'Give the rate as a percent, like 6.5.' })
  .refine((value) => value >= 0 && value <= 100, 'A rate is from 0 to 100 percent.')
  .refine((value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6, 'A rate has at most 3 decimals.');

const rates = z
  .array(z.object({ effective_date: calendarDay, rate }))
  .min(1, 'Give the loan’s interest rate.')
  .max(MAX_LOAN_RATES, `A loan keeps up to ${MAX_LOAN_RATES} rates.`)
  .refine((list) => new Set(list.map((entry) => entry.effective_date)).size === list.length, 'Two rates start on the same day.');

const amountAbove0 = (what: string) => moneyInput(`${what} must be a number`).refine(isPositiveDecimal, `${what} must be more than 0`);
const text = (what: string) => z.string({ error: `${what} must be text` }).nullable();

const loanFields = {
  name: z.string({ error: 'Name the loan.' }).trim().min(1, 'Name the loan.').max(100, 'A loan’s name can be at most 100 characters.'),
  kind: loanKind,
  original_amount: amountAbove0('The original amount').nullable(),
  start_date: calendarDay.nullable(),
  term_months: wholeNumberInput(1, MAX_LOAN_TERM_MONTHS, `A term is 1 to ${MAX_LOAN_TERM_MONTHS} months.`).nullable(),
  /** The part of each payment that isn't the loan's: taxes, insurance, fees. */
  escrow_amount: moneyInput('Escrow must be a number').refine(isNonNegativeDecimal, 'Escrow can’t be below 0.'),
  /** The lender's website, stored as merchantWebsite reads it. */
  website: merchantWebsite,
  notes: text('notes'),
  instructions: text('instructions'),
  rates,
};

/** An account made with the loan: what is owed on it today becomes its opening balance. */
const newLoanAccount = z.object({
  name: z.string({ error: 'Name the account.' }).trim().min(1, 'Name the account.').max(100, 'An account’s name can be at most 100 characters.'),
  account_type: loanAccountType,
  institution_id: rowIdInput('institution_id must be an institution id').nullable().optional(),
  owed: amountAbove0('What you owe'),
});

/** A bill made with the loan: due every month from `next_payment_date` on. */
const newLoanBill = z.object({
  name: z.string({ error: 'Name the bill.' }).trim().min(1, 'Name the bill.').max(100, 'A bill’s name can be at most 100 characters.'),
  /** The whole payment, escrow included. */
  amount: amountAbove0('The payment'),
  next_payment_date: calendarDay,
  category_id: rowIdInput('category_id must be a category id').nullable().optional(),
});

/**
 * POST /api/loans: the loan, with the account its balance is in (one there is, or a new one) and
 * the bill that pays it (one there is, a new one, or none for now).
 */
export const loanCreateSchema = z
  .object({
    ...loanFields,
    kind: loanKind.default('other'),
    original_amount: loanFields.original_amount.optional(),
    start_date: loanFields.start_date.optional(),
    term_months: loanFields.term_months.optional(),
    escrow_amount: loanFields.escrow_amount.default(0),
    website: loanFields.website.optional(),
    notes: loanFields.notes.optional(),
    instructions: loanFields.instructions.optional(),
    account_uuid: z.uuid({ error: 'Choose the loan’s account.' }).optional(),
    new_account: newLoanAccount.optional(),
    bill_uuid: z.uuid({ error: 'Choose the bill that pays the loan.' }).nullable().optional(),
    new_bill: newLoanBill.optional(),
  })
  .superRefine((loan, context) => {
    if ((loan.account_uuid === undefined) === (loan.new_account === undefined)) {
      context.addIssue({ code: 'custom', path: ['account_uuid'], message: 'Choose the loan’s account, or make a new one.' });
    }
    if (loan.bill_uuid != null && loan.new_bill !== undefined) {
      context.addIssue({ code: 'custom', path: ['bill_uuid'], message: 'Choose the loan’s bill, or make a new one, not both.' });
    }
  });
export type LoanCreateInput = z.infer<typeof loanCreateSchema>;
export type LoanCreateRequest = z.input<typeof loanCreateSchema>;

/** PUT /api/loans/:uuid: the fields to change. `rates` replaces them all; `bill_uuid: null` unlinks the bill. */
export const loanUpdateSchema = z
  .object({
    ...loanFields,
    status: loanStatus,
    account_uuid: z.uuid({ error: 'Choose the loan’s account.' }),
    bill_uuid: z.uuid({ error: 'Choose the bill that pays the loan.' }).nullable(),
    new_bill: newLoanBill,
  })
  .partial()
  .refine((loan) => loan.bill_uuid == null || loan.new_bill === undefined, { path: ['bill_uuid'], message: 'Choose the loan’s bill, or make a new one, not both.' });
export type LoanUpdateInput = z.infer<typeof loanUpdateSchema>;
export type LoanUpdateRequest = z.input<typeof loanUpdateSchema>;

/** A payoff plan's own fields. The one-time and yearly payments each go with their day or month. */
const planFields = z.object({
  name: z.string({ error: 'Name the plan.' }).trim().min(1, 'Name the plan.').max(60, 'A plan’s name can be at most 60 characters.'),
  /** The whole payment each month, escrow included. */
  monthly_payment: amountAbove0('The monthly payment'),
  one_time_amount: amountAbove0('The one-time payment').nullable().optional(),
  one_time_date: calendarDay.nullable().optional(),
  yearly_amount: amountAbove0('The yearly payment').nullable().optional(),
  yearly_month: wholeNumberInput(1, 12, 'A month is 1 to 12.').nullable().optional(),
});

function checkExtras(
  plan: { one_time_amount?: unknown; one_time_date?: unknown; yearly_amount?: unknown; yearly_month?: unknown },
  context: z.RefinementCtx,
): void {
  if ((plan.one_time_amount == null) !== (plan.one_time_date == null)) {
    context.addIssue({ code: 'custom', path: ['one_time_date'], message: 'A one-time payment needs its amount and its day.' });
  }
  if ((plan.yearly_amount == null) !== (plan.yearly_month == null)) {
    context.addIssue({ code: 'custom', path: ['yearly_month'], message: 'A yearly payment needs its amount and its month.' });
  }
}

/** POST /api/loans/:uuid/plans: save a payoff plan. */
export const loanPlanCreateSchema = planFields.superRefine(checkExtras);
export type LoanPlanCreateInput = z.infer<typeof loanPlanCreateSchema>;
export type LoanPlanCreateRequest = z.input<typeof loanPlanCreateSchema>;

/** GET /api/loans/:uuid/payments: how many of the latest payments. */
export const loanPaymentsQuery = z.object({ limit: queryInt({ min: 1, max: 600, default: 60 }) });

const queryAmountAbove0 = (what: string) => emptyAsUndefined(amountAbove0(what));
const queryAmountFrom0 = (what: string) => emptyAsUndefined(moneyInput(`${what} must be a number`).refine(isNonNegativeDecimal, `${what} can’t be below 0`));
/**
 * GET /api/loans/:uuid/what-if: a plan to try, nothing saved. What is left out stays as the loan
 * has it now: the payment is the bill's.
 */
export const loanWhatIfQuery = z
  .object({
    monthly_payment: queryAmountAbove0('monthly_payment'),
    one_time_amount: queryAmountAbove0('one_time_amount'),
    one_time_date: queryCalendarDay(),
    yearly_amount: queryAmountAbove0('yearly_amount'),
    yearly_month: emptyAsUndefined(wholeNumberInput(1, 12, 'yearly_month must be 1 to 12.')),
    /** Answers the payment that has it paid off by then. */
    payoff_date: queryCalendarDay(),
    /** A refinance: its rate and term, and what closing it costs. */
    refinance_rate: emptyAsUndefined(rate),
    refinance_months: emptyAsUndefined(wholeNumberInput(1, MAX_LOAN_TERM_MONTHS, `refinance_months must be 1 to ${MAX_LOAN_TERM_MONTHS}.`)),
    refinance_costs: queryAmountFrom0('refinance_costs'),
  })
  .superRefine((query, context) => {
    checkExtras(query, context);
    if ((query.refinance_rate === undefined) !== (query.refinance_months === undefined)) {
      context.addIssue({ code: 'custom', path: ['refinance_months'], message: 'A refinance needs its rate and its term in months.' });
    }
  });
export type LoanWhatIfQuery = z.infer<typeof loanWhatIfQuery>;

/** GET /api/loans/payoff-order: one extra amount a month for every loan. */
export const loanPayoffOrderQuery = z.object({ extra_monthly: queryAmountFrom0('extra_monthly') });

// The answers.

export const loanPlanResponseSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  /** The plan the loan follows: its payment is the bill's, so it changes with the bill. */
  in_use: z.boolean(),
  /** The whole payment each month, escrow included; the bill's for the plan in use. */
  monthly_payment: nullableResponseAmount,
  one_time_amount: nullableResponseAmount,
  one_time_date: nullableDayText,
  yearly_amount: nullableResponseAmount,
  yearly_month: z.number().int().nullable(),
});
export type LoanPlan = z.infer<typeof loanPlanResponseSchema>;

/** How a way of paying ends: when it is paid off, what the interest comes to. */
export const loanOutcomeResponseSchema = z.object({
  /** The whole payment each month, escrow included. */
  monthly_payment: responseAmount,
  /** null when it is never paid off this way. */
  payoff_date: nullableDayText,
  /** Payments left; null when it is never paid off. */
  months: z.number().int().nullable(),
  /** The interest still to pay; null when it is never paid off. */
  interest: nullableResponseAmount,
  /** Whether the payment is more than a month's interest: one that isn't never pays the loan off. */
  covers_interest: z.boolean(),
});
export type LoanOutcome = z.infer<typeof loanOutcomeResponseSchema>;

export const loanResponseSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  kind: loanKind,
  status: loanStatus,
  original_amount: nullableResponseAmount,
  start_date: nullableDayText,
  term_months: z.number().int().nullable(),
  escrow_amount: responseAmount,
  image_path: z.string().nullable(),
  website: z.string().nullable(),
  notes: z.string().nullable(),
  instructions: z.string().nullable(),
  created_at: instant,
  updated_at: instant,
  /** Today's rate, percent a year. */
  rate: z.number(),
  /** Every rate, by the day it starts. */
  rates: z.array(z.object({ effective_date: dayText, rate: z.number() })),
  account: z.object({
    uuid: z.uuid(),
    name: z.string(),
    account_type: z.string(),
    institution_name: z.string().nullable(),
    closed: z.boolean(),
    /** Its balance comes from a bank connection; else it is kept by hand. */
    synced: z.boolean(),
    /** The day of its latest transaction or sync: how old the balance is. */
    balance_as_of: nullableDayText,
  }),
  bill: z
    .object({
      uuid: z.uuid(),
      name: z.string(),
      /** Its default monthly amount: the loan's payment, escrow included. */
      monthly_amount: responseAmount,
      /** The next due date not paid yet. */
      next_payment_date: dayText,
      /** The day of the month it is due. */
      due_day: z.number().int(),
      /** Archived since the loan was paid off: nothing is due on the Bills page, even if the loan is owed on again. */
      archived: z.boolean(),
    })
    .nullable(),
  /** The account's balance, as money owed: 0 when nothing is. null when it can't be worked out. */
  owed: nullableResponseAmount,
  paid_off: z.boolean(),
  /** How much of the original amount is paid, 0 to 100; null without an original amount. */
  paid_percent: z.number().nullable(),
  /** Where the loan is heading, as it is paid now. null without a bill, or once paid off. */
  outlook: loanOutcomeResponseSchema.nullable(),
  /** The schedule it began with. null without an original amount, a start date and a term. */
  schedule: z
    .object({
      payoff_date: dayText,
      /** What was to be owed by today. */
      owed: responseAmount,
      /** Months ahead of it the outlook pays the loan off; below 0 is behind; null without an outlook that ends. */
      months_ahead: z.number().int().nullable(),
    })
    .nullable(),
  plans: z.array(loanPlanResponseSchema),
});
export type Loan = z.infer<typeof loanResponseSchema>;

/** GET /api/loans */
export const loansResponseSchema = z.object({ today: dayText, loans: z.array(loanResponseSchema) });
export type LoansAnswer = z.infer<typeof loansResponseSchema>;
/** The create, update, picture and plan answers. */
export const loanAnswerSchema = z.object({ loan: loanResponseSchema });

/** GET /api/loans/:uuid: the loan, with what was owed at each month end so far, and today. */
export const loanDetailResponseSchema = z.object({
  today: dayText,
  loan: loanResponseSchema,
  history: z.array(z.object({ date: dayText, owed: responseAmount })),
});
export type LoanDetail = z.infer<typeof loanDetailResponseSchema>;

/**
 * A payment filed under the loan's bill, split as the loan's rate says. The split is worked out,
 * never written on the transaction; null where what was owed that day isn't known.
 */
export const loanPaymentResponseSchema = z.object({
  transaction_uuid: z.uuid(),
  date: dayText,
  description: z.string().nullable(),
  account: z.string().nullable(),
  type: z.string(),
  amount: responseAmount,
  interest: nullableResponseAmount,
  escrow: nullableResponseAmount,
  principal: nullableResponseAmount,
  /** Paid on top of the month's payment, all of it off the balance. */
  extra: nullableResponseAmount,
});
export type LoanPayment = z.infer<typeof loanPaymentResponseSchema>;
/** GET /api/loans/:uuid/payments: the latest payments, newest first, and how many there are. */
export const loanPaymentsResponseSchema = z.object({ payments: z.array(loanPaymentResponseSchema), total: z.number().int() });
export type LoanPayments = z.infer<typeof loanPaymentsResponseSchema>;

/** GET /api/loans/:uuid/what-if */
export const loanWhatIfResponseSchema = z.object({
  /** As it is paid now. */
  now: loanOutcomeResponseSchema,
  tried: loanOutcomeResponseSchema,
  /** The whole monthly payment, escrow included, that pays it off by `payoff_date`; null when not asked, or there is no payment before then. */
  payment_for_payoff_date: nullableResponseAmount,
  refinance: z
    .object({
      monthly_payment: responseAmount,
      payoff_date: nullableDayText,
      interest: nullableResponseAmount,
      /** Months until the lower payment pays the closing costs back; null when it isn't lower. */
      break_even_months: z.number().int().nullable(),
      /** The interest it saves less the closing costs; below 0 when it costs more. */
      saves: nullableResponseAmount,
    })
    .nullable(),
});
export type LoanWhatIf = z.infer<typeof loanWhatIfResponseSchema>;

const payoffPlanSchema = z.object({
  order: z.enum(LOAN_PAYOFF_ORDERS),
  debt_free_date: nullableDayText,
  interest: nullableResponseAmount,
  loans: z.array(z.object({ uuid: z.uuid(), name: z.string(), payoff_date: nullableDayText })),
});
/** GET /api/loans/payoff-order: every loan with a bill, paid as now, and each order with the extra. */
export const loanPayoffOrderResponseSchema = z.object({
  extra_monthly: responseAmount,
  now: z.object({ debt_free_date: nullableDayText, interest: nullableResponseAmount }),
  plans: z.array(payoffPlanSchema),
  /** Loans left out: no bill pays them, so there is no payment to plan with. */
  without_bill: z.array(z.object({ uuid: z.uuid(), name: z.string() })),
});
export type LoanPayoffOrderAnswer = z.infer<typeof loanPayoffOrderResponseSchema>;

/** A way to pay a loan: what a saved plan or the calculator holds. */
export interface LoanPlanTerms {
  /** The whole payment, escrow included; the bill's when left out. */
  monthly_payment?: number | string | null | undefined;
  one_time_amount?: number | string | null | undefined;
  one_time_date?: string | null | undefined;
  yearly_amount?: number | string | null | undefined;
  yearly_month?: number | null | undefined;
}

/** What {@link loanTermsOf} reads of a loan. */
export type LoanForTerms = Pick<Loan, 'owed' | 'escrow_amount' | 'rates' | 'bill' | 'plans'>;

/**
 * What a loan's payoff is worked out from, paid as `plan` says, or without one as it is paid now:
 * the bill's payment, with the one-time and yearly payments of the plan in use. null for a loan with
 * no bill or no known balance. A one-time payment dated before `today` is in the balance already.
 */
export function loanTermsOf(loan: LoanForTerms, today: string, plan?: LoanPlanTerms): LoanTerms | null {
  if (!loan.bill || loan.owed === null) return null;
  const way: LoanPlanTerms = plan ?? loan.plans.find((candidate) => candidate.in_use) ?? {};
  return {
    owedCents: amountCents(loan.owed),
    paymentCents: amountCents(way.monthly_payment ?? loan.bill.monthly_amount) - amountCents(loan.escrow_amount),
    nextPayment: loan.bill.next_payment_date,
    dueDay: loan.bill.due_day,
    rates: loan.rates,
    oneTime: way.one_time_amount != null && way.one_time_date != null && way.one_time_date >= today ? { date: way.one_time_date, cents: amountCents(way.one_time_amount) } : null,
    yearly: way.yearly_amount != null && way.yearly_month != null ? { month: way.yearly_month, cents: amountCents(way.yearly_amount) } : null,
  };
}

/** What a loan reads of the budget item that pays it. */
export interface LoanBillFields {
  isbill: boolean | null;
  status?: string | null | undefined;
  expense_type: string | null;
  recurring_payment_frequency: number | null;
  recurring_next_payment_date: string | null;
  recurring_payment_amount: unknown;
  default_budget_amount: unknown;
}

/** The monthly payment a bill makes, in cents: its default monthly amount, or its due amount while it has none. */
export const loanBillPaymentCents = (bill: Pick<LoanBillFields, 'default_budget_amount' | 'recurring_payment_amount'>): number =>
  Math.abs(amountCents(bill.default_budget_amount) || amountCents(bill.recurring_payment_amount));

/** Why a budget item can't pay a loan, or null when it can: an active bill, due every month from a day on, with an amount. */
export function loanBillProblem(bill: LoanBillFields): string | null {
  if (bill.isbill !== true || bill.expense_type === budgetExpenseType.enum.Income) return 'It isn’t a bill.';
  if ((bill.status ?? budgetItemStatus.enum.active) !== budgetItemStatus.enum.active) return 'It isn’t active.';
  if (bill.recurring_payment_frequency !== 1) return 'It isn’t due every month.';
  if (!bill.recurring_next_payment_date) return 'It has no due date.';
  if (loanBillPaymentCents(bill) === 0) return 'It has no amount.';
  return null;
}
