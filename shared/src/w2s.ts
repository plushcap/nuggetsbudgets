import { z } from 'zod';
import { attachmentResponseSchema } from './attachments.js';
import { moneyInput, queryInt, queryPage, queryUuid } from './primitives.js';
import { instant, nullableResponseAmount, responseAmount, responseCount } from './responses.js';

/**
 * W-2s: the employer's official statement of a household person's pay and withholding for a tax
 * year, kept as its boxes. A W-2 is a person's (the employee), from an employer, for a tax year;
 * a second W-2 from the same employer for the same year (one with more than four box 12 codes, or
 * under a second EIN) is sequence 2. A W-2c replaces the W-2's figures (`corrected`), never a
 * second record.
 *
 * The boxes are fixed fields, never paycheck categories, each as printed (never negative):
 * 1 wages, 2 federal_income_tax, 3 social_security_wages, 4 social_security_tax, 5 medicare_wages,
 * 6 medicare_tax, 7 social_security_tips, 8 allocated_tips, 10 dependent_care_benefits,
 * 11 nonqualified_plans; box 13's three checkboxes; box b the employer_ein. What repeats is its
 * lines: each box 12 code and amount, each box 14 label and amount, and each printed line of
 * boxes 15-20 (state_local).
 *
 * Never stored: box a (the employee's Social Security number), the employee's name and address
 * (the person is the employee), and box 9. The employer's name and address are the employer
 * record, which keeps its EIN too (employers.ein) to match the next W-2 by.
 */

// ---------------------------------------------------------------------------
// Vocabulary (the CHECK lists; vocabulary.ts names them for the vocabulary test)
// ---------------------------------------------------------------------------

/** w2_lines.box: a box 12 code and amount, a box 14 label and amount, or one printed line of boxes 15-20. */
export const W2_LINE_BOXES = ['box_12', 'box_14', 'state_local'] as const;
export const w2LineBox = z.enum(W2_LINE_BOXES);
export type W2LineBox = z.infer<typeof w2LineBox>;

/**
 * w2_lines.code: the IRS's box 12 codes, in the form instructions' order (there is no I, O, U or X).
 * CC (HIRE exempt wages and tips) was for 2010 only, and is kept for a W-2 of that year.
 */
export const W2_BOX12_CODES = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K', 'L', 'M', 'N', 'P', 'Q', 'R', 'S', 'T', 'V', 'W', 'Y', 'Z',
  'AA', 'BB', 'CC', 'DD', 'EE', 'FF', 'GG', 'HH', 'II',
] as const;
export const w2Box12Code = z.enum(W2_BOX12_CODES);
export type W2Box12Code = z.infer<typeof w2Box12Code>;

/** What each box 12 code reports, in short (the W-2 instructions' words). */
export const W2_BOX12_CODE_MEANINGS: Readonly<Record<W2Box12Code, string>> = {
  A: 'Uncollected Social Security or RRTA tax on tips',
  B: 'Uncollected Medicare tax on tips',
  C: 'Taxable cost of group-term life insurance over $50,000',
  D: 'Elective deferrals to a 401(k) plan',
  E: 'Elective deferrals to a 403(b) plan',
  F: 'Elective deferrals to a 408(k)(6) salary reduction SEP',
  G: 'Elective deferrals and employer contributions to a 457(b) plan',
  H: 'Elective deferrals to a 501(c)(18)(D) tax-exempt organization plan',
  J: 'Nontaxable sick pay',
  K: '20% excise tax on excess golden parachute payments',
  L: 'Substantiated employee business expense reimbursements',
  M: 'Uncollected Social Security or RRTA tax on group-term life insurance over $50,000 (former employees)',
  N: 'Uncollected Medicare tax on group-term life insurance over $50,000 (former employees)',
  P: 'Excludable moving expense reimbursements paid to a member of the Armed Forces',
  Q: 'Nontaxable combat pay',
  R: 'Employer contributions to an Archer MSA',
  S: 'Employee salary reduction contributions to a 408(p) SIMPLE plan',
  T: 'Adoption benefits',
  V: 'Income from exercising nonstatutory stock options',
  W: 'Employer contributions to a health savings account (HSA), yours through a cafeteria plan included',
  Y: 'Deferrals under a section 409A nonqualified deferred compensation plan',
  Z: 'Income under a nonqualified deferred compensation plan that fails section 409A',
  AA: 'Designated Roth contributions to a 401(k) plan',
  BB: 'Designated Roth contributions to a 403(b) plan',
  CC: 'HIRE exempt wages and tips (2010 only)',
  DD: 'Cost of employer-sponsored health coverage',
  EE: 'Designated Roth contributions to a governmental 457(b) plan',
  FF: 'Permitted benefits under a qualified small employer health reimbursement arrangement (QSEHRA)',
  GG: 'Income from qualified equity grants under section 83(i)',
  HH: 'Aggregate deferrals under section 83(i) elections as of the close of the year',
  II: 'Medicaid waiver payments excluded from gross income',
};

/**
 * The W-2's boxes with an amount, each field's box number (box 9 isn't kept). In the form's order;
 * a page or a tool lists them by it.
 */
export const W2_AMOUNT_BOXES = {
  wages: 1,
  federal_income_tax: 2,
  social_security_wages: 3,
  social_security_tax: 4,
  medicare_wages: 5,
  medicare_tax: 6,
  social_security_tips: 7,
  allocated_tips: 8,
  dependent_care_benefits: 10,
  nonqualified_plans: 11,
} as const;
export type W2AmountBox = keyof typeof W2_AMOUNT_BOXES;

/** Box 13's checkboxes. */
export const W2_BOX13_FLAGS = ['statutory_employee', 'retirement_plan', 'third_party_sick_pay'] as const;
export type W2Box13Flag = (typeof W2_BOX13_FLAGS)[number];

/** The most lines a W-2 has here: box 12's and box 14's entries and its lines of boxes 15-20. */
export const W2_LINES_MAX = 40;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const EIN_MESSAGE = 'An EIN is 9 digits, as printed: 12-3456789.';

/**
 * An EIN in a request: "12-3456789" as printed, or its nine digits ("123456789"), stored as
 * printed; empty is none (null). employers.ein and a W-2's employer_ein (box b) take it.
 */
export const einInput = z
  .string()
  .trim()
  .regex(/^(?:[0-9]{2}-?[0-9]{7})?$/, EIN_MESSAGE)
  .transform((ein) => (ein === '' ? null : `${ein.replace('-', '').slice(0, 2)}-${ein.replace('-', '').slice(2)}`));

/** Text the employer printed that may be left blank: trimmed, empty is none (null). */
const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .transform((text) => (text === '' ? null : text));

/** Notes: trimmed, blank is none (null). */
const notesText = optionalText(1000, 'Notes must be 1000 characters or fewer.').nullable();

/**
 * An amount of a box, as printed: at most 2 decimals, never negative, each said with the box's
 * name. Text that isn't a number gets moneyInput's message alone: the two checks after it judge
 * only what they name (NaN is neither negative nor over 2 decimals).
 */
const boxAmount = (what: string) =>
  moneyInput(`${what} must be a number with at most 2 decimals.`)
    .refine((value) => !/\.\d{3,}$/.test(String(value).trim()), `${what} must be a number with at most 2 decimals.`)
    .refine((value) => !(Number(value) < 0), `${what} is never negative: enter it as the W-2 prints it.`);

/** Box 12: a code and its amount. */
export const w2Box12LineInputSchema = z.object({
  box: z.literal('box_12'),
  code: w2Box12Code,
  amount: boxAmount('A box 12 amount'),
});

/** Box 14: the employer's own label, as printed ("CASDI", "UNION DUES"), and its amount. */
export const w2Box14LineInputSchema = z.object({
  box: z.literal('box_14'),
  label: z.string().trim().min(1, 'A box 14 line needs its label, as printed.').max(100, 'A box 14 label must be 100 characters or fewer.'),
  amount: boxAmount('A box 14 amount'),
});

/** One printed line of boxes 15-20: a state (15) or a locality (20), or both, with what the line shows. */
export const w2StateLocalLineInputSchema = z
  .object({
    box: z.literal('state_local'),
    /** Box 15: the state's two-letter code (read in upper case). */
    state: z
      .string()
      .trim()
      .regex(/^(?:[A-Za-z]{2})?$/, 'A state is its two-letter code (box 15), such as CA.')
      .transform((state) => (state === '' ? null : state.toUpperCase()))
      .nullable()
      .optional(),
    /** Box 15: the employer's state ID number, as printed. */
    employer_state_id: optionalText(30, 'The employer’s state ID number must be 30 characters or fewer.').nullable().optional(),
    state_wages: boxAmount('State wages (box 16)').nullable().optional(),
    state_income_tax: boxAmount('State income tax (box 17)').nullable().optional(),
    local_wages: boxAmount('Local wages (box 18)').nullable().optional(),
    local_income_tax: boxAmount('Local income tax (box 19)').nullable().optional(),
    /** Box 20: the locality's name, as printed. */
    locality: optionalText(60, 'A locality’s name must be 60 characters or fewer.').nullable().optional(),
  })
  .refine((line) => (line.state ?? null) !== null || (line.locality ?? null) !== null, {
    message: 'A line of boxes 15-20 names its state (box 15), its locality (box 20), or both.',
    path: ['state'],
  });

/** One line of a W-2 in a request, by its box. */
export const w2LineInputSchema = z.discriminatedUnion('box', [w2Box12LineInputSchema, w2Box14LineInputSchema, w2StateLocalLineInputSchema]);
export type W2LineInput = z.infer<typeof w2LineInputSchema>;

/** 1 for the employer's W-2 of the year; 2 for a second one, and so on. */
const w2Sequence = z.number().int().min(1).max(99);
/** The tax years a W-2 may be for (the tables' CHECK): the list's filter takes only these too. */
export const W2_TAX_YEARS = { min: 1970, max: 2100 } as const;
const taxYear = z.number().int('A tax year is a whole year, such as 2026.').min(W2_TAX_YEARS.min).max(W2_TAX_YEARS.max);

const w2Fields = {
  person_uuid: z.uuid(),
  employer_uuid: z.uuid(),
  tax_year: taxYear,
  /** Box b, as printed; nine digits are taken too. */
  employer_ein: einInput.nullable().optional(),
  /** The figures are a W-2c's corrected amounts. */
  corrected: z.boolean().default(false),
  wages: boxAmount('Wages (box 1)').default(0),
  federal_income_tax: boxAmount('Federal income tax withheld (box 2)').default(0),
  social_security_wages: boxAmount('Social Security wages (box 3)').default(0),
  social_security_tax: boxAmount('Social Security tax withheld (box 4)').default(0),
  medicare_wages: boxAmount('Medicare wages and tips (box 5)').default(0),
  medicare_tax: boxAmount('Medicare tax withheld (box 6)').default(0),
  social_security_tips: boxAmount('Social Security tips (box 7)').default(0),
  allocated_tips: boxAmount('Allocated tips (box 8)').default(0),
  dependent_care_benefits: boxAmount('Dependent care benefits (box 10)').default(0),
  nonqualified_plans: boxAmount('Nonqualified plans (box 11)').default(0),
  statutory_employee: z.boolean().default(false),
  retirement_plan: z.boolean().default(false),
  third_party_sick_pay: z.boolean().default(false),
  notes: notesText.optional(),
  /** Its box 12 and 14 entries and lines of boxes 15-20, each in the order printed. */
  lines: z.array(w2LineInputSchema).max(W2_LINES_MAX, `A W-2 has at most ${W2_LINES_MAX} lines here.`).default([]),
};

/** POST /api/w2s: a W-2 with every line. A box left out is 0, a checkbox unchecked. */
export const w2CreateSchema = z.object({ ...w2Fields, sequence: w2Sequence.default(1) });
export type W2CreateBody = z.infer<typeof w2CreateSchema>;

/**
 * PUT /api/w2s/:uuid: the whole W-2 replaced, every field and line (a box left out is 0, a line
 * left out is gone); without `sequence`, it keeps its own. A W-2c's figures replace the W-2's
 * this way, with `corrected: true`.
 */
export const w2UpdateSchema = z.object({ ...w2Fields, sequence: w2Sequence.optional() });
export type W2UpdateBody = z.infer<typeof w2UpdateSchema>;

const queryYear = () => queryInt({ min: W2_TAX_YEARS.min, max: W2_TAX_YEARS.max });

/** GET /api/w2s: a person's, an employer's, a year's or a range of years', paged. */
export const w2ListQuery = z.object({
  ...queryPage({ defaultLimit: 50, maxLimit: 200 }),
  person: queryUuid(),
  employer: queryUuid(),
  year: queryYear(),
  from_year: queryYear(),
  to_year: queryYear(),
});
export type W2ListQuery = z.infer<typeof w2ListQuery>;

/** GET /api/w2s/summary: every tax year's W-2s added up, a person's, an employer's or both. */
export const w2SummaryQuery = z.object({
  person: queryUuid(),
  employer: queryUuid(),
});
export type W2SummaryQuery = z.infer<typeof w2SummaryQuery>;

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

const lineIdentity = { uuid: z.uuid(), position: z.number().int() };

/** A line as the answers carry it: the request's shape, with its uuid and its place among the W-2's lines. */
export const w2LineResponseSchema = z.discriminatedUnion('box', [
  z.object({ ...lineIdentity, box: z.literal('box_12'), code: w2Box12Code, amount: responseAmount }),
  /** `label` is the employer's text (untrusted). */
  z.object({ ...lineIdentity, box: z.literal('box_14'), label: z.string(), amount: responseAmount }),
  /** `employer_state_id` and `locality` are the employer's text (untrusted). */
  z.object({
    ...lineIdentity,
    box: z.literal('state_local'),
    state: z.string().nullable(),
    employer_state_id: z.string().nullable(),
    state_wages: nullableResponseAmount,
    state_income_tax: nullableResponseAmount,
    local_wages: nullableResponseAmount,
    local_income_tax: nullableResponseAmount,
    locality: z.string().nullable(),
  }),
]);
export type W2LineResponse = z.infer<typeof w2LineResponseSchema>;

/** A W-2 in a list (GET /api/w2s): its boxes and checkboxes, without its lines (counted). */
export const w2ListItemSchema = z.object({
  uuid: z.uuid(),
  person: z.object({ uuid: z.uuid(), name: z.string() }),
  /** The employer record, with the EIN it keeps (`employer_ein` is the one this W-2 prints). */
  employer: z.object({ uuid: z.uuid(), name: z.string(), ein: z.string().nullable() }),
  tax_year: z.number().int(),
  sequence: z.number().int(),
  employer_ein: z.string().nullable(),
  corrected: z.boolean(),
  wages: responseAmount,
  federal_income_tax: responseAmount,
  social_security_wages: responseAmount,
  social_security_tax: responseAmount,
  medicare_wages: responseAmount,
  medicare_tax: responseAmount,
  social_security_tips: responseAmount,
  allocated_tips: responseAmount,
  dependent_care_benefits: responseAmount,
  nonqualified_plans: responseAmount,
  statutory_employee: z.boolean(),
  retirement_plan: z.boolean(),
  third_party_sick_pay: z.boolean(),
  line_count: responseCount,
  attachment_count: responseCount,
  created_at: instant,
  updated_at: instant,
});
export type W2ListItem = z.infer<typeof w2ListItemSchema>;

/** One W-2 (GET /api/w2s/:uuid; what a create or an update answers): its lines in order, and its documents, newest first. */
export const w2ResponseSchema = w2ListItemSchema.extend({
  notes: z.string().nullable(),
  lines: z.array(w2LineResponseSchema),
  attachments: z.array(attachmentResponseSchema),
});
export type W2Response = z.infer<typeof w2ResponseSchema>;

/** GET /api/w2s: a page, newest tax year first, then by person, employer and sequence. */
export const w2ListResponseSchema = z.object({
  w2s: z.array(w2ListItemSchema),
  pagination: z.object({ page: z.number().int(), limit: z.number().int(), total: responseCount }),
});
export type W2ListResponse = z.infer<typeof w2ListResponseSchema>;

/**
 * A tax year's W-2s added up (GET /api/w2s/summary): their count, box 1 and box 2, and box 1 of
 * those whose box 2 isn't 0. A W-2 with wages and no federal tax is most often one entered with
 * its wages alone (from an earnings record), so the withholding rate (box 2 ÷ box 1) reads the
 * W-2s that show federal tax.
 */
export const w2SummaryYearSchema = z.object({
  tax_year: z.number().int(),
  w2_count: responseCount,
  wages: responseAmount,
  federal_income_tax: responseAmount,
  /** Box 1 of the year's W-2s whose box 2 isn't 0. */
  wages_with_federal_tax: responseAmount,
});
export type W2SummaryYear = z.infer<typeof w2SummaryYearSchema>;

/** GET /api/w2s/summary: each tax year with a W-2, oldest first. */
export const w2SummaryResponseSchema = z.object({ years: z.array(w2SummaryYearSchema) });
export type W2SummaryResponse = z.infer<typeof w2SummaryResponseSchema>;

/** DELETE /api/w2s/:uuid's answer. */
export const w2DeletedResponseSchema = z.object({ deleted: z.literal(true), uuid: z.uuid() });
export type W2DeletedResponse = z.infer<typeof w2DeletedResponseSchema>;

/**
 * Refusal codes the W-2 routes answer (DomainError codes; a body the schema refuses is
 * VALIDATION_ERROR), and the employer and person deletes for a W-2's. A document attached to a
 * W-2 deleted meanwhile answers NOT_FOUND, as any attachment's record does. PAY_YEAR_CLOSED: the
 * W-2's tax year is a closed pay year of its person (payYears.ts), RECORD_BUSY that year was being
 * closed or reopened at the same time.
 */
export const W2_ERROR_CODES = [
  'W2_NOT_FOUND',
  'W2_ALREADY_RECORDED',
  'INVALID_REFERENCE',
  'INVALID_AMOUNT',
  'VALIDATION_ERROR',
  'EMPLOYER_HAS_W2S',
  'PERSON_HAS_W2S',
  'UPLOAD_REJECTED',
  'PAY_YEAR_CLOSED',
  'RECORD_BUSY',
] as const;
export type W2ErrorCode = (typeof W2_ERROR_CODES)[number];
