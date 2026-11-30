/**
 * W-2 fixtures for page tests, as the API sends them, each checked against its `@nuggets/shared`
 * schema where it is built, as ./paycheckFixtures.ts does. The figures are made up.
 */
import type { z } from 'zod';
import { answerProblem, w2LineResponseSchema, w2ListItemSchema, w2ResponseSchema } from '@nuggets/shared';
import { uuidFor } from './fixtures';
import type { EmployerWire, PersonWire } from './paycheckFixtures';

const STAMP = '2026-02-01T12:00:00.000Z';

function checked<S extends z.ZodType>(schema: S, name: string, value: z.input<S>): z.input<S> {
  const problem = answerProblem(schema, value);
  if (problem) throw new Error(`Fixture ${name} breaks the API contract: ${problem}`);
  return value;
}

export type W2LineWire = z.input<typeof w2LineResponseSchema>;
export type W2Wire = z.input<typeof w2ResponseSchema>;
export type W2ListItemWire = z.input<typeof w2ListItemSchema>;

export const box12 = (n: number, code: string, amount: string): W2LineWire =>
  checked(w2LineResponseSchema, 'W-2 box 12 line', { uuid: uuidFor(111, n), position: n, box: 'box_12', code: code as never, amount });

export const box14 = (n: number, label: string, amount: string): W2LineWire =>
  checked(w2LineResponseSchema, 'W-2 box 14 line', { uuid: uuidFor(111, n), position: n, box: 'box_14', label, amount });

export const stateLine = (n: number, overrides: Partial<Extract<W2LineWire, { box: 'state_local' }>> = {}): W2LineWire =>
  checked(w2LineResponseSchema, 'W-2 state and local line', {
    uuid: uuidFor(111, n),
    position: n,
    box: 'state_local',
    state: 'CA',
    employer_state_id: '123-4567-8',
    state_wages: '84000.00',
    state_income_tax: '4100.00',
    local_wages: null,
    local_income_tax: null,
    locality: null,
    ...overrides,
  });

interface W2Fixture extends Partial<Omit<W2Wire, 'person' | 'employer'>> {
  n: number;
  person: PersonWire;
  employer: EmployerWire;
}

/** A W-2 as GET /w2s/:uuid answers it. */
export function w2({ n, person: who, employer: from, ...overrides }: W2Fixture): W2Wire {
  return checked(w2ResponseSchema, 'W-2', {
    uuid: uuidFor(101, n),
    person: { uuid: String(who.uuid), name: who.name },
    employer: { uuid: from.uuid, name: from.name, ein: from.ein ?? null },
    tax_year: 2025,
    sequence: 1,
    employer_ein: from.ein ?? null,
    corrected: false,
    wages: '84000.00',
    federal_income_tax: '9800.00',
    social_security_wages: '90000.00',
    social_security_tax: '5580.00',
    medicare_wages: '90000.00',
    medicare_tax: '1305.00',
    social_security_tips: '0.00',
    allocated_tips: '0.00',
    dependent_care_benefits: '0.00',
    nonqualified_plans: '0.00',
    statutory_employee: false,
    retirement_plan: true,
    third_party_sick_pay: false,
    line_count: 0,
    attachment_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    notes: null,
    lines: [],
    attachments: [],
    ...overrides,
  });
}

/** The same W-2 as GET /w2s lists it. */
export const w2ListItem = (full: W2Wire): W2ListItemWire => {
  const item = Object.fromEntries(Object.entries(full).filter(([key]) => !['notes', 'lines', 'attachments'].includes(key))) as W2ListItemWire;
  return checked(w2ListItemSchema, 'W-2 list item', { ...item, line_count: full.lines.length });
};

export const w2Page = (items: W2ListItemWire[], { page = 1, limit = 50, total = items.length } = {}) => ({
  w2s: items,
  pagination: { page, limit, total },
});
