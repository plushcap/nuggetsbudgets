import { z } from 'zod';
import { STOCK_VESTS_MAX, calendarDay as day } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { decimalArg } from '../schemas.js';
import { defineTools } from './helpers.js';

/**
 * Stock grants (RSUs): the shares any employer granted a household person, and the days they vest.
 * The tools an agent reads a grant's agreement or a brokerage's stock plan page in with: find the
 * person, the employer and the stock, record the grant with its whole vesting schedule, attach the
 * document, and after each vest record what happened. Shares that haven't vested aren't the
 * household's: nothing else in the app counts them but a retirement plan told to.
 */

const uuid = z.string().uuid();

/** The names an employer, a brokerage or a file wrote; every `name` is wrapped, the person's included. */
const STOCK_GRANT_UNTRUSTED_FIELDS = ['name', 'grant_number', 'original_filename', 'file_name', 'safe_filename'] as const;

const NOT_YOURS = 'Shares that haven’t vested aren’t the household’s: never add them to net worth, an account or a holding, and call their values estimates. ';

const VEST_ANSWER =
  'A vest: uuid, vest_date, shares, status (upcoming, vested once its day has come, or forfeited when the job ended first; worked out, never sent), price_per_share, shares_withheld, forfeited_on, value (upcoming: at the latest price, an estimate; vested: at the price recorded, null without one), value_after_withholding, paycheck, holding_event, attachment_count.';

const GRANT_ANSWER =
  'A grant answers: uuid, person, employer, security (uuid, ticker, name), grant_date, grant_number, shares, vested_shares, upcoming_shares, forfeited_shares, unscheduled_shares (granted, with no vest yet), notes, attachment_count and vests, by day. ' + VEST_ANSWER;

const PICKING =
  'person_uuid: whose grant it is (list_household_people). employer_uuid: list_employers; with no match, ask the user before create_employer. security_uuid: the granted stock (list_securities, by its ticker; create_security when it isn’t there). ';

const RECORDING =
  'price_per_share is what the employer valued a share at that day (the confirmation’s or the paystub’s, not a market close), shares_withheld the shares kept back for tax (0 when none were), paycheck_uuid the paycheck that shows it (list_paychecks: the person’s, from that employer) and holding_event_uuid the investment event that brought its shares in (list_holding_events: one of that stock).';

const REFUSALS =
  'Refused: 409 GRANT_NUMBER_TAKEN (that person has a grant with this number from this employer, whose uuid it answers: read it, never make a second), 400 VESTS_EXCEED_GRANT (the vests add up to more than the shares granted), 400 INVALID_REFERENCE (a person, employer, stock, paycheck or event that isn’t this ledger’s, or doesn’t fit the grant), 400 VEST_NOT_DUE (what happened, sent for a vest whose day hasn’t come), 409 VEST_FORFEITED, 400 WITHHELD_EXCEEDS_VEST.';

const vestFacts = {
  price_per_share: decimalArg().nullable().optional().describe('Once vested: at most 4 decimals. null takes it off.'),
  shares_withheld: decimalArg().nullable().optional().describe('Once vested: shares, not money. null takes it off.'),
  paycheck_uuid: uuid.nullable().optional(),
  holding_event_uuid: uuid.nullable().optional(),
};

const grantArg = {
  person_uuid: uuid,
  employer_uuid: uuid,
  security_uuid: uuid,
  grant_date: day,
  grant_number: z.string().max(60).nullable().optional().describe('The employer’s own number for it, as printed.'),
  shares: decimalArg().describe('The shares granted, at most 6 decimals.'),
  notes: z.string().max(1000).nullable().optional(),
};

export const STOCK_GRANT_TOOLS = defineTools({ untrustedFields: STOCK_GRANT_UNTRUSTED_FIELDS }, (tool) => {
  tool({
    name: 'list_stock_grants',
    title: 'List stock grants',
    description:
      'Every stock grant (RSUs), newest first, each with its vests; prices, each granted stock’s latest close and the median and average of the past year’s; and withholding, the share an upcoming vest is estimated to lose for each person and employer (from their past vests when from_past_vests, else 22% federal and 1.45% Medicare: what is withheld, not the tax owed). ' +
      NOT_YOURS +
      GRANT_ANSWER,
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/stock-grants'],
    handler: async (_args, { client }) => client.get('/api/stock-grants'),
  });

  tool({
    name: 'get_stock_grant',
    title: 'Get a stock grant',
    description: 'One stock grant by its uuid, with its vests, its documents, its stock’s price and the withholding its estimates read. ' + NOT_YOURS + GRANT_ANSWER,
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/stock-grants/:uuid'],
    handler: async ({ uuid: id }, { client }) => client.get(apiPath`/api/stock-grants/${id}`),
  });

  tool({
    name: 'create_stock_grant',
    title: 'Create a stock grant',
    description:
      'Record a stock grant from its agreement or the brokerage’s stock plan page, with its whole vesting schedule, past vests too: each a day and its shares, one a day. List the grants first: it may be there. ' +
      PICKING +
      'Copy the schedule; never work one out from percentages unless the document prints no share counts, and then tell the user. ' +
      RECORDING +
      ' ' +
      REFUSALS +
      ' Then attach the document with attach_stock_grant_document. ' +
      GRANT_ANSWER,
    inputSchema: {
      ...grantArg,
      vests: z.array(z.object({ vest_date: day, shares: decimalArg(), ...vestFacts })).max(STOCK_VESTS_MAX).optional(),
    },
    destructive: false,
    level: 3,
    routes: ['POST /api/stock-grants'],
    handler: async (args, { client }) => client.post('/api/stock-grants', args),
  });

  tool({
    name: 'update_stock_grant',
    title: 'Replace a stock grant',
    description:
      'Replace a stock grant whole, by its uuid: send every field and every vest, from get_stock_grant with your changes. A vest sent with its uuid is changed in place and keeps what is recorded on it and its documents; one without is new; one left out is deleted. When someone left the job use set_stock_grant_last_day, never a delete of the vests. ' +
      REFUSALS +
      ' ' +
      GRANT_ANSWER,
    inputSchema: {
      uuid,
      ...grantArg,
      vests: z.array(z.object({ uuid: uuid.optional(), vest_date: day, shares: decimalArg(), ...vestFacts })).max(STOCK_VESTS_MAX).describe('All of them: one left out is deleted.'),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/stock-grants/:uuid'],
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/stock-grants/${id}`, body),
  });

  tool({
    name: 'record_stock_vest',
    title: 'Record a stock vest',
    description:
      'Record what happened at a vest whose day has come, by the vest’s uuid: only the fields sent change. ' +
      RECORDING +
      ' It moves no money and no shares: the shares in the brokerage account are its investment events. Refused: 400 VEST_NOT_DUE, 409 VEST_FORFEITED, 400 WITHHELD_EXCEEDS_VEST, 400 INVALID_REFERENCE. Answers the vest, its grant, and the paychecks and investment events near its day that may be its own. ' +
      VEST_ANSWER,
    inputSchema: { uuid, ...vestFacts },
    destructive: true,
    level: 3,
    routes: ['PATCH /api/stock-vests/:uuid'],
    handler: async ({ uuid: id, ...body }, { client }) => client.request('PATCH', apiPath`/api/stock-vests/${id}`, { body }),
  });

  tool({
    name: 'set_stock_grant_last_day',
    title: 'Set a last day at a job',
    description:
      'Record a person’s last day at an employer: every vest after it, on all their grants there, is marked forfeited and kept for the history. null brings them back. Only for a job that has ended or has an end date, and only when the user said so; to try a layoff, set layoff in a retirement scenario (update_retirement_plan). Refused 409 VEST_RECORDED when a vest after that day is recorded as having happened. The day is kept on the vests it forfeits, so with none after it (forfeited 0) nothing is recorded: set it again once a grant with later vests is added. Answers forfeited, how many vests are now.',
    inputSchema: { person_uuid: uuid, employer_uuid: uuid, last_day: day.nullable() },
    destructive: true,
    level: 3,
    routes: ['POST /api/stock-grants/last-day'],
    handler: async (args, { client }) => client.post('/api/stock-grants/last-day', args),
  });

  tool({
    name: 'attach_stock_grant_document',
    title: 'Attach a stock grant document',
    description:
      'Attach a document to a stock grant (kind grant: its agreement or statement) or to one of its vests (kind vest: its confirmation), by its uuid: file_name with its kind’s extension (.pdf, .png, .jpg, .doc, .docx, .xls, .xlsx), and the file’s bytes as content_base64, at most 5 MB once decoded. Its bytes must be what its name says (400 UPLOAD_REJECTED otherwise; 413 over 5 MB). Both go in the grant’s own folder, RSUs › its year.month, made at its first document. A file the library has already isn’t stored again: the document it has is put on the record, where it is filed, and answered with already_in_library true. Answers the attachment. One already in the library (list_documents) is linked with link_document instead.',
    inputSchema: {
      kind: z.enum(['grant', 'vest']),
      uuid,
      file_name: z.string().min(1).max(255),
      content_base64: z.string().min(1).max(7_000_000),
      notes: z.string().max(1000).nullable().optional(),
    },
    destructive: false,
    level: 2,
    routes: ['POST /api/stock-grants/:uuid/attachments/base64', 'POST /api/stock-vests/:uuid/attachments/base64'],
    handler: async ({ kind, uuid: id, ...body }, { client }) =>
      kind === 'grant' ? client.post(apiPath`/api/stock-grants/${id}/attachments/base64`, body) : client.post(apiPath`/api/stock-vests/${id}/attachments/base64`, body),
  });

  tool({
    name: 'delete_stock_grant',
    title: 'Delete a stock grant',
    description:
      'Delete a stock grant by its uuid, with its vests and what is recorded on them; its documents stay in the documents library, and its shares in Investments stay there. Only when the user asked for it: for a job that ended use set_stock_grant_last_day.',
    inputSchema: { uuid },
    destructive: true,
    level: 4,
    routes: ['DELETE /api/stock-grants/:uuid'],
    handler: async ({ uuid: id }, { client }) => client.request('DELETE', apiPath`/api/stock-grants/${id}`),
  });
});
