import { z } from 'zod';
import { ACCOUNT_GROUPS, ACCOUNT_TYPES, ASSET_TYPES, STATEMENT_INSTRUCTIONS_MAX, accountBalanceHistoryQuery, queryString, uuid } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { defineTools, definedFields } from './helpers.js';

export const ACCOUNT_TOOLS = defineTools((tool) => {
  tool({
    name: 'list_accounts',
    title: 'List accounts',
    description: 'Return all accounts with their current Nuggets balances. How to download an account’s statements (statement_instructions) is only in get_account.',
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/accounts'],
    handler: async (_args, { client }) => client.get('/api/accounts'),
  });

  tool({
    name: 'get_account',
    title: 'Get account',
    description: 'Fetch a single account by UUID, with where (statements_url) and how (statement_instructions) to download its statements, when they are recorded.',
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/accounts/:uuid'],
    handler: async ({ uuid }, { client }) => client.get(apiPath`/api/accounts/${uuid}`),
  });

  tool({
    name: 'get_account_balance',
    title: 'Get account balance',
    description: 'Return the current Nuggets balance for an account: the sum of its transactions (the opening balance is a starting-balance transaction). `balance` is null with `balance_unavailable: true` when it could not be computed.',
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/accounts/:uuid/balance'],
    handler: async ({ uuid }, { client }) => client.get(apiPath`/api/accounts/${uuid}/balance`),
  });

  tool({
    name: 'get_account_allocation',
    title: 'Get account allocation',
    description:
      "An account's mix of stock, bonds and cash, by the one definition the account page, Investments and the retirement plans read. `source`: look_through (use_look_through on and priced holdings: the holdings at their latest price, each fund by its latest asset-class composition; one with no composition counts as unknown; the balance not in a holding is cash), typed (the mix read off a statement, asset_mix, of the balance) or none. `allocation` (amounts) and `percent` include unknown; `plan_percent` is what the retirement plans read (unknown by security type, holdings only). Also `as_of`, the account's cost-basis method, its holdings (value, share, cost basis, gain, class, its own method), their gaps (no_price, no_composition, stale_price) and `reconciliation`: the holdings against the balance (cash beside them, or holdings_exceed_balance with the excess). Read-only.",
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/accounts/:uuid/allocation'],
    handler: async ({ uuid }, { client }) => client.get(apiPath`/api/accounts/${uuid}/allocation`),
  });

  tool({
    name: 'get_account_balance_history',
    title: 'Account balance history',
    description: 'Return month-end balances for an account (newest first, starting with today), computed from its transactions, for trend questions. limit = number of points (max 120).',
    inputSchema: {
      uuid,
      limit: z.coerce.number().int().min(1).max(500).optional(),
    },
    readOnly: true,
    routes: ['GET /api/accounts/:uuid/balance-history'],
    handler: async (args, { client }) =>
      client.get(apiPath`/api/accounts/${args.uuid}/balance-history`, queryString(accountBalanceHistoryQuery, { limit: args.limit })),
  });

  tool({
    name: 'set_account_instructions',
    title: 'Set account AI instructions',
    description:
      'Record free-form context on an account for future AI-agent reads. Distinct from the user-facing `notes` field. Pass null to clear. ' +
      'Use this to make statement→account routing deterministic: store a broker sub-account identifier or goal name (e.g. a goal id at a robo-advisor) here, then map each statement section to the account whose instructions carry the matching id. One Nuggets account per broker goal/sub-account.',
    inputSchema: {
      uuid,
      instructions: z.string().nullable().describe('Free-form instructions text, or null to clear.'),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/accounts/:uuid/instructions'],
    handler: async (args, { client }) =>
      client.put(apiPath`/api/accounts/${args.uuid}/instructions`, { instructions: args.instructions }),
  });

  tool({
    name: 'set_account_statement_download',
    title: 'Set account statement download',
    description:
      'Record where and how to download an account’s statements, so the next run needn’t work it out again: `statementsUrl`, the bank’s page they are downloaded from (people open it from the account), and `statementInstructions`, the steps there, as long as they need to be: the menus and buttons, how to pick the account and the dates, the file format, how far back it goes, what goes wrong. ' +
      'Send either or both; one left out stays, null clears it. New instructions replace the old, so read get_account first and send the whole text. ' +
      'Write only what you saw work or the user told you. Never put a password, a security answer, a one-time code or a full account number in them: every member reads them.',
    inputSchema: {
      uuid,
      statementsUrl: z.string().nullable().optional().describe('An http(s) address with no user name or password in it, or null to clear.'),
      statementInstructions: z.string().max(STATEMENT_INSTRUCTIONS_MAX).nullable().optional()
        .describe(`The steps, plain text with line breaks, up to ${STATEMENT_INSTRUCTIONS_MAX} characters, or null to clear.`),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/accounts/:uuid/statements'],
    handler: async (args, { client }) =>
      client.put(
        apiPath`/api/accounts/${args.uuid}/statements`,
        definedFields(args, { statementsUrl: 'statements_url', statementInstructions: 'statement_instructions' })
      ),
  });

  tool({
    name: 'create_account',
    title: 'Create account',
    description:
      'Create a new account (e.g. when importing data for an account that does not exist yet — one Nuggets account per real-world account/broker goal). ' +
      'Required: name, accountType. category is Asset|Liability (defaults Asset); accountGroup groups it in lists (defaults cash). ' +
      'initialBalance creates a starting-balance transaction. Set instructions to give future agents routing/context for this account.',
    inputSchema: {
      name: z.string().min(1).max(255),
      category: z.enum(ASSET_TYPES).optional().describe('Balance-sheet side. Defaults to Asset.'),
      accountType: z.enum(ACCOUNT_TYPES)
        .describe('Asset types: checking, savings, investment, business, cash, other. Liability types: credit_card, loan, mortgage, line_of_credit.'),
      // Not the legacy 'credit_cards' spelling, which only older rows hold.
      accountGroup: z.enum(ACCOUNT_GROUPS).exclude(['credit_cards']).optional()
        .describe('Grouping used by account lists. Defaults to cash.'),
      initialBalance: z.coerce.number().optional().describe('Starting balance; recorded as a starting-balance transaction. Defaults to 0.'),
      notes: z.string().optional().describe('User-facing notes.'),
      instructions: z.string().optional().describe('Free-form context for AI agents (same field set_account_instructions writes).'),
      icon: z.string().optional().describe('Lucide icon name. Defaults to CreditCard.'),
    },
    destructive: false,
    level: 3,
    routes: ['POST /api/accounts'],
    handler: async (args, { client }) =>
      client.post('/api/accounts', {
        name: args.name,
        account_type: args.accountType,
        ...definedFields(args, {
          category: 'type',
          accountGroup: 'account_group',
          initialBalance: 'initial_balance',
          notes: 'notes',
          instructions: 'instructions',
          icon: 'icon',
        }),
      }),
  });

  tool({
    name: 'adjust_account_balance',
    title: 'Adjust account balance',
    description:
      'Set an account\'s CURRENT balance to a target value: the backend computes the difference and records a balance-adjustment transaction (no-op if it already matches). ' +
      'Use after reconciling against a statement. For a HISTORICAL (dated) adjustment, use create_transaction with type "balance adjustment", a signed amount, and the transactionDate instead.',
    inputSchema: {
      uuid,
      targetBalance: z.coerce.number().describe('The balance the account should show right now (signed; liabilities are typically negative).'),
    },
    destructive: false,
    level: 3,
    routes: ['POST /api/accounts/:uuid/adjust-balance'],
    handler: async (args, { client }) =>
      client.post(apiPath`/api/accounts/${args.uuid}/adjust-balance`, { targetBalance: args.targetBalance }),
  });
});
