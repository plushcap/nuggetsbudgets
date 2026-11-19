import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BASIS_MAX_ENTRIES_PER_TRANSACTION, BASIS_RULE_KINDS, BASIS_SOURCES, DECIMAL_TEXT, DECIMAL_TEXT_MAX_LENGTH, calendarDay } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { registerTool, type ToolContext } from './helpers.js';

/**
 * A retirement account's tax basis: what its money counts as for tax (pre-tax, Roth, the
 * employer's, after-tax; a contribution, a conversion, a rollover, a distribution), recorded
 * beside its transactions (never changing one), and the Roth layers the retirement plan reads.
 */

const DECIMAL_ARG_MESSAGE = 'must be a number, or a decimal number as text';
/** An amount: a number, or decimal text sent on unchanged (the backend reads it exactly). */
const amountArg = () => z.union([z.number(), z.string().trim().max(DECIMAL_TEXT_MAX_LENGTH, DECIMAL_ARG_MESSAGE).regex(DECIMAL_TEXT, DECIMAL_ARG_MESSAGE)]);
const uuid = z.string().uuid();
const taxYear = () => z.coerce.number().int().min(1974).max(2999);

/** The transaction descriptions and notes in the answers are text a bank or a person wrote. */
const BASIS_UNTRUSTED_FIELDS = ['transaction_description', 'name', 'counterpart_account_name', 'rule_name', 'match_text', 'from_account_name'] as const;

const LAYERS =
  'layers: the Roth layers today, in cents: contributions_cents (Roth contributions not yet withdrawn: free of tax and the 10% at any age), conversions [{ tax_year, cents, taxable_cents }] (of each, taxable_cents was taxable when converted: only that part owes the 10% if withdrawn before 59½ within five tax years of its own, the conversion year the first, and it comes out first), first_tax_year (the first Roth contribution’s year: earnings are tax-free from 59½ once five tax years have passed since it), roth_balance_cents, earnings_cents (the Roth balance less the basis), basis_over_balance_cents (a basis above the balance: something is mis-recorded), after_tax_basis_cents, untagged { count, cents } (deposits AND withdrawals no entry says all of, and what of them is unsaid), to_confirm (entries whose tax year a rule asks to confirm), ordering (ira: contributions, then conversions oldest first, then earnings; pro_rata: a workplace plan’s, basis and earnings in proportion).';

export function registerRetirementBasisTools(server: McpServer, ctx: ToolContext): void {
  registerTool(server, ctx, {
    untrustedFields: BASIS_UNTRUSTED_FIELDS,
    name: 'list_retirement_basis',
    title: 'List retirement account basis',
    description:
      'Return a retirement account’s tax basis by its uuid: account (its tax_treatment and whether it is a workplace plan), ' +
      LAYERS +
      ' entries: each tax entry, newest first (uuid, transaction_uuid or null, transaction_description, entry_date, kind, source, tax_year, amount, taxable_amount: a conversion’s Roth side’s taxable part, null for all of it; origin: rule, default_split, member or agent; rule_name; needs_confirmation; opening; stale: its transaction changed since, so it doesn’t count until fixed). stale and to_confirm in the layers count those. rules: how the bank sync tags the account’s new transactions. ' +
      'untagged_transactions: the latest of them. Find all those to tag with list_transactions (basisToTag: true); tag one with tag_transaction_basis.',
    inputSchema: { accountUuid: uuid },
    readOnly: true,
    handler: async ({ accountUuid }, { client }) => client.get(apiPath`/api/retirement-basis/accounts/${accountUuid}`),
  });

  registerTool(server, ctx, {
    untrustedFields: BASIS_UNTRUSTED_FIELDS,
    name: 'tag_transaction_basis',
    title: 'Tag a transaction’s tax source',
    description:
      'Say what a retirement account’s transaction counts as for tax, replacing what was said before (an empty list clears it). Each entry: kind (a deposit: contribution, conversion or rollover_in; a withdrawal: distribution), source (pre_tax, roth, employer, after_tax), tax_year (a contribution made January 1 to April 15 may count for the year before; a conversion’s year starts its five-year clock), amount (in the transaction’s sign: above 0 for a deposit, below 0 for a withdrawal). ' +
      'The entries add up to at most the transaction’s amount: a 401(k) deposit of 500 that is 300 pre-tax, 100 Roth and 100 the employer’s is three entries. The transaction itself is never changed, so a closed budget period doesn’t matter. ' +
      'A conversion’s Roth side may say taxable_amount, the part that was taxable when converted (absent: all of it; a backdoor conversion of after-tax money: 0): only that owes the 10% within its five years. ' +
      'A rollover_in from a Roth 401(k) brings its earnings along: record only its basis (the contributions the plan reports), never the whole amount, or the earnings count as basis. ' +
      'Refused: 409 NOT_RETIREMENT_ACCOUNT, 409 NOT_BASIS_TRANSACTION (a balance adjustment, a starting balance, a split’s part), 400 BASIS_OVER_TRANSACTION. Answers the transaction’s entries.',
    inputSchema: {
      transactionUuid: uuid,
      entries: z
        .array(
          z.object({
            kind: z.enum(BASIS_RULE_KINDS),
            source: z.enum(BASIS_SOURCES),
            tax_year: taxYear(),
            amount: amountArg(),
            taxable_amount: amountArg().optional(),
            notes: z.string().max(1000).nullable().optional(),
          }),
        )
        .max(BASIS_MAX_ENTRIES_PER_TRANSACTION),
    },
    destructive: true,
    handler: async ({ transactionUuid, entries }, { client }) => client.put(apiPath`/api/retirement-basis/transactions/${transactionUuid}`, { entries }),
  });

  registerTool(server, ctx, {
    untrustedFields: BASIS_UNTRUSTED_FIELDS,
    name: 'add_retirement_basis_entry',
    title: 'Add a retirement basis entry',
    description:
      'Record a retirement account’s basis that no transaction shows, by the account’s uuid. kind: opening (its basis before its history in the ledger, above 0: say source roth for Roth contributions, after_tax for after-tax money), correction (any sign: adjusts what the entries say), rollover_in (above 0), or conversion. ' +
      'A conversion of pre-tax money to Roth inside the account (an in-plan Roth conversion, a backdoor done in one account): send kind conversion with no source, and the server records its two sides (from_source, default pre_tax, by −amount; roth by +amount). A conversion with source roth alone records the Roth side only (one made from another account whose side is recorded there). ' +
      'A conversion’s taxable_amount is the part that was taxable when converted (absent: all of it from pre-tax money, none from after_tax). An opening counts as the account’s opening basis (setting the opening basis on the account’s page replaces it); it can’t be dated after today. A rollover_in from a Roth 401(k): record only its basis, not the earnings that came with it. ' +
      'entry_date: the day it is as of; tax_year: the year it counts for. Answers the entry, or the conversion’s two entries.',
    inputSchema: {
      accountUuid: uuid,
      kind: z.enum(['opening', 'correction', 'rollover_in', 'conversion']),
      source: z.enum(BASIS_SOURCES).optional(),
      from_source: z.enum(['pre_tax', 'employer', 'after_tax']).optional(),
      tax_year: taxYear(),
      amount: amountArg(),
      taxable_amount: amountArg().optional(),
      entry_date: calendarDay,
      notes: z.string().max(1000).nullable().optional(),
    },
    destructive: false,
    handler: async ({ accountUuid, kind, source, from_source, ...rest }, { client }) => {
      if (kind === 'conversion' && source === undefined) {
        return client.post(apiPath`/api/retirement-basis/accounts/${accountUuid}/conversions`, { ...rest, ...(from_source !== undefined ? { from_source } : {}) });
      }
      return client.post(apiPath`/api/retirement-basis/accounts/${accountUuid}/entries`, { kind, source: source ?? 'roth', ...rest });
    },
  });
}
