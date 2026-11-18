import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import { costBasisOverrideDeletedSchema } from '@nuggets/shared';
import { createInvestmentsRoutes } from '../investments.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

// GET /cost-basis-method: what the edit account page's Investments tab shows, the account's own
// method and the securities with one of their own; POST sets them.
describe('GET /api/investments/cost-basis-method', () => {
  let app: Express;
  let tenant: TestTenant;
  let account: string;
  let security: string;
  let ticker: string;

  beforeAll(async () => {
    tenant = await createTestTenant('Cost-basis methods');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/investments', createInvestmentsRoutes());
    account = (await tenant.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1,'investment','investments','Asset') RETURNING uuid`, [`CB ${Date.now()}`])).rows[0].uuid;
    ticker = `CB${Date.now() % 100000}`;
    security = (await request(app).post('/api/investments/securities').send({ ticker, name: 'Basis Co', security_type: 'stock' }).expect(201)).body.uuid;
  });

  afterAll(async () => {
    await tenant.cleanup();
  });

  const methods = () => request(app).get('/api/investments/cost-basis-method').query({ account }).expect(200);

  it('answers FIFO, not set, while the account has no method', async () => {
    expect((await methods()).body).toEqual({ account_uuid: account, method: 'fifo', method_set: false, drip_enabled: false, securities: [] });
  });

  it("answers the account's method and each security's own", async () => {
    await request(app).post('/api/investments/cost-basis-method').send({ account_uuid: account, method: 'hifo' }).expect(200);
    await request(app).post('/api/investments/cost-basis-method').send({ account_uuid: account, security_uuid: security, method: 'average_cost', drip_enabled: true }).expect(200);
    expect((await methods()).body).toEqual({
      account_uuid: account,
      method: 'hifo',
      method_set: true,
      drip_enabled: false,
      securities: [{ security_uuid: security, ticker, name: 'Basis Co', method: 'average_cost', drip_enabled: true }],
    });
  });

  // UNIQUE (account_id, security_id) doesn't match a NULL security: each save of the account's own
  // method added a row, and the first one stayed the method read.
  it("changes the account's method at each save, and a sale reads the latest", async () => {
    await request(app).post('/api/investments/cost-basis-method').send({ account_uuid: account, method: 'lifo' }).expect(200);
    await request(app).post('/api/investments/cost-basis-method').send({ account_uuid: account, method: 'fifo' }).expect(200);
    expect((await methods()).body).toMatchObject({ method: 'fifo', method_set: true });
    const rows = await tenant.pool.query(
      `SELECT count(*)::int AS n FROM cost_basis_method_settings c JOIN accounts a ON a.id = c.account_id WHERE a.uuid = $1 AND c.security_id IS NULL`,
      [account],
    );
    expect(rows.rows[0].n).toBe(1);
    // A second security with no method of its own: a sale estimate uses the account's.
    const other = (await request(app).post('/api/investments/securities').send({ ticker: `CO${Date.now() % 100000}`, name: 'Other Co', security_type: 'stock' }).expect(201)).body.uuid;
    for (const [date, price] of [['2024-01-02', 10], ['2024-02-01', 30]] as const) {
      await request(app).post('/api/investments/events/buy').send({ account_uuid: account, security_uuid: other, event_date: date, shares: 10, price_per_share: price }).expect(201);
    }
    await request(app).post('/api/investments/cost-basis-method').send({ account_uuid: account, method: 'hifo' }).expect(200);
    const estimate = await request(app).get('/api/investments/reports/sell-tax-impact').query({ account, security: other, shares: 10, price: 20, date: '2025-06-01' }).expect(200);
    expect(estimate.body).toMatchObject({ method: 'hifo', plan: { totalBasis: 300 } });
  });

  it("removes a security's own method, after which it follows the account's", async () => {
    const remove = () => request(app).delete('/api/investments/cost-basis-method').query({ account, security });
    expect(costBasisOverrideDeletedSchema.parse((await remove().expect(200)).body)).toEqual({ deleted: true });
    expect((await methods()).body.securities).toEqual([]);
    expect((await remove()).body).toMatchObject({ code: 'COST_BASIS_OVERRIDE_NOT_FOUND' });
    expect((await request(app).delete('/api/investments/cost-basis-method').query({ account })).body).toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  // DRIP is optional in the body (the MCP tool sends none): a save without it leaves the account's
  // as it is, and a security's new row starts from the account's, since its own row outranks it.
  it('leaves DRIP alone when a save doesn’t send it, and gives a new override the account’s', async () => {
    const drip = await tenant.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1,'investment','investments','Asset') RETURNING uuid`, [`CB drip ${Date.now()}`]);
    const acct = drip.rows[0].uuid as string;
    const post = (body: object) => request(app).post('/api/investments/cost-basis-method').send({ account_uuid: acct, ...body }).expect(200);
    const read = async () => (await request(app).get('/api/investments/cost-basis-method').query({ account: acct }).expect(200)).body;
    await post({ method: 'fifo', drip_enabled: true });
    await post({ method: 'hifo' });
    expect(await read()).toMatchObject({ method: 'hifo', drip_enabled: true });
    await post({ security_uuid: security, method: 'lifo' });
    expect((await read()).securities).toEqual([expect.objectContaining({ security_uuid: security, method: 'lifo', drip_enabled: true })]);
    await post({ security_uuid: security, method: 'lifo', drip_enabled: false });
    await post({ security_uuid: security, method: 'fifo' });
    expect((await read()).securities).toEqual([expect.objectContaining({ method: 'fifo', drip_enabled: false })]);
  });

  it('refuses a missing or malformed account, and answers 404 for one it cannot see', async () => {
    expect((await request(app).get('/api/investments/cost-basis-method')).body).toMatchObject({ code: 'VALIDATION_ERROR', message: 'account is required' });
    expect((await request(app).get('/api/investments/cost-basis-method').query({ account: 'nope' })).status).toBe(400);
    expect((await request(app).get('/api/investments/cost-basis-method').query({ account: '0190a000-0000-7000-8000-000000000000' })).status).toBe(404);
  });
});
