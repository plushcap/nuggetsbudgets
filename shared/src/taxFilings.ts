import { z } from 'zod';
import { attachmentResponseSchema } from './attachments.js';
import { calendarDay, centsInput, isPositiveDecimal, optionalText, percentInput } from './primitives.js';
import { STATE_METHODS } from './taxEstimate.js';
import { dayText, instant, nullableDayText, nullableResponseAmount, nullableResponseDecimal, responseAmount } from './responses.js';

/**
 * Tax filings: a household's income tax return for a year (/api/tax-filings). It keeps the record
 * (what was filed, paid and refunded, the forms to expect, the documents) and an estimate of the
 * tax (taxEstimate.ts) for the year not filed yet and the one after it. It prepares and sends no
 * return, and no field takes a Social Security number.
 */

export const TAX_FILING_STATUSES = ['married', 'single'] as const;
export const taxFilingStatus = z.enum(TAX_FILING_STATUSES);
export const TAX_JURISDICTIONS = ['federal', 'state'] as const;
export const taxJurisdiction = z.enum(TAX_JURISDICTIONS);
export type TaxJurisdiction = z.infer<typeof taxJurisdiction>;
export const TAX_RETURN_STATUSES = ['extension', 'filed'] as const;
export const taxReturnStatus = z.enum(TAX_RETURN_STATUSES);
export type TaxReturnStatus = z.infer<typeof taxReturnStatus>;
/** Money outside withholding: a quarterly payment, one sent with an extension, the balance due, or a refund received. */
export const TAX_PAYMENT_KINDS = ['estimated', 'extension', 'balance', 'refund'] as const;
export const taxPaymentKind = z.enum(TAX_PAYMENT_KINDS);
export type TaxPaymentKind = z.infer<typeof taxPaymentKind>;
export const TAX_FORMS = ['W-2', '1099-INT', '1099-DIV', '1099-B', '1099-R', '1099-SA', '1099-G', '1099-MISC', '1099-NEC', '1098', '1095', '5498', 'K-1', 'other'] as const;
export const taxForm = z.enum(TAX_FORMS);
export type TaxForm = z.infer<typeof taxForm>;
export const TAX_FORM_STATUSES = ['expected', 'received', 'not_needed'] as const;
export const taxFormStatus = z.enum(TAX_FORM_STATUSES);
export type TaxFormStatus = z.infer<typeof taxFormStatus>;

/** The lines of the estimate a person can type (tax_filing_amounts.line), in the order the page shows them. */
export const TAX_LINES = [
  'other_wages',
  'interest',
  'dividends',
  'qualified_dividends',
  'short_term_gains',
  'long_term_gains',
  'other_income',
  'adjustments',
  'mortgage_interest',
  'property_taxes',
  'charitable_gifts',
  'other_itemized',
  'federal_credits',
  'state_subtractions',
  'state_credits',
  'other_federal_withheld',
  'other_state_withheld',
  'prior_year_tax',
  'prior_year_agi',
] as const;
export const taxLine = z.enum(TAX_LINES);
export type TaxLine = z.infer<typeof taxLine>;

/** A loss, or a business's. */
const MAY_BE_NEGATIVE: ReadonlySet<TaxLine> = new Set(['short_term_gains', 'long_term_gains', 'other_income']);
export const taxLineMayBeNegative = (line: TaxLine): boolean => MAY_BE_NEGATIVE.has(line);

export const TAX_LINE_GROUPS = ['income', 'deductions', 'credits', 'withholding', 'last_year'] as const;
export type TaxLineGroup = (typeof TAX_LINE_GROUPS)[number];

/** What each line is called and holds. */
export const TAX_LINE_INFO: Readonly<Record<TaxLine, { group: TaxLineGroup; label: string; hint: string }>> = {
  other_wages: { group: 'income', label: 'Other wages', hint: 'Pay with no paychecks or W-2 here.' },
  interest: { group: 'income', label: 'Interest', hint: 'Taxable interest, from each 1099-INT.' },
  dividends: { group: 'income', label: 'Dividends', hint: 'All ordinary dividends (1099-DIV box 1a), reinvested ones too.' },
  qualified_dividends: { group: 'income', label: 'Qualified part of dividends', hint: 'Taxed at the lower rates (1099-DIV box 1b).' },
  short_term_gains: { group: 'income', label: 'Short-term gains', hint: 'Sold within a year. A loss is below zero.' },
  long_term_gains: { group: 'income', label: 'Long-term gains', hint: 'Held over a year. A loss is below zero.' },
  other_income: { group: 'income', label: 'Other income', hint: 'Taxable pensions, retirement withdrawals, Social Security’s taxable part, business income.' },
  adjustments: { group: 'income', label: 'Adjustments', hint: 'Taken off income before the deduction: an HSA or IRA contribution made outside pay.' },
  mortgage_interest: { group: 'deductions', label: 'Mortgage interest', hint: 'The part the IRS lets you deduct (1098).' },
  property_taxes: { group: 'deductions', label: 'Property and vehicle taxes', hint: 'State income tax is added from your withholding.' },
  charitable_gifts: { group: 'deductions', label: 'Gifts to charity', hint: 'Cash gifts.' },
  other_itemized: { group: 'deductions', label: 'Other itemized deductions', hint: 'Such as medical costs over 7.5% of income.' },
  federal_credits: { group: 'credits', label: 'Other federal credits', hint: 'The child tax credit is worked out from the children above.' },
  state_subtractions: { group: 'credits', label: 'State subtractions', hint: 'Income your state doesn’t tax, or exemptions it gives.' },
  state_credits: { group: 'credits', label: 'State credits', hint: 'Taken off the state tax.' },
  other_federal_withheld: { group: 'withholding', label: 'Other federal withholding', hint: 'Withheld with no paycheck or W-2 here, such as on a 1099.' },
  other_state_withheld: { group: 'withholding', label: 'Other state withholding', hint: 'Withheld with no paycheck or W-2 here.' },
  prior_year_tax: { group: 'last_year', label: 'Last year’s total federal tax', hint: 'Form 1040 line 24. Used to check for an underpayment penalty.' },
  prior_year_agi: { group: 'last_year', label: 'Last year’s adjusted gross income', hint: 'Form 1040 line 11.' },
};

/** The two years with an estimate: the one not filed yet, and the one after. Last year's counts until it is filed or its extension has run out (October 15). */
export function estimateYears(today: string, filedYears: readonly number[]): [number, number] {
  const year = Number(today.slice(0, 4));
  const waiting = today <= `${year}-10-15` && !filedYears.includes(year - 1);
  const first = waiting ? year - 1 : year;
  return [first, first + 1];
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export const TAX_FILING_YEARS = { min: 1970, max: 2100 } as const;
export const TAX_FORMS_MAX = 100;
export const TAX_PAYMENTS_MAX = 60;

const money = (what: string) => centsInput(`${what} must be a number with at most 2 decimals.`);

const settings = {
  filing_status: taxFilingStatus,
  /** Whose single return it is; left out, everyone's pay counts. */
  person_uuid: z.uuid().nullable().default(null),
  state: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/, 'A state is its two-letter code, such as SC.')
    .transform((state) => state.toUpperCase())
    .nullable()
    .default(null),
  /** For a state whose rules the app doesn't have: its rate on federal taxable income, in percent. */
  state_rate_percent: z.number().min(0, 'A rate is from 0 to 20%.').max(20, 'A rate is from 0 to 20%.').nullable().default(null),
  filers_65: z.number().int().min(0).max(2).default(0),
  /** Children under 17 at the year's end. */
  children: z.number().int().min(0).max(20).default(0),
  notes: optionalText(1000, 'Notes must be 1000 characters or fewer.')
    .nullable()
    .default(null),
  /** The figures typed, by line; one left out is worked out from the ledger's records. */
  amounts: z
    .partialRecord(taxLine, money('An amount'))
    .superRefine((amounts, ctx) => {
      for (const [line, amount] of Object.entries(amounts)) {
        if (Number(amount) < 0 && !taxLineMayBeNegative(line as TaxLine)) ctx.addIssue({ code: 'custom', path: [line], message: `${TAX_LINE_INFO[line as TaxLine].label} can’t be below zero.` });
      }
    })
    .default({}),
};
const personIsSingles = (body: { filing_status: string; person_uuid: string | null }) => body.person_uuid === null || body.filing_status === 'single';
const oneFilerSingle = (body: { filing_status: string; filers_65: number }) => body.filing_status !== 'single' || body.filers_65 <= 1;
const ONE_FILER_SINGLE = { message: 'A single return has one filer, so at most one is 65 or older.', path: ['filers_65'] };
const PERSON_IS_SINGLES = { message: 'A joint return counts everyone: only a single return names a person.', path: ['person_uuid'] };

/** POST /api/tax-filings: a year begun. */
export const taxFilingCreateSchema = z
  .object({ tax_year: z.number().int('A tax year is a whole year, such as 2026.').min(TAX_FILING_YEARS.min).max(TAX_FILING_YEARS.max), ...settings })
  .refine(personIsSingles, PERSON_IS_SINGLES)
  .refine(oneFilerSingle, ONE_FILER_SINGLE);
export type TaxFilingCreateBody = z.infer<typeof taxFilingCreateSchema>;
export type TaxFilingCreateInput = z.input<typeof taxFilingCreateSchema>;

/** PUT /api/tax-filings/:uuid: how it files and the typed figures, replaced whole. */
export const taxFilingUpdateSchema = z.object(settings).refine(personIsSingles, PERSON_IS_SINGLES).refine(oneFilerSingle, ONE_FILER_SINGLE);
export type TaxFilingUpdateBody = z.infer<typeof taxFilingUpdateSchema>;
export type TaxFilingUpdateInput = z.input<typeof taxFilingUpdateSchema>;

const figure = (what: string) => money(what).nullable().default(null);
/** PUT /api/tax-filings/:uuid/returns/federal, …/state: a return filed, or its extension. */
export const taxReturnSchema = z
  .object({
    status: taxReturnStatus,
    /** Null for an extension, and for a filed return whose day isn't known. */
    filed_on: calendarDay.nullable().default(null),
    adjusted_gross_income: figure('Adjusted gross income'),
    taxable_income: figure('Taxable income'),
    total_tax: figure('Total tax'),
    total_payments: figure('Total payments'),
    /** What came back; below 0, what was owed. */
    refund: figure('The refund or amount owed'),
    /** As the return's summary prints it: tax software may leave some taxes out, so it is never worked out here. */
    effective_tax_rate_percent: percentInput('effective_tax_rate_percent', 2, 5, 0, 100).nullable().default(null),
  })
  .refine((body) => body.status === 'filed' || body.filed_on === null, { message: 'Only a filed return has a day it was filed.', path: ['filed_on'] })
  .refine(
    ({ status, ...recorded }) => status !== 'filed' || Object.values(recorded).some((value) => value !== null),
    { message: 'A filed return has the day it was filed or one of its figures.', path: ['filed_on'] },
  );
export type TaxReturnBody = z.infer<typeof taxReturnSchema>;
export type TaxReturnInput = z.input<typeof taxReturnSchema>;

/** POST /api/tax-filings/:uuid/payments, and PUT …/payments/:paymentUuid. */
export const taxPaymentSchema = z.object({
  jurisdiction: taxJurisdiction,
  kind: taxPaymentKind,
  paid_on: calendarDay,
  amount: money('The amount').refine(isPositiveDecimal, 'The amount must be more than 0.'),
  /** The transaction it is. */
  transaction_uuid: z.uuid().nullable().default(null),
});
export type TaxPaymentBody = z.infer<typeof taxPaymentSchema>;
export type TaxPaymentInput = z.input<typeof taxPaymentSchema>;

/** PUT /api/tax-filings/:uuid/forms: a form marked, from one of the ledger's accounts or an issuer typed. */
export const taxFormSchema = z
  .object({
    /** One added before, by its uuid. */
    uuid: z.uuid().optional(),
    form: taxForm,
    account_uuid: z.uuid().nullable().default(null),
    issuer: z.string().trim().min(1).max(100, 'An issuer’s name must be 100 characters or fewer.').nullable().default(null),
    status: taxFormStatus,
  })
  .refine((body) => (body.account_uuid === null) !== (body.issuer === null), { message: 'A form comes from an account or an issuer: name one.', path: ['issuer'] });
export type TaxFormBody = z.infer<typeof taxFormSchema>;
export type TaxFormInput = z.input<typeof taxFormSchema>;

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

const named = z.object({ uuid: z.uuid(), name: z.string() });
const wholeCents = z.number().int();

/** The estimate (taxEstimate.ts), in cents. */
export const taxEstimateSchema = z.object({
  wages: wholeCents,
  /** Gains less losses, a net loss to its yearly limit. */
  net_gains: wholeCents,
  total_income: wholeCents,
  agi: wholeCents,
  deduction: z.object({
    kind: z.enum(['standard', 'itemized']),
    standard: wholeCents,
    itemized: wholeCents,
    /** State and local taxes itemized, after the cap, and before it. */
    state_and_local: wholeCents,
    state_and_local_paid: wholeCents,
    charity: wholeCents,
    amount: wholeCents,
  }),
  taxable_income: wholeCents,
  income_tax: wholeCents,
  gains_tax: wholeCents,
  child_credit: wholeCents,
  other_credits: wholeCents,
  investment_tax: wholeCents,
  additional_medicare_tax: wholeCents,
  total_tax: wholeCents,
  paid: wholeCents,
  /** What comes back, or below 0 what is owed. */
  refund: wholeCents,
  marginal_rate_percent: z.number(),
  /** total_tax ÷ total_income, in percent. */
  effective_rate_percent: z.number(),
  underpayment: z.object({
    /** `unknown`: under 90% is paid in, and last year's tax, which may be the lower bar, isn't known. */
    status: z.enum(['safe', 'short', 'unknown']),
    /** The least to have paid in for no penalty, by what is known; null when nothing is due. */
    needed: wholeCents.nullable(),
    paid: wholeCents,
  }),
  state: z.object({
    code: z.string().nullable(),
    method: z.enum(STATE_METHODS),
    deduction: wholeCents,
    taxable_income: wholeCents,
    total_tax: wholeCents,
    paid: wholeCents,
    refund: wholeCents,
  }),
});

export type TaxEstimate = z.infer<typeof taxEstimateSchema>;

/** Where a line's figure comes from: typed for the year, the ledger's records, the year before's, or nowhere (it counts as 0). */
export const TAX_LINE_SOURCES = ['entered', 'records', 'last_year', 'none'] as const;
export type TaxLineSource = (typeof TAX_LINE_SOURCES)[number];
export const taxEstimateLineSchema = z.object({
  line: taxLine,
  amount: responseAmount,
  source: z.enum(TAX_LINE_SOURCES),
  /** What the records or the year before come to, when a typed figure is used instead. */
  instead_of: nullableResponseAmount,
});
export type TaxEstimateLine = z.infer<typeof taxEstimateLineSchema>;

/** A person's pay from one employer for the year. */
export const taxEstimateJobSchema = z.object({
  person: named,
  employer: named,
  /** `w2`: its W-2 is in; `paychecks`: its stubs, and the ones still to come at the latest pay; `expected`: a year not begun. */
  source: z.enum(['w2', 'paychecks', 'expected']),
  wages: responseAmount,
  federal_withheld: responseAmount,
  state_withheld: responseAmount,
  /** The paydays counted that haven't come yet. */
  paychecks_to_come: z.number().int(),
});
export type TaxEstimateJobAnswer = z.infer<typeof taxEstimateJobSchema>;

export const taxEstimateAnswerSchema = z.object({
  /** Pay, and the vests that have happened. */
  without_vests: taxEstimateSchema,
  /** With the year's vests still to come; null with none. */
  with_vests: taxEstimateSchema.nullable(),
  vests: z
    .object({
      count: z.number().int(),
      /** Vests left out because their stock has no price. */
      unpriced: z.number().int(),
      value: responseAmount,
      federal_withheld: responseAmount,
      state_withheld: responseAmount,
      /** The federal tax they add, and how much of it withholding won't cover (0 when it does). */
      federal_tax: responseAmount,
      federal_gap: responseAmount,
    })
    .nullable(),
  jobs: z.array(taxEstimateJobSchema),
  lines: z.array(taxEstimateLineSchema),
  /** The years its federal and state figures are from: before the year itself when its own aren't published here yet. */
  federal_rules_year: z.number().int(),
  state_rules_year: z.number().int().nullable(),
  state_notes: z.string().nullable(),
});
export type TaxEstimateAnswer = z.infer<typeof taxEstimateAnswerSchema>;

export const taxReturnAnswerSchema = z.object({
  jurisdiction: taxJurisdiction,
  status: taxReturnStatus,
  filed_on: nullableDayText,
  adjusted_gross_income: nullableResponseAmount,
  taxable_income: nullableResponseAmount,
  total_tax: nullableResponseAmount,
  total_payments: nullableResponseAmount,
  refund: nullableResponseAmount,
  effective_tax_rate_percent: nullableResponseDecimal,
});
export type TaxReturnAnswer = z.infer<typeof taxReturnAnswerSchema>;

export const taxPaymentAnswerSchema = z.object({
  uuid: z.uuid(),
  jurisdiction: taxJurisdiction,
  kind: taxPaymentKind,
  paid_on: dayText,
  amount: responseAmount,
  transaction: z.object({ uuid: z.uuid(), transaction_date: dayText, name: z.string().nullable() }).nullable(),
});
export type TaxPaymentAnswer = z.infer<typeof taxPaymentAnswerSchema>;

export const taxFormAnswerSchema = z.object({
  /** One marked or added; null while it is only expected from the records. */
  uuid: z.uuid().nullable(),
  form: taxForm,
  /** Who sends it. */
  issuer: z.string(),
  /** Whose W-2. */
  person: named.nullable(),
  account_uuid: z.uuid().nullable(),
  w2_uuid: z.uuid().nullable(),
  status: taxFormStatus,
  /** Expected from the paychecks, accounts and loans, rather than added by hand. */
  from_records: z.boolean(),
});
export type TaxFormAnswer = z.infer<typeof taxFormAnswerSchema>;

const filingHead = {
  uuid: z.uuid(),
  tax_year: z.number().int(),
  filing_status: taxFilingStatus,
  state: z.string().nullable(),
};

/** A year in the list. */
export const taxFilingSummarySchema = z.object({
  ...filingHead,
  returns: z.array(taxReturnAnswerSchema),
  /** Forms still to come. */
  forms_missing: z.number().int(),
  /** Refund (below 0: owed) estimated, in cents, while the year is one of the two; null for the others. */
  estimate: z.object({ federal: wholeCents, state: wholeCents.nullable() }).nullable(),
});
export type TaxFilingSummary = z.infer<typeof taxFilingSummarySchema>;

/** GET /api/tax-filings: the years begun, newest first. */
export const taxFilingListSchema = z.object({
  today: dayText,
  /** The year not filed yet and the one after, begun or not. */
  estimate_years: z.tuple([z.number().int(), z.number().int()]),
  filings: z.array(taxFilingSummarySchema),
  /** What a year begun starts with: the latest filing's, else what the household suggests. */
  defaults: z.object({ filing_status: taxFilingStatus, person_uuid: z.uuid().nullable(), state: z.string().nullable(), state_rate_percent: nullableResponseDecimal, filers_65: z.number().int(), children: z.number().int() }),
});
export type TaxFilingList = z.infer<typeof taxFilingListSchema>;

/** A document in Taxes that looks like the year's and isn't on the filing. */
export const taxDocumentSuggestionSchema = z.object({ uuid: z.uuid(), name: z.string(), file_extension: z.string(), folder_name: z.string().nullable() });

export const taxFilingDetailSchema = z.object({
  today: dayText,
  filing: z.object({
    ...filingHead,
    person: named.nullable(),
    state_rate_percent: nullableResponseDecimal,
    filers_65: z.number().int(),
    children: z.number().int(),
    notes: z.string().nullable(),
    /** The figures typed for the year, by line. */
    amounts: z.partialRecord(taxLine, responseAmount),
    created_at: instant,
    updated_at: instant,
  }),
  returns: z.array(taxReturnAnswerSchema),
  payments: z.array(taxPaymentAnswerSchema),
  forms: z.array(taxFormAnswerSchema),
  /** Null for a year before the app's tax tables. */
  estimate: taxEstimateAnswerSchema.nullable(),
  attachments: z.array(attachmentResponseSchema),
  suggested_documents: z.array(taxDocumentSuggestionSchema),
});
export type TaxFilingDetail = z.infer<typeof taxFilingDetailSchema>;

/** GET /api/tax-filings/:uuid/payment-candidates: transactions from the year's start to the end of the next that look like a tax office's, and are no filing's yet. */
export const taxPaymentCandidatesSchema = z.object({
  transactions: z.array(z.object({ uuid: z.uuid(), transaction_date: dayText, amount: responseAmount, name: z.string().nullable(), account_name: z.string() })),
});
export type TaxPaymentCandidates = z.infer<typeof taxPaymentCandidatesSchema>;

export const taxFilingDeletedSchema = z.object({ deleted: z.literal(true), uuid: z.uuid() });

/** Refusal codes of the tax filing routes. */
export const TAX_FILING_ERROR_CODES = [
  'TAX_FILING_NOT_FOUND',
  'TAX_PAYMENT_NOT_FOUND',
  'TAX_FORM_NOT_FOUND',
  'TAX_YEAR_EXISTS',
  'TAX_PAYMENT_LINKED',
  'PERSON_HAS_TAX_FILINGS',
  'TAX_FILING_FULL',
  'INVALID_REFERENCE',
  'VALIDATION_ERROR',
] as const;
