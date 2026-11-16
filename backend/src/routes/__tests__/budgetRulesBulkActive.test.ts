import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { Express } from 'express';
import {
  BUDGET_RULE_BULK_MAX,
  answerProblem,
  budgetRuleBulkActiveResponseSchema,
  budgetRuleConflictsResponseSchema,
} from '@nuggets/shared';
import { createBudgetRoutes } from '../budgets.js';
import { rejectMalformedIds } from '../../middleware/routeParams.js';
import { requestScope } from '../../middleware/requestScope.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { MAX_REGEX_RULES_PER_TENANT } from '../../utils/userRegex.js';

/**
 * PUT /api/budgets/item-matching-rules/bulk/active pauses or resumes the rules it names, all or
 * none: only this ledger's (another ledger's uuid is a 400 INVALID_REFERENCE, nothing written),
 * at most BUDGET_RULE_BULK_MAX, and a rule already as asked is left alone. Resuming checks a
 * regex rule's pattern and the ledger's regex cap, as saving one does. GET …/conflicts answers
 * its schema.
 */
describe('Budget matching rules: pause or resume several', () => {
  let a: TestTenant;
  let b: TestTenant;
  let app: Express;
  let item: number;
  let other: number;
  type Ref = { id: number; uuid: string };

  const one = async <T = Ref>(t: TestTenant, text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;
  const rule = (t: TestTenant, itemId: number, text: string, extra: { method?: string; active?: boolean } = {}) =>
    one(
      t,
      `INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, is_active) VALUES ($1, $2, $3, $4) RETURNING id, uuid`,
      [itemId, extra.method ?? 'contains', text, extra.active ?? true]
    );
  const state = async (t: TestTenant, uuids: string[]) =>
    (
      await t.pool.query<{ uuid: string; is_active: boolean; updated_at: Date | null }>(
        'SELECT uuid, is_active, updated_at FROM budget_item_matching_rules WHERE uuid = ANY($1::uuid[]) ORDER BY id',
        [uuids]
      )
    ).rows;
  const send = (body: unknown) => request(app).put('/api/budgets/item-matching-rules/bulk/active').send(body as object);

  beforeAll(async () => {
    a = await createTestTenant('Bulk pause of budget rules');
    b = await createTestTenant('Bulk pause of budget rules, the other ledger');
    app = express();
    app.use(express.json());
    app.use(requestScope);
    app.use(a.context());
    app.use('/api/budgets', rejectMalformedIds(createBudgetRoutes()));
    item = (await one(a, `INSERT INTO budget_items (name, expense_type) VALUES ('Groceries', 'Expense') RETURNING id, uuid`)).id;
    other = (await one(b, `INSERT INTO budget_items (name, expense_type) VALUES ('Theirs', 'Expense') RETURNING id, uuid`)).id;
  });

  afterAll(async () => {
    await Promise.all([a?.cleanup(), b?.cleanup()]);
  });

  it('pauses exactly the rules named, and the same request again changes nothing', async () => {
    const [r1, r2, r3] = [await rule(a, item, 'one'), await rule(a, item, 'two'), await rule(a, item, 'three')];
    const res = await send({ rule_uuids: [r1.uuid, r2.uuid, r2.uuid.toUpperCase()], is_active: false }).expect(200);
    expect(answerProblem(budgetRuleBulkActiveResponseSchema, res.body)).toBeNull();
    expect(res.body).toEqual({ changed: 2, unchanged: 0 });
    const after = await state(a, [r1.uuid, r2.uuid, r3.uuid]);
    expect(after.map((row) => row.is_active)).toEqual([false, false, true]);

    const again = await send({ rule_uuids: [r1.uuid, r2.uuid], is_active: false }).expect(200);
    expect(again.body).toEqual({ changed: 0, unchanged: 2 });
    // Left alone: not even its updated_at.
    expect(await state(a, [r1.uuid, r2.uuid])).toEqual(after.slice(0, 2));

    const resumed = await send({ rule_uuids: [r1.uuid, r3.uuid], is_active: true }).expect(200);
    expect(resumed.body).toEqual({ changed: 1, unchanged: 1 });
    expect((await state(a, [r1.uuid, r2.uuid, r3.uuid])).map((row) => row.is_active)).toEqual([true, false, true]);
  });

  it("refuses another ledger's rule, or one that doesn't exist, and changes nothing", async () => {
    const mine = await rule(a, item, 'mine');
    const theirs = await rule(b, other, 'theirs');
    for (const stranger of [theirs.uuid, '00000000-0000-7000-8000-000000000000']) {
      const res = await send({ rule_uuids: [mine.uuid, stranger], is_active: false }).expect(400);
      expect(res.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'rule_uuids' });
    }
    expect((await state(a, [mine.uuid]))[0]?.is_active).toBe(true);
    expect((await state(b, [theirs.uuid]))[0]?.is_active).toBe(true);
  });

  it('takes 1 to BUDGET_RULE_BULK_MAX uuids and a true or false', async () => {
    const r = await rule(a, item, 'bounds');
    const many = Array.from({ length: BUDGET_RULE_BULK_MAX + 1 }, () => r.uuid);
    for (const body of [
      { rule_uuids: [], is_active: false },
      { rule_uuids: many, is_active: false },
      { rule_uuids: ['not-a-uuid'], is_active: false },
      { rule_uuids: [r.uuid] },
      { rule_uuids: [r.uuid], is_active: 'false' },
      { rule_uuids: r.uuid, is_active: false },
    ]) {
      const res = await send(body).expect(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    }
    // As many as it takes, the same one repeated: one rule.
    expect((await send({ rule_uuids: many.slice(1), is_active: false }).expect(200)).body).toEqual({ changed: 1, unchanged: 0 });
  });

  it('refuses to resume a regex rule whose pattern could stall the server, and changes nothing', async () => {
    const fine = await rule(a, item, 'fine', { active: false });
    const hostile = await rule(a, item, '(a+)+$', { method: 'regex', active: false });
    const res = await send({ rule_uuids: [fine.uuid, hostile.uuid], is_active: true }).expect(400);
    expect(res.body).toMatchObject({ code: 'INVALID_PATTERN', rule_uuid: hostile.uuid });
    expect((await state(a, [fine.uuid, hostile.uuid])).map((row) => row.is_active)).toEqual([false, false]);
    // Pausing it again is fine.
    expect((await send({ rule_uuids: [hostile.uuid], is_active: false }).expect(200)).body).toEqual({ changed: 0, unchanged: 1 });
  });

  it('answers the conflicts with its schema', async () => {
    const res = await request(app).get('/api/budgets/item-matching-rules/conflicts').expect(200);
    expect(answerProblem(budgetRuleConflictsResponseSchema, res.body)).toBeNull();
  });

  it("keeps the regex rules switched on within the ledger's cap", async () => {
    // One short of the cap already active, two paused.
    await a.pool.query(
      `INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, is_active)
       SELECT $1, 'regex', 'cap' || g, true FROM generate_series(1, $2::int) g`,
      [item, MAX_REGEX_RULES_PER_TENANT - 1]
    );
    const p1 = await rule(a, item, 'paused-1', { method: 'regex', active: false });
    const p2 = await rule(a, item, 'paused-2', { method: 'regex', active: false });
    const res = await send({ rule_uuids: [p1.uuid, p2.uuid], is_active: true }).expect(400);
    expect(res.body.code).toBe('TOO_MANY_REGEX_RULES');
    expect((await state(a, [p1.uuid, p2.uuid])).map((row) => row.is_active)).toEqual([false, false]);
    expect((await send({ rule_uuids: [p1.uuid], is_active: true }).expect(200)).body).toEqual({ changed: 1, unchanged: 0 });
  });
});
