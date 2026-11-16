import { z } from 'zod';
import { emptyAsUndefined, queryEnum, queryPage, queryUuid } from './primitives.js';
import { MAX_RULE_TEXT_LENGTH } from './merchantRuleText.js';
import { regexRuleProblem } from './rulePattern.js';
import { websiteUrlProblem } from './urls.js';
import { dayText, instant, nullableInstant, responseAmount, responseCount } from './responses.js';

/**
 * A merchant's website as a client sends it: empty or absent for
 * none, else an http(s) URL with no user name or password in it. A bare host such as
 * `example.com` is taken as `https://example.com`. The parsed value is what gets stored.
 */
export const merchantWebsite = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((value, ctx) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) return null;
    const result = websiteUrlProblem(text);
    if (result.problem) {
      ctx.addIssue({ code: 'custom', message: result.problem });
      return z.NEVER;
    }
    return result.url;
  });

/** POST /api/merchants body. name required; other fields pass through. */
export const merchantCreateSchema = z.looseObject({
  name: z.string({ error: 'Name is required' }).trim().min(1, 'Name is required'),
  merchant_website: merchantWebsite.optional(),
});
export type MerchantCreateInput = z.infer<typeof merchantCreateSchema>;

/** PUT /api/merchants/:uuid body: the fields checked here; the route checks the name. */
export const merchantUpdateSchema = z.looseObject({
  merchant_website: merchantWebsite.optional(),
});

/** Matching methods a merchant rule can use. */
export const merchantRuleMethod = z.enum(['exact', 'contains', 'starts_with', 'ends_with', 'regex']);
export type MerchantRuleMethod = z.infer<typeof merchantRuleMethod>;

/** The most characters a merchant rule's text may have: its column's, varchar(255). */
export const MERCHANT_RULE_TEXT_MAX = 255;

/** POST/PUT body for a merchant matching rule (the rules form, and the rule routes).
 * matching_text is required text, not blank, at most {@link MERCHANT_RULE_TEXT_MAX} characters
 * (the column's: longer was a 500); it is checked, not trimmed, so a rule keeps
 * the text it was given (`starts_with 'NU '`). Loose so the method (and anything else)
 * passes through: the routes check the method first. A regex rule's pattern must be one
 * that can't stall the server. */
export const merchantRuleCreateSchema = z
  .looseObject({
    matching_text: z
      .string({ error: (issue) => (issue.input === undefined ? 'Matching text is required' : 'Matching text must be text') })
      .max(MERCHANT_RULE_TEXT_MAX, `Matching text may be at most ${MERCHANT_RULE_TEXT_MAX} characters`)
      .refine((text) => text.trim().length > 0, 'Matching text is required'),
  })
  .superRefine((rule, ctx) => {
    const problem = (rule as { method?: unknown }).method === 'regex' ? regexRuleProblem(rule.matching_text.trim()) : null;
    if (problem) ctx.addIssue({ code: 'custom', path: ['matching_text'], message: problem });
  });
export type MerchantRuleCreateInput = z.infer<typeof merchantRuleCreateSchema>;

// ---------------------------------------------------------------------------
// Query strings and the merge and apply-rules bodies.

/** `fields=lite`: id, uuid, name and website (and image on a page) only, without the counts, which cost a pass over the transactions. */
const merchantFields = queryEnum(['lite']);

/** GET /api/merchants query. */
export const merchantListQuery = z.object({ fields: merchantFields });
export type MerchantListQuery = z.infer<typeof merchantListQuery>;

/** A merchant page's orders: by name (the default), by how many transactions use it (most first), by when it was added (newest first). */
export const MERCHANT_SORTS = ['name', 'used', 'newest'] as const;
export type MerchantSort = (typeof MERCHANT_SORTS)[number];

/** A merchant page's cleanup views: every merchant (the default), those without a logo, without a matching rule, without a transaction. */
export const MERCHANT_SHOWS = ['all', 'no-logo', 'no-rules', 'no-transactions'] as const;
export type MerchantShow = (typeof MERCHANT_SHOWS)[number];

/**
 * GET /api/merchants/paginated query: the page (50 by default, at most 100), a search of name,
 * website and notes (sent once), fields, the order (`sort`, by name when absent) and the
 * cleanup view (`show`, every merchant when absent). An order or a view that isn't one is a 400.
 */
export const merchantPageQuery = z.object({
  ...queryPage({ defaultLimit: 50, maxLimit: 100 }),
  search: emptyAsUndefined(z.string({ error: 'search must be sent once' })),
  fields: merchantFields,
  sort: queryEnum(MERCHANT_SORTS),
  show: queryEnum(MERCHANT_SHOWS),
});
export type MerchantPageQuery = z.infer<typeof merchantPageQuery>;

/** GET /api/merchants/search query: `q`, the name to complete (blank: none found), sent once. Up to ten are answered. */
export const merchantSearchQuery = z.object({
  q: emptyAsUndefined(z.string({ error: 'q must be sent once' })),
});
export type MerchantSearchQuery = z.infer<typeof merchantSearchQuery>;

/** POST /api/merchants/:uuid/merge body: the merchant that takes this one's uses (by uuid; one that isn't one names none: 404). */
export const merchantMergeSchema = z.looseObject({
  targetMerchantUuid: z.string({ error: 'Target merchant UUID is required' }).min(1, 'Target merchant UUID is required'),
});
export type MerchantMergeInput = z.infer<typeof merchantMergeSchema>;

/**
 * DELETE /api/merchants/:uuid body, which a DELETE usually doesn't send: a merchant in use
 * names the one that takes over its uses by uuid (`replacementMerchantId`, a uuid despite
 * its name). Empty, null or absent is none; anything else that isn't a uuid is a 400 here
 * (it was read with no schema). A uuid that names no merchant of the ledger is the
 * service's 400 "Invalid replacement merchant".
 */
export const merchantDeleteSchema = z
  .looseObject({
    replacementMerchantId: emptyAsUndefined(
      z.uuid({ error: "replacementMerchantId must be the replacement merchant's uuid" }).nullable()
    ),
  })
  .default({});
export type MerchantDeleteInput = z.infer<typeof merchantDeleteSchema>;

const INT4_MAX = 2147483647;
const TRANSACTION_ID = 'Transaction IDs must be whole numbers';

/**
 * POST /api/merchants/:uuid/apply-rules body: the transactions (by id, from its rules'
 * preview) to give the merchant. An id that isn't a whole number failed in the query (a 500).
 */
export const merchantApplyRulesSchema = z.looseObject({
  transactionIds: z
    .array(z.number({ error: TRANSACTION_ID }).int(TRANSACTION_ID).positive(TRANSACTION_ID).max(INT4_MAX, TRANSACTION_ID), {
      error: 'Transaction IDs are required',
    })
    .min(1, 'Transaction IDs are required'),
  /**
   * Only those that have no merchant when the change is made: one given a merchant since the
   * caller counted it keeps that merchant (counted in `skippedAssignedCount`). A suggested
   * rule's "apply it now" sends it, so it never takes another merchant's transactions.
   */
  onlyWithoutMerchant: z.boolean({ error: 'onlyWithoutMerchant must be true or false' }).optional(),
});
export type MerchantApplyRulesInput = z.infer<typeof merchantApplyRulesSchema>;

// ---------------------------------------------------------------------------
// Answers.

/**
 * A merchant as one merchant (GET /api/merchants/:uuid), a create, an update and an image
 * upload answer it: its own columns. The full lists add its counts
 * ({@link merchantWithCountsResponseSchema}); they're optional here, so one type serves both.
 */
export const merchantResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  name: z.string(),
  merchant_website: z.string().nullable(),
  merchant_accountid: z.string().nullable(),
  merchant_image: z.string().nullable(),
  notes: z.string().nullable(),
  /** For agents: how to treat the merchant's transactions. Distinct from notes. */
  instructions: z.string().nullable(),
  /** The tag its transactions get automatically, or null. */
  transaction_auto_tag_id: z.number().int().nullable(),
  created_at: instant,
  updated_at: nullableInstant,
  /** The full lists only: how many transactions and matching rules it has. */
  transaction_count: responseCount.optional(),
  rule_count: responseCount.optional(),
});
export type MerchantResponse = z.infer<typeof merchantResponseSchema>;

/** A merchant as the full lists answer it (GET /api/merchants, /paginated): with its counts. */
export const merchantWithCountsResponseSchema = merchantResponseSchema.required({ transaction_count: true, rule_count: true });

/** GET /api/merchants?fields=lite: only what a selector needs, without the counts. */
export const merchantLiteResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  name: z.string(),
  merchant_website: z.string().nullable(),
});
export type MerchantLite = z.infer<typeof merchantLiteResponseSchema>;

/** A merchant as the search (GET /api/merchants/search) and a lite page answer it: with its image. */
export const merchantBriefResponseSchema = merchantLiteResponseSchema.extend({ merchant_image: z.string().nullable() });
export type MerchantBrief = z.infer<typeof merchantBriefResponseSchema>;

/** GET /api/merchants (without `fields=lite`). */
export const merchantListResponseSchema = z.array(merchantWithCountsResponseSchema);
/** GET /api/merchants?fields=lite. */
export const merchantLiteListResponseSchema = z.array(merchantLiteResponseSchema);
/** GET /api/merchants/search. */
export const merchantSearchResponseSchema = z.array(merchantBriefResponseSchema);

const merchantPaging = z.object({
  total: z.number().int(),
  totalPages: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
});

/** GET /api/merchants/paginated: a page of merchants with their counts. */
export const merchantPageResponseSchema = z.object({
  merchants: z.array(merchantWithCountsResponseSchema),
  pagination: merchantPaging,
});
export type MerchantPageResponse = z.infer<typeof merchantPageResponseSchema>;

/** GET /api/merchants/paginated?fields=lite: a page of merchants without their counts. */
export const merchantLitePageResponseSchema = z.object({
  merchants: z.array(merchantBriefResponseSchema),
  pagination: merchantPaging,
});

/** POST /api/merchants/:uuid/upload-image: the merchant with its new image. */
export const merchantImageResponseSchema = z.object({ message: z.string(), merchant: merchantResponseSchema });

/** POST /api/merchants/:uuid/merge. */
export const merchantMergeResponseSchema = z.object({ message: z.string(), targetMerchantUuid: z.string() });

/** A merchant's matching rule: GET /api/merchants/:uuid/rules lists them; a create or an update answers one. */
export const merchantRuleResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  merchant_id: z.number().int().nullable(),
  method: merchantRuleMethod,
  matching_text: z.string(),
  created_at: instant,
  updated_at: nullableInstant,
});
export type MerchantRuleResponse = z.infer<typeof merchantRuleResponseSchema>;

/** GET /api/merchants/:uuid/rules. */
export const merchantRuleListResponseSchema = z.array(merchantRuleResponseSchema);

const ruleSummary = { id: z.number().int(), method: merchantRuleMethod, matching_text: z.string() };

/**
 * POST /api/merchants/:uuid/test-rules: the transactions its rules would give it, each with
 * the rule that matched it, and the regex rules that couldn't be run. A merchant without
 * rules answers only `matchingTransactions` (none) and `message`.
 */
export const merchantRulePreviewResponseSchema = z.object({
  matchingTransactions: z.array(
    z.object({
      id: z.number().int(),
      uuid: z.uuid(),
      description: z.string().nullable(),
      import_payee: z.string().nullable(),
      /** Pre-signed. */
      amount: responseAmount,
      transaction_date: dayText,
      type: z.string(),
      account_name: z.string().nullable(),
      matchingRule: z.object(ruleSummary),
    })
  ),
  totalRules: z.number().int().optional(),
  skippedRules: z.array(z.object({ ...ruleSummary, reason: z.enum(['invalid_pattern', 'too_slow']) })).optional(),
  message: z.string(),
});
export type MerchantRulePreview = z.infer<typeof merchantRulePreviewResponseSchema>;

/** POST /api/merchants/:uuid/apply-rules. */
export const merchantApplyRulesResponseSchema = z.object({
  updatedCount: z.number().int(),
  /** The transactions left as they are because their budget period is closed. */
  skippedClosedCount: z.number().int().optional(),
  merchantName: z.string(),
  message: z.string(),
  /** With `onlyWithoutMerchant`: the transactions left as they are because they had a merchant by then. */
  skippedAssignedCount: z.number().int().optional(),
});

// ---------------------------------------------------------------------------
// Rule suggestions: what a rule would match among the imported transactions without a
// merchant, before it is saved.

const RULE_TEXT_REQUIRED = 'text is required';

/**
 * The methods a rule not saved yet is counted by: not regex, which the import runs in
 * JavaScript and the database differently (`\b` is a word boundary in one and a backspace in
 * the other), so a count couldn't say what the import would do.
 */
export const COUNTED_MERCHANT_RULE_METHODS = ['exact', 'contains', 'starts_with', 'ends_with'] as const;
export type CountedMerchantRuleMethod = (typeof COUNTED_MERCHANT_RULE_METHODS)[number];

/**
 * GET /api/merchants/rule-matches query: a rule not saved yet (`method`, `text`, sent once) and,
 * optionally, the merchant it would be for (`merchant_uuid`: its own transactions are counted
 * apart from other merchants'). The text is taken as given, as the rule routes store it.
 */
export const merchantRuleMatchesQuery = z.object({
  method: z.enum(COUNTED_MERCHANT_RULE_METHODS, { error: `method must be one of: ${COUNTED_MERCHANT_RULE_METHODS.join(', ')}.` }),
  text: z
    .string({ error: (issue) => (issue.input === undefined ? RULE_TEXT_REQUIRED : 'text must be sent once') })
    .max(MAX_RULE_TEXT_LENGTH, `text must be at most ${MAX_RULE_TEXT_LENGTH} characters`)
    .refine((text) => text.trim().length > 0, RULE_TEXT_REQUIRED),
  merchant_uuid: queryUuid(),
});
export type MerchantRuleMatchesQuery = z.infer<typeof merchantRuleMatchesQuery>;

/**
 * What one rule would match among the ledger's imported transactions (not split parts) dated
 * from `since` (twelve months before the household's today): how many have no merchant, how
 * many are the merchant's already, how many are under merchants the import created and nobody
 * has touched (`autoCreatedCount`: a rule may take those and merge the emptied merchants away),
 * and how many another merchant's (the three most of them by name: only warned about, never
 * taken). `closedCount` is how many of those without a merchant or under an auto-created one
 * are filed under a closed budget period, where the merchant can't change. `examples` are the
 * newest without a merchant, with the bank text the rule is matched against as the import reads
 * it (the payee, else the bank's description, trimmed): text a bank wrote, shown as text.
 */
export const merchantRuleMatchCountSchema = z.object({
  method: z.enum(COUNTED_MERCHANT_RULE_METHODS),
  matching_text: z.string(),
  since: dayText,
  unmatchedCount: z.number().int(),
  thisMerchantCount: z.number().int(),
  autoCreatedCount: z.number().int(),
  /** How many auto-created merchants those are under. */
  autoCreatedMerchantCount: z.number().int(),
  /**
   * The auto-created merchants with the most matches (five at most): `count` matches of its
   * `total` transactions (any date), `closedCount` of the matches in a closed period. One whose
   * matches are all its transactions, none in a closed period, is merged away when they move.
   */
  autoCreatedMerchants: z.array(
    z.object({ uuid: z.uuid(), name: z.string(), count: z.number().int(), total: z.number().int(), closedCount: z.number().int() })
  ),
  closedCount: z.number().int(),
  otherMerchantCount: z.number().int(),
  otherMerchants: z.array(z.object({ uuid: z.uuid(), name: z.string(), count: z.number().int() })),
  examples: z.array(
    z.object({
      id: z.number().int(),
      uuid: z.uuid(),
      bank_text: z.string().nullable(),
      transaction_date: dayText,
      /** Pre-signed. */
      amount: responseAmount,
    })
  ),
});
export type MerchantRuleMatchCount = z.infer<typeof merchantRuleMatchCountSchema>;

/**
 * GET /api/merchants/rule-matches: the count, the ids of the transactions without a merchant it
 * matches (the newest 500 at most), for an "apply it now", and `matchesToken`, which names the
 * transactions without a merchant or under an auto-created one as they were counted: a take
 * (POST …/take-rule-matches) sends it back, and is refused when they have changed since.
 */
export const merchantRuleMatchesResponseSchema = merchantRuleMatchCountSchema.extend({
  unmatchedIds: z.array(z.number().int()),
  matchesToken: z.string(),
});
export type MerchantRuleMatches = z.infer<typeof merchantRuleMatchesResponseSchema>;

/**
 * POST /api/merchants/:uuid/take-rule-matches: give the merchant every imported transaction of
 * the last twelve months that the rule `method` / `text` matches and that has no merchant or is
 * under an auto-created merchant, then merge away each auto-created merchant left with no
 * transactions. `matchesToken` is the count's (GET /api/merchants/rule-matches): when those
 * transactions are no longer the ones counted, nothing changes (409 RULE_MATCHES_CHANGED).
 */
export const merchantTakeRuleMatchesSchema = z.looseObject({
  method: z.enum(COUNTED_MERCHANT_RULE_METHODS, { error: `method must be one of: ${COUNTED_MERCHANT_RULE_METHODS.join(', ')}.` }),
  text: z
    .string({ error: RULE_TEXT_REQUIRED })
    .max(MAX_RULE_TEXT_LENGTH, `text must be at most ${MAX_RULE_TEXT_LENGTH} characters`)
    .refine((text) => text.trim().length > 0, RULE_TEXT_REQUIRED),
  matchesToken: z.string({ error: 'matchesToken is required' }).min(1, 'matchesToken is required').max(64, 'matchesToken must be at most 64 characters'),
});
export type MerchantTakeRuleMatchesInput = z.infer<typeof merchantTakeRuleMatchesSchema>;

/**
 * POST /api/merchants/:uuid/take-rule-matches: how many transactions the merchant was given
 * (`movedCount`: `fromUnassignedCount` had no merchant, `fromAutoCreatedCount` were under
 * auto-created merchants), how many were left because a closed budget period holds them, and the
 * auto-created merchants merged away.
 */
export const merchantTakeRuleMatchesResponseSchema = z.object({
  merchantName: z.string(),
  movedCount: z.number().int(),
  fromUnassignedCount: z.number().int(),
  fromAutoCreatedCount: z.number().int(),
  skippedClosedCount: z.number().int(),
  mergedMerchants: z.array(z.object({ uuid: z.uuid(), name: z.string() })),
  message: z.string(),
});
export type MerchantTakeRuleMatches = z.infer<typeof merchantTakeRuleMatchesResponseSchema>;

/**
 * GET /api/merchants/:uuid/rule-suggestions: rules that would give the merchant imported
 * transactions without one, or under merchants the import created and nobody has touched, from
 * bank text that resembles its name or its rules' text. Those that would also match other
 * merchants' transactions come last. `scanned` is how many of those transactions were read
 * (the newest, at most a cap: `scanLimited`).
 */
export const merchantRuleSuggestionsResponseSchema = z.object({
  since: dayText,
  scanned: z.number().int(),
  scanLimited: z.boolean(),
  suggestions: z.array(merchantRuleMatchCountSchema),
});
export type MerchantRuleSuggestions = z.infer<typeof merchantRuleSuggestionsResponseSchema>;

/** POST /api/merchants/admin/remove-unused: the merchants deleted, by name. */
export const merchantRemoveUnusedResponseSchema = z.object({
  message: z.string(),
  removedCount: z.number().int(),
  removedMerchants: z.array(z.object({ uuid: z.uuid(), name: z.string() })),
});

/**
 * GET /api/merchant-spending/:uuid: the merchant's spending summary for its page,
 * over the 24 months to the household's today. Each row's `net` is the plain sum of the
 * pre-signed amounts (spending below zero; a refund takes from it, a transfer's two sides
 * cancel), which the page shows; `total` is the sum of the transactions' sizes (ABS(amount)).
 * Both are NUMERIC sums pg sends as text.
 */
export const merchantSpendingResponseSchema = z.object({
  merchant_uuid: z.uuid(),
  /** The first day counted: 24 months before the household's today. */
  since: dayText,
  /** All the merchant's transactions, any date. */
  transaction_count: z.number().int(),
  /** Its matching rules. */
  rule_count: z.number().int(),
  /** Per 'YYYY-MM' month, oldest first. */
  monthly: z.array(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), total: responseAmount, net: responseAmount })),
  /** Per budget item (null for none), largest `total` first; a split counts through its parts. */
  by_budget_item: z.array(
    z.object({ budget_item_uuid: z.uuid().nullable(), budget_item_name: z.string().nullable(), total: responseAmount, net: responseAmount })
  ),
});
/** The summary as the page reads it: totals as numbers. */
export type MerchantSpending = z.infer<typeof merchantSpendingResponseSchema>;
/** The summary as the route sends it (totals as pg's text): what the backend's service answers. */
export type MerchantSpendingAnswer = z.input<typeof merchantSpendingResponseSchema>;
