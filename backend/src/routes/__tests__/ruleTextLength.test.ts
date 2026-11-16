import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { Express } from 'express';
import { createBudgetRoutes } from '../budgets.js';
import { createMerchantsRoutes } from '../merchants.js';
import { rejectMalformedIds } from '../../middleware/routeParams.js';
import { requestScope } from '../../middleware/requestScope.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A rule's text fits its column, varchar(255): longer is a 400 the form can show, with
 * nothing stored, where it was a 500 from the database. Merchant rules
 * (POST /api/merchants/:uuid/rules, PUT /api/merchants/rules/:uuid) and budget item matching
 * rules (POST and PUT /api/budgets/item-matching-rules).
 */
describe('Rule text: at most its column’s 255 characters', () => {
  let a: TestTenant;
  let app: Express;
  let merchant: { id: number; uuid: string };
  let item: { id: number; uuid: string };
  const longest = 'x'.repeat(255);
  const tooLong = 'x'.repeat(256);

  const one = async <T = { id: number; uuid: string }>(text: string, params: unknown[] = []) => (await a.pool.query(text, params)).rows[0] as T;

  beforeAll(async () => {
    a = await createTestTenant('Rule text length');
    app = express();
    app.use(express.json());
    app.use(requestScope);
    app.use(a.context());
    app.use('/api/merchants', rejectMalformedIds(createMerchantsRoutes()));
    app.use('/api/budgets', rejectMalformedIds(createBudgetRoutes()));
    merchant = await one(`INSERT INTO merchants (name) VALUES ('Long Text Shop') RETURNING id, uuid`);
    item = await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Long text', 'Expense') RETURNING id, uuid`);
  });

  afterAll(async () => {
    await a?.cleanup();
  });

  it('refuses a merchant rule’s text over 255 characters, and stores nothing', async () => {
    for (const method of ['contains', 'exact']) {
      const res = await request(app).post(`/api/merchants/${merchant.uuid}/rules`).send({ method, matching_text: tooLong }).expect(400);
      expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Matching text may be at most 255 characters' });
    }
    expect((await a.pool.query('SELECT 1 FROM merchant_matching_rules WHERE merchant_id = $1', [merchant.id])).rowCount).toBe(0);

    // 255 is the column's own length: stored as given.
    const saved = await request(app).post(`/api/merchants/${merchant.uuid}/rules`).send({ method: 'contains', matching_text: longest }).expect(201);
    const res = await request(app).put(`/api/merchants/rules/${saved.body.uuid}`).send({ method: 'contains', matching_text: tooLong }).expect(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Matching text may be at most 255 characters' });
    const rows = await a.pool.query('SELECT matching_text FROM merchant_matching_rules WHERE merchant_id = $1', [merchant.id]);
    expect(rows.rows).toEqual([{ matching_text: longest }]);
  });

  it('refuses a budget item rule’s text over 255 characters, and stores nothing', async () => {
    const res = await request(app)
      .post('/api/budgets/item-matching-rules')
      .send({ budget_item_uuid: item.uuid, method: 'contains', matching_text: tooLong })
      .expect(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(JSON.stringify(res.body)).toContain('Matching text may be at most 255 characters');
    expect((await a.pool.query('SELECT 1 FROM budget_item_matching_rules WHERE budget_item_id = $1', [item.id])).rowCount).toBe(0);

    // Trimmed first: 255 characters with spaces around them fit.
    const saved = await request(app)
      .post('/api/budgets/item-matching-rules')
      .send({ budget_item_uuid: item.uuid, method: 'contains', matching_text: `  ${longest}  ` })
      .expect(201);
    await request(app)
      .put(`/api/budgets/item-matching-rules/${saved.body.uuid}`)
      .send({ budget_item_uuid: item.uuid, method: 'contains', matching_text: tooLong })
      .expect(400);
    const rows = await a.pool.query('SELECT matching_text FROM budget_item_matching_rules WHERE budget_item_id = $1', [item.id]);
    expect(rows.rows).toEqual([{ matching_text: longest }]);
  });
});
