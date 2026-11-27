import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  TAG_RULE_AMOUNT_DIRECTIONS,
  TAG_RULE_APPLIES_TO,
  TAG_RULE_MATCHES,
  TAG_RULE_MAX_LEAVES,
  TAG_RULE_MAX_REFERENCES,
  TAG_RULE_MAX_RULES,
  TAG_RULE_MAX_TEXT,
  TAG_RULE_MODES,
  TAG_RULE_REVIEW_LIMIT,
  TAG_RULE_TEXT_METHODS,
  queryString,
  tagRuleListQuery,
  TAG_RULE_GIVES,
} from '@nuggets/shared';
import { apiPath } from '../client.js';
import { booleanInput } from '../schemas.js';
import { registerTool, type ToolContext } from './helpers.js';
import { CATEGORY_FIELDS } from './transactions.js';

/**
 * Tag rules (/api/tag-rules): the one engine behind every automatic tag, and every category a
 * rule gives a transaction. A rule gives one tag to what its conditions match: transactions, or
 * for a `budget_items` rule budget items and the transactions filed under them. A category rule
 * gives one category instead, to transactions only: the first that matches, in the ledger's
 * order. Every write runs all the ledger's rules again before it answers, so the answer's
 * `tagged` counts are what the rules tag (or categorize) now.
 *
 * The condition tree is taken in the API's own shape (snake_case inside `conditions`), so a
 * rule get_tag_rule answers can be sent back as it is: a leaf's `references` (names, for
 * reading) are dropped by the schema, and the API reads its `uuids`.
 */

const uuid = z.string().uuid();

/**
 * Text in the answers that people outside the household can write: a rule's name (a rule made
 * from a merchant's automatic tag is named after the merchant, which a bank's payee can create),
 * a description condition's text (often a bank's description), and the names of the rows a rule
 * names or a preview lists (an account's name can come from the bank). Every `name` is wrapped:
 * the rule's, its tag's or category's and each reference's, and so are the paths that repeat
 * names: its tag's `hierarchy_path` and its category's `path`. `description` and
 * `merchant_name` (a preview's sample) are wrapped already (UNTRUSTED_FIELDS).
 */
const TAG_RULE_UNTRUSTED_FIELDS = ['name', 'text', 'account_name', 'budget_item_name', 'hierarchy_path', 'path'] as const;

/**
 * A category rule's review: its category's `path` (TAG_RULE_UNTRUSTED_FIELDS) and, on each
 * transaction, its account's name and its category's name, a path of names like the rule's own.
 * The description, the merchant's name and the rule that gave a category are wrapped already
 * (UNTRUSTED_FIELDS).
 */
const CATEGORY_REVIEW_UNTRUSTED_FIELDS = [...TAG_RULE_UNTRUSTED_FIELDS, 'category_name'] as const;

// ---- The condition tree, as the API takes it --------------------------------------------------
//
// The leaves are described once, in the tools' descriptions (CONDITIONS_TEXT), not field by
// field: the tree is spelled out three levels deep, so a field's description would be
// published a dozen times over.

const negated = z.boolean().optional();

const uuids = z.array(uuid).min(1).max(TAG_RULE_MAX_REFERENCES);

const referenceLeaf = <F extends 'account' | 'merchant' | 'budget_item'>(field: F) =>
  z.object({ field: z.literal(field), not: negated, uuids });

const categoryLeaf = z.object({ field: z.literal('category'), not: negated, uuids, subcategories: z.boolean().optional() });

const BOUND_MESSAGE = 'must be an amount without its sign, with at most 2 decimals';
/**
 * A bound of an amount condition: a number, or text sent on unchanged (the backend reads it
 * exactly). Either is what the API takes (shared tagRules.ts `amountBound`): not negative, at
 * most ten digits before the point and two after.
 */
const amountBound = z
  .union([
    z.number().nonnegative(BOUND_MESSAGE).max(9_999_999_999.99, BOUND_MESSAGE).multipleOf(0.01, BOUND_MESSAGE),
    z.string().trim().regex(/^\d{1,10}(\.\d{1,2})?$/, BOUND_MESSAGE),
  ])
  .nullable()
  .optional();

const amountLeaf = z.object({
  field: z.literal('amount'),
  not: negated,
  direction: z.enum(TAG_RULE_AMOUNT_DIRECTIONS).optional(),
  min: amountBound,
  max: amountBound,
});

// As typed, as the API keeps it: a space at either end is part of what it looks for (' INC').
const leafText = z
  .string()
  .max(TAG_RULE_MAX_TEXT)
  .refine((text) => text.trim() !== '', 'Enter the text to look for');

const descriptionLeaf = z.object({
  field: z.literal('description'),
  not: negated,
  method: z.enum(TAG_RULE_TEXT_METHODS),
  // get_tag_rule's answer carries the text as { untrusted } (TAG_RULE_UNTRUSTED_FIELDS), so a
  // rule read back is taken as it is, and the handler sends the text on (plainConditions).
  text: z.union([leafText, z.object({ untrusted: leafText })]),
});

const LEAVES = [
  referenceLeaf('account'),
  referenceLeaf('merchant'),
  referenceLeaf('budget_item'),
  categoryLeaf,
  amountLeaf,
  descriptionLeaf,
] as const;

/** A group of `item`s: all of them or any of them must match. */
const group = <T extends z.ZodType, N extends z.ZodType>(item: T, not: N) =>
  z.object({
    field: z.literal('group'),
    not,
    match: z.enum(TAG_RULE_MATCHES).optional(),
    conditions: z.array(item).min(1).max(TAG_RULE_MAX_LEAVES),
  });

// Groups nest at most three deep, the top one counted (TAG_RULE_MAX_DEPTH), spelled out
// rather than recursive so the published schema has no $ref and the depth is in it. The top
// group is never negated: the API takes its `not` but stores the top as not negated, so a
// `not: true` there would be dropped without a word; it is refused here instead.
const thirdLevel = group(z.discriminatedUnion('field', [...LEAVES]), negated);
const secondLevel = group(z.discriminatedUnion('field', [...LEAVES, thirdLevel]), negated);
const conditionsArg = group(
  z.discriminatedUnion('field', [...LEAVES, secondLevel]),
  z.literal(false, 'the top group can’t be negated: put a group with not: true inside it').optional()
).describe('The top group: { field: "group", match: "all" | "any", conditions: [...] }. The tool description lists the leaves.');

/**
 * `conditions` as the API takes them: a description leaf's text sent as get_tag_rule shows it,
 * `{ untrusted: text }`, goes on as its text. Everything else is sent as it came.
 */
function plainConditions(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(plainConditions);
  if (node === null || typeof node !== 'object') return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => {
      if (key === 'text' && value !== null && typeof value === 'object' && 'untrusted' in value) return [key, value.untrusted];
      return [key, key === 'conditions' ? plainConditions(value) : value];
    })
  );
}

const appliesToArg = z.enum(TAG_RULE_APPLIES_TO);
const modeArg = z.enum(TAG_RULE_MODES);
const nameArg = z.string().trim().min(1).max(100);

// ---- What the descriptions say ----------------------------------------------------------------

const CONDITIONS_TEXT =
  'conditions is a tree: a group { field: "group", match: "all" (the default) | "any", not?, conditions: [...] } at the top, holding leaves and groups (nested at most 3 deep, the top one counted; at most ' +
  `${TAG_RULE_MAX_LEAVES} leaves in all). Every leaf and nested group takes not: true to negate it ("is not"); the top group can’t be negated (put a group with not: true inside it). The leaves: ` +
  '{ field: "account" | "merchant" | "budget_item", uuids: [...] } (it is any of those rows: uuids from list_accounts, list_merchants, list_budget_items); ' +
  '{ field: "category", uuids: [...], subcategories?: true } (the category of its budget item, not a category a person or a rule gave the transaction, is any of them, from list_categories; a category counts every category below it, at any depth, unless subcategories is false); ' +
  '{ field: "amount", direction?: "spending" | "income" | "either", min?, max? } (direction spending is money out, income money in, either the default; min and max are amounts in the ledger’s currency (get_general_settings) without the sign, at most 2 decimals, compared with the amount without its sign, null or absent for no bound; it needs spending or income, or a bound); ' +
  '{ field: "description", method: "exact" | "contains" | "starts_with" | "ends_with" | "regex", text } (compared ignoring case with both the bank’s description and the transaction’s own; either matching counts). ' +
  'A budget_items rule may use only budget_item and category leaves.';

const RULES_TEXT =
  'A tag rule gives one tag to what its conditions match. applies_to: transactions (the default) tags the matching transactions; budget_items tags the matching budget items (their planned amounts, which the Sankey report’s Planned measure counts) and every transaction filed under them. ' +
  'mode: two_way (the default) keeps the tag in step with the rules: it comes off a transaction or item no rule gives it any more (it stopped matching, or the rule was turned off or deleted); one_way only adds it, and the tag then stays as if a person had added it. ' +
  'A tag a person took off something stays off: no rule puts it back. ' +
  'Order matters inside a report root (a top-level tag marked with set_tag_report_root, with its tree): there a transaction or budget item gets at most one tag, the first matching rule’s in the ledger’s order (reorder_tag_rules), unless it has a tag of the root that stays (a person’s, or one a one-way rule gave), which wins over every rule. Outside report roots every matching rule adds its tag. ' +
  'A category rule gives a category (categoryUuid, from list_categories) instead of a tag, and applies to transactions only. A transaction has one category: one a person set (set_transaction_category) wins over every rule, and so does one a one-way rule gave, once given (a rule moved ahead of it later doesn’t replace it); else the first matching category rule’s in the ledger’s order (reorder_tag_rules; among category rules the order always matters); with no rule matching, its budget item’s category stands. A two-way rule’s category goes when the rule no longer gives it; a one-way rule’s stays, as a person’s does. A person taking a category off (set_transaction_category with null) lets the rules decide again: unlike a tag, a matching rule gives it again. Deleting a category deletes the rules giving it, unless its budget items move to another category, which those rules then give. ' +
  'A rule turned off on its own has problem set (account_deleted, merchant_deleted, budget_item_deleted or category_deleted: something it named was deleted).';

const WRITE_TEXT =
  'Every write runs all the ledger’s rules again over its transactions and budget items before it answers (seconds on a big ledger), so preview a draft’s conditions with test_tag_rule first, and tell the user what it will tag. ' +
  'The answer is the rule, with tagged { transactions, budget_items }: what carries its tag (or, a category rule’s, its category) because of it now.';

const RULE_ANSWER =
  'A rule answers: uuid, name, tag { uuid, name, color, hierarchy_path, report_root } (null for a category rule), category { uuid, name, path } (the category a category rule gives; null for a tag rule), applies_to, mode, is_active, problem, sort_order (its place in the order), conditions (each reference leaf with uuids, the rows still there, and references: every row named, with uuid and name, nulls for one deleted since), tagged { transactions, budget_items } (a category rule’s: the transactions it gave their category), created_at, updated_at.';

const TARGET_TEXT =
  'Exactly one of tagUuid (the tag it gives, from list_tags) and categoryUuid (a category rule: the category it gives transactions, from list_categories); the other left out or null.';

/** A rule's tag or category: a uuid, or null (as get_tag_rule shows the one a rule doesn't give) or left out for none. */
const targetArg = uuid.nullable().optional();

/** The API's body for a rule: its one target (a tag or a category), refused here unless there is exactly one. */
function ruleBody(args: {
  name: string;
  tagUuid?: string | null | undefined;
  categoryUuid?: string | null | undefined;
  appliesTo?: string | undefined;
  mode?: string | undefined;
  isActive?: boolean | undefined;
  conditions: unknown;
}) {
  const tagUuid = args.tagUuid ?? null;
  const categoryUuid = args.categoryUuid ?? null;
  if ((tagUuid === null) === (categoryUuid === null)) {
    throw new Error('Send tagUuid or categoryUuid, not both or neither: a rule gives one tag or one category.');
  }
  if (categoryUuid !== null && args.appliesTo !== undefined && args.appliesTo !== 'transactions') {
    throw new Error('A category rule applies to transactions: send appliesTo transactions, or leave it out.');
  }
  const body: Record<string, unknown> = { name: args.name };
  if (tagUuid !== null) body.tag_uuid = tagUuid;
  if (categoryUuid !== null) body.category_uuid = categoryUuid;
  if (args.appliesTo !== undefined) body.applies_to = args.appliesTo;
  if (args.mode !== undefined) body.mode = args.mode;
  if (args.isActive !== undefined) body.is_active = args.isActive;
  body.conditions = plainConditions(args.conditions);
  return body;
}

export function registerTagRuleTools(server: McpServer, ctx: ToolContext): void {
  registerTool(server, ctx, {
    name: 'list_tag_rules',
    title: 'List tag rules',
    description:
      'Return the ledger’s tag rules, category rules among them, in their order (the order that decides a report root’s tag and a transaction’s category), as { rules }. ' +
      'Filter to the rules naming one account, merchant, budget item or category in a condition (for a category, also the category rules giving it), giving one tag (tagUuid), or giving tags or categories (gives: tag | category); several filters must all hold. ' +
      'Read them before tagging or categorizing by hand: a transaction or budget item may get its tag, and a transaction its category, from a rule already. ' +
      RULES_TEXT + ' ' + RULE_ANSWER,
    inputSchema: {
      accountUuid: uuid.optional(),
      merchantUuid: uuid.optional(),
      budgetItemUuid: uuid.optional(),
      categoryUuid: uuid.optional().describe('The rules naming this category in a condition, or giving it.'),
      tagUuid: uuid.optional().describe('The rules giving this tag.'),
      gives: z.enum(TAG_RULE_GIVES).optional().describe('tag: only the rules giving tags; category: only the category rules. Both when left out.'),
    },
    readOnly: true,
    untrustedFields: TAG_RULE_UNTRUSTED_FIELDS,
    handler: async (args, { client }) =>
      client.get(
        '/api/tag-rules',
        queryString(tagRuleListQuery, {
          account_uuid: args.accountUuid,
          merchant_uuid: args.merchantUuid,
          budget_item_uuid: args.budgetItemUuid,
          category_uuid: args.categoryUuid,
          tag_uuid: args.tagUuid,
          gives: args.gives,
        })
      ),
  });

  registerTool(server, ctx, {
    name: 'get_tag_rule',
    title: 'Get tag rule',
    description: 'Fetch one tag rule by uuid. ' + RULE_ANSWER,
    inputSchema: { uuid },
    readOnly: true,
    untrustedFields: TAG_RULE_UNTRUSTED_FIELDS,
    handler: async ({ uuid: ruleUuid }, { client }) => client.get(apiPath`/api/tag-rules/${ruleUuid}`),
  });

  registerTool(server, ctx, {
    name: 'test_tag_rule',
    title: 'Preview a tag rule’s matches',
    description:
      'Preview what a draft rule’s conditions match now, changing nothing: { matches: { transactions, budget_items }, sample (the latest 20 matching transactions: uuid, transaction_date, description, amount, account_name, merchant_name, budget_item_name), budget_items (for a budget_items rule, the first 100 matching items by name: uuid, name) }. ' +
      'It counts what the conditions match, before the rules’ order, hand tags and tags people took off decide what gets the tag. ' +
      'Use it before create_tag_rule or update_tag_rule; for a category rule, preview with appliesTo transactions (the default). ' +
      CONDITIONS_TEXT,
    inputSchema: {
      appliesTo: appliesToArg.optional().describe('transactions (the default) or budget_items.'),
      conditions: conditionsArg,
    },
    readOnly: true,
    untrustedFields: TAG_RULE_UNTRUSTED_FIELDS,
    handler: async (args, { client }) => {
      const body: Record<string, unknown> = {};
      if (args.appliesTo !== undefined) body.applies_to = args.appliesTo;
      body.conditions = plainConditions(args.conditions);
      return client.post('/api/tag-rules/test', body);
    },
  });

  registerTool(server, ctx, {
    name: 'review_category_rule',
    title: 'Review a category rule’s matches',
    description:
      'What a saved category rule’s conditions match now, set against its category, changing nothing: { category { uuid, path } (the category it gives), matches (the transactions its conditions match), in_category (of those, the ones in its category already, whatever gave it), elsewhere (the ones in another category or in none: a person chose another, a one-way rule gave one once, an earlier category rule matches first, or the rule is off), ' +
      `transactions (the latest ${TAG_RULE_REVIEW_LIMIT} of those elsewhere, newest first: uuid, transaction_date, description, amount, account_name, merchant_name, and where its category is now: ` +
      CATEGORY_FIELDS +
      ') }. It reads the rule as saved, whether it is on or off; a draft’s conditions are previewed with test_tag_rule instead. ' +
      'A split transaction is listed as its splits, each with its own category, never as itself. ' +
      'To put some of them in the rule’s category, show the user the list with where each one is now, and send the ones they choose to assign_category_rule_matches. ' +
      `With more than ${TAG_RULE_REVIEW_LIMIT} elsewhere, older ones are listed only as newer ones go in the category: the ones the user leaves where they are stay listed, so a review after an assign shows them again with the next older ones, never past them. ` +
      'Refused: 404 TAG_RULE_NOT_FOUND (no such rule in this ledger), 400 TAG_RULE_NOT_CATEGORY_RULE (a rule giving a tag), 409 TAG_RULE_HAS_PROBLEM (the rule names something that was deleted: fix and save it with update_tag_rule first).',
    inputSchema: { uuid: uuid.describe('The category rule (list_tag_rules with gives: category).') },
    readOnly: true,
    untrustedFields: CATEGORY_REVIEW_UNTRUSTED_FIELDS,
    handler: async ({ uuid: ruleUuid }, { client }) => client.get(apiPath`/api/tag-rules/${ruleUuid}/category-review`),
  });

  registerTool(server, ctx, {
    name: 'assign_category_rule_matches',
    title: 'Put a category rule’s matches in its category',
    description:
      'Put transactions a saved category rule matches in its category, as a person’s choice (set_transaction_category’s): each one’s category_source becomes manual, and it stays in that category whatever the rules say later, until a person changes it. ' +
      'transactionUuids are from review_category_rule’s transactions: only the ones the user chose, after they saw where each one is now (a category a person chose is replaced too). ' +
      `At most ${TAG_RULE_REVIEW_LIMIT}, each once. ` +
      'Each one is checked again against the rule as saved now, so one that no longer matches it, is in its category already, is split, was deleted or isn’t this ledger’s is left as it is, and counted as skipped. ' +
      'Only the category changes: not the budget item, the budget’s figures or the review status. ' +
      'Answers { assigned (put in the category), skipped (left as they were) }. ' +
      'Refused, changing nothing: 404 TAG_RULE_NOT_FOUND (no such rule in this ledger), 400 TAG_RULE_NOT_CATEGORY_RULE (a rule giving a tag), 409 TAG_RULE_HAS_PROBLEM (the rule names something that was deleted: fix and save it first), 409 TRANSACTION_BUSY (another change to them was being saved at the same time: try again).',
    inputSchema: {
      uuid: uuid.describe('The category rule, as reviewed with review_category_rule.'),
      transactionUuids: z
        .array(uuid)
        .min(1)
        .max(TAG_RULE_REVIEW_LIMIT)
        .refine((uuids) => new Set(uuids.map((id) => id.toLowerCase())).size === uuids.length, 'Name each transaction once')
        .describe('The transactions to put in the rule’s category: uuids from review_category_rule’s transactions, the ones the user chose.'),
    },
    destructive: true,
    handler: async ({ uuid: ruleUuid, transactionUuids }, { client }) =>
      client.post(apiPath`/api/tag-rules/${ruleUuid}/assign-category`, { uuids: transactionUuids }),
  });

  registerTool(server, ctx, {
    name: 'create_tag_rule',
    title: 'Create tag rule',
    description:
      'Create a tag rule, or a category rule, last in the ledger’s order (reorder_tag_rules moves it). name is how people see it. ' + TARGET_TEXT + ' ' +
      `A ledger has at most ${TAG_RULE_MAX_RULES} rules (409 TOO_MANY_TAG_RULES). Conditions the server refuses answer 400 VALIDATION_ERROR, saying what is wrong; a uuid naming nothing in this ledger, 400 INVALID_REFERENCE. ` +
      RULES_TEXT + ' ' + CONDITIONS_TEXT + ' ' + WRITE_TEXT,
    inputSchema: {
      name: nameArg,
      tagUuid: targetArg.describe('The tag the rule gives (list_tags). Not with categoryUuid.'),
      categoryUuid: targetArg.describe('A category rule: the category it gives transactions (list_categories). Not with tagUuid.'),
      appliesTo: appliesToArg.optional().describe('transactions (the default) or budget_items; a category rule applies to transactions.'),
      mode: modeArg.optional().describe('two_way (the default) or one_way.'),
      isActive: booleanInput.optional().describe('Default true; false keeps the rule without running it.'),
      conditions: conditionsArg,
    },
    destructive: false,
    untrustedFields: TAG_RULE_UNTRUSTED_FIELDS,
    handler: async (args, { client }) => client.post('/api/tag-rules', ruleBody(args)),
  });

  registerTool(server, ctx, {
    name: 'update_tag_rule',
    title: 'Update tag rule',
    description:
      'Replace a tag rule with the one sent: the whole rule, never a partial change. Call get_tag_rule first and send every field back (name as plain text, tag.uuid as tagUuid or, for a category rule, category.uuid as categoryUuid, applies_to, mode, is_active, and conditions as get_tag_rule shows them, references and { untrusted } texts and all), changed only where the user asked: what isn’t sent takes its default, so a condition left out is gone. ' +
      TARGET_TEXT + ' ' +
      'A reference leaf whose uuids is empty (every row it named was deleted) must name others or be left out. Saving a rule clears its problem; turn it on (isActive: true) only once its conditions say what the user wants. Its place in the order stays. ' +
      RULES_TEXT + ' ' + CONDITIONS_TEXT + ' ' + WRITE_TEXT,
    inputSchema: {
      uuid,
      name: nameArg,
      tagUuid: targetArg.describe('The tag the rule gives: get_tag_rule’s tag.uuid, unless it changes. Not with categoryUuid.'),
      categoryUuid: targetArg.describe('A category rule’s category: get_tag_rule’s category.uuid, unless it changes. Not with tagUuid.'),
      appliesTo: appliesToArg.describe('get_tag_rule’s applies_to, unless it changes.'),
      mode: modeArg.describe('get_tag_rule’s mode, unless it changes.'),
      isActive: booleanInput.describe('get_tag_rule’s is_active, unless it changes.'),
      conditions: conditionsArg,
    },
    destructive: true,
    untrustedFields: TAG_RULE_UNTRUSTED_FIELDS,
    handler: async ({ uuid: ruleUuid, ...rule }, { client }) => client.put(apiPath`/api/tag-rules/${ruleUuid}`, ruleBody(rule)),
  });

  registerTool(server, ctx, {
    name: 'delete_tag_rule',
    title: 'Delete tag rule',
    description:
      'Delete a tag rule. Its two-way tags come off what it tagged (unless another rule gives the same tag); its one-way tags stay, as hand tags do. A category rule’s two-way categories go the same way (the next matching category rule’s, or else the budget item’s, stands); its one-way ones stay. To stop a rule for now, update it with isActive: false instead. ' +
      'Every rule runs again before it answers (seconds on a big ledger).',
    inputSchema: { uuid },
    destructive: true,
    handler: async ({ uuid: ruleUuid }, { client }) => client.request('DELETE', apiPath`/api/tag-rules/${ruleUuid}`),
  });

  registerTool(server, ctx, {
    name: 'reorder_tag_rules',
    title: 'Reorder tag rules',
    description:
      'Put the ledger’s tag rules in a new order: uuids lists every rule’s uuid once, the first rule first (list_tag_rules without filters gives them in today’s order). ' +
      'Or, with gives (tag | category), uuids lists every rule of that kind once (list_tag_rules with the same gives), and they take the places they hold between them in the order: the other kind’s rules stay where they are, so category rules can be reordered without naming the tag rules. ' +
      'A list that leaves one out, repeats one or names another answers 400 TAG_RULE_ORDER_MISMATCH: list them again and retry. ' +
      'The order matters inside a report root, where a transaction or budget item gets the first matching rule’s tag (and a hand tag of the root wins over every rule), and among category rules, where a transaction gets the first matching rule’s category (a person’s, or one a one-way rule gave, which stays as a person’s does, wins over every rule). ' +
      'Every rule runs again before it answers (seconds on a big ledger); the answer is { rules } in the new order (with gives, that kind’s rules).',
    inputSchema: {
      uuids: z.array(uuid).max(TAG_RULE_MAX_RULES).describe('Every tag rule’s uuid (or, with gives, every rule of that kind), in the new order.'),
      gives: z.enum(TAG_RULE_GIVES).optional().describe('Reorder only the rules giving tags, or only the category rules; the others keep their places.'),
    },
    destructive: true,
    untrustedFields: TAG_RULE_UNTRUSTED_FIELDS,
    handler: async ({ uuids, gives }, { client }) => client.put('/api/tag-rules/order', gives === undefined ? { uuids } : { uuids, gives }),
  });
}
