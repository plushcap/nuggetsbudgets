/**
 * Pay year fixtures for page tests, as the API sends them, each checked against its
 * `@nuggets/shared` schema where it is built, as ./w2Fixtures.ts does. The figures are made up.
 */
import type { z } from 'zod';
import {
  PAY_YEAR_ROW_LABELS,
  answerProblem,
  payYearCheckSchema,
  payYearEmployerSchema,
  payYearListItemSchema,
  payYearRowSchema,
  payYearSummarySchema,
  type PayYearRowKey,
} from '@nuggets/shared';
import type { EmployerWire, PersonWire } from './paycheckFixtures';

function checked<S extends z.ZodType>(schema: S, name: string, value: z.input<S>): z.input<S> {
  const problem = answerProblem(schema, value);
  if (problem) throw new Error(`Fixture ${name} breaks the API contract: ${problem}`);
  return value;
}

export type PayYearRowWire = z.input<typeof payYearRowSchema>;
export type PayYearEmployerWire = z.input<typeof payYearEmployerSchema>;
export type PayYearCheckWire = z.input<typeof payYearCheckSchema>;
export type PayYearListItemWire = z.input<typeof payYearListItemSchema>;
export type PayYearSummaryWire = z.input<typeof payYearSummarySchema>;

const personRef = (who: PersonWire) => ({ uuid: String(who.uuid), name: who.name });
export const employerRef = (from: EmployerWire) => ({ uuid: from.uuid, name: from.name });

/** A row of an employer's comparison: the W-2's figure (null without one) beside the stubs', and W-2 minus stubs. */
export const payYearRow = (key: PayYearRowKey, w2: number | null, stubs: number, overrides: Partial<PayYearRowWire> = {}): PayYearRowWire =>
  checked(payYearRowSchema, 'pay year row', {
    key,
    label: PAY_YEAR_ROW_LABELS[key],
    w2_amount: w2,
    stub_amount: stubs,
    difference: w2 === null ? null : Math.round((w2 - stubs) * 100) / 100,
    capped_at: null,
    note: null,
    ...overrides,
  });

export const payYearEmployer = (from: EmployerWire, overrides: Partial<PayYearEmployerWire> = {}): PayYearEmployerWire =>
  checked(payYearEmployerSchema, 'pay year employer', {
    employer: employerRef(from),
    pay: 90000,
    pay_source: 'w2_box_5',
    stub_gross_pay: 88000,
    paycheck_count: 24,
    w2_count: 1,
    rows: [],
    ...overrides,
  });

export const payYearCheck = (overrides: Partial<PayYearCheckWire> & Pick<PayYearCheckWire, 'kind' | 'message'>): PayYearCheckWire =>
  checked(payYearCheckSchema, 'pay year check', {
    ok: false,
    blocks_close: false,
    employer: null,
    row_key: null,
    w2_amount: null,
    compared_amount: null,
    difference: null,
    ...overrides,
  });

/** The check a close waits for: the year over (`ended`) or not. */
export const yearEndedCheck = (year: number, ended: boolean): PayYearCheckWire =>
  payYearCheck({
    kind: 'year_ended',
    ok: ended,
    blocks_close: true,
    message: ended ? `${year} has ended.` : `${year} hasn’t ended yet: its pay year can be closed once 31 December has passed.`,
  });

interface ListItemFixture extends Partial<Omit<PayYearListItemWire, 'person'>> {
  person: PersonWire;
}

/** A pay year as GET /pay-years lists it: open, ended, from W-2s. */
export const payYearListItem = ({ person: who, ...overrides }: ListItemFixture): PayYearListItemWire =>
  checked(payYearListItemSchema, 'pay year list item', {
    person: personRef(who),
    tax_year: 2025,
    status: 'open',
    closed_at: null,
    statement_unreadable: false,
    year_ended: true,
    pay: 90000,
    pay_source: 'w2_box_5',
    stub_gross_pay: 88000,
    w2_count: 1,
    paycheck_count: 24,
    employer_count: 1,
    issue_count: 0,
    ...overrides,
  });

interface SummaryFixture extends Partial<Omit<PayYearSummaryWire, 'person'>> {
  person: PersonWire;
}

/** A pay year as GET /pay-years/:personUuid/:year answers it: open, ended, closable, with nothing on file unless given. */
export const payYearSummary = ({ person: who, ...overrides }: SummaryFixture): PayYearSummaryWire => {
  const taxYear = overrides.tax_year ?? 2025;
  const ended = overrides.year_ended ?? true;
  const status = overrides.status ?? 'open';
  return checked(payYearSummarySchema, 'pay year summary', {
    person: personRef(who),
    tax_year: taxYear,
    status,
    closed_at: null,
    statement_unreadable: false,
    year_ended: ended,
    pay: 0,
    pay_source: null,
    stub_gross_pay: null,
    w2_count: 0,
    paycheck_count: 0,
    employer_count: 0,
    issue_count: 0,
    closed_by_name: null,
    can_close: status === 'open' && ended,
    employers: [],
    checks: [yearEndedCheck(taxYear, ended)],
    since_close: null,
    ...overrides,
  });
};

/** The same year, closed on `closedAt` by `by`. */
export const closedPayYear = (open: PayYearSummaryWire, closedAt = '2026-02-01T15:00:00.000Z', by: string | null = 'Sam Lee'): PayYearSummaryWire =>
  checked(payYearSummarySchema, 'closed pay year summary', {
    ...open,
    status: 'closed',
    closed_at: closedAt,
    closed_by_name: by,
    can_close: false,
    since_close: open.since_close ?? { rows: [], checks: open.checks },
  });

/** GET /pay-years/:personUuid/:year for a page that only reads whether the year is closed: the person's year, open. */
export const openPayYearRoute =
  (who: PersonWire) =>
  (req: { params: Record<string, string> }): PayYearSummaryWire =>
    payYearSummary({ person: who, tax_year: Number(req.params.year), year_ended: Number(req.params.year) < 2026 });

/** The person's year, closed (GET /pay-years/:personUuid/:year), for a page that reads whether it is. */
export const closedPayYearOf = (who: PersonWire, year: number): PayYearSummaryWire => closedPayYear(payYearSummary({ person: who, tax_year: year }));

/** A paycheck or W-2 write refused because the person's year is closed, as the server answers it (409, its details spread in the body). */
export const payYearClosedAnswer = (who: PersonWire, year: number) => ({
  status: 409,
  body: {
    error: `The ${year} pay year is closed`,
    code: 'PAY_YEAR_CLOSED',
    message: `This person’s ${year} pay year is closed, so its paychecks and W-2s can’t be changed. A tenant admin can reopen it from Pay years.`,
    person_uuid: String(who.uuid),
    tax_year: year,
    requestId: 'req-409',
  },
});
