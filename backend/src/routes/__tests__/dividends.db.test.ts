import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { answerProblem, dividendHistoryResponseSchema, dividendYearSchema, transactionTaxTypeResponseSchema, type DividendYear, type TransactionTaxTypeResponse } from '@nuggets/shared';
import type { z } from 'zod';
import { createDividendRoutes } from '../dividends.js';
import { createTransactionsRoutes } from '../transactions.js';
import { rejectMalformedIds as ids } from '../../middleware/routeParams.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { withTenant } from '../../db/withTenant.js';
import { dividendHistory } from '../../services/dividends/dividendYear.js';
import { loadWeekSummary } from '../../services/notifications/facts.js';
import { MoneyFlowService } from '../../services/reports/MoneyFlowService.js';
import { SankeyReportService } from '../../services/reports/SankeyReportService.js';
import { spendingByMerchant } from '../../services/reports/merchantRanking.js';
import { SecurityService } from '../../services/investments/SecurityService.js';
import { recordedLines } from '../../services/taxFilings/records.js';

/**
 * Dividends found in imported transactions, through their routes (services/dividends): paired with
 * their purchases, asked about, answered, replaced by a 1099-DIV and counted in the tax estimate's
 * lines, once each and in taxable accounts only. Made-up figures.
 */

type Ref = { id: number; uuid: string };

function parsed<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  expect(answerProblem(schema, body), JSON.stringify(body).slice(0, 500)).toBeNull();
  return schema.parse(body);
}
const refusal = (res: request.Response) => [res.status, res.body.code];
const missing = '01a00000-0000-7000-8000-000000000000';

describe('dividends', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let brokerage: Ref;
  let roth: Ref;
  let checking: Ref;
  let fund: Ref;
  let cashFund: Ref;
  let stock: Ref;
  let paid: Ref;
  let bought: Ref;
  let cash: Ref[];

  const one = async (text: string, params: unknown[] = [], on = tenant) => (await on.pool.query(text, params)).rows[0] as Ref;
  const account = (name: string, type: string, treatment: string | null = null, on = tenant) =>
    one(`INSERT INTO accounts (name, type, account_type, account_group, tax_treatment) VALUES ($1, 'Asset', $2, 'other', $3) RETURNING id, uuid`, [name, type, treatment], on);
  const row = (on: Ref, date: string, amount: number, text: string, importText: string | null = text) =>
    one(`INSERT INTO transactions (account_id, transaction_date, amount, description, import_description, type, status) VALUES ($1, $2, $3, $4, $5, $6, 'cleared') RETURNING id, uuid`, [on.id, date, amount, text, importText, amount < 0 ? 'expense' : 'income']);
  const holds = (on: Ref, what: Ref) =>
    one(`INSERT INTO holding_events (account_id, security_id, event_type, event_date, shares, price_per_share, total_amount) VALUES ($1, $2, 'transfer_in', '2025-01-02', 10, 10, 100) RETURNING id, uuid`, [on.id, what.id]);
  const year = async (of = 2026): Promise<DividendYear> => parsed(dividendYearSchema, (await request(app).get(`/api/dividends/${of}`).expect(200)).body);
  const setType = async (what: Ref, body: object): Promise<TransactionTaxTypeResponse> => {
    const res = await request(app).put(`/api/transactions/${what.uuid}/tax-type`).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return parsed(transactionTaxTypeResponseSchema, res.body);
  };
  const lines = (of = 2026) => withTenant(tenant.tenantId, () => recordedLines(of, '2026-12-26'));
  const listed = async (query: string): Promise<string[]> => (await request(app).get(`/api/transactions/paginated?${query}`).expect(200)).body.transactions.map((t: Ref) => t.uuid).sort();
  const uuids = (...rows: Ref[]) => rows.map((r) => r.uuid).sort();

  beforeAll(async () => {
    tenant = await createTestTenant('dividends');
    other = await createTestTenant('dividends other');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/dividends', ids(createDividendRoutes()));
    app.use('/api/transactions', ids(createTransactionsRoutes()));
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));

    [brokerage, roth, checking] = [await account('Brokerage', 'investment'), await account('Roth', 'investment', 'roth'), await account('Everyday', 'checking')];
    fund = await one(`INSERT INTO securities (ticker, name, security_type) VALUES ('MADF', 'Made-up Broad Market ETF', 'etf') RETURNING id, uuid`);
    cashFund = await one(`INSERT INTO securities (ticker, name, security_type) VALUES ('MADC', 'Made-up Inflation Bond ETF', 'etf') RETURNING id, uuid`);
    stock = await one(`INSERT INTO securities (ticker, name, security_type) VALUES ('MADS', 'Made-up Works Inc', 'stock') RETURNING id, uuid`);
    for (const [on, what] of [[brokerage, fund], [brokerage, cashFund], [brokerage, stock], [roth, fund]] as const) await holds(on, what);

    // Reinvested: the two rows of a day. The person edited one's description; the bank's words count.
    paid = await row(brokerage, '2026-03-20', 40.01, 'Quarterly payout', 'MADE-UP BROAD MARKET ETF');
    bought = await row(brokerage, '2026-03-20', -40.01, 'MADE-UP BROAD MARKET ETF');
    await row(brokerage, '2025-12-20', 30, 'MADE-UP BROAD MARKET ETF');
    await row(brokerage, '2025-12-20', -30, 'MADE-UP BROAD MARKET ETF');
    // Paid in cash: only maybe a dividend.
    cash = [await row(brokerage, '2026-02-05', 12.5, 'MADE-UP INFLATION BOND ETF'), await row(brokerage, '2026-04-05', 14, 'MADE-UP INFLATION BOND ETF')];
    await row(brokerage, '2026-05-10', 5, 'MADE-UP WORKS INC DIVIDEND');
    await row(roth, '2026-03-20', 100, 'MADE-UP BROAD MARKET ETF');
    await row(roth, '2026-03-20', -100, 'MADE-UP BROAD MARKET ETF');
    await row(roth, '2025-12-20', 80, 'MADE-UP BROAD MARKET ETF');
    await row(roth, '2025-12-20', -80, 'MADE-UP BROAD MARKET ETF');
    // The same words elsewhere are no dividend.
    await row(checking, '2026-03-21', 9, 'DIVIDEND');
  });
  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('finds a year’s dividends by account and by fund, and asks about the rest', async () => {
    const answer = await year();
    expect(answer.counted).toEqual({ ordinary_dividends: 45.01, qualified_dividends: 5, capital_gain_distributions: 0 });
    expect(answer.accounts).toEqual([
      { uuid: brokerage.uuid, name: 'Brokerage', taxable: true, payments: 2, found: { ordinary_dividends: 45.01, qualified_dividends: 5, reinvested: 40.01 }, statement: null },
      { uuid: roth.uuid, name: 'Roth', taxable: false, payments: 1, found: { ordinary_dividends: 100, qualified_dividends: 0, reinvested: 100 }, statement: null },
    ]);
    // The retirement account's isn't taxed, so the funds leave it out.
    expect(answer.funds).toEqual([
      { security: { uuid: fund.uuid, ticker: 'MADF', name: 'Made-up Broad Market ETF' }, ordinary_dividends: 40.01, qualified_dividends: 0, qualified_percent: null, counted_percent: 0 },
      { security: { uuid: stock.uuid, ticker: 'MADS', name: 'Made-up Works Inc' }, ordinary_dividends: 5, qualified_dividends: 5, qualified_percent: null, counted_percent: 100 },
    ]);
    // One question for the name, by its largest payment.
    expect(answer.questions).toEqual([
      { kind: 'dividend', transaction_uuid: cash[1]!.uuid, account_uuid: brokerage.uuid, account_name: 'Brokerage', name: 'MADE-UP INFLATION BOND ETF', date: '2026-04-05', amount: 14, count: 2, security: { uuid: cashFund.uuid, ticker: 'MADC', name: 'Made-up Inflation Bond ETF' } },
    ]);
    expect((await year(2025)).counted.ordinary_dividends).toBe(30);
    expect(await year(2020)).toMatchObject({
      counted: { ordinary_dividends: 0 },
      // A taxable account is there for its 1099-DIV with nothing found.
      accounts: [{ name: 'Brokerage', payments: 0, statement: null }],
      funds: [],
      questions: [],
    });
    for (const wrong of ['1969', '2101', 'soon', '02026']) expect(refusal(await request(app).get(`/api/dividends/${wrong}`))).toEqual([400, 'INVALID_YEAR']);
  });

  it('shows them on the transactions, and filters by them', async () => {
    const detail = async (what: Ref) => (await request(app).get(`/api/transactions/${what.uuid}`).expect(200)).body;
    expect(await detail(paid)).toMatchObject({ tax_type: 'dividend', tax_type_source: 'found', dividend_pair_uuid: bought.uuid, dividend_ticker: 'MADF', dividend_security_uuid: fund.uuid, tax_type_options: ['dividend', 'interest', 'none'] });
    expect(await detail(bought)).toMatchObject({ tax_type: null, dividend_pair_uuid: paid.uuid, dividend_ticker: 'MADF', tax_type_options: [] });
    expect(await detail(cash[0]!)).toMatchObject({ tax_type: null, tax_type_unsure: true, tax_type_options: ['dividend', 'interest', 'none'] });
    expect(await listed('tax_type=unsure')).toEqual(uuids(...cash));
    expect((await listed('tax_type=dividend&limit=50')).length).toBe(5);
    expect(await listed('tax_type=dividend&startDate=2026-03-01&endDate=2026-04-30')).toContain(paid.uuid);
    expect(await listed('tax_type=wages')).toEqual([]);
  });

  it('takes a person’s answer over what it finds, and takes it back', async () => {
    expect(await setType(cash[1]!, { tax_type: 'dividend' })).toMatchObject({ tax_type: 'dividend', tax_type_source: 'manual', tax_type_unsure: false });
    // The smaller payment of the fund follows.
    expect((await year()).counted.ordinary_dividends).toBe(71.51);
    expect((await year()).questions).toEqual([]);
    expect(await setType(paid, { tax_type: 'none' })).toMatchObject({ tax_type: 'none', tax_type_source: 'manual', dividend_pair_uuid: null });
    expect((await year()).counted.ordinary_dividends).toBe(31.5);
    expect(await listed('tax_type=none')).toEqual([paid.uuid]);
    expect(await setType(paid, { tax_type: null })).toMatchObject({ tax_type: 'dividend', tax_type_source: 'found' });
    await setType(cash[1]!, { tax_type: null });
    expect((await year()).counted.ordinary_dividends).toBe(45.01);
    expect((await tenant.pool.query('SELECT 1 FROM transaction_tax_types')).rows).toEqual([]);
  });

  it('remembers which security a name is, for the account', async () => {
    const renamed = [await row(brokerage, '2026-06-20', 7, 'OTHER WORDS INTERNATIONAL FUND'), await row(brokerage, '2026-06-20', -7, 'OTHER WORDS INTERNATIONAL FUND')];
    const later = [await row(brokerage, '2026-09-20', 8, 'Other Words International Fund'), await row(brokerage, '2026-09-20', -8, 'Other Words International Fund')];
    expect((await year()).questions).toContainEqual(expect.objectContaining({ kind: 'security', transaction_uuid: later[0]!.uuid, count: 2, security: null }));
    expect(refusal(await request(app).put(`/api/transactions/${later[0]!.uuid}/tax-type`).send({ tax_type: 'dividend', security_uuid: missing }))).toEqual([400, 'INVALID_REFERENCE']);
    expect(refusal(await request(app).put(`/api/transactions/${later[0]!.uuid}/tax-type`).send({ tax_type: 'none', security_uuid: fund.uuid }))).toEqual([400, 'VALIDATION_ERROR']);
    await setType(later[0]!, { tax_type: 'dividend', security_uuid: fund.uuid });
    const answer = await year();
    expect(answer.questions.filter((q) => q.kind === 'security')).toEqual([]);
    expect(answer.funds[0]).toMatchObject({ security: { ticker: 'MADF' }, ordinary_dividends: 55.01 });
    // Words every fund's payment has name none of them.
    const nameless = await row(brokerage, '2026-09-21', 6, 'Dividend Received');
    expect(refusal(await request(app).put(`/api/transactions/${nameless.uuid}/tax-type`).send({ tax_type: 'dividend', security_uuid: fund.uuid }))).toEqual([409, 'DIVIDEND_NAMELESS']);
    // Nor is anyone asked which it was.
    await setType(nameless, { tax_type: 'dividend' });
    expect((await year()).questions.filter((q) => q.name === 'Dividend Received')).toEqual([]);
    await tenant.pool.query('DELETE FROM transactions WHERE id = $1', [nameless.id]);
    // A security held nowhere but named as a payer is in use.
    const payer = await one(`INSERT INTO securities (ticker, name, security_type) VALUES ('MADP', 'Made-up Payer ETF', 'etf') RETURNING id, uuid`);
    await setType(later[0]!, { tax_type: 'dividend', security_uuid: payer.uuid });
    const deleted = await withTenant(tenant.tenantId, () => new SecurityService().delete(payer.uuid)).catch((err: { code?: string }) => err.code);
    expect(deleted).toBe('CONFLICT');
    await setType(later[0]!, { tax_type: 'dividend', security_uuid: null });
    expect((await year()).questions.filter((q) => q.kind === 'security')).toHaveLength(1);
    await tenant.pool.query('DELETE FROM transactions WHERE id = ANY ($1)', [[...renamed, ...later].map((r) => r.id)]);
  });

  it('counts a fund’s qualified percent, and a 1099-DIV in place of what was found', async () => {
    await tenant.pool.query('UPDATE securities SET qualified_dividend_percent = 90 WHERE id = $1', [fund.id]);
    expect((await year()).counted.qualified_dividends).toBe(41.01);
    expect(await lines()).toMatchObject({ dividends: 4501, qualified_dividends: 4101 });

    const path = `/api/dividends/2026/statements/${brokerage.uuid}`;
    const saved = parsed(dividendYearSchema, (await request(app).put(path).send({ ordinary_dividends: '50.25', qualified_dividends: 40, capital_gain_distributions: 3 }).expect(200)).body);
    expect(saved.counted).toEqual({ ordinary_dividends: 50.25, qualified_dividends: 40, capital_gain_distributions: 3 });
    expect(saved.accounts[0]).toMatchObject({ found: { ordinary_dividends: 45.01 }, statement: { ordinary_dividends: 50.25 } });
    // The distributions are a long-term gain.
    expect(await lines()).toMatchObject({ dividends: 5025, qualified_dividends: 4000, long_term_gains: 300 });
    await request(app).put(path).send({ ordinary_dividends: 1, qualified_dividends: 0 }).expect(200);
    expect(await lines()).toEqual({ dividends: 100, qualified_dividends: 0 });
    // One year's statement says nothing of another's.
    expect((await year(2025)).accounts[0]?.statement).toBeNull();

    for (const bad of [{ ordinary_dividends: 1, qualified_dividends: 2 }, { ordinary_dividends: -1, qualified_dividends: 0 }, { ordinary_dividends: 1.005, qualified_dividends: 0 }, {}]) {
      expect(refusal(await request(app).put(path).send(bad))).toEqual([400, 'VALIDATION_ERROR']);
    }
    for (const on of [missing, checking.uuid, (await account('Theirs', 'investment', null, other)).uuid]) {
      expect(refusal(await request(app).put(`/api/dividends/2026/statements/${on}`).send({ ordinary_dividends: 1, qualified_dividends: 0 }))).toEqual([404, 'ACCOUNT_NOT_FOUND']);
    }
    expect(parsed(dividendYearSchema, (await request(app).delete(path).expect(200)).body).counted.ordinary_dividends).toBe(45.01);
    await tenant.pool.query('UPDATE securities SET qualified_dividend_percent = NULL WHERE id = $1', [fund.id]);
  });

  it('counts a dividend entered by hand and imported once', async () => {
    const event = await one(`INSERT INTO holding_events (account_id, security_id, event_type, event_date, total_amount) VALUES ($1, $2, 'dividend', '2026-03-18', 40.01) RETURNING id, uuid`, [brokerage.id, fund.id]);
    await tenant.pool.query(`INSERT INTO dividend_records (event_id, account_id, security_id, pay_date, total_amount, is_qualified, is_reinvested) VALUES ($1, $2, $3, '2026-03-18', 40.01, true, true)`, [event.id, brokerage.id, fund.id]);
    // The one by hand stands: it says it is qualified.
    expect((await year()).counted).toEqual({ ordinary_dividends: 45.01, qualified_dividends: 45.01, capital_gain_distributions: 0 });
    const history = parsed(dividendHistoryResponseSchema, await withTenant(tenant.tenantId, () => dividendHistory({ startDate: '2026-01-01', accountUuid: brokerage.uuid.toUpperCase() })));
    expect(history).toEqual({
      records: [
        { ticker: 'MADS', account_name: 'Brokerage', pay_date: '2026-05-10', total_amount: 5, qualified_amount: 5, is_reinvested: false, transaction_uuid: expect.any(String) },
        { ticker: 'MADF', account_name: 'Brokerage', pay_date: '2026-03-18', total_amount: 40.01, qualified_amount: 40.01, is_reinvested: true, transaction_uuid: paid.uuid },
      ],
      total: 45.01,
      qualified: 45.01,
      ordinary: 0,
    });
    await expect(withTenant(tenant.tenantId, () => dividendHistory({ accountUuid: missing }))).rejects.toMatchObject({ status: 404 });
    await tenant.pool.query('DELETE FROM holding_events WHERE id = $1', [event.id]);
    // Two alike, days apart: each record has its own transaction.
    for (const day of ['2024-03-06', '2024-03-12']) await row(brokerage, day, 10, 'CASH DIVIDEND MADF');
    for (const day of ['2024-03-10', '2024-03-14']) {
      const by = await one(`INSERT INTO holding_events (account_id, security_id, event_type, event_date, total_amount) VALUES ($1, $2, 'dividend', $3, 10) RETURNING id, uuid`, [brokerage.id, fund.id, day]);
      await tenant.pool.query(`INSERT INTO dividend_records (event_id, account_id, security_id, pay_date, total_amount, is_qualified, is_reinvested) VALUES ($1, $2, $3, $4, 10, false, false)`, [by.id, brokerage.id, fund.id, day]);
    }
    expect((await year(2024)).counted.ordinary_dividends).toBe(20);
    await tenant.pool.query(`DELETE FROM holding_events WHERE event_type = 'dividend'`);
    await tenant.pool.query(`DELETE FROM transactions WHERE description = 'CASH DIVIDEND MADF'`);
  });

  it('adds up the interest, gifts and property taxes a person marks', async () => {
    const [bankInterest, rothInterest, bonds, gift, taxes, refund] = [
      await row(checking, '2026-08-01', 12.34, 'INTEREST PAID'),
      await row(roth, '2026-08-01', 5, 'INTEREST'),
      await row(brokerage, '2026-08-01', 2, 'BOND INTEREST'),
      await row(checking, '2026-08-02', -50, 'MADE-UP CHARITY'),
      await row(checking, '2026-08-03', -80, 'MADE-UP COUNTY'),
      await row(checking, '2025-08-03', -9, 'MADE-UP CHARITY'),
    ] as const;
    const before = await lines();
    expect(before).not.toHaveProperty('interest');
    for (const [what, tax_type] of [[bankInterest, 'interest'], [bonds, 'interest'], [gift, 'charitable_gift'], [taxes, 'property_tax'], [refund, 'charitable_gift']] as const) {
      expect(await setType(what, { tax_type })).toMatchObject({ tax_type, tax_type_source: 'manual' });
    }
    expect(await lines()).toEqual({ ...before, interest: 1434, charitable_gifts: 5000, property_taxes: 8000 });
    expect(await listed('tax_type=charitable_gift')).toEqual(uuids(gift, refund));
    // Interest in a retirement account isn't taxed, and money out earned none.
    for (const [what, tax_type] of [[rothInterest, 'interest'], [gift, 'interest'], [bankInterest, 'property_tax']] as const) {
      expect(refusal(await request(app).put(`/api/transactions/${what.uuid}/tax-type`).send({ tax_type }))).toEqual([409, 'TAX_TYPE_NOT_TAKEN']);
    }
    // Split, a gift is its splits'; an investment account's splits take no type, so there the whole keeps it.
    const split = async (what: Ref, amounts: number[]) => {
      const res = await request(app).post(`/api/transactions/${what.uuid}/split`).send({ splits: amounts.map((amount) => ({ amount })) });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (await tenant.pool.query('SELECT id, uuid FROM transactions WHERE parent_transaction_id = $1 ORDER BY id', [what.id])).rows as Ref[];
    };
    const parts = await split(gift, [-30, -20]);
    await split(bonds, [1, 1]);
    expect(await lines()).toEqual({ ...before, interest: 1434, charitable_gifts: 5000, property_taxes: 8000 });
    await setType(parts[1]!, { tax_type: null });
    // Split again or not at all, it keeps its type; a split the other way takes from the others.
    const resplit = async (body: object[]) => { await request(app).post(`/api/transactions/${taxes.uuid}/split`).send({ splits: body }).expect(200); };
    const [first] = await split(taxes, [-60, -20]);
    await resplit([{ uuid: first!.uuid, amount: -60 }, { amount: -20 }]);
    expect((await lines()).property_taxes).toBe(8000);
    // A new split takes a type only when every one there had it.
    const [, second] = (await tenant.pool.query('SELECT id, uuid FROM transactions WHERE parent_transaction_id = $1 ORDER BY id', [taxes.id])).rows as Ref[];
    await setType(second!, { tax_type: 'charitable_gift' });
    await resplit([{ uuid: first!.uuid, amount: -60 }, { amount: -20 }]);
    expect(await lines()).toMatchObject({ property_taxes: 6000, charitable_gifts: 3000 });
    for (const { id, uuid } of (await tenant.pool.query('SELECT id, uuid FROM transactions WHERE parent_transaction_id = $1', [taxes.id])).rows as Ref[]) await setType({ id, uuid }, { tax_type: 'property_tax' });
    await resplit([{ amount: -100 }, { amount: 20 }]);
    expect((await lines()).property_taxes).toBe(8000);
    await request(app).delete(`/api/transactions/${taxes.uuid}/unsplit`).expect(200);
    expect((await lines()).property_taxes).toBe(8000);
    expect(await listed('tax_type=property_tax')).toEqual(uuids(taxes));
    // One linked as a transfer since is no longer paid to anyone.
    await tenant.pool.query(`WITH other AS (INSERT INTO transactions (account_id, transaction_date, amount, description, type, status, transfer_transaction_id) VALUES ($1, '2026-08-03', 80, 'moved', 'transfer', 'cleared', $2) RETURNING id)
      UPDATE transactions SET type = 'transfer', transfer_transaction_id = (SELECT id FROM other) WHERE id = $2`, [roth.id, taxes.id]);
    expect(await lines()).toEqual({ ...before, interest: 1434, charitable_gifts: 3000 });
    expect(await listed('tax_type=property_tax')).toEqual([]);
    await tenant.pool.query('DELETE FROM transactions WHERE id = ANY ($1)', [[bankInterest, rothInterest, bonds, gift, taxes, refund].map((r) => r.id)]);
  });

  it('refuses a tax type where one means nothing', async () => {
    const elsewhere = await row(checking, '2026-07-01', 3, 'DIVIDEND');
    // Split in one: the parent stays the dividend, and its split takes no tax type.
    await tenant.pool.query(`UPDATE transactions SET is_split_parent = true WHERE id = ${cash[1]!.id};
      INSERT INTO transactions (account_id, transaction_date, amount, description, type, status, parent_transaction_id) VALUES (${brokerage.id}, '2026-04-05', 14, 'part', 'income', 'cleared', ${cash[1]!.id})`);
    const child = await one('SELECT id, uuid FROM transactions WHERE parent_transaction_id = $1', [cash[1]!.id]);
    for (const what of [bought, elsewhere, child]) expect(refusal(await request(app).put(`/api/transactions/${what.uuid}/tax-type`).send({ tax_type: 'dividend' }))).toEqual([409, 'TAX_TYPE_NOT_TAKEN']);
    expect((await request(app).put(`/api/transactions/${missing}/tax-type`).send({ tax_type: 'none' })).status).toBe(404);
    expect(refusal(await request(app).put(`/api/transactions/${paid.uuid}/tax-type`).send({ tax_type: 'wages' }))).toEqual([400, 'VALIDATION_ERROR']);
    await tenant.pool.query(`DELETE FROM transactions WHERE id = ${child.id}; UPDATE transactions SET is_split_parent = false WHERE id = ${cash[1]!.id}`);
  });

  it('leaves money from another account out', async () => {
    // A deposit that names the fund, paired with the account it came from.
    const [out, into] = [await row(checking, '2026-08-01', -60, 'MADE-UP BROAD MARKET ETF'), await row(brokerage, '2026-08-01', 60, 'MADE-UP BROAD MARKET ETF')];
    expect((await year()).counted.ordinary_dividends).toBe(105.01);
    await tenant.pool.query(`UPDATE transactions SET type = 'transfer', transfer_transaction_id = CASE id WHEN $1 THEN $2::int ELSE $1 END WHERE id IN ($1, $2)`, [out.id, into.id]);
    expect(refusal(await request(app).put(`/api/transactions/${into.uuid}/tax-type`).send({ tax_type: 'dividend' }))).toEqual([409, 'TAX_TYPE_NOT_TAKEN']);
    expect((await year()).counted.ordinary_dividends).toBe(45.01);
  });

  it('counts no reinvested dividend’s purchase as spending, in any report, until a person files it', async () => {
    const root = await one(`INSERT INTO tags (name, is_report_root) VALUES ('Everything', true) RETURNING id, uuid`);
    const day = { startDate: '2026-03-20', endDate: '2026-03-20' };
    const spent = () =>
      withTenant(tenant.tenantId, async () => ({
        flow: (await new MoneyFlowService().getReport({ ...day, flowMeasure: 'actual', includeUncategorized: true, includeTransfers: false })).totals.money_out,
        tags: (await new SankeyReportService().getReport({ rootTagUuid: root.uuid, ...day, direction: 'lr', includeUntagged: true, includeTransfers: false })).totals.money_out,
        merchants: (await spendingByMerchant({ ...day, page: 1, limit: 10 })).no_merchant.net,
        week: (await loadWeekSummary(day.endDate, '2026-12-26')).moneyOut,
      }));
    expect(await spent()).toEqual({ flow: 0, tags: 0, merchants: 0, week: 0 });
    const item = await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Investing', 'Expense') RETURNING id, uuid`);
    await tenant.pool.query('UPDATE transactions SET budget_item_id = $2 WHERE id = $1', [bought.id, item.id]);
    expect(await spent()).toEqual({ flow: 40.01, tags: 40.01, merchants: -40.01, week: 40.01 });
    await tenant.pool.query('UPDATE transactions SET budget_item_id = NULL WHERE id = $1', [bought.id]);
    // A rule's category isn't a person's; and its splits are as little spent as it is.
    const category = await one(`INSERT INTO categories (name, designation) VALUES ('Shares', 'expense') RETURNING id, uuid`);
    await tenant.pool.query(`INSERT INTO transaction_categories (transaction_id, category_id, type) VALUES ($1, $2, 'auto')`, [bought.id, category.id]);
    expect(await spent()).toEqual({ flow: 0, tags: 0, merchants: 0, week: 0 });
    await tenant.pool.query('DELETE FROM transaction_categories');
    await tenant.pool.query(`UPDATE transactions SET is_split_parent = true WHERE id = ${bought.id};
      INSERT INTO transactions (account_id, transaction_date, amount, description, type, status, parent_transaction_id) SELECT account_id, transaction_date, part, 'part', type, status, id FROM transactions, (VALUES (-40), (-0.01)) AS parts (part) WHERE id = ${bought.id}`);
    expect(await spent()).toEqual({ flow: 0, tags: 0, merchants: 0, week: 0 });
    await tenant.pool.query(`DELETE FROM transactions WHERE parent_transaction_id = ${bought.id}; UPDATE transactions SET is_split_parent = false WHERE id = ${bought.id}`);
    // Nor is what a long-term gain bought, answered none or not asked about yet; the gain is no dividend.
    const gain = [await row(brokerage, day.endDate, 70, 'SOME OTHER FUND LONG-TERM CAPITAL GAIN'), await row(brokerage, day.endDate, -70, 'SOME OTHER FUND LONG-TERM CAPITAL GAIN')] as const;
    expect(await spent()).toEqual({ flow: 0, tags: 0, merchants: 0, week: 0 });
    expect(await setType(gain[0], { tax_type: 'none' })).toMatchObject({ tax_type: 'none' });
    expect(await spent()).toEqual({ flow: 0, tags: 0, merchants: 0, week: 0 });
    await tenant.pool.query('DELETE FROM transactions WHERE id = ANY ($1)', [gain.map((one) => one.id)]);
  });
});
