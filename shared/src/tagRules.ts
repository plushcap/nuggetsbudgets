import { z } from 'zod';
import { regexRuleProblem } from './rulePattern.js';
import { instant, responseCount } from './responses.js';
import { transactionCategoryFields } from './categories.js';

/**
 * Tag rules: conditions that give a tag to transactions, and for a `budget_items` rule to
 * budget items too (their planned amounts). The one engine behind every automatic tag
 * (backend services/tagRules): a merchant's or budget item's auto tag and a budget item's
 * report tags are rules.
 *
 * A rule's conditions are a tree: a group (all / any of its conditions, or not) at the top,
 * leaves comparing one field. A leaf can be negated ("is not"). The API names what a leaf
 * points at by uuid; the server keeps ids.
 */

/** tag_rules.applies_to: what the rule tags. */
export const TAG_RULE_APPLIES_TO = ['transactions', 'budget_items'] as const;
export const tagRuleAppliesTo = z.enum(TAG_RULE_APPLIES_TO);
export type TagRuleAppliesTo = z.infer<typeof tagRuleAppliesTo>;

/** tag_rules.mode: two_way keeps the tag in step with the conditions; one_way only adds it. */
export const TAG_RULE_MODES = ['two_way', 'one_way'] as const;
export const tagRuleMode = z.enum(TAG_RULE_MODES);
export type TagRuleMode = z.infer<typeof tagRuleMode>;

/** tag_rules.problem: why the rule was turned off on its own. */
export const TAG_RULE_PROBLEMS = ['account_deleted', 'merchant_deleted', 'budget_item_deleted', 'category_deleted'] as const;
export const tagRuleProblem = z.enum(TAG_RULE_PROBLEMS);
export type TagRuleProblem = z.infer<typeof tagRuleProblem>;

/** What a leaf compares. */
export const TAG_RULE_REFERENCE_FIELDS = ['account', 'merchant', 'budget_item', 'category'] as const;
export type TagRuleReferenceField = (typeof TAG_RULE_REFERENCE_FIELDS)[number];
export const TAG_RULE_FIELDS = [...TAG_RULE_REFERENCE_FIELDS, 'amount', 'description'] as const;
export type TagRuleField = (typeof TAG_RULE_FIELDS)[number];
/** The fields a budget_items rule may compare: the budget item's own. */
export const BUDGET_ITEM_RULE_FIELDS: readonly TagRuleField[] = ['budget_item', 'category'];

/** An amount leaf: money out, money in, or either, between bounds on the amount without its sign. */
export const TAG_RULE_AMOUNT_DIRECTIONS = ['spending', 'income', 'either'] as const;
export const tagRuleAmountDirection = z.enum(TAG_RULE_AMOUNT_DIRECTIONS);
export type TagRuleAmountDirection = z.infer<typeof tagRuleAmountDirection>;

/** A description leaf: compared ignoring case with the bank's description and the transaction's own (either matching counts). */
export const TAG_RULE_TEXT_METHODS = ['exact', 'contains', 'starts_with', 'ends_with', 'regex'] as const;
export const tagRuleTextMethod = z.enum(TAG_RULE_TEXT_METHODS);
export type TagRuleTextMethod = z.infer<typeof tagRuleTextMethod>;

export const TAG_RULE_MATCHES = ['all', 'any'] as const;
export const tagRuleMatch = z.enum(TAG_RULE_MATCHES);
export type TagRuleMatch = z.infer<typeof tagRuleMatch>;

/** Groups nest this deep, the top one counted. */
export const TAG_RULE_MAX_DEPTH = 3;
/** Leaves in one rule. */
export const TAG_RULE_MAX_LEAVES = 50;
/** Rows one leaf may name. */
export const TAG_RULE_MAX_REFERENCES = 1000;
/** A description leaf's text. */
export const TAG_RULE_MAX_TEXT = 200;
/** Rules in one ledger. */
export const TAG_RULE_MAX_RULES = 500;

export const TAG_RULE_FIELD_LABELS: Record<TagRuleField, string> = {
  account: 'Account',
  merchant: 'Merchant',
  budget_item: 'Budget item',
  category: 'Budget item’s category',
  amount: 'Amount',
  description: 'Description',
};

export const TAG_RULE_TEXT_METHOD_LABELS: Record<TagRuleTextMethod, string> = {
  exact: 'is',
  contains: 'contains',
  starts_with: 'starts with',
  ends_with: 'ends with',
  regex: 'matches the pattern',
};

export const TAG_RULE_AMOUNT_DIRECTION_LABELS: Record<TagRuleAmountDirection, string> = {
  spending: 'Money out',
  income: 'Money in',
  either: 'Either',
};

export const TAG_RULE_PROBLEM_LABELS: Record<TagRuleProblem, string> = {
  account_deleted: 'An account this rule named was deleted, so it was turned off.',
  merchant_deleted: 'A merchant this rule named was deleted, so it was turned off.',
  budget_item_deleted: 'A budget item this rule named was deleted, so it was turned off.',
  category_deleted: 'A category this rule named was deleted, so it was turned off.',
};

// ---- Conditions, as the API takes them ------------------------------------------------------

/** A bound of an amount leaf: dollars, at most two decimals, not negative; null or absent for none. */
const amountBound = z
  .union([z.string(), z.number()], { error: 'an amount bound must be an amount' })
  .nullish()
  .transform((value, ctx) => {
    if (value === null || value === undefined || value === '') return null;
    const text = String(value).trim();
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(text)) {
      ctx.addIssue({ code: 'custom', message: 'An amount bound is an amount of money, not negative, with at most two decimals' });
      return z.NEVER;
    }
    return Number(text).toFixed(2);
  });

export interface TagRuleReferenceLeafInput {
  field: TagRuleReferenceField;
  not: boolean;
  uuids: string[];
  /** A category leaf: a top-level category counts its subcategories (default true). */
  subcategories: boolean;
}
export interface TagRuleAmountLeafInput {
  field: 'amount';
  not: boolean;
  direction: TagRuleAmountDirection;
  /** Dollars, as text with two decimals; null for no bound. */
  min: string | null;
  max: string | null;
}
export interface TagRuleTextLeafInput {
  field: 'description';
  not: boolean;
  method: TagRuleTextMethod;
  text: string;
}
export interface TagRuleGroupInput {
  field: 'group';
  not: boolean;
  match: TagRuleMatch;
  conditions: TagRuleConditionInput[];
}
export type TagRuleConditionInput = TagRuleReferenceLeafInput | TagRuleAmountLeafInput | TagRuleTextLeafInput | TagRuleGroupInput;

const negated = z.boolean({ error: 'not must be true or false' }).default(false);

const referenceLeaf = z.object({
  field: z.enum(TAG_RULE_REFERENCE_FIELDS),
  not: negated,
  uuids: z
    .array(z.uuid({ error: 'each of uuids must be a uuid' }), { error: 'uuids must be a list of uuids' })
    .min(1, 'Choose at least one')
    .max(TAG_RULE_MAX_REFERENCES, `At most ${TAG_RULE_MAX_REFERENCES} in one condition`),
  subcategories: z.boolean({ error: 'subcategories must be true or false' }).default(true),
});

const amountLeaf = z.object({
  field: z.literal('amount'),
  not: negated,
  direction: tagRuleAmountDirection.default('either'),
  min: amountBound,
  max: amountBound,
});

const textLeaf = z.object({
  field: z.literal('description'),
  not: negated,
  method: tagRuleTextMethod,
  // As typed: a space at either end is part of what it looks for ('^AMZN ', ' INC').
  text: z
    .string({ error: 'text is required' })
    .refine((text) => text.trim() !== '', 'Enter the text to look for')
    .refine((text) => text.length <= TAG_RULE_MAX_TEXT, `At most ${TAG_RULE_MAX_TEXT} characters`),
});

export const tagRuleConditionInputSchema: z.ZodType<TagRuleConditionInput, unknown> = z.lazy(() =>
  z.discriminatedUnion('field', [
    referenceLeaf.extend({ field: z.literal('account') }),
    referenceLeaf.extend({ field: z.literal('merchant') }),
    referenceLeaf.extend({ field: z.literal('budget_item') }),
    referenceLeaf.extend({ field: z.literal('category') }),
    amountLeaf,
    textLeaf,
    tagRuleGroupInputSchema,
  ])
) as z.ZodType<TagRuleConditionInput, unknown>;

export const tagRuleGroupInputSchema = z.object({
  field: z.literal('group'),
  not: negated,
  match: tagRuleMatch.default('all'),
  get conditions() {
    return z.array(tagRuleConditionInputSchema, { error: 'conditions must be a list' }).min(1, 'A group needs at least one condition');
  },
});

/**
 * Whether `value` nests `conditions` lists deeper than `max`, walked without recursion: a body
 * nested a thousand deep made the recursive schema overflow the stack (a 500), so it is checked
 * before that schema reads it.
 */
function nestedTooDeep(value: unknown, max: number): boolean {
  const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 1 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop() as { node: unknown; depth: number };
    if (typeof node !== 'object' || node === null) continue;
    const children = (node as { conditions?: unknown }).conditions;
    if (!Array.isArray(children)) continue;
    if (depth > max) return true;
    for (const child of children) stack.push({ node: child, depth: depth + 1 });
  }
  return false;
}

/** A rule's top group, refused before it is parsed when it is nested past the limit. */
const conditionsTree = z
  .unknown()
  .superRefine((value, ctx) => {
    if (nestedTooDeep(value, TAG_RULE_MAX_DEPTH)) {
      ctx.addIssue({ code: 'custom', message: `Groups can be nested at most ${TAG_RULE_MAX_DEPTH} deep`, fatal: true });
    }
  })
  .pipe(tagRuleGroupInputSchema);

/**
 * What is wrong with a rule's conditions, or null: too deep, too many leaves, a field a
 * budget_items rule can't compare, an amount whose bounds are the wrong way round, a regex the
 * server won't run. The pages check a draft with it; the server refuses with it (400).
 */
export function tagRuleConditionsProblem(root: TagRuleGroupInput, appliesTo: TagRuleAppliesTo): string | null {
  let leaves = 0;
  const visit = (node: TagRuleConditionInput, depth: number): string | null => {
    if (node.field === 'group') {
      if (depth > TAG_RULE_MAX_DEPTH) return `Groups can be nested at most ${TAG_RULE_MAX_DEPTH} deep`;
      if (node.conditions.length === 0) return 'A group needs at least one condition';
      for (const child of node.conditions) {
        const problem = visit(child, depth + 1);
        if (problem) return problem;
      }
      return null;
    }
    leaves += 1;
    if (leaves > TAG_RULE_MAX_LEAVES) return `A rule has at most ${TAG_RULE_MAX_LEAVES} conditions`;
    if (appliesTo === 'budget_items' && !BUDGET_ITEM_RULE_FIELDS.includes(node.field)) {
      return 'A rule for budget items compares only budget items and categories';
    }
    if (node.field === 'amount') {
      if (node.min === null && node.max === null && node.direction === 'either') return 'An amount condition needs a direction or a bound';
      if (node.min !== null && node.max !== null && Number(node.min) > Number(node.max)) return 'The smallest amount is more than the largest';
    }
    if (node.field === 'description' && node.method === 'regex') {
      const problem = regexRuleProblem(node.text);
      if (problem) return problem;
    }
    return null;
  };
  const problem = visit(root, 1);
  if (problem) return problem;
  return leaves === 0 ? 'A rule needs at least one condition' : null;
}

const ruleName = z
  .string({ error: 'Name is required' })
  .trim()
  .min(1, 'Name is required')
  .max(100, 'A rule name is at most 100 characters');

/**
 * POST /api/tag-rules and PUT /api/tag-rules/:uuid body: the whole rule. It gives a tag
 * (`tag_uuid`) or, a category rule, a category (`category_uuid`): exactly one. A category rule
 * applies to transactions; among them the first that matches, in the tenant's order, gives its
 * category (a person's wins; with none, the budget item's stands).
 */
export const tagRuleWriteSchema = z
  .object({
    name: ruleName,
    tag_uuid: z.uuid({ error: 'tag_uuid must be the uuid of a tag' }).nullish(),
    category_uuid: z.uuid({ error: 'category_uuid must be the uuid of a category' }).nullish(),
    applies_to: tagRuleAppliesTo.default('transactions'),
    mode: tagRuleMode.default('two_way'),
    is_active: z.boolean({ error: 'is_active must be true or false' }).default(true),
    conditions: conditionsTree,
  })
  .superRefine((rule, ctx) => {
    const targets = [rule.tag_uuid, rule.category_uuid].filter((uuid) => uuid !== null && uuid !== undefined);
    if (targets.length !== 1) ctx.addIssue({ code: 'custom', path: ['tag_uuid'], message: 'A rule gives one tag or one category: send tag_uuid or category_uuid' });
    if (rule.category_uuid && rule.applies_to !== 'transactions') {
      ctx.addIssue({ code: 'custom', path: ['applies_to'], message: 'A category rule applies to transactions' });
    }
    const problem = tagRuleConditionsProblem(rule.conditions, rule.applies_to);
    if (problem) ctx.addIssue({ code: 'custom', path: ['conditions'], message: problem });
  });
export type TagRuleWriteInput = z.infer<typeof tagRuleWriteSchema>;

/** What a rule gives: a tag, or (a category rule) a category. */
export const TAG_RULE_GIVES = ['tag', 'category'] as const;
export const tagRuleGives = z.enum(TAG_RULE_GIVES);
export type TagRuleGives = z.infer<typeof tagRuleGives>;

/**
 * PUT /api/tag-rules/order body: every rule of the ledger, in its new order; or, with `gives`,
 * every rule of that kind, which take the places in the order they hold between them (the
 * other kind's rules stay where they are).
 */
export const tagRuleOrderSchema = z.object({
  uuids: z.array(z.uuid({ error: 'each of uuids must be a uuid' })).max(TAG_RULE_MAX_RULES),
  gives: tagRuleGives.optional(),
});
export type TagRuleOrderInput = z.infer<typeof tagRuleOrderSchema>;

/** POST /api/tag-rules/test body: what a draft rule's conditions match now. */
export const tagRuleTestSchema = z
  .object({
    applies_to: tagRuleAppliesTo.default('transactions'),
    conditions: conditionsTree,
  })
  .superRefine((rule, ctx) => {
    const problem = tagRuleConditionsProblem(rule.conditions, rule.applies_to);
    if (problem) ctx.addIssue({ code: 'custom', path: ['conditions'], message: problem });
  });
export type TagRuleTestInput = z.infer<typeof tagRuleTestSchema>;

/** GET /api/tag-rules query: the rules naming one row (each optional; none for every rule). */
export const tagRuleListQuery = z.object({
  /** Rules giving tags, or rules giving categories; both when not sent. */
  gives: tagRuleGives.optional(),
  account_uuid: z.uuid().optional(),
  merchant_uuid: z.uuid().optional(),
  budget_item_uuid: z.uuid().optional(),
  category_uuid: z.uuid().optional(),
  tag_uuid: z.uuid().optional(),
});
export type TagRuleListQuery = z.infer<typeof tagRuleListQuery>;

// ---- Answers --------------------------------------------------------------------------------

/** A row a leaf names: its uuid and name, or nulls for one deleted since. */
export const tagRuleReferenceSchema = z.object({ uuid: z.uuid().nullable(), name: z.string().nullable() });
export type TagRuleReference = z.infer<typeof tagRuleReferenceSchema>;

export type TagRuleConditionResponse =
  | (Omit<TagRuleReferenceLeafInput, 'uuids'> & { uuids: string[]; references: TagRuleReference[] })
  | TagRuleAmountLeafInput
  | TagRuleTextLeafInput
  | (Omit<TagRuleGroupInput, 'conditions'> & { conditions: TagRuleConditionResponse[] });

const referenceLeafResponse = z.object({
  field: z.enum(TAG_RULE_REFERENCE_FIELDS),
  not: z.boolean(),
  /** The rows still there, as a write takes them. */
  uuids: z.array(z.uuid()),
  /** Every row named, deleted ones as nulls. */
  references: z.array(tagRuleReferenceSchema),
  subcategories: z.boolean(),
});

export const tagRuleConditionResponseSchema: z.ZodType<TagRuleConditionResponse> = z.lazy(() =>
  z.union([
    referenceLeafResponse,
    z.object({ field: z.literal('amount'), not: z.boolean(), direction: tagRuleAmountDirection, min: z.string().nullable(), max: z.string().nullable() }),
    z.object({ field: z.literal('description'), not: z.boolean(), method: tagRuleTextMethod, text: z.string() }),
    tagRuleGroupResponseSchema,
  ])
) as z.ZodType<TagRuleConditionResponse>;

export const tagRuleGroupResponseSchema = z.object({
  field: z.literal('group'),
  not: z.boolean(),
  match: tagRuleMatch,
  get conditions() {
    return z.array(tagRuleConditionResponseSchema);
  },
});
export type TagRuleGroupResponse = z.infer<typeof tagRuleGroupResponseSchema>;

export const tagRuleResponseSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  /** The tag it gives; null for a category rule. */
  tag: z
    .object({
      uuid: z.uuid(),
      name: z.string(),
      color: z.string().nullable(),
      hierarchy_path: z.string().nullable(),
      /** The report root the tag is under: inside one, the order of the rules matters. */
      report_root: z.object({ uuid: z.uuid(), name: z.string() }).nullable(),
    })
    .nullable(),
  /** The category it gives; null for a tag rule. Among category rules the order always matters. */
  category: z.object({ uuid: z.uuid(), name: z.string(), path: z.string() }).nullable(),
  applies_to: tagRuleAppliesTo,
  mode: tagRuleMode,
  is_active: z.boolean(),
  problem: tagRuleProblem.nullable(),
  sort_order: z.number().int(),
  conditions: tagRuleGroupResponseSchema,
  /** What carries the rule's tag (or category) because of it now. */
  tagged: z.object({ transactions: responseCount, budget_items: responseCount }),
  created_at: instant,
  updated_at: instant,
});
export type TagRuleResponse = z.infer<typeof tagRuleResponseSchema>;

export const tagRuleListResponseSchema = z.object({ rules: z.array(tagRuleResponseSchema) });
export type TagRuleListResponse = z.infer<typeof tagRuleListResponseSchema>;

/** POST /api/tag-rules/test answer: what the conditions match now, with the latest transactions among them. */
export const tagRuleTestResponseSchema = z.object({
  matches: z.object({ transactions: responseCount, budget_items: responseCount }),
  sample: z.array(
    z.object({
      uuid: z.uuid(),
      transaction_date: z.string(),
      description: z.string().nullable(),
      amount: z.string(),
      account_name: z.string().nullable(),
      merchant_name: z.string().nullable(),
      budget_item_name: z.string().nullable(),
    })
  ),
  budget_items: z.array(z.object({ uuid: z.uuid(), name: z.string() })),
});
export type TagRuleTestResponse = z.infer<typeof tagRuleTestResponseSchema>;

/** The most of a category rule's matches its review lists (the latest first), and the most one assign puts in its category. */
export const TAG_RULE_REVIEW_LIMIT = 200;

/**
 * GET /api/tag-rules/:uuid/category-review answer: what a saved category rule's conditions match
 * now, against its category. `in_category` counts the matches in it already, whatever gave it;
 * `elsewhere` the ones in another category or in none: a person chose another, a one-way rule
 * gave one once, an earlier rule matches first, or the rule is off. `transactions` lists the
 * latest of those (up to TAG_RULE_REVIEW_LIMIT), each with where its category comes from.
 */
export const tagRuleCategoryReviewSchema = z.object({
  category: z.object({ uuid: z.uuid(), path: z.string() }),
  matches: responseCount,
  in_category: responseCount,
  elsewhere: responseCount,
  transactions: z.array(
    z.object({
      uuid: z.uuid(),
      transaction_date: z.string(),
      description: z.string().nullable(),
      amount: z.string(),
      account_name: z.string().nullable(),
      merchant_name: z.string().nullable(),
      ...transactionCategoryFields,
    })
  ),
});
export type TagRuleCategoryReview = z.infer<typeof tagRuleCategoryReviewSchema>;

/**
 * POST /api/tag-rules/:uuid/assign-category body: matches of a category rule (from its review)
 * to put in its category, as a person's choice: they stay there whatever the rules say.
 */
export const tagRuleAssignCategorySchema = z.object({
  uuids: z
    .array(z.uuid({ error: 'each of uuids must be a transaction uuid' }))
    .min(1, { error: 'Name at least one transaction' })
    .max(TAG_RULE_REVIEW_LIMIT, { error: `At most ${TAG_RULE_REVIEW_LIMIT} transactions at once` })
    .refine((uuids) => new Set(uuids.map((uuid) => uuid.toLowerCase())).size === uuids.length, { error: 'Name each transaction once' }),
});
export type TagRuleAssignCategoryInput = z.infer<typeof tagRuleAssignCategorySchema>;

/**
 * Its answer: how many it put in the rule's category; the others had changed meanwhile (no longer
 * a match, in the category already, split, or deleted) and were left as they are.
 */
export const tagRuleAssignCategoryResponseSchema = z.object({ assigned: responseCount, skipped: responseCount });
export type TagRuleAssignCategoryResponse = z.infer<typeof tagRuleAssignCategoryResponseSchema>;
