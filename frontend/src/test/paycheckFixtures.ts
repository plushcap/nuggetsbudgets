/**
 * Paycheck fixtures for page tests, as the API sends them (NUMERIC as pg's strings), each
 * checked against its `@nuggets/shared` schema where it is built, as ./fixtures.ts does. The
 * figures are made up.
 *
 * The category tree is the ledger's own: `defaultTree()` is the one a new ledger is seeded with
 * (PAYCHECK_CATEGORY_DEFAULTS), and a test changes it as a ledger would (`withCategories`, or a
 * group or category of its own).
 */
import type { z } from 'zod';
import {
  PAYCHECK_CATEGORY_DEFAULTS,
  PAYCHECK_EFFECTS,
  answerProblem,
  employerResponseSchema,
  householdPersonSchema,
  paycheckCategoryNodeSchema,
  paycheckCategoryRuleResponseSchema,
  paycheckCategoryTreeSchema,
  paycheckGroupNodeSchema,
  paycheckLineItemResponseSchema,
  paycheckListItemSchema,
  paycheckReportSchema,
  paycheckResponseSchema,
  type PaycheckEffect,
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
    ein: null,
    notes: null,
    archived: false,
    paycheck_count: 0,
    w2_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  });

// --- the category tree ----------------------------------------------------------

export type GroupWire = z.input<typeof paycheckGroupNodeSchema>;
export type CategoryWire = z.input<typeof paycheckCategoryNodeSchema>;
export type TreeWire = z.input<typeof paycheckCategoryTreeSchema>;

/** A group of the tree (its categories added with `withCategories`, or given). */
export const group = (n: number, name: string, effect: PaycheckEffect, overrides: Partial<GroupWire> = {}): GroupWire =>
  checked(paycheckGroupNodeSchema, 'paycheck group', {
    level: 'group',
    uuid: uuidFor(60, n),
    name,
    effect,
    default_key: null,
    position: n,
    line_count: 0,
    categories: [],
    ...overrides,
  });

/** A category of `under`, as the tree lists it. */
export const category = (n: number, under: Pick<GroupWire, 'uuid' | 'name' | 'effect'>, name: string, overrides: Partial<CategoryWire> = {}): CategoryWire =>
  checked(paycheckCategoryNodeSchema, 'paycheck category', {
    level: 'category',
    uuid: uuidFor(61, n),
    name,
    path: `${under.name} › ${name}`,
    group: { uuid: under.uuid, name: under.name, effect: under.effect },
    tax_treatment: null,
    counts_as: null,
    default_key: null,
    position: n,
    line_count: 0,
    rule_count: 0,
    ...overrides,
  });

/** The tree a new ledger is seeded with: the defaults, in order (group n, category n·100 + its place). */
export function defaultTree(): TreeWire {
  return checked(paycheckCategoryTreeSchema, 'paycheck category tree', {
    groups: PAYCHECK_CATEGORY_DEFAULTS.map((defaults, at) => {
      const g = group(at + 1, defaults.name, defaults.effect, { default_key: defaults.default_key, position: at });
      return {
        ...g,
        categories: defaults.categories.map((c, place) =>
          category((at + 1) * 100 + place + 1, g, c.name, { default_key: c.default_key, position: place, tax_treatment: c.tax_treatment, counts_as: c.counts_as }),
        ),
      };
    }),
  });
}

/** The group named `name` in `tree`. */
export function groupOf(tree: TreeWire, name: string): GroupWire {
  const found = tree.groups.find((g) => g.name === name);
  if (!found) throw new Error(`No paycheck group ${name}`);
  return found;
}

/** The category at `path` ("Taxes › Federal income tax") in `tree`, the default one unless given. */
export function categoryAt(path: string, tree: TreeWire = DEFAULTS): CategoryWire {
  const found = tree.groups.flatMap((g) => g.categories).find((c) => c.path === path);
  if (!found) throw new Error(`No paycheck category ${path}`);
  return found;
}

/** `tree` with each category added at the end of its group (by its group's uuid), and the groups' line counts added up again. */
export function withCategories(tree: TreeWire, ...extra: CategoryWire[]): TreeWire {
  return checked(paycheckCategoryTreeSchema, 'paycheck category tree', {
    groups: tree.groups.map((g) => {
      const categories = [...g.categories, ...extra.filter((c) => c.group.uuid === g.uuid)];
      return { ...g, categories, line_count: categories.reduce((sum, c) => sum + Number(c.line_count), 0) };
    }),
  });
}

const DEFAULTS = defaultTree();

/** A category as a line item, a rule or a summary row names it. */
export const refOf = (node: CategoryWire) => ({
  uuid: node.uuid,
  name: node.name,
  path: node.path,
  group: node.group,
  tax_treatment: node.tax_treatment,
  counts_as: node.counts_as,
});

// --- paychecks ---------------------------------------------------------------------

export type LineItemWire = z.input<typeof paycheckLineItemResponseSchema>;
export const lineItem = (n: number, node: CategoryWire, description: string, amount: string, overrides: Partial<LineItemWire> = {}): LineItemWire =>
  checked(paycheckLineItemResponseSchema, 'paycheck line item', {
    uuid: uuidFor(71, n),
    category: refOf(node),
    description,
    amount,
    ytd_amount: null,
    hours: null,
    rate: null,
    position: n,
    ...overrides,
  });

const money = (cents: number) => (cents / 100).toFixed(2);

/**
 * Totals as the API answers them: each group with an amount, in the order given (the groups'
 * order, as the tree has them), and each effect's added up. `amounts` are pairs of a group and its
 * pre-signed amount in text.
 */
export function totalsFrom(amounts: readonly [Pick<GroupWire, 'uuid' | 'name' | 'effect'>, string][]) {
  const effectCents = Object.fromEntries(PAYCHECK_EFFECTS.map((effect) => [effect, 0])) as Record<PaycheckEffect, number>;
  const byGroup = new Map<string, { group: { uuid: string; name: string; effect: PaycheckEffect }; cents: number }>();
  for (const [g, amount] of amounts) {
    const cents = Math.round(Number(amount) * 100);
    effectCents[g.effect] += cents;
    const entry = byGroup.get(g.uuid) ?? { group: { uuid: g.uuid, name: g.name, effect: g.effect }, cents: 0 };
    entry.cents += cents;
    byGroup.set(g.uuid, entry);
  }
  return {
    totals: [...byGroup.values()].map((entry) => ({ group: entry.group, amount: money(entry.cents) })),
    effect_totals: { adds_to_gross: money(effectCents.adds_to_gross), comes_off_net: money(effectCents.comes_off_net), no_effect: money(effectCents.no_effect) },
  };
}

/** Each group's line items added up, as the API answers them. */
export const totalsOf = (items: readonly LineItemWire[]) => totalsFrom(items.map((item) => [item.category.group, String(item.amount)] as [GroupWire, string]));

export type PaycheckWire = z.input<typeof paycheckResponseSchema>;
export type PaycheckListItemWire = z.input<typeof paycheckListItemSchema>;

interface PaycheckFixture extends Partial<Omit<PaycheckWire, 'person' | 'employer'>> {
  n: number;
  person: PersonWire;
  employer: EmployerWire;
  line_items: LineItemWire[];
}

/** A paycheck as GET /paychecks/:uuid answers it: gross and net from its line items unless given. */
export function paycheck({ n, person: who, employer: from, line_items, ...overrides }: PaycheckFixture): PaycheckWire {
  const { totals, effect_totals } = totalsOf(line_items);
  const gross = Number(effect_totals.adds_to_gross);
  const net = gross + Number(effect_totals.comes_off_net);
  return checked(paycheckResponseSchema, 'paycheck', {
    uuid: uuidFor(81, n),
    person: { uuid: String(who.uuid), name: who.name },
    employer: { uuid: from.uuid, name: from.name },
    pay_date: '2026-11-13',
    period_start: '2026-10-27',
    period_end: '2026-11-09',
    sequence: 1,
    gross_pay: gross.toFixed(2),
    net_pay: net.toFixed(2),
    totals,
    effect_totals,
    deposits_total: '0.00',
    deposit_count: 0,
    attachment_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    notes: null,
    line_items,
    deposits: [],
    ...overrides,
  });
}

/** The same paycheck as GET /paychecks lists it. */
export const listItem = (full: PaycheckWire): PaycheckListItemWire => {
  const item = Object.fromEntries(Object.entries(full).filter(([key]) => !['notes', 'line_items', 'deposits'].includes(key))) as PaycheckListItemWire;
  return checked(paycheckListItemSchema, 'paycheck list item', item);
};

export const paycheckPage = (items: PaycheckListItemWire[], { page = 1, limit = 50, total = items.length } = {}) => ({
  paychecks: items,
  pagination: { page, limit, total },
});

export type ReportWire = z.input<typeof paycheckReportSchema>;
export const report = (value: ReportWire): ReportWire => checked(paycheckReportSchema, 'paycheck report', value);

export type RuleWire = z.input<typeof paycheckCategoryRuleResponseSchema>;
export const rule = (n: number, from: EmployerWire, matchText: string, node: CategoryWire): RuleWire =>
  checked(paycheckCategoryRuleResponseSchema, 'paycheck category rule', {
    uuid: uuidFor(91, n),
    employer: { uuid: from.uuid, name: from.name },
    match_text: matchText,
    category: refOf(node),
    created_at: STAMP,
    updated_at: STAMP,
  });
