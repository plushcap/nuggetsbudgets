import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { DECIMAL_TEXT, DECIMAL_TEXT_MAX_LENGTH, W2_BOX12_CODES, W2_BOX12_CODE_MEANINGS, W2_LINES_MAX, w2ListQuery, queryString } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { booleanInput } from '../schemas.js';
import { registerTool, type ToolContext } from './helpers.js';

/**
 * W-2s: each employer's statement of a household person's pay and withholding for a tax year,
 * kept as its boxes (fixed fields, never paycheck categories). The tools an agent reads W-2s into
 * the ledger with, from the documents: find the person and the employer (by its EIN, then its
 * name), create the W-2 with its boxes and lines, attach the document, and replace the figures
 * when a W-2c corrects them. Re-running an import is safe: a W-2 already there is refused with
 * its uuid (W2_ALREADY_RECORDED).
 */

const DECIMAL_ARG_MESSAGE = 'must be a number, or a decimal number as text';
/** An amount: a number, or decimal text sent on unchanged (the backend reads it exactly). */
const decimalArg = () => z.union([z.number(), z.string().trim().max(DECIMAL_TEXT_MAX_LENGTH, DECIMAL_ARG_MESSAGE).regex(DECIMAL_TEXT, DECIMAL_ARG_MESSAGE)]);
const uuid = z.string().uuid();

/**
 * Text in the answers that people outside the household wrote: the employer's name, a box 14
 * label, a state ID number and a locality as printed, and a document's names (its stored name
 * carries the file's). Every `name` is wrapped, the person's included. (`notes` is wrapped
 * everywhere.)
 */
const W2_UNTRUSTED_FIELDS = ['name', 'label', 'employer_state_id', 'locality', 'original_filename', 'file_name', 'safe_filename'] as const;

/**
 * Each box 12 code with its meaning. A tool's amounts are in the ledger's currency, so no tool
 * writes a dollar sign before a figure; the IRS's thresholds (group-term life insurance over
 * $50,000) are in US dollars, and say so.
 */
const BOX12_CODES = W2_BOX12_CODES.map((code) => `${code} ${W2_BOX12_CODE_MEANINGS[code].replace(/\$(?=\d)/g, 'USD ')}`).join('; ');

const NEVER_SSN =
  'Never enter the employee’s Social Security number (box a), nor anywhere else (notes included), and not the employee’s name or address: the person (person_uuid) is the employee. The employer’s name and address are its employer record.';

const READING =
  'Read a W-2 into the fields: box b → employer_ein (as printed, 12-3456789); box 1 → wages; 2 → federal_income_tax; 3 → social_security_wages; 4 → social_security_tax; 5 → medicare_wages; 6 → medicare_tax; 7 → social_security_tips; 8 → allocated_tips; 10 → dependent_care_benefits; 11 → nonqualified_plans; box 13’s checkboxes → statutory_employee, retirement_plan, third_party_sick_pay (true when checked). Each amount as printed, never negative; a blank box is 0 (leave it out). Box 9 isn’t kept. ' +
  'lines, in the order printed: each box 12 entry is one { box: "box_12", code, amount } (code as printed, such as D for 401(k) deferrals, AA for Roth 401(k), W for HSA, DD for employer health coverage; the code field lists them all); each box 14 entry is one { box: "box_14", label exactly as printed ("CASDI", "UNION DUES"), amount }; each printed row of boxes 15-20 is one { box: "state_local", state (15, two letters), employer_state_id (15), state_wages (16), state_income_tax (17), local_wages (18), local_income_tax (19), locality (20) }, with a state or a locality or both, and only what the row shows. ' +
  NEVER_SSN;

const PICKING =
  'person_uuid: the employee, a household person (list_household_people); ask the user when the name doesn’t settle it. employer_uuid: list_employers shows each employer’s ein: match the W-2’s box b EIN first (or an earlier W-2’s employer_ein in list_w2s, whose employer it names), then its name (box c; a payroll company’s may differ from the employer record’s). With no match, ask the user before create_employer (give it the ein). ';

const SEQUENCE =
  'sequence: 1 (the default) for the employer’s W-2 of the year; 2 for a second one from the same employer for the same year (it issues one with more than four box 12 codes, or under a second EIN), and so on. ';

const CONFLICT =
  'Refused 409 W2_ALREADY_RECORDED, with the uuid of the W-2 already there, when that person, employer, tax_year and sequence are one: an earlier import made it. Read it with get_w2; if its figures differ from the document, replace them with update_w2 (that uuid), never create another, and tell the user what changed. ';

const CORRECTED =
  'A W-2c corrects a W-2: replace the original’s figures with update_w2, corrected: true, every box and line as they now stand (the W-2c’s corrected figures, and the original’s for what it leaves alone); never a second W-2. Attach the W-2c with attach_w2_document. ';

/** A closed pay year's refusal, for every write of a W-2's figures. */
const PAY_YEAR_CLOSED =
  '409 PAY_YEAR_CLOSED (with person_uuid and tax_year) when the W-2’s pay year (its person’s, its tax_year), or the one it would move to, is closed: don’t retry or work around it; tell the user which year is closed (a ledger admin can reopen it in the app).';

const REFUSALS =
  'Also refused: 400 INVALID_REFERENCE (a person or employer that isn’t this ledger’s, naming the field), 400 VALIDATION_ERROR (a field that isn’t what the W-2 prints), ' + PAY_YEAR_CLOSED;

const W2_ANSWER =
  'A W-2 answers: uuid, person (uuid, name), employer (uuid, name, ein: the record’s), tax_year, sequence, employer_ein (this W-2’s box b), corrected, the boxes (wages … nonqualified_plans), the box 13 flags, line_count, attachment_count, notes, lines (each with uuid, position and its box’s fields) and attachments.';

const lineArg = z.discriminatedUnion('box', [
  z.object({
    box: z.literal('box_12'),
    code: z.enum(W2_BOX12_CODES).describe(`The box 12 code as printed: ${BOX12_CODES}.`),
    amount: decimalArg().describe('As printed, never negative.'),
  }),
  z.object({
    box: z.literal('box_14'),
    label: z.string().min(1).max(100).describe('The employer’s own label, exactly as printed.'),
    amount: decimalArg().describe('As printed, never negative.'),
  }),
  z.object({
    box: z.literal('state_local'),
    state: z.string().max(2).nullable().optional().describe('Box 15: the state’s two-letter code.'),
    employer_state_id: z.string().max(30).nullable().optional().describe('Box 15: the employer’s state ID number, as printed.'),
    state_wages: decimalArg().nullable().optional().describe('Box 16.'),
    state_income_tax: decimalArg().nullable().optional().describe('Box 17.'),
    local_wages: decimalArg().nullable().optional().describe('Box 18.'),
    local_income_tax: decimalArg().nullable().optional().describe('Box 19.'),
    locality: z.string().max(60).nullable().optional().describe('Box 20: the locality’s name, as printed.'),
  }),
]);

const box = (n: number) => decimalArg().optional().describe(`Box ${n}, as printed; left out, 0.`);

const w2Arg = {
  person_uuid: uuid.describe('The employee: a household person (list_household_people).'),
  employer_uuid: uuid.describe('From list_employers, matched by its ein, then its name; or create_employer, once the user agrees.'),
  tax_year: z.coerce.number().int().min(1970).max(2100),
  employer_ein: z.string().max(10).nullable().optional().describe('Box b, as printed: 12-3456789.'),
  corrected: booleanInput.optional().describe('true for a W-2c’s corrected figures.'),
  wages: box(1),
  federal_income_tax: box(2),
  social_security_wages: box(3),
  social_security_tax: box(4),
  medicare_wages: box(5),
  medicare_tax: box(6),
  social_security_tips: box(7),
  allocated_tips: box(8),
  dependent_care_benefits: box(10),
  nonqualified_plans: box(11),
  statutory_employee: booleanInput.optional().describe('Box 13, checked.'),
  retirement_plan: booleanInput.optional().describe('Box 13, checked.'),
  third_party_sick_pay: booleanInput.optional().describe('Box 13, checked.'),
  notes: z.string().max(1000).nullable().optional(),
  lines: z.array(lineArg).max(W2_LINES_MAX).optional(),
};

export function registerW2Tools(server: McpServer, ctx: ToolContext): void {
  registerTool(server, ctx, {
    untrustedFields: W2_UNTRUSTED_FIELDS,
    name: 'list_w2s',
    title: 'List W-2s',
    description:
      'List W-2s, newest tax year first, then by person, employer and sequence, paged (page, limit up to 200), for a person (personUuid), an employer (employerUuid), a tax year (year) or a range (fromYear, toYear). Each has its boxes, its box 13 flags, employer_ein, corrected, line_count and attachment_count (not its lines: get_w2). Before importing W-2s, list a person’s to see which are there already.',
    inputSchema: {
      personUuid: uuid.optional(),
      employerUuid: uuid.optional(),
      year: z.coerce.number().int().min(1970).max(2100).optional(),
      fromYear: z.coerce.number().int().min(1970).max(2100).optional(),
      toYear: z.coerce.number().int().min(1970).max(2100).optional(),
      page: z.coerce.number().int().min(1).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
    },
    readOnly: true,
    handler: async (args, { client }) =>
      client.get(
        '/api/w2s',
        queryString(w2ListQuery, {
          person: args.personUuid,
          employer: args.employerUuid,
          year: args.year,
          from_year: args.fromYear,
          to_year: args.toYear,
          page: args.page,
          limit: args.limit,
        }),
      ),
  });

  registerTool(server, ctx, {
    untrustedFields: W2_UNTRUSTED_FIELDS,
    name: 'get_w2',
    title: 'Get a W-2',
    description: 'One W-2 by its uuid, with every line and its attached documents. ' + W2_ANSWER,
    inputSchema: { uuid },
    readOnly: true,
    handler: async ({ uuid: id }, { client }) => client.get(apiPath`/api/w2s/${id}`),
  });

  registerTool(server, ctx, {
    untrustedFields: W2_UNTRUSTED_FIELDS,
    name: 'create_w2',
    title: 'Create a W-2',
    description:
      'Record a W-2 from its document: a person’s from an employer for a tax year, its boxes and its lines. ' +
      PICKING +
      READING +
      ' ' +
      SEQUENCE +
      CONFLICT +
      CORRECTED +
      REFUSALS +
      ' Then attach the document with attach_w2_document. ' +
      W2_ANSWER,
    inputSchema: { ...w2Arg, sequence: z.coerce.number().int().min(1).max(99).optional() },
    destructive: false,
    handler: async (args, { client }) => client.post('/api/w2s', args),
  });

  registerTool(server, ctx, {
    untrustedFields: W2_UNTRUSTED_FIELDS,
    name: 'update_w2',
    title: 'Replace a W-2',
    description:
      'Replace a W-2 whole, by its uuid: every field and line (a box left out becomes 0, a line left out is gone), so send all of them, from get_w2 with your changes. ' +
      CORRECTED +
      READING +
      ' ' +
      SEQUENCE +
      'Refused 409 W2_ALREADY_RECORDED (with its uuid) when another W-2 has that person, employer, tax_year and sequence; 404 W2_NOT_FOUND. ' +
      REFUSALS +
      ' ' +
      W2_ANSWER,
    inputSchema: {
      uuid,
      ...w2Arg,
      sequence: z.coerce.number().int().min(1).max(99).optional().describe('Left out, the W-2 keeps its sequence.'),
    },
    destructive: true,
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/w2s/${id}`, body),
  });

  registerTool(server, ctx, {
    untrustedFields: W2_UNTRUSTED_FIELDS,
    name: 'delete_w2',
    title: 'Delete a W-2',
    description: 'Delete a W-2 by its uuid, with its lines and attached documents. Only when the user asked for it: a W-2c replaces figures with update_w2, never by a delete and a create. ' + PAY_YEAR_CLOSED,
    inputSchema: { uuid },
    destructive: true,
    handler: async ({ uuid: id }, { client }) => client.request('DELETE', apiPath`/api/w2s/${id}`),
  });

  registerTool(server, ctx, {
    untrustedFields: W2_UNTRUSTED_FIELDS,
    name: 'attach_w2_document',
    title: 'Attach a W-2 document',
    description:
      'Attach a document (the W-2, or the W-2c that corrected it) to a W-2: file_name with its kind’s extension (.pdf, .png, .jpg; .doc, .docx, .xls, .xlsx too), and the file’s bytes as content_base64, at most 5 MB once decoded. Its bytes must be what its name says (400 UPLOAD_REJECTED otherwise; 413 over 5 MB). Works in a closed pay year too. Answers the attachment.',
    inputSchema: {
      uuid,
      file_name: z.string().min(1).max(255),
      content_base64: z.string().min(1).max(7_000_000),
      notes: z.string().max(1000).nullable().optional(),
    },
    destructive: false,
    handler: async ({ uuid: id, ...body }, { client }) => client.post(apiPath`/api/w2s/${id}/attachments/base64`, body),
  });
}
