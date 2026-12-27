import { z } from 'zod';
import { DIVIDEND_YEARS, TAX_TYPES } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { decimalArg } from '../schemas.js';
import { defineTools, definedFields } from './helpers.js';

/**
 * Dividends: what the investment accounts were paid in a tax year, found in their imported
 * transactions, and the answers about them that a person gives.
 */

const uuid = z.string().uuid();
const year = z.coerce.number().int().min(DIVIDEND_YEARS.min).max(DIVIDEND_YEARS.max).describe('The tax year.');
const box = (what: string) => decimalArg().describe(`${what}, as printed: 1250.00, never below 0.`);

/** A bank wrote the payments' names, and an account's or a security's name may be the bank's too. */
const DIVIDEND_UNTRUSTED_FIELDS = ['name', 'account_name'] as const;

/** What a transaction's answer says of its tax type (shared's transactionTaxTypeFields). */
export const TAX_TYPE_FIELDS =
  'tax_type (dividend, interest, charitable_gift, property_tax; none: a person said it isn’t for taxes; else null), tax_type_source (manual: a person’s; found: Nuggets matched it), tax_type_unsure (it may be a dividend: a person has to say), dividend_pair_uuid (the other row of a reinvested dividend: the purchase it bought, or the dividend that paid for this purchase), dividend_ticker and dividend_security_uuid (the security that paid it), and tax_type_options (the types set_transaction_tax_type takes for it; none for a transfer)';

const DETAIL =
  'Answers the year, each amount written in full, 1250.00: counted (what the tax estimate counts: the taxable accounts only, each by its 1099-DIV or else by what was found), accounts (found, with reinvested, the part of its dividends that bought more shares; statement: the 1099-DIV recorded, or null; taxable false for a retirement account, which counts for nothing here), funds (the taxable accounts’ dividends by what paid them; qualified_percent null when nobody set one: update_security with qualifiedDividendPercent sets it; counted_percent what counts meanwhile, 0 for a fund and 100 for a company’s stock), and questions (what a person has to say, one for each name in an account, with count payments of it: kind dividend, whether they are dividends at all; kind security, which security the name is). ';

export const DIVIDEND_TOOLS = defineTools({ untrustedFields: DIVIDEND_UNTRUSTED_FIELDS }, (tool) => {
  tool({
    name: 'get_dividend_year',
    title: 'Get a year’s dividends',
    description:
      'The dividends of a tax year. Nuggets finds them in the investment accounts’ imported transactions: a deposit named for a fund with a purchase of the same amount beside it, a name it knows, or text that says dividend. Nothing found is stored, so a corrected transaction corrects this. The amounts are for a tax estimate: the 1099-DIV is what counts on a return. ' +
      DETAIL,
    inputSchema: { year },
    readOnly: true,
    routes: ['GET /api/dividends/:year'],
    handler: async (args, { client }) => client.get(apiPath`/api/dividends/${args.year}`),
  });

  tool({
    name: 'set_transaction_tax_type',
    title: 'Set a transaction’s tax type',
    description:
      'Say what a transaction is for taxes, as one of its tax_type_options: dividend, or none (not a dividend, or not for taxes), for money into an investment account; interest, for taxable interest paid into any account that isn’t a retirement one; charitable_gift or property_tax (a vehicle’s yearly tax too), for money spent; or null, which takes the answer back so that Nuggets decides again. Only dividends are found on their own: the tax estimate’s interest, gifts to charity and property tax lines add up the transactions marked in the year, unless a figure is typed there. It is recorded as a person’s answer and wins over what Nuggets finds, so set it only from what the user or a statement says, and never change one whose tax_type_source is manual unless the user asks. ' +
      'securityUuid, with dividend, also says which security the transaction’s name stands for in that account from now on (null forgets it). With the security known, a yes about one payment settles the others like it in the account, up to 3 times its amount; without it, and with any other type, the answer is about this one only. It changes no amount, category or budget, and may be set in a closed budget period. ' +
      `Answers the transaction’s ${TAX_TYPE_FIELDS}. Refused 409 TAX_TYPE_NOT_TAKEN, with the tax_type_options it has, for any other type; 409 DIVIDEND_NAMELESS for a security where the text names no fund (“Dividend received”); 400 INVALID_REFERENCE for a security that isn’t this ledger’s.`,
    inputSchema: {
      uuid: uuid.describe('The transaction. For a reinvested dividend, the money in, not the purchase beside it.'),
      taxType: z.enum(TAX_TYPES).nullable().describe('null takes back the answer a person gave.'),
      securityUuid: uuid.nullable().optional().describe('Only with dividend: the security its name stands for (list_securities).'),
    },
    destructive: true,
    level: 2,
    routes: ['PUT /api/transactions/:uuid/tax-type'],
    handler: async (args, { client }) =>
      client.put(apiPath`/api/transactions/${args.uuid}/tax-type`, {
        tax_type: args.taxType,
        ...definedFields(args, { securityUuid: 'security_uuid' }),
      }),
  });

  tool({
    name: 'record_dividend_statement',
    title: 'Record a 1099-DIV',
    description:
      'Record an account’s 1099-DIV for a tax year, in place of any it had. Its boxes then count in the tax estimate instead of what was found in the account’s transactions. Copy them from the form, never from the app’s own figures, and check the year and the account printed on it. For a combined 1099 of several accounts, record each account’s own part. ' +
      DETAIL,
    inputSchema: {
      year,
      accountUuid: uuid.describe('The investment account the form is for (list_accounts).'),
      ordinaryDividends: box('Box 1a, total ordinary dividends, which includes the qualified ones'),
      qualifiedDividends: box('Box 1b, never more than box 1a'),
      capitalGainDistributions: decimalArg().optional().describe('Box 2a. 0 when left out.'),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/dividends/:year/statements/:accountUuid'],
    handler: async (args, { client }) =>
      client.put(apiPath`/api/dividends/${args.year}/statements/${args.accountUuid}`, {
        ordinary_dividends: args.ordinaryDividends,
        qualified_dividends: args.qualifiedDividends,
        ...definedFields(args, { capitalGainDistributions: 'capital_gain_distributions' }),
      }),
  });

  tool({
    name: 'delete_dividend_statement',
    title: 'Take off a 1099-DIV',
    description:
      'Take off the 1099-DIV figures recorded for an account and year: what was found in its transactions counts again. No document is deleted. ' + DETAIL,
    inputSchema: { year, accountUuid: uuid },
    destructive: true,
    level: 4,
    routes: ['DELETE /api/dividends/:year/statements/:accountUuid'],
    handler: async (args, { client }) => client.request('DELETE', apiPath`/api/dividends/${args.year}/statements/${args.accountUuid}`),
  });
});
