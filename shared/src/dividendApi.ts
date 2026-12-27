import { z } from 'zod';
import { centsInput, isNonNegativeDecimal } from './primitives.js';
import { dayText, namedSecuritySchema, nullableResponseDecimal, responseAmount, responseDecimal } from './responses.js';
import { TAX_FILING_YEARS } from './taxFilings.js';

/**
 * A transaction's tax type, and the dividends of a tax year (/api/dividends). dividends.ts finds
 * them; a person's answers go before it.
 */

/**
 * What a transaction is for taxes. A fixed list, since the tax estimate reads it: a tag or a
 * category can be renamed. `none` leaves one out. A new type is one more value here and in the
 * transaction_tax_types CHECK.
 */
export const TAX_TYPES = ['dividend', 'interest', 'charitable_gift', 'property_tax', 'none'] as const;
export const taxType = z.enum(TAX_TYPES);
export type TaxType = z.infer<typeof taxType>;
export const TAX_TYPE_LABELS: Readonly<Record<TaxType, string>> = {
  dividend: 'Dividend',
  interest: 'Interest',
  charitable_gift: 'Charitable gift',
  property_tax: 'Property or vehicle tax',
  none: 'Not for taxes',
};
/** What each does, for the Help page and the info buttons. */
export const TAX_TYPE_HELP: Readonly<Record<TaxType, string>> = {
  dividend: 'Money a stock or fund paid you. Nuggets finds most of them; the tax estimate counts the ones in taxable accounts, by the account’s 1099-DIV once you enter it.',
  interest: 'Taxable interest you were paid. The tax estimate’s Interest line adds up the ones you mark. Interest in a retirement account isn’t taxed, so it takes none.',
  charitable_gift: 'Money given to a charity. The tax estimate’s Gifts to charity line adds them up.',
  property_tax: 'Property tax you paid yourself, or a vehicle’s yearly tax. The tax estimate’s Property and vehicle taxes line adds them up. Leave out what your mortgage’s escrow pays: that isn’t a transaction here.',
  none: 'Keeps money into an investment account out of your taxes, though it looks like a dividend.',
};

/** Who says so: a person, or Nuggets, which found it. */
export const TAX_TYPE_SOURCES = ['manual', 'found'] as const;

/** The tax type fields of the transaction answers. */
export const transactionTaxTypeFields = {
  /** Null when it has none. */
  tax_type: taxType.nullable(),
  tax_type_source: z.enum(TAX_TYPE_SOURCES).nullable(),
  /** It may be a dividend: a person is asked. */
  tax_type_unsure: z.boolean(),
  /** The other row of a reinvested dividend: the purchase of a dividend, the dividend of a purchase. */
  dividend_pair_uuid: z.uuid().nullable(),
  /** The security that paid a dividend, when it is known. */
  dividend_ticker: z.string().nullable(),
  dividend_security_uuid: z.uuid().nullable(),
  /** The types a person may give it, by its account and which way the money went; none for a transfer. */
  tax_type_options: z.array(taxType),
};
export const transactionTaxTypeResponseSchema = z.object(transactionTaxTypeFields);
export type TransactionTaxTypeResponse = z.infer<typeof transactionTaxTypeResponseSchema>;

/**
 * PUT /api/transactions/:uuid/tax-type: a person's tax type for it, or null to go back to what
 * Nuggets finds. `security_uuid`, with a dividend: the security its name stands for in that account
 * from now on; null forgets it, left out changes nothing.
 */
export const transactionTaxTypeSetSchema = z
  .object({ tax_type: taxType.nullable(), security_uuid: z.uuid().nullable().optional() })
  .refine((body) => body.security_uuid === undefined || body.tax_type === 'dividend', { path: ['security_uuid'], message: 'security_uuid goes with tax_type dividend.' });
export type TransactionTaxTypeSetInput = z.infer<typeof transactionTaxTypeSetSchema>;

/** The years the tax filings take, whose estimate counts these. */
export const DIVIDEND_YEARS = TAX_FILING_YEARS;

const box = (what: string) => centsInput(`${what} must be a number with at most 2 decimals.`).refine(isNonNegativeDecimal, `${what} can't be below 0.`);

/** PUT /api/dividends/:year/statements/:accountUuid: an account's 1099-DIV, whose boxes replace what was found there. */
export const dividendStatementSchema = z
  .object({
    /** Box 1a. */
    ordinary_dividends: box('Ordinary dividends'),
    /** Box 1b. */
    qualified_dividends: box('Qualified dividends'),
    /** Box 2a. */
    capital_gain_distributions: box('Capital gain distributions').default(0),
  })
  .refine((boxes) => Number(boxes.qualified_dividends) <= Number(boxes.ordinary_dividends), {
    path: ['qualified_dividends'],
    message: "Qualified dividends (box 1b) are part of the ordinary ones (box 1a), so they can't be more.",
  });
export type DividendStatementInput = z.input<typeof dividendStatementSchema>;

const counted = z.object({ ordinary_dividends: responseAmount, qualified_dividends: responseAmount, capital_gain_distributions: responseAmount });

/** GET /api/dividends/:year, and what its writes answer. */
export const dividendYearSchema = z.object({
  tax_year: z.number().int(),
  /** What the tax estimate counts: the taxable accounts, each by its 1099-DIV or else what was found. */
  counted,
  /** The investment accounts paid a dividend in the year, or with a 1099-DIV for it. */
  accounts: z.array(
    z.object({
      uuid: z.uuid(),
      name: z.string(),
      /** False for a retirement account, whose dividends aren't taxed as they are paid. */
      taxable: z.boolean(),
      payments: z.number().int(),
      /** What was found, qualified by each fund's percent. */
      found: z.object({ ordinary_dividends: responseAmount, qualified_dividends: responseAmount, reinvested: responseAmount }),
      statement: counted.nullable(),
    })
  ),
  /** What paid the taxable accounts, largest first; null for dividends whose text names no security. */
  funds: z.array(
    z.object({
      security: namedSecuritySchema.nullable(),
      ordinary_dividends: responseAmount,
      qualified_dividends: responseAmount,
      /** The percent a person set; null when none did. */
      qualified_percent: nullableResponseDecimal,
      /** The percent counted: the one set, else 0 for a fund and 100 for a company's stock. */
      counted_percent: responseDecimal,
    })
  ),
  /** What Nuggets isn't sure of, one for each name in an account. */
  questions: z.array(
    z.object({
      /** dividend: whether these payments are dividends. security: which security a dividend's name is. */
      kind: z.enum(['dividend', 'security']),
      /** The largest payment: a yes about it settles the smaller ones. */
      transaction_uuid: z.uuid(),
      account_uuid: z.uuid(),
      account_name: z.string(),
      name: z.string(),
      date: dayText,
      amount: responseAmount,
      count: z.number().int(),
      security: namedSecuritySchema.nullable(),
    })
  ),
});
export type DividendYear = z.infer<typeof dividendYearSchema>;
export type DividendQuestion = DividendYear['questions'][number];
export type DividendYearAccount = DividendYear['accounts'][number];
export type DividendYearFund = DividendYear['funds'][number];
