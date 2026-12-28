import { z } from 'zod';
import {
  TAX_FILING_STATUSES,
  TAX_FORMS,
  TAX_FORM_STATUSES,
  TAX_JURISDICTIONS,
  TAX_LINES,
  TAX_LINE_INFO,
  TAX_PAYMENT_KINDS,
  TAX_RETURN_STATUSES,
  calendarDay as day,
  taxLineMayBeNegative,
} from '@nuggets/shared';
import { apiPath } from '../client.js';
import { decimalArg } from '../schemas.js';
import { ALREADY_IN_LIBRARY, defineTools } from './helpers.js';

/**
 * Tax filings: a household's income tax for a year. The tools an agent keeps the record with (what
 * was filed, paid and refunded, which forms are in) and reads the estimate with. Nothing here
 * prepares or sends a return.
 */

const uuid = z.string().uuid();
const jurisdiction = z.enum(TAX_JURISDICTIONS);

/** The names a bank, an employer or a file wrote; every `name` is wrapped, the person's included. */
const TAX_FILING_UNTRUSTED_FIELDS = ['name', 'issuer', 'account_name', 'folder_name', 'original_filename', 'file_name', 'safe_filename'] as const;

const NOT_ADVICE = 'The estimate is for planning: say so, never call it a return or tax advice, and never write a Social Security number anywhere. ';

const CENTS = 'The estimate’s own figures (without_vests, with_vests) are whole cents; every other amount is written in full, 1250.00. ';

const DETAIL =
  'Answers the year: filing (how it files, and amounts, the figures typed for it by line), returns (the federal and state ones recorded: extension or filed, with their main figures), payments, forms (status expected, received or not_needed; from_records: worked out from the paychecks, accounts and loans), estimate, attachments and suggested_documents (documents in the year’s folder in Taxes, or elsewhere in Taxes with the year in their name: link_document puts one on it, kind tax_filing). ' +
  'estimate (null for a year before the app’s tax tables): without_vests counts pay and the vests that have happened (one whose paystub isn’t in yet too, at its price), and is the answer to lead with; with_vests adds the year’s vests still to come (null with none), which aren’t the household’s until they happen; vests says how much of their federal tax withholding won’t cover (federal_gap); jobs each job’s pay and where it is from; lines every other figure with its source (entered: typed for the year; records; last_year; none: counted as 0) and instead_of, what the records come to where a typed one is used. A refund below 0 is owed. underpayment short means a penalty is likely. ' +
  CENTS;

const amounts = z
  .object(Object.fromEntries(TAX_LINES.map((line) => [line, decimalArg().optional().describe(`${TAX_LINE_INFO[line].label}. ${TAX_LINE_INFO[line].hint}${taxLineMayBeNegative(line) ? '' : ' Never below 0.'}`)])))
  .describe('The figures typed for the year, at most 2 decimals. Leave one out and what the records show counts, so send only what the user or a document gives.');

const settings = {
  filing_status: z.enum(TAX_FILING_STATUSES),
  person_uuid: uuid.nullable().optional().describe('For a single return, whose it is (list_household_people): only their pay and stock count. null counts everyone.'),
  state: z.string().length(2).nullable().optional().describe('Two letters. null: no state tax.'),
  state_rate_percent: z.coerce.number().min(0).max(20).nullable().optional().describe('For a state whose rules the app doesn’t have: its rate on federal taxable income, in percent.'),
  filers_65: z.coerce.number().int().min(0).max(2).optional().describe('Filers 65 or older: at most 1 on a single return.'),
  children: z.coerce.number().int().min(0).max(20).optional().describe('Children under 17 at the year’s end.'),
  notes: z.string().max(1000).nullable().optional(),
  amounts: amounts.optional(),
};

const figure = (what: string) => decimalArg().nullable().optional().describe(`${what} null when not known.`);

export const TAX_FILING_TOOLS = defineTools({ untrustedFields: TAX_FILING_UNTRUSTED_FIELDS }, (tool) => {
  tool({
    name: 'list_tax_filings',
    title: 'List tax filings',
    description:
      'Every tax year begun, newest first, each with its returns, forms_missing and, for the two in estimate_years (the year not filed yet and the one after it), estimate: the federal and state refund in whole cents, below 0 owed, leaving out stock that hasn’t vested. defaults: how a new year would file. ' + NOT_ADVICE,
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/tax-filings'],
    handler: async (_args, { client }) => client.get('/api/tax-filings'),
  });

  tool({
    name: 'get_tax_filing',
    title: 'Get a tax filing',
    description: 'One tax year by its uuid, with its estimate worked out now. ' + NOT_ADVICE + DETAIL,
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/tax-filings/:uuid'],
    handler: async ({ uuid: id }, { client }) => client.get(apiPath`/api/tax-filings/${id}`),
  });

  tool({
    name: 'create_tax_filing',
    title: 'Start a tax filing',
    description:
      'Begin a tax year: how the household files, from list_tax_filings’ defaults unless the user says otherwise, and any figures its records don’t have. Refused 409 TAX_YEAR_EXISTS for one begun already (list_tax_filings has its uuid). ' + NOT_ADVICE + DETAIL,
    inputSchema: { tax_year: z.coerce.number().int().min(1970).max(2100), ...settings },
    destructive: false,
    level: 3,
    routes: ['POST /api/tax-filings'],
    handler: async (args, { client }) => client.post('/api/tax-filings', args),
  });

  tool({
    name: 'update_tax_filing',
    title: 'Replace a tax filing’s figures',
    description:
      'Replace how a tax year files and every figure typed for it, by its uuid: send all of them, from get_tax_filing with your changes. The typed figures are filing.amounts; one left out goes back to what the records show. Its returns, payments, forms and documents aren’t touched. ' + DETAIL,
    inputSchema: { uuid, ...settings },
    destructive: true,
    level: 3,
    routes: ['PUT /api/tax-filings/:uuid'],
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/tax-filings/${id}`, body),
  });

  tool({
    name: 'record_tax_return',
    title: 'Record a filed tax return',
    description:
      'Record that a year’s federal or state return was filed, with its main figures copied from it (Form 1040 since 2020: line 11 adjusted gross income, 15 taxable income, 24 total tax, 33 total payments; or the summary page tax software prints), or that only an extension was. It files nothing. Replaces all that is recorded for that return: start from get_tax_filing’s returns and send back the day and figures already there with your changes, or they are lost. A filed one needs its day or a figure. A return filed ends the year’s place among the two estimated ones. status null takes the record off: the return is not filed. ' + DETAIL,
    inputSchema: {
      uuid,
      jurisdiction,
      status: z.enum(TAX_RETURN_STATUSES).nullable(),
      filed_on: day.nullable().optional().describe('The day it was filed. Leave it out only when neither the record nor the return says, never guess it; an extension has none.'),
      adjusted_gross_income: figure('As the return shows it.'),
      taxable_income: figure('As the return shows it.'),
      total_tax: figure('As the return shows it.'),
      total_payments: figure('As the return shows it.'),
      refund: figure('What came back; below 0, what was owed.'),
      effective_tax_rate_percent: decimalArg().nullable().optional().describe('The effective tax rate the return’s summary prints, in percent, 0 to 100 (18.68), at most 2 decimals. null when it prints none: never work it out.'),
    },
    destructive: true,
    level: 3,
    routes: TAX_JURISDICTIONS.flatMap((which) => [`PUT /api/tax-filings/:uuid/returns/${which}`, `DELETE /api/tax-filings/:uuid/returns/${which}`] as const),
    handler: async ({ uuid: id, jurisdiction: which, status, ...figures }, { client }) => {
      const federal = which === 'federal';
      if (status === null) return federal ? client.request('DELETE', apiPath`/api/tax-filings/${id}/returns/federal`) : client.request('DELETE', apiPath`/api/tax-filings/${id}/returns/state`);
      const body = { status, ...figures };
      return federal ? client.put(apiPath`/api/tax-filings/${id}/returns/federal`, body) : client.put(apiPath`/api/tax-filings/${id}/returns/state`, body);
    },
  });

  tool({
    name: 'list_tax_payment_candidates',
    title: 'Find tax payments and refunds',
    description:
      'Transactions that look like a tax office’s and are on no tax year yet, from the year’s start to the end of the next, for a tax year by its uuid. A payment’s amount is below 0, a refund’s above. Words alone don’t say which year one is for: a payment or refund in spring is usually for the year before.',
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/tax-filings/:uuid/payment-candidates'],
    handler: async ({ uuid: id }, { client }) => client.get(apiPath`/api/tax-filings/${id}/payment-candidates`),
  });

  tool({
    name: 'record_tax_payment',
    title: 'Record a tax payment or refund',
    description:
      'Add money the household sent a tax office for the year, or got back, or change one with payment_uuid (send every field). kind: estimated (a quarterly payment), extension (sent with one), balance (what was owed with the return) or refund. Never what was withheld from pay: that is counted already. transaction_uuid links the transaction it is (list_tax_payment_candidates); one is on one tax year only (409 TAX_PAYMENT_LINKED). It moves no money. ' + DETAIL,
    inputSchema: {
      uuid,
      payment_uuid: uuid.optional(),
      jurisdiction,
      kind: z.enum(TAX_PAYMENT_KINDS),
      paid_on: day,
      amount: decimalArg().describe('Above 0, for a refund too.'),
      transaction_uuid: uuid.nullable().optional(),
    },
    destructive: true,
    level: 3,
    routes: ['POST /api/tax-filings/:uuid/payments', 'PUT /api/tax-filings/:uuid/payments/:paymentUuid'],
    handler: async ({ uuid: id, payment_uuid: payment, ...body }, { client }) =>
      payment === undefined ? client.post(apiPath`/api/tax-filings/${id}/payments`, body) : client.put(apiPath`/api/tax-filings/${id}/payments/${payment}`, body),
  });

  tool({
    name: 'mark_tax_form',
    title: 'Mark a tax form',
    description:
      'Mark one of a year’s forms expected, received or not_needed, or add one its records don’t show. For one get_tax_filing lists, send its form and its account_uuid, or, when it has none, its uuid and issuer; a new one takes a form and an issuer. One the records expect that isn’t coming is marked not_needed; one added by mistake is taken off with remove_tax_form. A W-2 from the records is marked by adding it (create_w2), never here. Mark one received only when its document is in the library or the user says it came. ' + DETAIL,
    inputSchema: {
      uuid,
      form_uuid: uuid.optional().describe('A form’s own uuid, from get_tax_filing.'),
      form: z.enum(TAX_FORMS),
      account_uuid: uuid.nullable().optional(),
      issuer: z.string().min(1).max(100).nullable().optional(),
      status: z.enum(TAX_FORM_STATUSES),
    },
    destructive: true,
    level: 2,
    routes: ['PUT /api/tax-filings/:uuid/forms'],
    handler: async ({ uuid: id, form_uuid: form, ...body }, { client }) => client.put(apiPath`/api/tax-filings/${id}/forms`, { ...(form === undefined ? {} : { uuid: form }), ...body }),
  });

  tool({
    name: 'remove_tax_form',
    title: 'Remove a tax form',
    description:
      'Take a form off a tax year, by the uuid get_tax_filing gives it in forms. One added by hand (from_records false) is gone from the year. One the records expect (from_records true) only loses its mark and is expected again, so mark it not_needed with mark_tax_form instead; one with no uuid has no mark to remove. Documents stay in the library. ' + DETAIL,
    inputSchema: { uuid, form_uuid: uuid.describe('The form’s own uuid, from get_tax_filing’s forms.') },
    destructive: true,
    level: 4,
    routes: ['DELETE /api/tax-filings/:uuid/forms/:formUuid'],
    handler: async ({ uuid: id, form_uuid: form }, { client }) => client.request('DELETE', apiPath`/api/tax-filings/${id}/forms/${form}`),
  });

  tool({
    name: 'attach_tax_filing_document',
    title: 'Attach a tax filing document',
    description:
      `Attach a document (the return, a 1099, a notice) to a tax year by its uuid: file_name with its kind’s extension (.pdf, .png, .jpg, .doc, .docx, .xls, .xlsx), and the file’s bytes as content_base64, at most 5 MB once decoded. Its bytes must be what its name says (400 UPLOAD_REJECTED otherwise; 413 over 5 MB). It goes in the documents library in Taxes › the year, in the folder its file_name says: 1099s, 5498s or W2s when it names that form, else Tax Returns (also when it names a return). ${ALREADY_IN_LIBRARY} Answers the attachment. One already in the library is linked with link_document instead (kind tax_filing).`,
    inputSchema: { uuid, file_name: z.string().min(1).max(255), content_base64: z.string().min(1).max(7_000_000), notes: z.string().max(1000).nullable().optional() },
    destructive: false,
    level: 2,
    routes: ['POST /api/tax-filings/:uuid/attachments/base64'],
    handler: async ({ uuid: id, ...body }, { client }) => client.post(apiPath`/api/tax-filings/${id}/attachments/base64`, body),
  });

  tool({
    name: 'delete_tax_filing',
    title: 'Delete a tax filing',
    description:
      'Delete from a tax year by its uuid: with payment_uuid, that payment only; without it, the whole year, with its figures, returns, payments and forms. Transactions stay, and documents stay in the library. One form is taken off with remove_tax_form. Only when the user asked for it.',
    inputSchema: { uuid, payment_uuid: uuid.optional(), form_uuid: z.unknown().optional().describe('Refused: a form is taken off with remove_tax_form.') },
    destructive: true,
    level: 4,
    routes: ['DELETE /api/tax-filings/:uuid', 'DELETE /api/tax-filings/:uuid/payments/:paymentUuid'],
    handler: async ({ uuid: id, payment_uuid: payment, form_uuid: form }, { client }) => {
      // An argument the schema doesn't name is dropped, so one meant for a form would delete the year.
      if (form !== undefined) throw new Error('To take a form off the year, use remove_tax_form. Nothing was deleted.');
      return payment === undefined ? client.request('DELETE', apiPath`/api/tax-filings/${id}`) : client.request('DELETE', apiPath`/api/tax-filings/${id}/payments/${payment}`);
    },
  });
});
