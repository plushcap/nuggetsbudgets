import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  DECIMAL_TEXT,
  DECIMAL_TEXT_MAX_LENGTH,
  PAYCHECK_COUNTS_AS,
  PAYCHECK_EFFECTS,
  PAYCHECK_SUMMARY_PERIODS,
  PAYCHECK_TAX_TREATMENTS,
  type PaycheckEffect,
  calendarDay,
  countsAsFor,
  employerListQuery,
  paycheckCategoryRuleListQuery,
  paycheckListQuery,
  paycheckSummaryQuery,
  queryString,
} from '@nuggets/shared';
import { apiPath } from '../client.js';
import { booleanInput } from '../schemas.js';
import { registerTool, type ToolContext } from './helpers.js';

/**
 * Paychecks: each paystub's gross-to-net detail, apart from the accounts and the budget (which
 * see only the deposit of take-home pay). The tools an agent imports paychecks with, history
 * included: read the ledger's paycheck categories and the employer's category rules, create
 * paychecks in bulk (re-running is safe: the ones there come back as `exists`), attach the stub,
 * and link each paycheck to the deposits it became once they have synced. And the tools a ledger
 * admin's token keeps the categories with: groups and their categories, created, changed,
 * merged, reordered, deleted, and the defaults restored.
 */

const DECIMAL_ARG_MESSAGE = 'must be a number, or a decimal number as text';
/** An amount, hours or a rate: a number, or decimal text sent on unchanged (the backend reads it exactly). */
const decimalArg = () => z.union([z.number(), z.string().trim().max(DECIMAL_TEXT_MAX_LENGTH, DECIMAL_ARG_MESSAGE).regex(DECIMAL_TEXT, DECIMAL_ARG_MESSAGE)]);
const uuid = z.string().uuid();

/**
 * Text in the answers that people outside the household wrote: an employer's name and a stub's
 * line item descriptions (the employer's payroll's: `description` is wrapped already), a rule's
 * description as compared, and a document's file name. Every `name` is wrapped, a person's, a
 * group's and a category's included, and so is a category's `path` ("Taxes › Federal income
 * tax") wherever it is: a line item's, a rule's or a summary row's `category`, and the tree's.
 */
const PAYCHECK_UNTRUSTED_FIELDS = ['name', 'match_text', 'original_filename', 'file_name', 'account_name', 'path'] as const;

const EFFECTS =
  'A group’s effect on pay decides its line items’ arithmetic: adds_to_gross (they make up gross pay: earnings), comes_off_net (they come off gross pay to make net pay: taxes and deductions) or no_effect (neither: what the employer pays on top, such as a 401(k) match).';

const ADMIN =
  'Needs a ledger admin’s token (403 TENANT_ADMIN_REQUIRED otherwise): with a member’s, file line items under the categories there are and ask the user.';

const lineItemArg = z.object({
  category_uuid: uuid.describe('A category (never a group) from list_paycheck_categories.'),
  description: z.string().max(200).optional().describe('The line item’s text as printed on the stub (“FED WH”, “MED PRETAX”).'),
  amount: decimalArg().describe('Pre-signed: pay positive, taxes and deductions negative, employer-paid positive.'),
  ytd_amount: decimalArg().nullable().optional().describe('The year-to-date amount, when the stub shows it, signed as the amount.'),
  hours: decimalArg().nullable().optional().describe('Only under a group that adds to gross pay.'),
  rate: decimalArg().nullable().optional().describe('Only under a group that adds to gross pay.'),
});

/**
 * A rule is one per employer and description, whatever the amount's sign. A stub that prints a
 * description twice with opposite signs (imputed income added to pay, then its offset taken back
 * off) has one rule for both lines, made from the first line ever filed, so it fits only one.
 */
const OPPOSITE_SIGNS =
  'A rule matches the description alone, never the amount’s sign. When a stub prints one description twice with opposite signs (imputed income added to pay, then its offset taken back off), the rule fits only one of the two lines: file the other by what the stub shows it is, often a category of another group, or ask the user, never by the rule. Filed under the rule’s category, a line that belongs in another group makes the totals refuse the paycheck (409 PAYCHECK_TOTALS_MISMATCH).';

const LINE_ITEMS =
  'line_items: each { category_uuid, description (as printed), amount, ytd_amount?, hours?, rate? }, filed under a category (never a group) from list_paycheck_categories, by the employer’s rule for its description. ' +
  OPPOSITE_SIGNS +
  ' ' +
  'Amounts are pre-signed: pay positive, taxes and deductions negative, employer-paid (a 401(k) match) positive. The line items whose group adds to gross pay add up to gross_pay, and gross_pay plus those whose group comes off net pay is net_pay, to the cent; the others (no effect) never count. Hours and rate go only under a group that adds to gross pay.';

const paycheckArg = {
  person_uuid: uuid.describe('The earner: a household person (list_household_people).'),
  employer_uuid: uuid.describe('From list_employers, or create_employer.'),
  pay_date: calendarDay,
  period_start: calendarDay.nullable().optional(),
  period_end: calendarDay.nullable().optional(),
  sequence: z.coerce.number().int().min(1).max(99).optional().describe('1 (the default) for the day’s first check from the employer; 2 for a second, such as a bonus check.'),
  gross_pay: decimalArg(),
  net_pay: decimalArg(),
  notes: z.string().max(1000).nullable().optional(),
  line_items: z.array(lineItemArg).min(1).max(100),
};

/** A closed pay year's refusal, for every write of a paycheck's figures. */
const PAY_YEAR_CLOSED =
  '409 PAY_YEAR_CLOSED (with person_uuid and tax_year) when the paycheck’s pay year (its person’s, its pay date’s year), or the one it would move to, is closed: don’t retry or work around it; tell the user which year is closed (a ledger admin can reopen it in the app).';

const REFUSALS =
  'Refused: 409 PAYCHECK_TOTALS_MISMATCH (with expected_gross_pay and expected_net_pay: what the line items make), 400 INVALID_REFERENCE (a person, employer, category or transaction that isn’t this ledger’s, naming the field), 400 GROUP_NOT_CATEGORY (a group’s uuid where a category goes), 400 HOURS_NOT_ALLOWED, ' +
  PAY_YEAR_CLOSED;

const CATEGORY_REF = 'category: uuid, name, path ("Group › Category"), group (uuid, name, effect), tax_treatment, counts_as';

const PAYCHECK_ANSWER =
  'A paycheck answers: uuid, person, employer, pay_date, period_start, period_end, sequence, gross_pay, net_pay, totals (each group with line items on it: group and amount, in the groups’ order), effect_totals (adds_to_gross, comes_off_net, no_effect), deposits_total and deposit_count (the linked deposits), attachment_count, notes, line_items (each with its ' +
  CATEGORY_REF +
  '; description, amount, ytd_amount, hours, rate, position) and deposits (transaction_uuid, transaction_date, amount, account_name, description).';

/** The counts_as values a group of `effect` takes, in words: "a, b or c". */
const countsAsUnder = (effect: PaycheckEffect): string => {
  const values = countsAsFor(effect);
  return values.length < 2 ? values.join('') : `${values.slice(0, -1).join(', ')} or ${values.at(-1)}`;
};

const COUNTS_AS =
  `counts_as (optional) is what a feature reads the category as, and must fit its group’s effect: ${countsAsUnder('adds_to_gross')} under adds_to_gross; ${countsAsUnder('comes_off_net')} under comes_off_net; ${countsAsUnder('no_effect')} under no_effect (400 CATEGORY_COUNTS_AS_MISMATCH otherwise). ` +
  'A tax or an FSA contribution takes its kind, as a W-2 reports them apart (federal_income_tax, state_income_tax, local_income_tax, social_security_tax, medicare_tax, state_disability_tax, health_fsa_contribution, dependent_care_fsa_contribution); the broad income_tax, payroll_tax and fsa_contribution are for one of another kind, or where the stub doesn’t say. ' +
  'tax_treatment (pre_tax or after_tax) only under a group that comes off net pay (400 CATEGORY_TREATMENT_NOT_ALLOWED): ask the user, never choose one. Some counts_as values fix it (taxes have none, a Roth or after-tax deferral and a loan repayment are after_tax, a pre-tax deferral, an HSA or an FSA contribution pre_tax): left out, it is that one; another is refused (400 CATEGORY_TREATMENT_FIXED).';

export function registerPaycheckTools(server: McpServer, ctx: ToolContext): void {
  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'list_paychecks',
    title: 'List paychecks',
    description:
      'List paychecks, newest pay date first, paged (page, limit up to 200), for a person (personUuid), an employer (employerUuid) and pay dates from/to. unlinked: true lists only those with no deposit linked: the ones to link with link_paycheck_deposits once their deposits have synced. Each has its gross and net pay, its groups’ totals and effect_totals, deposits_total, deposit_count and attachment_count (not its line items: get_paycheck).',
    inputSchema: {
      personUuid: uuid.optional(),
      employerUuid: uuid.optional(),
      from: calendarDay.optional(),
      to: calendarDay.optional(),
      unlinked: booleanInput.optional(),
      page: z.coerce.number().int().min(1).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
    },
    readOnly: true,
    handler: async (args, { client }) =>
      client.get(
        '/api/paychecks',
        queryString(paycheckListQuery, {
          person: args.personUuid,
          employer: args.employerUuid,
          from: args.from,
          to: args.to,
          unlinked: args.unlinked,
          page: args.page,
          limit: args.limit,
        }),
      ),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'get_paycheck',
    title: 'Get a paycheck',
    description: 'One paycheck by its uuid, with every line item and its linked deposits. ' + PAYCHECK_ANSWER,
    inputSchema: { uuid },
    readOnly: true,
    handler: async ({ uuid: id }, { client }) => client.get(apiPath`/api/paychecks/${id}`),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'get_paycheck_summary',
    title: 'Get paycheck totals',
    description:
      'Paychecks added up by month (YYYY-MM, the default) or year (YYYY) of their pay date, oldest first, for everyone, a person (personUuid) or an employer (employerUuid), in a range of pay dates (from/to). periods: each period’s paycheck_count, gross_pay, net_pay, totals (each group: group and amount) and effect_totals. rows: each category’s line items added up in a period (with its ' +
      CATEGORY_REF +
      '), in the tree’s order, and their hours (null when none gave hours).',
    inputSchema: {
      period: z.enum(PAYCHECK_SUMMARY_PERIODS).optional(),
      personUuid: uuid.optional(),
      employerUuid: uuid.optional(),
      from: calendarDay.optional(),
      to: calendarDay.optional(),
    },
    readOnly: true,
    handler: async (args, { client }) =>
      client.get(
        '/api/paychecks/summary',
        queryString(paycheckSummaryQuery, { period: args.period, person: args.personUuid, employer: args.employerUuid, from: args.from, to: args.to }),
      ),
  });

  // ------------------------------------------------------------------ categories

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'list_paycheck_categories',
    title: 'List paycheck categories',
    description:
      'The ledger’s paycheck categories, two levels, in order: groups (uuid, name, effect, default_key, position, line_count) each with its categories (uuid, name, path "Group › Category", tax_treatment, counts_as, default_key, position, line_count, rule_count). Every line item is filed under a category, never a group: list them before filing an import’s line items. The ledger defines them (they started as a default set, which default_key names): say Group › Category to the user. ' +
      EFFECTS,
    inputSchema: {},
    readOnly: true,
    handler: async (_args, { client }) => client.get('/api/paycheck-categories'),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'create_paycheck_group',
    title: 'Create a paycheck group',
    description: 'Add a group of paycheck categories: its name (unique among the groups: 409 CATEGORY_NAME_TAKEN) and its effect. ' + EFFECTS + ' Ask the user which effect, never choose one. ' + ADMIN + ' Answers the group.',
    inputSchema: { name: z.string().min(1).max(100), effect: z.enum(PAYCHECK_EFFECTS) },
    destructive: false,
    handler: async (args, { client }) => client.post('/api/paycheck-categories', args),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'create_paycheck_category',
    title: 'Create a paycheck category',
    description:
      'Add a category to a group (group_uuid, from list_paycheck_categories): its name (unique in the group: 409 CATEGORY_NAME_TAKEN), and its tax_treatment and counts_as where it has them. ' +
      COUNTS_AS +
      ' ' +
      ADMIN +
      ' Answers the category.',
    inputSchema: {
      name: z.string().min(1).max(100),
      group_uuid: uuid,
      tax_treatment: z.enum(PAYCHECK_TAX_TREATMENTS).nullable().optional(),
      counts_as: z.enum(PAYCHECK_COUNTS_AS).nullable().optional(),
    },
    destructive: false,
    handler: async (args, { client }) => client.post('/api/paycheck-categories', args),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'update_paycheck_group',
    title: 'Update a paycheck group',
    description:
      'Rename a group, or change its effect (what is given changes). Its effect doesn’t change while line items are filed under its categories (409 CATEGORY_EFFECT_LOCKED: their saved totals would change), nor while its categories’ counts_as or treatments wouldn’t fit the new one. ' +
      ADMIN,
    inputSchema: { uuid, name: z.string().min(1).max(100).optional(), effect: z.enum(PAYCHECK_EFFECTS).optional() },
    destructive: true,
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/paycheck-categories/${id}`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'update_paycheck_category',
    title: 'Update a paycheck category',
    description:
      'Change a category (what is given changes): rename it, set its tax_treatment or counts_as (null clears either), or move it to another group (group_uuid). It moves to a group of another effect only while no line items are filed under it (409 CATEGORY_EFFECT_LOCKED). ' +
      COUNTS_AS +
      ' ' +
      ADMIN,
    inputSchema: {
      uuid,
      name: z.string().min(1).max(100).optional(),
      group_uuid: uuid.optional(),
      tax_treatment: z.enum(PAYCHECK_TAX_TREATMENTS).nullable().optional(),
      counts_as: z.enum(PAYCHECK_COUNTS_AS).nullable().optional(),
    },
    destructive: true,
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/paycheck-categories/${id}`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'delete_paycheck_category',
    title: 'Delete a paycheck group or category',
    description:
      'Delete a group or a category by its uuid. Refused (409 CATEGORY_IN_USE, with line_count and category_count) while a group has categories or line items are filed under a category: merge it instead (merge_paycheck_categories). A category’s rules go with it. ' +
      ADMIN,
    inputSchema: { uuid },
    destructive: true,
    handler: async ({ uuid: id }, { client }) => client.request('DELETE', apiPath`/api/paycheck-categories/${id}`),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'merge_paycheck_categories',
    title: 'Merge paycheck categories',
    description:
      'Merge a category into another category (into_uuid) whose group has the same effect: its line items and rules move there, and it is deleted. Or merge a group into another group of the same effect: each of its categories is merged into the other’s category of the same name, or moved under it, and the group is deleted. Refused: 400 CATEGORY_EFFECT_MISMATCH, 400 GROUP_NOT_CATEGORY or CATEGORY_NOT_GROUP (a category into a group, or a group into a category). Answers line_items_moved, rules_moved and categories_moved. ' +
      ADMIN,
    inputSchema: { uuid, into_uuid: uuid },
    destructive: true,
    handler: async ({ uuid: id, ...body }, { client }) => client.post(apiPath`/api/paycheck-categories/${id}/merge`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'reorder_paycheck_categories',
    title: 'Reorder paycheck categories',
    description: 'Put every group, or every category of one group, in a new order: uuids, all of them, in the order to show them. Answers the tree. ' + ADMIN,
    inputSchema: { uuids: z.array(uuid).min(1).max(200) },
    destructive: true,
    handler: async (args, { client }) => client.put('/api/paycheck-categories/order', args),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'restore_paycheck_category_defaults',
    title: 'Restore the default paycheck categories',
    description:
      'Add back the default groups and categories the ledger no longer has (by default_key), after the others; nothing there changes. Answers groups_added, categories_added and skipped (each default left out, with why: name_taken, effect_differs). ' +
      ADMIN,
    inputSchema: {},
    destructive: false,
    handler: async (_args, { client }) => client.post('/api/paycheck-categories/restore-defaults', {}),
  });

  // ------------------------------------------------------------------ employers and rules

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'list_employers',
    title: 'List employers',
    description:
      'The ledger’s employers by name (uuid, name, ein, notes, archived, paycheck_count, w2_count); the archived ones only with includeArchived. ein is the employer identification number its W-2s print in box b (12-3456789), or null: match a W-2 to its employer by the ein first, then by name (a payroll company’s name may differ).',
    inputSchema: { includeArchived: booleanInput.optional() },
    readOnly: true,
    handler: async (args, { client }) => client.get('/api/employers', queryString(employerListQuery, { include_archived: args.includeArchived })),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'create_employer',
    title: 'Create an employer',
    description:
      'Add an employer by name (unique in the ledger, ignoring case: 409 EMPLOYER_NAME_TAKEN; list_employers first, and match a W-2’s employer by its ein before its name), with its ein when a W-2 shows it (box b, as printed: 12-3456789). Answers the employer.',
    inputSchema: {
      name: z.string().min(1).max(100),
      ein: z.string().max(10).nullable().optional().describe('The employer identification number, box b of its W-2s: 12-3456789.'),
      notes: z.string().max(1000).nullable().optional(),
    },
    destructive: false,
    handler: async (args, { client }) => client.post('/api/employers', args),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'update_employer',
    title: 'Change an employer',
    description:
      'Change an employer (uuid, from list_employers); only what is given changes. Set its ein from a W-2 (box b, as printed: 12-3456789; null clears it), so later W-2s match it by tax ID even where payroll prints another name; rename it (unique in the ledger, ignoring case: 409 EMPLOYER_NAME_TAKEN); or change its notes. Archiving an employer is the user’s, in the app. Answers the employer.',
    inputSchema: {
      uuid,
      name: z.string().min(1).max(100).optional(),
      ein: z.string().max(10).nullable().optional().describe('The employer identification number, box b of its W-2s: 12-3456789; null clears it.'),
      notes: z.string().max(1000).nullable().optional(),
    },
    destructive: true,
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/employers/${id}`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'list_paycheck_category_rules',
    title: 'List paycheck category rules',
    description:
      'An employer’s category rules (employerUuid; every employer’s without it): each files a line item description, as its stubs print it (match_text: lower case, spaces collapsed), under a category (' +
      CATEGORY_REF +
      '). Read them before filing an import’s line items, and file each by its description’s rule. A description with no rule: ask the user which category it is, never guess. The first paycheck that files a description makes its rule; a line item filed differently later doesn’t change it. ' +
      OPPOSITE_SIGNS,
    inputSchema: { employerUuid: uuid.optional() },
    readOnly: true,
    handler: async (args, { client }) => client.get('/api/paycheck-category-rules', queryString(paycheckCategoryRuleListQuery, { employer: args.employerUuid })),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'create_paycheck_category_rule',
    title: 'Create a paycheck category rule',
    description:
      'File an employer’s line item description (as printed on its stubs) under a category (category_uuid, from list_paycheck_categories; never a group) from now on. One per employer and description: 409 RULE_EXISTS (with the rule’s uuid) when there is one.',
    inputSchema: { employer_uuid: uuid, description: z.string().min(1).max(200), category_uuid: uuid },
    destructive: false,
    handler: async (args, { client }) => client.post('/api/paycheck-category-rules', args),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'update_paycheck_category_rule',
    title: 'Change a paycheck category rule',
    description:
      'File a rule’s description under another category from now on: uuid (from list_paycheck_category_rules) and category_uuid (from list_paycheck_categories; never a group). Line items already saved keep their category. Answers the rule. ' +
      'Only when the user asked for this rule to change: a line item filed differently on one paycheck doesn’t make it wrong. Refused: 404 NOT_FOUND (no such rule), 400 INVALID_REFERENCE (a category that isn’t this ledger’s), 400 GROUP_NOT_CATEGORY (a group’s uuid).',
    inputSchema: { uuid, category_uuid: uuid },
    destructive: true,
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/paycheck-category-rules/${id}`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'delete_paycheck_category_rule',
    title: 'Delete a paycheck category rule',
    description:
      'Delete a rule by its uuid (from list_paycheck_category_rules). Line items already saved keep their category; the next paycheck that files the description makes a new rule from that line item. Only when the user asked for it. Answers { deleted: true }; 404 NOT_FOUND when there is no such rule.',
    inputSchema: { uuid },
    destructive: true,
    handler: async ({ uuid: id }, { client }) => client.request('DELETE', apiPath`/api/paycheck-category-rules/${id}`),
  });

  // ------------------------------------------------------------------ paychecks

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'create_paychecks',
    title: 'Create paychecks',
    description:
      'Create 1 to 100 paychecks, each with every line item, and optionally the deposits it went to (deposit_transaction_uuids: this ledger’s transactions). ' +
      LINE_ITEMS +
      ' Each paycheck is saved whole or not at all, and the answer has a result per paycheck, in order: created (its uuid), exists (that person, employer, pay_date and sequence are a paycheck already: nothing changed, the uuid is its) or refused (code and error; one paid in a closed pay year is refused PAY_YEAR_CLOSED, and its person_uuid and tax_year say which year: both null on every other row). 409 RECORD_BUSY (a pay year being closed or reopened at that moment) fails the whole call and saves nothing: try it again. Re-running an import is safe. ' +
      REFUSALS +
      ' Filing a description for an employer the first time makes its category rule.',
    inputSchema: {
      paychecks: z.array(z.object({ ...paycheckArg, deposit_transaction_uuids: z.array(uuid).max(10).optional() })).min(1).max(100),
    },
    destructive: false,
    handler: async ({ paychecks }, { client }) => client.post('/api/paychecks/bulk', { paychecks }),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'update_paycheck',
    title: 'Update a paycheck',
    description:
      'Replace a paycheck’s header and every one of its line items, by its uuid (its deposits stay: link_paycheck_deposits). ' + LINE_ITEMS + ' ' + REFUSALS + ' 409 DUPLICATE_PAYCHECK when another paycheck has that person, employer, pay_date and sequence.',
    inputSchema: {
      uuid,
      ...paycheckArg,
      sequence: z.coerce.number().int().min(1).max(99).optional().describe('Left out, the paycheck keeps its sequence; 2 for a second check of the day, such as a bonus check.'),
    },
    destructive: true,
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/paychecks/${id}`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'add_paycheck_line_items',
    title: 'Add paycheck line items',
    description: 'Add line items to a paycheck, after its others, with the gross_pay and net_pay all its line items make now. ' + LINE_ITEMS + ' ' + REFUSALS,
    inputSchema: { uuid, line_items: z.array(lineItemArg).min(1).max(100), gross_pay: decimalArg(), net_pay: decimalArg() },
    destructive: false,
    handler: async ({ uuid: id, ...body }, { client }) => client.post(apiPath`/api/paychecks/${id}/line-items`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'replace_paycheck_line_items',
    title: 'Replace paycheck line items',
    description: 'Replace every line item of a paycheck, with the gross_pay and net_pay they make. ' + LINE_ITEMS + ' ' + REFUSALS,
    inputSchema: { uuid, line_items: z.array(lineItemArg).min(1).max(100), gross_pay: decimalArg(), net_pay: decimalArg() },
    destructive: true,
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/paychecks/${id}/line-items`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'link_paycheck_deposits',
    title: 'Link a paycheck’s deposits',
    description:
      'Set the deposits a paycheck went to: this ledger’s transactions (transactionUuids, all of them; [] unlinks every one), such as a split direct deposit’s two. Find them with list_transactions around the pay date, once they have synced. A link is a reference only: no transfer, and nothing in the budget changes. The answer’s deposits_total is what they add up to: tell the user when it isn’t the net_pay. Works in a closed pay year too: a link is no figure of the year.',
    inputSchema: { uuid, transactionUuids: z.array(uuid).max(10) },
    destructive: true,
    handler: async ({ uuid: id, transactionUuids }, { client }) => client.put(apiPath`/api/paychecks/${id}/deposits`, { transaction_uuids: transactionUuids }),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'delete_paycheck',
    title: 'Delete a paycheck',
    description: 'Delete a paycheck by its uuid, with its lines, deposit links and attached documents. Its deposits (transactions) stay. ' + PAY_YEAR_CLOSED,
    inputSchema: { uuid },
    destructive: true,
    handler: async ({ uuid: id }, { client }) => client.request('DELETE', apiPath`/api/paychecks/${id}`),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'attach_paycheck_document',
    title: 'Attach a paycheck document',
    description:
      'Attach a document (the paystub) to a paycheck: file_name with its kind’s extension (.pdf, .png, .jpg; .doc, .docx, .xls, .xlsx too), and the file’s bytes as content_base64, at most 5 MB once decoded. Its bytes must be what its name says (400 UPLOAD_REJECTED otherwise; 413 over 5 MB). Works in a closed pay year too. Answers the attachment.',
    inputSchema: {
      uuid,
      file_name: z.string().min(1).max(255),
      content_base64: z.string().min(1).max(7_000_000),
      notes: z.string().max(1000).nullable().optional(),
    },
    destructive: false,
    handler: async ({ uuid: id, ...body }, { client }) => client.post(apiPath`/api/paychecks/${id}/attachments/base64`, body),
  });
}
