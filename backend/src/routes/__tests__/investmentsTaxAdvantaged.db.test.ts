import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import { Pool } from 'pg';
import { createInvestmentsRoutes } from '../investments.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

// A loss in an IRA, a 401(k) or an HSA saves no tax, and a sale there owes none: tax-loss harvesting
// leaves those accounts out (and says so), and the sell estimate says a sale there has no
// capital-gains tax. Which accounts are tax-advantaged is isTaxAdvantaged (@nuggets/shared): the
// account's treatment, or the suggestion for it while none is set.
describe('Investments in tax-advantaged accounts', () => {
  let app: Express;
  let pool: Pool;
  let tenant: TestTenant;
  let security: string;
  const lots: Record<string, string> = {};
  const accounts: Record<string, string> = {};

  const account = async (name: string, subtype: string | null, treatment: string | null, split: object | null = null) =>
    (
      await pool.query(
        `INSERT INTO accounts (name, account_type, account_group, type, subtype, tax_treatment, tax_split, tax_split_as_of)
         VALUES ($1, 'investment', 'investments', 'Asset', $2, $3, $4, $5) RETURNING uuid`,
        [`${name} ${Date.now()}`, subtype, treatment, split ? JSON.stringify(split) : null, split ? '2026-01-31' : null],
      )
    ).rows[0].uuid as string;

  beforeAll(async () => {
    tenant = await createTestTenant('Investments in tax-advantaged accounts');
    pool = tenant.pool;
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/investments', createInvestmentsRoutes());
    // Taxable: a brokerage account with no treatment set (an investment account suggests taxable),
    // one set taxable although its subtype says IRA, and a mixed one (it may hold after-tax money).
    accounts.brokerage = await account('TA Brokerage', null, null);
    accounts.setTaxable = await account('TA Set taxable', 'IRA', 'taxable');
    accounts.mixed = await account('TA Mixed 401k', '401k', 'mixed', { traditional: 60, roth: 20, taxable: 20 });
    // Tax-advantaged: a Roth IRA by its subtype alone, and one set traditional with no subtype.
    accounts.rothIra = await account('TA Roth IRA', 'Roth IRA', null);
    accounts.setTraditional = await account('TA Set traditional', null, 'traditional');
    security = (await request(app).post('/api/investments/securities').send({ ticker: `TA${Date.now() % 100000}`, name: 'Advantaged Co', security_type: 'stock' }).expect(201)).body.uuid;
    for (const [key, uuid] of Object.entries(accounts)) {
      lots[key] = (
        await request(app).post('/api/investments/events/buy').send({ account_uuid: uuid, security_uuid: security, event_date: '2024-01-15', shares: 10, price_per_share: 80 }).expect(201)
      ).body.lot_uuid;
    }
    await request(app).post('/api/investments/prices').send({ security_uuid: security, price_date: '2024-06-03', close: 50 }).expect(201);
  });

  afterAll(async () => {
    await tenant.cleanup();
  });

  const harvest = (account?: string) => request(app).get('/api/investments/reports/tax-loss-harvest').query(account ? { account } : {}).expect(200);
  const candidateLots = (body: { candidates: { lot_uuid: string }[] }) => body.candidates.map((c) => c.lot_uuid).sort();

  it('harvests only the taxable accounts, and says how many accounts and lots it left out', async () => {
    const { body } = await harvest();
    expect(candidateLots(body)).toEqual([lots.brokerage, lots.setTaxable, lots.mixed].sort());
    expect(body.excluded_tax_advantaged).toEqual({ accounts: 2, lots: 2, reason: expect.stringMatching(/tax-advantaged/) });
  });

  it('answers a tax-advantaged account asked for by name with no candidates, and says why', async () => {
    const { body } = await harvest(accounts.rothIra);
    expect(body.candidates).toEqual([]);
    expect(body.excluded_tax_advantaged).toMatchObject({ accounts: 1, lots: 1 });
  });

  it('leaves out nothing from a taxable account', async () => {
    const { body } = await harvest(accounts.brokerage);
    expect(candidateLots(body)).toEqual([lots.brokerage]);
    expect(body.excluded_tax_advantaged).toMatchObject({ accounts: 0, lots: 0 });
  });

  const estimate = (account: string) =>
    request(app).get('/api/investments/reports/sell-tax-impact').query({ account, security, shares: 10, price: 50, date: '2024-06-03', method: 'fifo', lt_rate: 0.15, st_rate: 0.3 }).expect(200);

  it('answers that a sale in a tax-advantaged account owes no capital-gains tax, rather than an estimate', async () => {
    for (const key of ['rothIra', 'setTraditional']) {
      const { body } = await estimate(accounts[key]!);
      expect(body, key).toMatchObject({ tax_advantaged: true, tax: null, note: expect.stringMatching(/no capital-gains tax/), plan: { totalBasis: 800 } });
    }
  });

  it('estimates the tax of a sale in a taxable account, mixed included', async () => {
    for (const key of ['brokerage', 'setTaxable', 'mixed']) {
      const { body } = await estimate(accounts[key]!);
      // 10 shares held under a year, bought at $80 and sold at $50: a $300 short-term loss.
      expect(body, key).toMatchObject({ tax_advantaged: false, note: null, tax: { shortTermGain: -300, estimatedShortTermTax: -90 } });
    }
  });
});
