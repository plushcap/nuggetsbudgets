import { z } from 'zod';
import { ACTIVITY_IMPORT_MAX_ROWS, ACTIVITY_KINDS, ACTIVITY_SOURCES, activityTypeCreateSchema, calendarDay, choosableKind, investmentRangeQuery, queryString } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { decimalArg } from '../schemas.js';
import { defineTools, definedFields } from './helpers.js';

/** Investment activity: what each transaction of an investment account is, the household's names for the types, the report and the import of an account's history. */

const uuid = z.string().uuid();
const typeName = activityTypeCreateSchema.shape.name;

/** A provider's file names the investments, and a bank may have named the account. */
const ACTIVITY_UNTRUSTED_FIELDS = ['account_name'] as const;

/** What a transaction's answer says of its activity (shared's transactionActivitySchema). */
export const ACTIVITY_FIELDS =
  'null outside an investment account and on a split, else kind (null when nothing says what it is), type_uuid (the household’s own type under it), name, group (money_in, money_out, earnings, costs or internal, fixed by the kind), set_by (person: a person’s or an imported file’s answer; wording: a person’s answer for every row with its wording; found: worked out), amount (what the reports count, which may differ from the transaction’s), sign_unusual (that amount goes the other way than the kind does, as when a bank sends a wrong sign), takes_source (a retirement account’s row), and details (source, investment, shares and amount; several when the bank’s row adds up several of an imported file’s)';

const TYPES = 'Answers kinds: each built-in kind in order, with its group, name (the household’s, if renamed), renamed, and types, the household’s own under it, with how many transactions each was given to. ';

export const INVESTMENT_ACTIVITY_TOOLS = defineTools({ untrustedFields: ACTIVITY_UNTRUSTED_FIELDS }, (tool) => {
  tool({
    name: 'list_activity_types',
    title: 'List investment activity types',
    description: 'The types a transaction in an investment account can have. The kinds are built in and fixed; the household can rename them and add its own types, each of which counts as its kind in every report. ' + TYPES,
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/activity-types'],
    handler: async (_args, { client }) => client.get('/api/activity-types'),
  });

  tool({
    name: 'rename_activity_kind',
    title: 'Rename a built-in activity type',
    description: 'Give a built-in activity type the household’s own name everywhere, or its first name again with null. What it counts as doesn’t change. Refused 409 ACTIVITY_NAME_TAKEN for a name another has. ' + TYPES,
    inputSchema: { kind: z.enum(ACTIVITY_KINDS), name: typeName.nullable().describe('null: its own name again.') },
    destructive: true,
    level: 3,
    routes: ['PUT /api/activity-types/kinds'],
    handler: async (args, { client }) => client.put('/api/activity-types/kinds', { kind: args.kind, name: args.name }),
  });

  tool({
    name: 'create_activity_type',
    title: 'Add an activity type',
    description: 'Add a type of the household’s own under a built-in kind, which it counts as for good. Only when the user asks for one: most rows need only the built-in kinds. ' + TYPES,
    inputSchema: { kind: choosableKind.describe('The built-in kind it counts as. It can’t be changed later.'), name: typeName },
    destructive: false,
    level: 3,
    routes: ['POST /api/activity-types'],
    handler: async (args, { client }) => client.post('/api/activity-types', { kind: args.kind, name: args.name }),
  });

  tool({
    name: 'rename_activity_type',
    title: 'Rename an activity type',
    description: 'Rename one of the household’s own activity types. ' + TYPES,
    inputSchema: { uuid, name: typeName },
    destructive: true,
    level: 3,
    routes: ['PUT /api/activity-types/:uuid'],
    handler: async (args, { client }) => client.put(apiPath`/api/activity-types/${args.uuid}`, { name: args.name }),
  });

  tool({
    name: 'delete_activity_type',
    title: 'Delete an activity type',
    description: 'Delete one of the household’s own activity types. The transactions that had it keep the built-in kind it counted as. ' + TYPES,
    inputSchema: { uuid },
    destructive: true,
    level: 4,
    routes: ['DELETE /api/activity-types/:uuid'],
    handler: async (args, { client }) => client.request('DELETE', apiPath`/api/activity-types/${args.uuid}`),
  });

  tool({
    name: 'set_transaction_activity',
    title: 'Set a transaction’s activity type',
    description:
      'Say what a transaction in an investment account is, or with a null kind take the answer back so that Nuggets works it out again. It counts as a person’s answer, so set it only from what the user or a statement says, and leave one whose set_by is person unless the user asks. It changes no amount, balance, category or budget, and may be set in a closed budget period. ' +
      `Answers the transaction’s activity: ${ACTIVITY_FIELDS}. ` +
      'Refused 409 ACTIVITY_NOT_TAKEN outside an investment account or on a split; 409 ACTIVITY_SOURCE_NOT_TAKEN for a source outside a retirement account; 409 ACTIVITY_HAS_DETAILS for a source or amount on a row that adds up several of an imported file’s; 409 ACTIVITY_WORDING_EMPTY for sameWording where the bank’s text has no words.',
    inputSchema: {
      uuid,
      kind: choosableKind.nullable().describe('null takes back the answer a person gave.'),
      typeUuid: uuid.nullable().optional().describe('One of the household’s own types under this kind (list_activity_types).'),
      source: z.enum(ACTIVITY_SOURCES).nullable().optional().describe('Which pot of a retirement account it belongs to. Left out, it stays as it is.'),
      amount: decimalArg().nullable().optional().describe('What the reports count in place of the transaction’s amount, when the bank’s sign or amount is wrong; the transaction and the balance stay. null counts its own again.'),
      sameWording: z.boolean().optional().describe('Also for every other row of the account with this wording and direction, now and later, but one a person set. With a null kind, no longer.'),
    },
    destructive: true,
    level: 2,
    routes: ['PUT /api/transactions/:uuid/activity'],
    handler: async (args, { client }) =>
      client.put(apiPath`/api/transactions/${args.uuid}/activity`, {
        kind: args.kind,
        ...definedFields(args, { typeUuid: 'type_uuid', source: 'source', amount: 'amount', sameWording: 'same_wording' }),
      }),
  });

  tool({
    name: 'get_investment_activity_report',
    title: 'Investment activity report',
    description:
      'What the investment accounts’ transactions add up to, one row for each account, year, type and source, with count, amount and sign_unusual (how many go the other way than their type does); kind is null for the rows nothing says the type of (list_transactions with activity none lists them). Realized gains come from the recorded sales and imported files, and move no money. shares is what the imported rows add up to at endDate, by investment and source: the check of an import against a statement.',
    inputSchema: { startDate: calendarDay.optional(), endDate: calendarDay.optional(), accountUuid: uuid.optional() },
    readOnly: true,
    routes: ['GET /api/investments/reports/activity'],
    handler: async (args, { client }) => client.get('/api/investments/reports/activity', queryString(investmentRangeQuery, { start_date: args.startDate, end_date: args.endDate, account: args.accountUuid })),
  });

  tool({
    name: 'import_investment_activity',
    title: 'Import an account’s activity',
    description:
      `Add an investment account’s history from its provider’s file, at most ${ACTIVITY_IMPORT_MAX_ROWS} rows a call. A row the bank already brought in is matched (same day or up to 5 days later, the same amount either way, or the sum of several rows of one day and kind) and gives that transaction its type, source, investment, shares and amount; another is added as a transaction under no budget period; an opening balance, a stock split, a realized gain or a 0 amount is only recorded. ` +
      'Unless keepBalance is false, each added row gets an opposite balance adjustment that day, which follows it when it is changed or deleted, so the balance stays the bank’s: right for an account whose balance follows the bank. Sending the same rows again skips them, so keep each row’s text the same between calls; a row added before that the bank has posted since is matched to it, in the added one’s place (unless someone changed or used that one: then both stay, and counted_twice lists the added ones, which the user may have you delete once what they put on them is on the bank’s: never the bank’s, which holds the balance). Send a longer file in calls that each have whole days: rows alike are told apart only within one. ' +
      'Call it with dryRun true first, show the user what it would match and add, and import only when they say so. Answers rows (result for each sent, in order: matched, with the bank’s transaction, added, recorded or skipped), counts, added_amount, adjusted_amount, counted_twice, and unmatched: the account’s contributions in the file’s days that fit no row.',
    inputSchema: {
      accountUuid: uuid,
      rows: z
        .array(
          z.object({
            date: calendarDay,
            kind: z.enum(ACTIVITY_KINDS),
            source: z.enum(ACTIVITY_SOURCES).optional(),
            investment: z.string().max(200).optional(),
            shares: decimalArg().optional().describe('Signed: below 0 for shares that left. At most 6 decimals.'),
            amount: decimalArg().describe('Signed: above 0 for money into the account or the investment, below 0 for money out.'),
            description: z.string().max(200).optional(),
          })
        )
        .min(1)
        .max(ACTIVITY_IMPORT_MAX_ROWS),
      keepBalance: z.boolean().optional().describe('true when left out.'),
      dryRun: z.boolean().optional().describe('true answers what it would do and saves nothing.'),
    },
    destructive: true,
    level: 3,
    routes: ['POST /api/investments/activity/import'],
    handler: async (args, { client }) =>
      client.post('/api/investments/activity/import', { account_uuid: args.accountUuid, rows: args.rows, ...definedFields(args, { keepBalance: 'keep_balance', dryRun: 'dry_run' }) }),
  });
});
