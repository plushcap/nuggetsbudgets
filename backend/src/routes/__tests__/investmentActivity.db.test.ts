import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  activityImportResultSchema,
  activityReportSchema,
  activityTypesSchema,
  answerProblem,
  costOfOwnershipResponseSchema,
  feesSummaryResponseSchema,
  transactionActivityResponseSchema,
  type ActivityImportInput,
  type ActivityImportResult,
  type ActivityReport,
  type ActivityTypes,
  type TransactionActivity,
} from '@nuggets/shared';
import type { z } from 'zod';
import { createActivityTypeRoutes } from '../activityTypes.js';
import { createInvestmentsRoutes } from '../investments.js';
import { createTransactionsRoutes } from '../transactions.js';
import { rejectMalformedIds as ids } from '../../middleware/routeParams.js';
import { answerError } from '../../utils/apiError.js';
import { withoutImportedSales } from '../../services/activity/report.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * What an investment account's transactions are, through the routes (services/activity): found, said
 * by a person, by their wording and by an imported file; named by the household; and counted in the
 * activity and fee reports. Made-up figures.
 */

type Ref = { id: number; uuid: string };

function parsed<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  expect(answerProblem(schema, body), JSON.stringify(body).slice(0, 500)).toBeNull();
  return schema.parse(body);
}
const refusal = (res: request.Response) => [res.status, res.body.code];
const missing = '01a00000-0000-7000-8000-000000000000';

describe('investment activity', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let brokerage: Ref;
  let plan: Ref;
  let checking: Ref;
  let otherPlan: Ref;

  const one = async (text: string, params: unknown[] = [], on = tenant) => (await on.pool.query(text, params)).rows[0] as Ref;
  const account = (name: string, type: string, treatment: string | null = null, on = tenant) =>
    one(`INSERT INTO accounts (name, type, account_type, account_group, tax_treatment) VALUES ($1, 'Asset', $2, 'other', $3) RETURNING id, uuid`, [name, type, treatment], on);
  const row = (on: Ref, date: string, amount: number, text: string, type = amount < 0 ? 'expense' : 'income', from = tenant) =>
    one(`INSERT INTO transactions (account_id, transaction_date, amount, description, import_description, type, status) VALUES ($1, $2, $3, $4, $5, $6, 'cleared') RETURNING id, uuid`, [on.id, date, amount, text, text, type], from);
  const activity = async (what: Ref): Promise<TransactionActivity | null> => {
    const res = await request(app).get(`/api/transactions/${what.uuid}`).expect(200);
    return parsed(transactionActivityResponseSchema, { activity: res.body.activity }).activity;
  };
  const say = (what: Ref, body: object) => request(app).put(`/api/transactions/${what.uuid}/activity`).send(body);
  const said = async (what: Ref, body: object): Promise<TransactionActivity | null> => {
    const res = await say(what, body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return parsed(transactionActivityResponseSchema, res.body).activity;
  };
  const listed = async (query: string): Promise<string[]> => (await request(app).get(`/api/transactions/paginated?limit=100&${query}`).expect(200)).body.transactions.map((t: Ref) => t.uuid).sort();
  const uuids = (...rows: Ref[]) => rows.map((r) => r.uuid).sort();
  const report = async (query = ''): Promise<ActivityReport> => parsed(activityReportSchema, (await request(app).get(`/api/investments/reports/activity?${query}`).expect(200)).body);
  const types = async (res: request.Test, status = 200): Promise<ActivityTypes> => parsed(activityTypesSchema, (await res.expect(status)).body);
  const balance = async (of: Ref) => Number((await tenant.pool.query('SELECT calculate_account_balance($1) AS balance', [of.id])).rows[0].balance);
  const load = async (body: ActivityImportInput): Promise<ActivityImportResult> => {
    const res = await request(app).post('/api/investments/activity/import').send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return parsed(activityImportResultSchema, res.body);
  };

  beforeAll(async () => {
    [tenant, other] = [await createTestTenant('activity'), await createTestTenant('activity other')];
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/activity-types', ids(createActivityTypeRoutes()));
    app.use('/api/investments', ids(createInvestmentsRoutes()));
    app.use('/api/transactions', ids(createTransactionsRoutes()));
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    [brokerage, plan, checking] = [await account('Brokerage', 'investment'), await account('Workplace plan', 'investment', 'traditional'), await account('Everyday', 'checking')];
    otherPlan = await account('Their plan', 'investment', 'traditional', other);
  });
  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('finds what a row is, and takes a person’s answer over it', async () => {
    const [fee, odd, spent] = [await row(brokerage, '2026-01-10', -3, 'Advisory Fee'), await row(brokerage, '2026-01-12', 40, 'XQ 4471'), await row(checking, '2026-01-12', -40, 'Monthly fee')];
    expect(await activity(fee)).toEqual({ kind: 'advisory_fee', type_uuid: null, name: 'Advisory fee', group: 'costs', set_by: 'found', amount: -3, sign_unusual: false, takes_source: false, details: [] });
    expect(await activity(odd)).toMatchObject({ kind: null, name: null, group: null, set_by: null });
    // Only investment accounts' rows have one.
    expect(await activity(spent)).toBeNull();
    expect(refusal(await say(spent, { kind: 'fee' }))).toEqual([409, 'ACTIVITY_NOT_TAKEN']);
    expect(refusal(await say({ id: 0, uuid: missing }, { kind: 'fee' }))).toEqual([404, 'NOT_FOUND']);
    // Worked out from shares sold, never said.
    expect((await say(odd, { kind: 'realized_gain' })).status).toBe(400);

    expect(await said(odd, { kind: 'contribution' })).toMatchObject({ kind: 'contribution', group: 'money_in', set_by: 'person' });
    expect(await listed('activity=contribution')).toEqual(uuids(odd));
    expect(await listed('activity=none')).toEqual([]);
    expect(await said(odd, { kind: null })).toMatchObject({ kind: null, set_by: null });
    expect(await listed('activity=none')).toEqual(uuids(odd));
    expect(await listed('activity=nonsense')).toEqual([]);
  });

  it('counts the right amount for a row whose bank sign is wrong, and leaves the transaction', async () => {
    const wrong = await row(plan, '2026-02-10', -500, 'contribution');
    expect(await activity(wrong)).toMatchObject({ kind: 'contribution', amount: -500, sign_unusual: true, takes_source: true });
    expect(await listed('activity=sign')).toEqual(uuids(wrong));
    const before = await balance(plan);
    expect(await said(wrong, { kind: 'contribution', source: 'employer_match', amount: 500 })).toMatchObject({ name: 'Employer match', amount: 500, sign_unusual: false, details: [{ source: 'employer_match', amount: 500 }] });
    expect(await balance(plan)).toBe(before);
    expect(await listed('activity=sign')).toEqual([]);
    // Only what is sent changes; all of it taken back leaves nothing.
    expect(await said(wrong, { kind: 'contribution', source: null })).toMatchObject({ name: 'Contribution', amount: 500 });
    expect(await said(wrong, { kind: null, amount: null })).toMatchObject({ set_by: 'found', amount: -500, details: [] });
    const inBrokerage = await row(brokerage, '2026-02-11', 5, 'contribution');
    expect(refusal(await say(inBrokerage, { kind: 'contribution', source: 'roth' }))).toEqual([409, 'ACTIVITY_SOURCE_NOT_TAKEN']);
  });

  it('remembers an answer for the account’s other rows with its wording', async () => {
    const rows = [await row(brokerage, '2026-03-02', -10, 'BUY 1.2 MADF'), await row(brokerage, '2026-03-09', -11, 'BUY 1.3 MADF'), await row(brokerage, '2026-03-16', 12, 'BUY 1.4 MADF')];
    const elsewhere = await row(plan, '2026-03-02', -10, 'BUY 1.2 MADF');
    expect(await said(rows[0]!, { kind: 'exchange', same_wording: true })).toMatchObject({ kind: 'exchange', set_by: 'person' });
    expect(await activity(rows[1]!)).toMatchObject({ kind: 'exchange', set_by: 'wording' });
    // Money the other way, and another account, are not it.
    expect(await activity(rows[2]!)).toMatchObject({ kind: 'purchase', set_by: 'found', sign_unusual: true });
    expect(await activity(elsewhere)).toMatchObject({ kind: 'purchase', set_by: 'found' });
    expect(await said(rows[1]!, { kind: null, same_wording: true })).toMatchObject({ kind: 'purchase', set_by: 'found' });
    expect(refusal(await say(await row(brokerage, '2026-03-20', 5, '12345'), { kind: 'interest', same_wording: true }))).toEqual([409, 'ACTIVITY_WORDING_EMPTY']);
  });

  it('keeps a household’s names and types, each under a built-in kind', async () => {
    const all = await types(request(app).get('/api/activity-types'));
    expect(all.kinds).toHaveLength(25);
    expect(all.kinds[0]).toEqual({ kind: 'contribution', group: 'money_in', name: 'Contribution', renamed: false, types: [] });

    const renamed = await types(request(app).put('/api/activity-types/kinds').send({ kind: 'fee', name: 'Bank charge' }));
    expect(renamed.kinds.find((kind) => kind.kind === 'fee')).toMatchObject({ name: 'Bank charge', renamed: true });
    const added = await types(request(app).post('/api/activity-types').send({ kind: 'plan_fee', name: 'Loan setup fee' }), 201);
    const own = added.kinds.find((kind) => kind.kind === 'plan_fee')!.types[0]!;
    expect(own).toMatchObject({ name: 'Loan setup fee', transactions: 0 });

    const charge = await row(plan, '2026-04-01', -25, 'MISC 77');
    expect(await said(charge, { kind: 'plan_fee', type_uuid: own.uuid })).toMatchObject({ kind: 'plan_fee', type_uuid: own.uuid, name: 'Loan setup fee', group: 'costs' });
    expect(await listed(`activity=${own.uuid}`)).toEqual(uuids(charge));
    expect(await listed('activity=plan_fee')).toEqual(uuids(charge));
    const theirs = await one(`INSERT INTO investment_activity_types (kind, name) VALUES ('fee', 'Theirs') RETURNING id, uuid`, [], other);
    for (const type_uuid of [own.uuid, theirs.uuid, missing]) expect(refusal(await say(charge, { kind: 'fee', type_uuid }))).toEqual([400, 'INVALID_REFERENCE']);

    for (const name of ['loan SETUP fee', 'Contribution', 'bank charge']) expect(refusal(await request(app).post('/api/activity-types').send({ kind: 'fee', name }))).toEqual([409, 'ACTIVITY_NAME_TAKEN']);
    expect(refusal(await request(app).put('/api/activity-types/kinds').send({ kind: 'bribe', name: 'x' }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(refusal(await request(app).put(`/api/activity-types/${missing}`).send({ name: 'x' }))).toEqual([404, 'ACTIVITY_TYPE_NOT_FOUND']);
    expect((await types(request(app).put(`/api/activity-types/${own.uuid}`).send({ name: 'Loan fee' }))).kinds.flatMap((kind) => kind.types)).toEqual([{ uuid: own.uuid, name: 'Loan fee', transactions: 1 }]);
    // Its transactions keep what it counted as.
    await types(request(app).delete(`/api/activity-types/${own.uuid}`));
    expect(await activity(charge)).toMatchObject({ kind: 'plan_fee', type_uuid: null, name: 'Plan fee', set_by: 'person' });
    expect((await types(request(app).put('/api/activity-types/kinds').send({ kind: 'fee', name: null }))).kinds.find((kind) => kind.kind === 'fee')).toMatchObject({ name: 'Fee', renamed: false });
  });

  it('counts fee transactions in the fee report, once each', async () => {
    const event = (date: string, amount: number) => one(`INSERT INTO holding_events (account_id, event_type, fee_type, event_date, total_amount) VALUES ($1, 'fee', 'advisory', $2, $3) RETURNING id, uuid`, [brokerage.id, date, amount]);
    await event('2026-01-08', 3); // the Advisory Fee transaction of January 10
    await event('2026-05-01', 7);
    await row(brokerage, '2026-05-20', -1.5, 'Fee');
    await row(brokerage, '2026-05-21', 0.5, 'Fee refund');
    const fees = parsed(feesSummaryResponseSchema, (await request(app).get(`/api/investments/reports/fees?account=${brokerage.uuid}`).expect(200)).body);
    expect(fees).toEqual({
      by_type: [
        { fee_type: 'advisory', total: 10, count: 2 },
        { fee_type: 'unspecified', total: 1, count: 2 },
      ],
      by_account: [{ account_uuid: brokerage.uuid, account_name: 'Brokerage', total: 11, count: 4 }],
      total: 11,
    });
    expect(parsed(costOfOwnershipResponseSchema, (await request(app).get(`/api/investments/reports/cost-of-ownership?account=${brokerage.uuid}`).expect(200)).body)).toMatchObject({ account_level_fees: 11, total_explicit_fees: 11 });
    expect((await request(app).get('/api/investments/reports/fees?start_date=2026-05-10&end_date=2026-05-20').expect(200)).body.total).toBe(1.5);
    // The activity report has the same costs: the one recorded by hand alone is on no transaction.
    const costs = (await report(`account=${brokerage.uuid}`)).rows.filter((r) => r.group === 'costs');
    expect(costs.find((r) => r.kind === 'advisory_fee')).toMatchObject({ count: 2, transactions: 1, amount: -10 });
    expect(costs.reduce((sum, r) => sum + r.amount, 0)).toBe(-11);
  });

  it('counts a reinvested gain, and a recorded sale beside an imported one, once', async () => {
    const funds = await account('Gains', 'investment');
    const [gain, bought] = [await row(funds, '2026-07-01', 300, 'MADE-UP FUND LONG TERM CAP GAIN REINVEST'), await row(funds, '2026-07-01', -300, 'MADE-UP FUND LONG TERM CAP GAIN REINVEST')];
    expect(await activity(gain)).toMatchObject({ kind: 'capital_gain_distribution' });
    expect(await activity(bought)).toMatchObject({ kind: 'dividend_reinvestment', sign_unusual: false });
    const security = await one(`INSERT INTO securities (ticker, name, security_type) VALUES ('MDUP', 'Made-up fund', 'mutual_fund') RETURNING id, uuid`);
    for (const [date, made] of [['2026-06-12', 2000], ['2026-06-20', 45]] as const) {
      const buy = await one(`INSERT INTO holding_events (account_id, security_id, event_type, event_date, shares, total_amount) VALUES ($1, $2, 'buy', '2026-01-02', 1, 10) RETURNING id, uuid`, [funds.id, security.id]);
      const sell = await one(`INSERT INTO holding_events (account_id, security_id, event_type, event_date, shares, total_amount) VALUES ($1, $2, 'sell', $3, 1, 10) RETURNING id, uuid`, [funds.id, security.id, date]);
      const lot = await one(`INSERT INTO tax_lots (account_id, security_id, created_by_event_id, acquisition_date, holding_period_start, shares_original, shares_remaining, cost_basis_per_share, total_cost_basis) VALUES ($1, $2, $3, '2026-01-02', '2026-01-02', 1, 0, 10, 10) RETURNING id, uuid`, [funds.id, security.id, buy.id]);
      await tenant.pool.query(`INSERT INTO lot_consumptions (tax_lot_id, sell_event_id, shares_consumed, basis_consumed, proceeds, realized_gain_loss, holding_period_days, is_long_term) VALUES ($1, $2, 1, 10, 10, $3, 100, false)`, [lot.id, sell.id, made]);
    }
    const imported = (date: string, amount: number) => tenant.pool.query(`INSERT INTO investment_activity_details (account_id, record_date, record_kind, amount) VALUES ($1, $2, 'realized_gain', $3)`, [funds.id, date, amount]);
    await imported('2026-06-10', 3); // another sale, two days before
    await imported('2026-06-19', 45); // the recorded one
    expect((await report(`account=${funds.uuid}`)).rows.filter((r) => r.kind === 'realized_gain')).toMatchObject([{ count: 3, transactions: 0, amount: 2048 }]);
  });

  it('takes each imported gain for one recorded sale, by itself or as its day by source', () => {
    const record = (is_sale: boolean, date: string, amount: string, investment: string | null = null) => ({ account_id: 1, date, kind: 'realized_gain', amount, investment, is_sale });
    const left = (...records: ReturnType<typeof record>[]) => withoutImportedSales(records).map((r) => [r.is_sale, r.amount]);
    expect(left(record(true, '2026-06-12', '45.00'), record(true, '2026-06-12', '45.00'), record(false, '2026-06-12', '45.00'))).toEqual([[true, '45.00'], [false, '45.00']]);
    expect(left(record(true, '2026-06-12', '100.00'), record(false, '2026-06-11', '40.00'), record(false, '2026-06-11', '60.00'))).toEqual([[false, '40.00'], [false, '60.00']]);
    // Two funds' sales of a day, each by source; and each gain for the earliest sale it fits.
    const [a, b] = ['MADE-UP A', 'MADE-UP B'];
    expect(left(record(true, '2026-06-12', '100.00'), record(true, '2026-06-12', '30.00'), record(false, '2026-06-12', '40.00', a), record(false, '2026-06-12', '60.00', a), record(false, '2026-06-12', '10.00', b), record(false, '2026-06-12', '20.00', b))).toHaveLength(4);
    expect(left(record(true, '2026-09-12', '45.00'), record(true, '2026-09-08', '45.00'), record(false, '2026-09-09', '45.00'), record(false, '2026-09-05', '45.00'))).toHaveLength(2);
    expect(left(record(true, '2026-06-20', '45.00'), record(false, '2026-06-12', '45.00'))).toHaveLength(2);
  });

  it('calls a dividend one whatever its tax type, as the dividends found do', async () => {
    const funds = await account('Funds', 'investment');
    const [paid, bought, back] = [await row(funds, '2026-07-01', 12, 'DIVIDEND RECEIVED'), await row(funds, '2026-07-01', -12, 'DIVIDEND RECEIVED'), await row(funds, '2026-07-20', 9, 'DIVIDEND RECEIVED CORRECTED')];
    // Taken back, or its purchase: a person is asked.
    expect(await activity(paid)).toMatchObject({ kind: null });
    expect(await activity(back)).toMatchObject({ kind: null });
    await tenant.pool.query(`INSERT INTO transaction_activities (transaction_id, kind) VALUES ($1, 'dividend')`, [paid.id]);
    expect(await activity(bought)).toMatchObject({ kind: 'dividend_reinvestment' });
    await tenant.pool.query(`INSERT INTO transaction_tax_types (transaction_id, tax_type) VALUES ($1, 'none')`, [paid.id]);
    expect(await activity(paid)).toMatchObject({ kind: 'dividend' });
    expect(await activity(bought)).toMatchObject({ kind: 'dividend_reinvestment' });
  });

  describe('the import', () => {
    let target: Ref;
    let bank: Ref[];
    const base = (date: string, amount: number, rest: Partial<ActivityImportInput['rows'][number]> = {}): ActivityImportInput['rows'][number] => ({ date, kind: 'contribution', source: 'pre_tax', investment: 'MADE-UP TARGET 2050', shares: String(Math.abs(amount) / 10), amount, ...rest });
    let file: ActivityImportInput;

    beforeAll(async () => {
      target = await account('Imported plan', 'investment', 'traditional');
      bank = [
        await row(target, '2026-06-03', 150, 'contribution'), // the 100 and the 50 of June 1
        await row(target, '2026-06-17', -70, 'contribution'), // with the wrong sign
        await row(target, '2026-06-19', 33, 'contribution'), // nobody's
        await row(target, '2026-06-20', 5, 'adjust', 'balance adjustment'),
      ];
      file = {
        account_uuid: target.uuid,
        rows: [
          base('2026-05-01', 1000, { kind: 'opening_balance' }),
          base('2026-06-01', 100),
          base('2026-06-01', 50, { source: 'employer_match' }),
          base('2026-06-15', 70),
          base('2026-05-04', 20),
          base('2026-05-04', 20),
          base('2026-05-05', -2.5, { kind: 'plan_fee', source: null, shares: null }),
          base('2026-05-06', 0, { kind: 'stock_split', shares: 19 }),
        ],
      };
    });

    it('says what it would do, and does nothing, on a dry run', async () => {
      const before = await balance(target);
      const answer = await load({ ...file, dry_run: true });
      expect(answer.rows.map((r) => r.result)).toEqual(['recorded', 'matched', 'matched', 'matched', 'added', 'added', 'added', 'recorded']);
      expect(answer.rows[1]!.transaction).toEqual({ uuid: bank[0]!.uuid, date: '2026-06-03', amount: 150, description: 'contribution' });
      expect(answer.rows[3]!.transaction?.uuid).toBe(bank[1]!.uuid);
      expect(answer).toMatchObject({ dry_run: true, counts: { matched: 3, added: 3, recorded: 2, skipped: 0 }, added_amount: 37.5, adjusted_amount: -37.5 });
      expect(answer.unmatched.map((t) => t.uuid)).toEqual([bank[2]!.uuid]);
      expect(await balance(target)).toBe(before);
      expect((await tenant.pool.query('SELECT 1 FROM investment_activity_details WHERE account_id = $1', [target.id])).rowCount).toBe(0);
    });

    it('adds the rows that are missing, gives the bank’s their details, and keeps the balance', async () => {
      const before = await balance(target);
      expect((await load(file)).counts).toEqual({ matched: 3, added: 3, recorded: 2, skipped: 0 });
      expect(await balance(target)).toBe(before);
      expect(await activity(bank[0]!)).toMatchObject({
        kind: 'contribution',
        name: 'Contribution',
        amount: 150,
        details: [
          { source: 'pre_tax', investment: 'MADE-UP TARGET 2050', shares: 10, amount: 100 },
          { source: 'employer_match', shares: 5, amount: 50 },
        ],
      });
      // The bank's own amount stays; the reports count the file's.
      expect(await activity(bank[1]!)).toMatchObject({ amount: 70, sign_unusual: false });
      const { rows: added } = await tenant.pool.query(`SELECT type, amount, review_status, budget_period_id FROM transactions WHERE account_id = $1 AND id > $2 ORDER BY transaction_date, type DESC, id`, [target.id, bank[3]!.id]);
      expect(added).toEqual([
        { type: 'transfer', amount: '20.00', review_status: 'reviewed', budget_period_id: null },
        { type: 'transfer', amount: '20.00', review_status: 'reviewed', budget_period_id: null },
        { type: 'balance adjustment', amount: '-20.00', review_status: 'reviewed', budget_period_id: null },
        { type: 'balance adjustment', amount: '-20.00', review_status: 'reviewed', budget_period_id: null },
        { type: 'expense', amount: '-2.50', review_status: 'reviewed', budget_period_id: null },
        { type: 'balance adjustment', amount: '2.50', review_status: 'reviewed', budget_period_id: null },
      ]);
      expect(refusal(await say(bank[0]!, { kind: 'contribution', source: 'roth' }))).toEqual([409, 'ACTIVITY_HAS_DETAILS']);
      expect(await said(bank[0]!, { kind: 'rollover' })).toMatchObject({ kind: 'rollover', amount: 150 });
      await said(bank[0]!, { kind: 'contribution' });
    });

    it('adds nothing when the same file comes again', async () => {
      const count = async () => Number((await tenant.pool.query('SELECT count(*) FROM transactions WHERE account_id = $1', [target.id])).rows[0].count);
      const before = await count();
      expect(await load(file)).toMatchObject({ counts: { matched: 0, added: 0, recorded: 0, skipped: 8 }, added_amount: 0, adjusted_amount: 0 });
      expect(await count()).toBe(before);
    });

    it('leaves the balance as it is when an added row is deleted, and adds it again beside a new adjustment', async () => {
      const before = await balance(target);
      const contribution = await one(`SELECT id, uuid FROM transactions WHERE account_id = $1 AND amount = 20 ORDER BY id LIMIT 1`, [target.id]);
      await request(app).delete(`/api/transactions/${contribution.uuid}`).expect(200);
      expect(await balance(target)).toBe(before);
      expect(await load(file)).toMatchObject({ counts: { matched: 0, added: 1, recorded: 0, skipped: 7 }, adjusted_amount: -20 });
      expect(await balance(target)).toBe(before);
    });

    it('gives a row it added to the bank’s once the bank posts it, on the next import', async () => {
      const early = await account('Imported early', 'investment', 'traditional');
      const payday = { account_uuid: early.uuid, rows: [base('2026-08-03', 100), base('2026-08-03', 50, { source: 'employer_match' }), base('2026-08-03', -1, { kind: 'plan_fee', source: null })] };
      expect((await load(payday)).counts).toMatchObject({ added: 3 });
      const posted = await row(early, '2026-08-05', 150, 'contribution');
      expect((await load({ ...payday, dry_run: true })).counts).toEqual({ matched: 2, added: 0, recorded: 0, skipped: 1 });
      expect((await load(payday)).counts).toEqual({ matched: 2, added: 0, recorded: 0, skipped: 1 });
      expect(await activity(posted)).toMatchObject({ amount: 150, details: [{ source: 'pre_tax' }, { source: 'employer_match' }] });
      const money = (await report(`account=${early.uuid}`)).rows.filter((r) => r.group === 'money_in');
      expect(money.reduce((sum, r) => sum + r.amount, 0)).toBe(150);
      expect(await balance(early)).toBe(150);
      expect((await load(payday)).counts).toEqual({ matched: 0, added: 0, recorded: 0, skipped: 3 });
    });

    describe('changed after it', () => {
      const newest = (on: Ref, amount: number, type = 'transfer') => one(`SELECT id, uuid FROM transactions WHERE account_id = $1 AND amount = $2 AND type = $3 ORDER BY id DESC LIMIT 1`, [on.id, amount, type]);
      const balanceOn = async (of: Ref, date: string) => Number((await tenant.pool.query('SELECT calculate_account_balance_as_of($1, $2) AS balance', [of.id, date])).rows[0].balance);
      const exchange = (date: string) => [base(date, 100, { kind: 'exchange' }), base(date, -100, { kind: 'exchange' })];

      it('keeps the balance on every day when a row is edited or deleted, one whose day adds up to 0 too', async () => {
        const edited = await account('Edited', 'investment', 'traditional');
        await load({ account_uuid: edited.uuid, rows: [...exchange('2026-03-02'), base('2026-03-02', 25)] });
        const [inward, contribution] = [await newest(edited, 100), await newest(edited, 25)];
        await request(app).delete(`/api/transactions/${inward.uuid}`).expect(200);
        expect(await balance(edited)).toBe(0);
        await request(app).put(`/api/transactions/${contribution.uuid}`).send({ transaction_date: '2026-03-20' }).expect(200);
        expect(await balanceOn(edited, '2026-03-10')).toBe(0);
        await request(app).put(`/api/transactions/${contribution.uuid}`).send({ amount: 40 }).expect(200);
        expect([await balanceOn(edited, '2026-03-19'), await balanceOn(edited, '2026-03-20'), await balance(edited)]).toEqual([0, 0, 0]);
        const beside = await newest(edited, -40, 'balance adjustment');
        expect(refusal(await request(app).post(`/api/transactions/${beside.uuid}/split`).send({ splits: [{ amount: -30 }, { amount: -10 }] }))).toEqual([409, 'ACTIVITY_OFFSET_SPLIT_REFUSED']);
        await request(app).post(`/api/transactions/${contribution.uuid}/split`).send({ splits: [{ amount: 30 }, { amount: 10 }] }).expect(200);
        await request(app).delete(`/api/transactions/${contribution.uuid}`).expect(200);
        expect(await balance(edited)).toBe(0);
      });

      it('leaves both rows, and says which to delete, when a person has used the one it added', async () => {
        const used = await account('Used', 'investment', 'traditional');
        const amounts = [25, 35, 45, 55, 65];
        const body = { account_uuid: used.uuid, rows: [...amounts.map((amount, at) => base(`2026-03-0${at + 1}`, amount)), base('2026-05-01', 75), base('2026-05-01', 85, { source: 'roth' })] };
        await load(body);
        const added = new Map(await Promise.all([...amounts, 75].map(async (amount) => [amount, await newest(used, amount)] as const)));
        const edit = (amount: number, change: object) => request(app).put(`/api/transactions/${added.get(amount)!.uuid}`).send(change).expect(200);
        await edit(25, { notes: 'mine' });
        await said(added.get(35)!, { kind: 'rollover' });
        await edit(45, { description: 'My bonus' });
        await edit(55, { status: 'reconciled' });
        await edit(75, { notes: 'half of the bank’s' });
        for (const [at, amount] of amounts.entries()) await row(used, `2026-03-0${at + 2}`, amount, 'contribution');
        await row(used, '2026-05-02', 160, 'contribution');
        const answer = await load(body);
        expect(answer.counts).toEqual({ matched: 1, added: 0, recorded: 0, skipped: 6 });
        expect(answer.unmatched).toEqual([]);
        const roth = await newest(used, 85);
        expect(answer.counted_twice.map((t) => t.uuid).sort()).toEqual(uuids(...[25, 35, 45, 55, 75].map((amount) => added.get(amount)!), roth));
        const before = await balance(used);
        for (const { uuid } of answer.counted_twice) await request(app).delete(`/api/transactions/${uuid}`).expect(200);
        expect(await balance(used)).toBe(before);
        expect((await load(body)).counts).toEqual({ matched: 6, added: 0, recorded: 0, skipped: 1 });
      });

      it('replaces a row its month’s new budget period took in, but none of a closed one', async () => {
        const filed = await account('Filed', 'investment', 'traditional');
        const body = { account_uuid: filed.uuid, rows: [base('2024-05-02', 100)] };
        await load(body);
        const period = await one(`INSERT INTO budget_period (name, month, month_number, year, start_date, end_date) VALUES ('May 2024', 'May', 5, 2024, '2024-05-01', '2024-05-31') RETURNING id, uuid`);
        await tenant.pool.query('UPDATE transactions SET budget_period_id = $1 WHERE account_id = $2', [period.id, filed.id]);
        await row(filed, '2024-05-03', 100, 'contribution');
        expect((await load({ ...body, dry_run: true })).counts.matched).toBe(1);
        await tenant.pool.query('UPDATE budget_period SET closed_at = now() WHERE id = $1', [period.id]);
        expect(await load(body)).toMatchObject({ counts: { matched: 0, skipped: 1 }, counted_twice: [{ amount: 100 }] });
      });

      it('sees an edit, and a delete of the bank’s row, made while it runs', async () => {
        const busy = await account('Busy', 'investment', 'traditional');
        for (let round = 0; round < 6; round += 1) {
          const body = { account_uuid: busy.uuid, rows: [base(`2025-0${round + 1}-02`, 100 + round), base(`2025-0${round + 1}-02`, 200 + round)] };
          await load(body);
          const added = await newest(busy, 100 + round);
          await row(busy, `2025-0${round + 1}-03`, 100 + round, 'contribution');
          const gone = await row(busy, `2025-0${round + 1}-03`, 200 + round, 'contribution');
          const [edited, removed, imported] = await Promise.all([
            request(app).put(`/api/transactions/${added.uuid}`).send({ notes: 'mine' }),
            request(app).delete(`/api/transactions/${gone.uuid}`),
            request(app).post('/api/investments/activity/import').send(body),
          ]);
          for (const res of [edited, removed, imported]) expect([200, 404, 409], JSON.stringify(res.body)).toContain(res.status);
          if (edited.status === 200) expect((await request(app).get(`/api/transactions/${added.uuid}`)).body.notes).toBe('mine');
        }
      });

      it('matches a day of many rows by source, not by chance', async () => {
        const many = await account('Many funds', 'investment', 'traditional');
        const sources = ['pre_tax', 'roth', 'employer_match'] as const;
        const rows = sources.flatMap((source, s) => [1, 2, 3, 4, 5].map((n) => base('2026-03-02', 37 * s + n, { source, investment: `MADE-UP FUND ${n}` })));
        for (const amount of [15, 200, 385]) await row(many, '2026-03-03', amount, 'contribution');
        expect((await load({ account_uuid: many.uuid, rows })).counts).toEqual({ matched: 15, added: 0, recorded: 0, skipped: 0 });
        const [line] = (await report(`account=${many.uuid}`)).rows.filter((r) => r.source === 'roth');
        expect(line).toMatchObject({ count: 5, transactions: 1, amount: 200 });
      });

      it('takes the largest amounts, and refuses text that can’t be saved', async () => {
        const large = await account('Large', 'investment', 'traditional');
        const rows = [base('2026-03-02', 9999999999.99, { shares: null }), base('2026-03-02', 9999999999.98, { shares: null })];
        expect((await load({ account_uuid: large.uuid, rows })).counts.added).toBe(2);
        expect(await balance(large)).toBe(0);
        const res = await request(app).post('/api/investments/activity/import').send({ account_uuid: large.uuid, dry_run: true, rows: [base('2026-03-02', 1, { description: 'a\0b' })] });
        expect(refusal(res)).toEqual([400, 'VALIDATION_ERROR']);
      });
    });

    it('reports it by type, source and year, with the shares it adds up to', async () => {
      const { rows, shares } = await report(`account=${target.uuid}`);
      const of = (kind: string | null, source: string | null = null) => rows.find((r) => r.kind === kind && r.source === source);
      expect(of('contribution', 'pre_tax')).toMatchObject({ account_name: 'Imported plan', year: 2026, name: 'Contribution', group: 'money_in', count: 4, amount: 210 });
      expect(of('contribution', 'employer_match')).toMatchObject({ name: 'Employer match', count: 1, amount: 50 });
      expect(of('contribution')).toMatchObject({ count: 1, amount: 33 });
      expect(of('plan_fee')).toMatchObject({ group: 'costs', amount: -2.5 });
      expect(of('opening_balance', 'pre_tax')).toMatchObject({ transactions: 0, amount: 1000 });
      expect(of('balance_adjustment')).toMatchObject({ count: 4, transactions: 4, amount: -32.5 });
      expect(shares.map((s) => [s.source, s.shares])).toEqual([['employer_match', 5], ['pre_tax', 140]]);
      expect((await report(`account=${target.uuid}&start_date=2026-06-01&end_date=2026-06-30`)).rows.some((r) => r.kind === 'plan_fee')).toBe(false);
    });

    it('takes no file for an account that isn’t an investment one here, or a row it can’t read', async () => {
      for (const account_uuid of [checking.uuid, otherPlan.uuid, missing]) expect(refusal(await request(app).post('/api/investments/activity/import').send({ ...file, account_uuid }))).toEqual([404, 'ACCOUNT_NOT_FOUND']);
      for (const bad of [{ date: '2026-02-30' }, { kind: 'gift' }, { source: 'pocket' }, { amount: 1.234 }, { shares: '1.2345678' }]) {
        expect((await request(app).post('/api/investments/activity/import').send({ ...file, rows: [{ ...base('2026-06-01', 1), ...bad }] })).status, JSON.stringify(bad)).toBe(400);
      }
      expect((await request(app).post('/api/investments/activity/import').send({ ...file, rows: [] })).status).toBe(400);
    });
  });
});
