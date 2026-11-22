/**
 * Paycheck fixtures for page tests, as the API sends them (NUMERIC as pg's strings), each
 * checked against its `@nuggets/shared` schema where it is built, as ./fixtures.ts does. The
 * figures are made up.
 */
import type { z } from 'zod';
import {
  PAYCHECK_BUILTIN_TYPES,
  PAYCHECK_LINE_GROUPS,
  PAYCHECK_LINE_GROUP_NAMES,
  answerProblem,
  employerResponseSchema,
  householdPersonSchema,
  paycheckCategoryNodeSchema,
  paycheckCategoryRuleResponseSchema,
  paycheckLineResponseSchema,
  paycheckListItemSchema,
  paycheckReportSchema,
  paycheckResponseSchema,
  type PaycheckLineGroup,
} from '@nuggets/shared';
import { uuidFor } from './fixtures';

const STAMP = '2026-10-01T12:00:00.000Z';

function checked<S extends z.ZodType>(schema: S, name: string, value: z.input<S>): z.input<S> {
  const problem = answerProblem(schema, value);
  if (problem) throw new Error(`Fixture ${name} breaks the API contract: ${problem}`);
  return value;
}

export type PersonWire = z.input<typeof householdPersonSchema>;
export const person = (n: number, name: string): PersonWire =>
  checked(householdPersonSchema, 'household person', {
    id: n,
    uuid: uuidFor(41, n),
    name,
    birth_date: '1985-04-02',
    relationship: n === 1 ? 'self' : 'spouse',
    user_id: null,
    sex: null,
    sort_order: n,
    in_high_school: false,
    former_spouse: null,
    created_at: STAMP,
    updated_at: STAMP,
  });

export type EmployerWire = z.input<typeof employerResponseSchema>;
export const employer = (n: number, name: string, overrides: Partial<EmployerWire> = {}): EmployerWire =>
  checked(employerResponseSchema, 'employer', {
    uuid: uuidFor(51, n),
    name,
    notes: null,
    archived: false,
    paycheck_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  });

export type NodeWire = z.input<typeof paycheckCategoryNodeSchema>;

/** The built-in types as the tree lists them. */
export const builtinNodes = (): NodeWire[] =>
  PAYCHECK_BUILTIN_TYPES.map((type) =>
    checked(paycheckCategoryNodeSchema, 'built-in node', {
      key: type.key,
      uuid: null,
      builtin: true,
      level: 'type',
      line_group: type.group,
      name: type.name,
      path: `${PAYCHECK_LINE_GROUP_NAMES[type.group]} › ${type.name}`,
      tax_treatment: type.treatment,
      effective_treatment: type.treatment,
      treatment_fixed: type.treatmentFixed,
      parent: null,
      line_count: 0,
    }),
  );

/** A detail of the ledger's own under a built-in type. */
export const detailNode = (n: number, parentKey: string, name: string, overrides: Partial<NodeWire> = {}): NodeWire => {
  const parent = PAYCHECK_BUILTIN_TYPES.find((type) => type.key === parentKey);
  if (!parent) throw new Error(`No built-in type ${parentKey}`);
  return checked(paycheckCategoryNodeSchema, 'detail node', {
    key: null,
    uuid: uuidFor(61, n),
    builtin: false,
    level: 'detail',
    line_group: parent.group,
    name,
    path: `${PAYCHECK_LINE_GROUP_NAMES[parent.group]} › ${parent.name} › ${name}`,
    tax_treatment: null,
    effective_treatment: parent.treatment,
    treatment_fixed: parent.treatmentFixed,
    parent: { key: parent.key, uuid: null },
    line_count: 0,
    ...overrides,
  });
};

/** A type of the ledger's own. */
export const ownTypeNode = (n: number, group: PaycheckLineGroup, name: string, overrides: Partial<NodeWire> = {}): NodeWire =>
  checked(paycheckCategoryNodeSchema, 'own type node', {
    key: null,
    uuid: uuidFor(61, n),
    builtin: false,
    level: 'type',
    line_group: group,
    name,
    path: `${PAYCHECK_LINE_GROUP_NAMES[group]} › ${name}`,
    tax_treatment: null,
    effective_treatment: null,
    treatment_fixed: false,
    parent: null,
    line_count: 0,
    ...overrides,
  });

/** The tree in the server's order: each group's types, each followed by its details. */
export const tree = (...extra: NodeWire[]) => {
  const nodes = builtinNodes();
  const ordered: NodeWire[] = [];
  for (const group of PAYCHECK_LINE_GROUPS) {
    for (const type of [...nodes, ...extra.filter((node) => node.level === 'type')].filter((node) => node.line_group === group)) {
      ordered.push(type);
      ordered.push(...extra.filter((node) => node.level === 'detail' && ((type.key && node.parent?.key === type.key) || (type.uuid && node.parent?.uuid === type.uuid))));
    }
  }
  return { categories: ordered };
};

/** A category as a line or a rule names it. */
export const refOf = (node: NodeWire) => {
  const parts = node.path.split(' › ');
  return {
    key: node.key,
    uuid: node.uuid,
    line_group: node.line_group,
    type_name: parts[1] ?? node.name,
    detail_name: parts[2] ?? null,
    path: node.path,
    effective_treatment: node.effective_treatment,
  };
};

export const builtin = (key: string): NodeWire => {
  const node = builtinNodes().find((n) => n.key === key);
  if (!node) throw new Error(`No built-in type ${key}`);
  return node;
};

export type LineWire = z.input<typeof paycheckLineResponseSchema>;
export const line = (n: number, node: NodeWire, description: string, amount: string, overrides: Partial<LineWire> = {}): LineWire =>
  checked(paycheckLineResponseSchema, 'paycheck line', {
    uuid: uuidFor(71, n),
    line_group: node.line_group,
    category: refOf(node),
    description,
    amount,
    ytd_amount: null,
    hours: null,
    rate: null,
    position: n,
    ...overrides,
  });

const zero = Object.fromEntries(PAYCHECK_LINE_GROUPS.map((group) => [group, '0.00'])) as Record<PaycheckLineGroup, string>;

/** Each group's lines added up, as the API answers them (2-decimal text). */
export const totalsOf = (lines: readonly LineWire[]): Record<PaycheckLineGroup, string> => {
  const cents = Object.fromEntries(PAYCHECK_LINE_GROUPS.map((group) => [group, 0])) as Record<PaycheckLineGroup, number>;
  for (const l of lines) cents[l.line_group] += Math.round(Number(l.amount) * 100);
  return { ...zero, ...Object.fromEntries(Object.entries(cents).map(([group, c]) => [group, (c / 100).toFixed(2)])) };
};

export type PaycheckWire = z.input<typeof paycheckResponseSchema>;
export type PaycheckListItemWire = z.input<typeof paycheckListItemSchema>;

interface PaycheckFixture extends Partial<Omit<PaycheckWire, 'person' | 'employer'>> {
  n: number;
  person: PersonWire;
  employer: EmployerWire;
  lines: LineWire[];
}

/** A paycheck as GET /paychecks/:uuid answers it: gross and net from its lines unless given. */
export function paycheck({ n, person: who, employer: from, lines, ...overrides }: PaycheckFixture): PaycheckWire {
  const totals = totalsOf(lines);
  const gross = totals.earnings;
  const net = (['taxes', 'retirement', 'health_benefits', 'other_deductions'] as const).reduce((sum, group) => sum + Number(totals[group]), Number(gross));
  return checked(paycheckResponseSchema, 'paycheck', {
    uuid: uuidFor(81, n),
    person: { uuid: String(who.uuid), name: who.name },
    employer: { uuid: from.uuid, name: from.name },
    pay_date: '2026-11-13',
    period_start: '2026-10-27',
    period_end: '2026-11-09',
    sequence: 1,
    gross_pay: gross,
    net_pay: net.toFixed(2),
    totals,
    deposits_total: '0.00',
    deposit_count: 0,
    attachment_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    notes: null,
    lines,
    deposits: [],
    ...overrides,
  });
}

/** The same paycheck as GET /paychecks lists it. */
export const listItem = (full: PaycheckWire): PaycheckListItemWire => {
  const item = Object.fromEntries(Object.entries(full).filter(([key]) => !['notes', 'lines', 'deposits'].includes(key))) as PaycheckListItemWire;
  return checked(paycheckListItemSchema, 'paycheck list item', item);
};

export const paycheckPage = (items: PaycheckListItemWire[], { page = 1, limit = 50, total = items.length } = {}) => ({
  paychecks: items,
  pagination: { page, limit, total },
});

export type ReportWire = z.input<typeof paycheckReportSchema>;
export const report = (value: ReportWire): ReportWire => checked(paycheckReportSchema, 'paycheck report', value);

export type RuleWire = z.input<typeof paycheckCategoryRuleResponseSchema>;
export const rule = (n: number, from: EmployerWire, matchText: string, node: NodeWire): RuleWire =>
  checked(paycheckCategoryRuleResponseSchema, 'paycheck category rule', {
    uuid: uuidFor(91, n),
    employer: { uuid: from.uuid, name: from.name },
    match_text: matchText,
    category: refOf(node),
    created_at: STAMP,
    updated_at: STAMP,
  });
