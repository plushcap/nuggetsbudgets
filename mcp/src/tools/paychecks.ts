import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  DECIMAL_TEXT,
  DECIMAL_TEXT_MAX_LENGTH,
  PAYCHECK_BUILTIN_TYPE_KEYS,
  PAYCHECK_LINE_GROUPS,
  PAYCHECK_SUMMARY_PERIODS,
  PAYCHECK_TAX_TREATMENTS,
  calendarDay,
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
 * included: read the employer's category rules, create paychecks in bulk (re-running is safe:
 * the ones there come back as `exists`), attach the stub, and link each paycheck to the
 * deposits it became once they have synced.
 */

const DECIMAL_ARG_MESSAGE = 'must be a number, or a decimal number as text';
/** An amount, hours or a rate: a number, or decimal text sent on unchanged (the backend reads it exactly). */
const decimalArg = () => z.union([z.number(), z.string().trim().max(DECIMAL_TEXT_MAX_LENGTH, DECIMAL_ARG_MESSAGE).regex(DECIMAL_TEXT, DECIMAL_ARG_MESSAGE)]);
const uuid = z.string().uuid();

/**
 * Text in the answers that people outside the household wrote: an employer's name and a
 * stub's line descriptions (the employer's payroll's: `description` is wrapped already), a
 * rule's description as compared, and a document's file name. Every `name` is wrapped, a
 * person's and a category's included, and so is a category's name wherever else it is: a
 * line's, a rule's or a summary row's `category` (its `type_name`, `detail_name` and `path`),
 * and a tree node's `path`, as list_paycheck_categories wraps its `name`.
 */
const PAYCHECK_UNTRUSTED_FIELDS = ['name', 'match_text', 'original_filename', 'file_name', 'account_name', 'type_name', 'detail_name', 'path'] as const;

const LINE_GROUPS = PAYCHECK_LINE_GROUPS.join(', ');
const BUILTIN_KEYS = PAYCHECK_BUILTIN_TYPE_KEYS.join(', ');

const CATEGORY =
  'A line or rule names its category by type_key (a built-in type: ' +
  BUILTIN_KEYS +
  ') or category_uuid (a type or detail of the ledger’s own, from list_paycheck_categories): exactly one.';

const lineArg = z.object({
  type_key: z.enum(PAYCHECK_BUILTIN_TYPE_KEYS).optional(),
  category_uuid: uuid.optional(),
  description: z.string().max(200).optional().describe('The line’s text as printed on the stub (“FED WH”, “MED PRETAX”).'),
  amount: decimalArg().describe('Pre-signed: earnings positive, taxes and deductions negative, employer-paid positive.'),
  ytd_amount: decimalArg().nullable().optional().describe('The year-to-date amount, when the stub shows it, signed as the amount.'),
  hours: decimalArg().nullable().optional().describe('Earnings lines only.'),
  rate: decimalArg().nullable().optional().describe('Earnings lines only.'),
});

const LINES =
  'lines: each { type_key or category_uuid, description (as printed), amount, ytd_amount?, hours?, rate? }. ' +
  CATEGORY +
  ' Amounts are pre-signed: earnings positive, taxes and deductions (retirement, health and benefits, other deductions) negative, employer-paid (a 401(k) match) positive. The earnings lines add up to gross_pay, and gross_pay plus the tax and deduction lines is net_pay, to the cent; employer-paid lines never count. Hours and rate go only on earnings lines.';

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
  lines: z.array(lineArg).min(1).max(100),
};

const REFUSALS =
  'Refused: 409 PAYCHECK_TOTALS_MISMATCH (with expected_gross_pay and expected_net_pay: what the lines make), 400 INVALID_REFERENCE (a person, employer, category or transaction that isn’t this ledger’s, naming the field), 400 HOURS_ON_NON_EARNINGS.';

const PAYCHECK_ANSWER =
  'A paycheck answers: uuid, person, employer, pay_date, period_start, period_end, sequence, gross_pay, net_pay, totals (each group’s lines added up: ' +
  LINE_GROUPS +
  '), deposits_total and deposit_count (the linked deposits), attachment_count, notes, lines (each with its category: key or uuid, line_group, type_name, detail_name, path, effective_treatment) and deposits (transaction_uuid, transaction_date, amount, account_name, description).';

export function registerPaycheckTools(server: McpServer, ctx: ToolContext): void {
  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'list_paychecks',
    title: 'List paychecks',
    description:
      'List paychecks, newest pay date first, paged (page, limit up to 200), for a person (personUuid), an employer (employerUuid) and pay dates from/to. unlinked: true lists only those with no deposit linked: the ones to link with link_paycheck_deposits once their deposits have synced. Each has its gross and net pay, its groups’ totals, deposits_total, deposit_count and attachment_count (not its lines: get_paycheck).',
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
    description: 'One paycheck by its uuid, with every line and its linked deposits. ' + PAYCHECK_ANSWER,
    inputSchema: { uuid },
    readOnly: true,
    handler: async ({ uuid: id }, { client }) => client.get(apiPath`/api/paychecks/${id}`),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'get_paycheck_summary',
    title: 'Get paycheck totals',
    description:
      'Paychecks added up by month (YYYY-MM, the default) or year (YYYY) of their pay date, oldest first, for everyone, a person (personUuid) or an employer (employerUuid), in a range of pay dates (from/to). periods: each period’s paycheck_count, gross_pay, net_pay and totals by group. rows: each category’s lines added up in a period (a built-in type, a type of the ledger’s own, or a detail, with its path), and the hours of its earnings lines (null when none gave hours).',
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

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'list_paycheck_categories',
    title: 'List paycheck categories',
    description:
      'The paycheck category tree, in order: the groups (' +
      LINE_GROUPS +
      '), each with its types (the built-in ones: builtin true, key set; the ledger’s own: uuid set), each followed by its details (parent names its type). The app names the levels Group › Category › Subcategory (a type is a category there, a detail a subcategory): use those words with the user. tax_treatment is the node’s own (pre_tax or after_tax, only in retirement, health_benefits and other_deductions; a detail’s null inherits its type’s), effective_treatment the one its lines get, treatment_fixed whether a detail may set another, line_count the lines filed under it.',
    inputSchema: {},
    readOnly: true,
    handler: async (_args, { client }) => client.get('/api/paycheck-categories'),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'create_paycheck_category',
    title: 'Create a paycheck category',
    description:
      'Add a type of the ledger’s own (name and line_group) or a detail under a type (name and parent_type_key, a built-in type’s key, or parent_uuid, the ledger’s type; its group is its type’s). A type in retirement, health_benefits or other_deductions needs its tax_treatment (pre_tax or after_tax): ask the user, never choose one. A detail’s tax_treatment is optional (absent: its type’s), and refused under a type whose treatment is its meaning (400 CATEGORY_TREATMENT_FIXED). ' +
      'Needs a ledger admin’s token (403 otherwise): with a member’s, file lines under the built-in types and ask the user. Refused: 409 CATEGORY_NAME_TAKEN, 400 CATEGORY_TREATMENT_REQUIRED.',
    inputSchema: {
      name: z.string().min(1).max(100),
      line_group: z.enum(PAYCHECK_LINE_GROUPS).optional(),
      parent_type_key: z.enum(PAYCHECK_BUILTIN_TYPE_KEYS).optional(),
      parent_uuid: uuid.optional(),
      tax_treatment: z.enum(PAYCHECK_TAX_TREATMENTS).nullable().optional(),
    },
    destructive: false,
    handler: async (args, { client }) => client.post('/api/paycheck-categories', args),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'list_employers',
    title: 'List employers',
    description: 'The ledger’s employers by name (uuid, name, notes, archived, paycheck_count); the archived ones only with includeArchived.',
    inputSchema: { includeArchived: booleanInput.optional() },
    readOnly: true,
    handler: async (args, { client }) => client.get('/api/employers', queryString(employerListQuery, { include_archived: args.includeArchived })),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'create_employer',
    title: 'Create an employer',
    description: 'Add an employer by name (unique in the ledger, ignoring case: 409 EMPLOYER_NAME_TAKEN; list_employers first). Answers the employer.',
    inputSchema: { name: z.string().min(1).max(100), notes: z.string().max(1000).nullable().optional() },
    destructive: false,
    handler: async (args, { client }) => client.post('/api/employers', args),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'list_paycheck_category_rules',
    title: 'List paycheck category rules',
    description:
      'An employer’s category rules (employerUuid; every employer’s without it): each files a line description, as its stubs print it (match_text: lower case, spaces collapsed), under a category. Read them before filing an import’s lines, and file each line by its description’s rule. A description with no rule: ask the user which category it is, never guess. The first paycheck that files a description makes its rule; a line filed differently later doesn’t change it.',
    inputSchema: { employerUuid: uuid.optional() },
    readOnly: true,
    handler: async (args, { client }) => client.get('/api/paycheck-category-rules', queryString(paycheckCategoryRuleListQuery, { employer: args.employerUuid })),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'create_paycheck_category_rule',
    title: 'Create a paycheck category rule',
    description:
      'File an employer’s line description (as printed on its stubs) under a category from now on. ' +
      CATEGORY +
      ' One per employer and description: 409 RULE_EXISTS (with the rule’s uuid) when there is one.',
    inputSchema: {
      employer_uuid: uuid,
      description: z.string().min(1).max(200),
      type_key: z.enum(PAYCHECK_BUILTIN_TYPE_KEYS).optional(),
      category_uuid: uuid.optional(),
    },
    destructive: false,
    handler: async (args, { client }) => client.post('/api/paycheck-category-rules', args),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'create_paychecks',
    title: 'Create paychecks',
    description:
      'Create 1 to 100 paychecks, each with every line, and optionally the deposits it went to (deposit_transaction_uuids: this ledger’s transactions). ' +
      LINES +
      ' Each paycheck is saved whole or not at all, and the answer has a result per paycheck, in order: created (its uuid), exists (that person, employer, pay_date and sequence are a paycheck already: nothing changed, the uuid is its) or refused (code and error). Re-running an import is safe. ' +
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
    description: 'Replace a paycheck’s header and every one of its lines, by its uuid (its deposits stay: link_paycheck_deposits). ' + LINES + ' ' + REFUSALS + ' 409 DUPLICATE_PAYCHECK when another paycheck has that person, employer, pay_date and sequence.',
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
    name: 'add_paycheck_lines',
    title: 'Add paycheck lines',
    description: 'Add lines to a paycheck, after its others, with the gross_pay and net_pay all its lines make now. ' + LINES + ' ' + REFUSALS,
    inputSchema: { uuid, lines: z.array(lineArg).min(1).max(100), gross_pay: decimalArg(), net_pay: decimalArg() },
    destructive: false,
    handler: async ({ uuid: id, ...body }, { client }) => client.post(apiPath`/api/paychecks/${id}/lines`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'replace_paycheck_lines',
    title: 'Replace paycheck lines',
    description: 'Replace every line of a paycheck, with the gross_pay and net_pay they make. ' + LINES + ' ' + REFUSALS,
    inputSchema: { uuid, lines: z.array(lineArg).min(1).max(100), gross_pay: decimalArg(), net_pay: decimalArg() },
    destructive: true,
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/paychecks/${id}/lines`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'link_paycheck_deposits',
    title: 'Link a paycheck’s deposits',
    description:
      'Set the deposits a paycheck went to: this ledger’s transactions (transactionUuids, all of them; [] unlinks every one), such as a split direct deposit’s two. Find them with list_transactions around the pay date, once they have synced. A link is a reference only: no transfer, and nothing in the budget changes. The answer’s deposits_total is what they add up to: tell the user when it isn’t the net_pay.',
    inputSchema: { uuid, transactionUuids: z.array(uuid).max(10) },
    destructive: true,
    handler: async ({ uuid: id, transactionUuids }, { client }) => client.put(apiPath`/api/paychecks/${id}/deposits`, { transaction_uuids: transactionUuids }),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'delete_paycheck',
    title: 'Delete a paycheck',
    description: 'Delete a paycheck by its uuid, with its lines, deposit links and attached documents. Its deposits (transactions) stay.',
    inputSchema: { uuid },
    destructive: true,
    handler: async ({ uuid: id }, { client }) => client.request('DELETE', apiPath`/api/paychecks/${id}`),
  });

  registerTool(server, ctx, {
    untrustedFields: PAYCHECK_UNTRUSTED_FIELDS,
    name: 'attach_paycheck_document',
    title: 'Attach a paycheck document',
    description:
      'Attach a document (the paystub) to a paycheck: file_name with its kind’s extension (.pdf, .png, .jpg; .doc, .docx, .xls, .xlsx too), and the file’s bytes as content_base64, at most 5 MB once decoded. Its bytes must be what its name says (400 UPLOAD_REJECTED otherwise; 413 over 5 MB). Answers the attachment.',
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
