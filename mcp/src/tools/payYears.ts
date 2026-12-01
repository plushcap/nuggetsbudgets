import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PAY_YEAR_CHECK_KINDS, PAY_YEAR_PAY_LABEL, PAY_YEAR_TAX_YEARS, payYearListQuery, queryString } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { registerTool, type ToolContext } from './helpers.js';

/**
 * Pay years: a household person's pay for one tax year, made complete from their W-2s where
 * paychecks are missing, compared with their paystubs box by box, and closable (in the app). The
 * tools read them; closing and reopening a year is a person's, in the app.
 */

const uuid = z.string().uuid();

/** Every `name` is wrapped: the employers' are the employer's own text (as printed on a W-2), and the person's too. */
const PAY_YEAR_UNTRUSTED_FIELDS = ['name'] as const;

const PAY =
  `pay is "${PAY_YEAR_PAY_LABEL}": for each employer with a W-2 for the year, its W-2s' box 5 (Medicare wages), else its paystubs' gross pay; added up over the employers. pay_source says which (w2_box_5, stubs, or mixed). stub_gross_pay is the year's paystubs' gross pay (null with none), to show beside it.`;

const DIFFERENCE =
  'Each employer’s rows compare a W-2 figure (w2_amount; null without a W-2) with what its paystubs on file make of it (stub_amount: taxes and deductions, negative on a stub, are negated to match the W-2), and difference = W-2 minus stubs. A positive difference means the W-2 reports more than the stubs on file (a paystub not entered yet); a negative one, that the stubs have more (a line filed under a paycheck category that counts as something else, or a stub entered twice). Box 3’s stubs are capped at the year’s Social Security wage base (capped_at). "Income tax, all kinds" (income_tax_all) and "Payroll tax, all kinds" (payroll_tax_all) appear exactly where the stubs file taxes under the broad income_tax or payroll_tax (even when both sides are 0); there the all-kinds row speaks for its kinds (boxes 2, 17 and 19; boxes 4 and 6): their rows stay, with a note, but raise no box_difference check, since a broad line may be any of them. ';

const CLOSED =
  'status closed: the year’s paychecks and W-2s are read-only (writes answer 409 PAY_YEAR_CLOSED); a ledger admin can reopen it in the app. A closed year answers the summary saved when it was closed (employers and checks as they stood then), and since_close: the rows today’s comparison differs in (a category changed since), and today’s checks, every one, to compare with the saved checks (the Social Security statement may have changed since). statement_unreadable true: the summary saved at the close couldn’t be read, so the figures are today’s and since_close is null; a ledger admin can reopen the year and close it again to save them anew.';

export function registerPayYearTools(server: McpServer, ctx: ToolContext): void {
  registerTool(server, ctx, {
    untrustedFields: PAY_YEAR_UNTRUSTED_FIELDS,
    name: 'list_pay_years',
    title: 'List pay years',
    description:
      'List household people’s pay years, newest first: one per person and year with paychecks, W-2s or a close, for everyone or one person (personUuid). Each: person (uuid, name), tax_year, status (open or closed), closed_at, statement_unreadable (a closed year whose saved figures couldn’t be read: its figures are today’s), year_ended, pay, pay_source, stub_gross_pay, w2_count, paycheck_count, employer_count, issue_count (the checks that found something: a missing W-2, a W-2 without box 5, a box that differs, the Social Security statement). ' +
      PAY +
      ' Read one with get_pay_year.',
    inputSchema: { personUuid: uuid.optional() },
    readOnly: true,
    handler: async (args, { client }) => client.get('/api/pay-years', queryString(payYearListQuery, { person: args.personUuid })),
  });

  registerTool(server, ctx, {
    untrustedFields: PAY_YEAR_UNTRUSTED_FIELDS,
    name: 'get_pay_year',
    title: 'Get a pay year',
    description:
      'One person’s pay year (personUuid, year): the year’s pay, each employer’s comparison of its W-2s with its paystubs box by box (employers: employer, pay, pay_source, stub_gross_pay, paycheck_count, w2_count, rows of key, label, w2_amount, stub_amount, difference, capped_at, note), and the checks (kind: ' + PAY_YEAR_CHECK_KINDS.join(', ') + '; ok; blocks_close; employer; row_key; message; w2_amount, compared_amount, difference). w2_without_medicare_wages: the employer’s W-2s show no box 5 while its stubs have pay, so its pay reads 0; ask the user to check the W-2’s box 5 or whether a second W-2 is missing. ' +
      PAY +
      ' ' +
      DIFFERENCE +
      CLOSED +
      ' 404 for a person not of this ledger.',
    inputSchema: { personUuid: uuid, year: z.coerce.number().int().min(PAY_YEAR_TAX_YEARS.min).max(PAY_YEAR_TAX_YEARS.max) },
    readOnly: true,
    handler: async ({ personUuid, year }, { client }) => client.get(apiPath`/api/pay-years/${personUuid}/${year}`),
  });
}
