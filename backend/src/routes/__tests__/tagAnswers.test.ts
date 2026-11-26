import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import {
  answerProblem,
  budgetItemTaggingResponseSchema,
  budgetItemTagsResponseSchema,
  reportRootListResponseSchema,
  tagBreakdownResponseSchema,
  tagDoneResponseSchema,
  tagListResponseSchema,
  tagReportRootSetResponseSchema,
  tagRowResponseSchema,
  tagRuleListResponseSchema,
  tagRuleResponseSchema,
  tagRuleTestResponseSchema,
  tagSummaryResponseSchema,
  tagTimeSeriesResponseSchema,
  tagTransactionsResponseSchema,
  tagWithHierarchyResponseSchema,
  transactionTaggingResponseSchema,
  transactionTagsResponseSchema,
} from '@nuggets/shared';
import type { z } from 'zod';
import { createTagsRoutes } from '../tags.js';
import { createTagRulesRoutes } from '../tagRules.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * The tag and tag rule routes' answers against their `@nuggets/shared` schemas: each is
 * exactly what its schema names. A tag's transactions are rows of the shared transaction list
 * (`transactionResponseSchema`), which the tag page's table shows; they lacked the merchant id,
 * the period item and the instants. A thing's tags say how each came (by hand, or the rule that
 * gave it).
 */
describe('Tag answers', () => {
  let tenant: TestTenant;
  let app: Express;
  const one = async <T,>(text: string, values: unknown[] = []) => (await tenant.pool.query(text, values)).rows[0] as T;
  const fits = (schema: z.ZodType, body: unknown) => expect(answerProblem(schema, body)).toBeNull();

  beforeAll(async () => {
    tenant = await createTestTenant('Tag answers');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/tags', createTagsRoutes());
    app.use('/api/tag-rules', createTagRulesRoutes());
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('answers every tag route as its schema says', async () => {
    const root = await request(app).post('/api/tags').send({ name: 'Household', color: '#123456' }).expect(201);
    fits(tagRowResponseSchema, root.body);
    const child = await request(app).post('/api/tags').send({ name: 'Utilities', parent_id: root.body.id, description: 'bills' }).expect(201);
    fits(tagRowResponseSchema, child.body);
    const other = await request(app).post('/api/tags').send({ name: 'Bills' }).expect(201);
    fits(tagRowResponseSchema, (await request(app).put(`/api/tags/${child.body.uuid}`).send({ name: 'Utilities', sort_order: 2 }).expect(200)).body);
    fits(tagReportRootSetResponseSchema, (await request(app).put(`/api/tags/${root.body.uuid}/report-root`).send({ is_report_root: true }).expect(200)).body);

    const account = await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`
    );
    const merchant = await one<{ id: number; uuid: string }>(`INSERT INTO merchants (name) VALUES ('Power Co') RETURNING id, uuid`);
    const transaction = await one<{ id: number; uuid: string }>(
      `INSERT INTO transactions (account_id, amount, description, transaction_date, type, status, merchant_id)
       VALUES ($1, -40.25, 'Power', '2026-06-03', 'expense', 'cleared', $2) RETURNING id, uuid`,
      [account.id, merchant.id]
    );
    const item = await one<{ id: number; uuid: string }>(
      `INSERT INTO budget_items (name, expense_type, merchant_id) VALUES ('Power', 'Expense', $1) RETURNING id, uuid`,
      [merchant.id]
    );

    fits(transactionTaggingResponseSchema, (await request(app).post(`/api/tags/transaction/${transaction.uuid}`).send({ tag_id: child.body.id }).expect(201)).body);
    fits(transactionTagsResponseSchema, (await request(app).get(`/api/tags/transaction/${transaction.uuid}`).expect(200)).body);
    fits(tagListResponseSchema, (await request(app).get('/api/tags').expect(200)).body);
    fits(tagWithHierarchyResponseSchema, (await request(app).get(`/api/tags/${child.body.uuid}`).expect(200)).body);
    fits(reportRootListResponseSchema, (await request(app).get('/api/tags/report-roots').expect(200)).body);

    const summary = await request(app).get(`/api/tags/${root.body.uuid}/summary`).expect(200);
    expect(summary.body.transaction_count).toBe('1');
    fits(tagSummaryResponseSchema, summary.body);
    const page = await request(app).get(`/api/tags/${root.body.uuid}/transactions`).expect(200);
    expect(page.body.transactions).toHaveLength(1);
    expect(page.body.transactions[0]).toMatchObject({ merchant_id: merchant.id, merchant_uuid: merchant.uuid, budget_period_item_id: null });
    fits(tagTransactionsResponseSchema, page.body);
    const series = await request(app).get(`/api/tags/${root.body.uuid}/timeseries?start_date=2026-06-01&end_date=2026-06-30&bucket=week`).expect(200);
    expect(series.body.series).toHaveLength(1);
    fits(tagTimeSeriesResponseSchema, series.body);
    const breakdown = await request(app).get(`/api/tags/${root.body.uuid}/breakdown`).expect(200);
    expect(breakdown.body.breakdown).toHaveLength(1);
    fits(tagBreakdownResponseSchema, breakdown.body);

    fits(budgetItemTaggingResponseSchema, (await request(app).post(`/api/tags/budget-items/${item.uuid}/tags`).send({ tag_id: child.body.id }).expect(201)).body);
    const itemTags = await request(app).get(`/api/tags/budget-items/${item.uuid}/tags`).expect(200);
    expect(itemTags.body).toEqual([
      expect.objectContaining({ uuid: child.body.uuid, report_root_uuid: root.body.uuid, tagging_type: 'manual', tag_rule_uuid: null, tag_rule_name: null }),
    ]);
    fits(budgetItemTagsResponseSchema, itemTags.body);

    // The tag rules: a rule's answer, the list, a draft's test, the order, an update and a delete.
    const ruleBody = {
      name: 'Power bills',
      tag_uuid: other.body.uuid,
      conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [merchant.uuid] }] },
    };
    const rule = await request(app).post('/api/tag-rules').send(ruleBody).expect(201);
    expect(rule.body).toMatchObject({ name: 'Power bills', applies_to: 'transactions', mode: 'two_way', is_active: true, problem: null, tagged: { transactions: 1, budget_items: 0 } });
    fits(tagRuleResponseSchema, rule.body);
    const ruled = await request(app).get(`/api/tags/transaction/${transaction.uuid}`).expect(200);
    expect(ruled.body.map((t: { name: string; tagging_type: string; tag_rule_uuid: string | null; tag_rule_name: string | null }) => [t.name, t.tagging_type, t.tag_rule_uuid, t.tag_rule_name])).toEqual([
      ['Bills', 'auto', rule.body.uuid, 'Power bills'],
      ['Utilities', 'manual', null, null],
    ]);
    fits(transactionTagsResponseSchema, ruled.body);
    fits(tagRuleResponseSchema, (await request(app).get(`/api/tag-rules/${rule.body.uuid}`).expect(200)).body);
    fits(tagRuleListResponseSchema, (await request(app).get('/api/tag-rules').expect(200)).body);
    fits(tagRuleListResponseSchema, (await request(app).get(`/api/tag-rules?merchant_uuid=${merchant.uuid}`).expect(200)).body);
    const tested = await request(app).post('/api/tag-rules/test').send({ conditions: ruleBody.conditions }).expect(200);
    expect(tested.body.matches).toEqual({ transactions: 1, budget_items: 0 });
    fits(tagRuleTestResponseSchema, tested.body);
    fits(tagRuleListResponseSchema, (await request(app).put('/api/tag-rules/order').send({ uuids: [rule.body.uuid] }).expect(200)).body);
    fits(tagRuleResponseSchema, (await request(app).put(`/api/tag-rules/${rule.body.uuid}`).send({ ...ruleBody, mode: 'one_way' }).expect(200)).body);
    fits(tagDoneResponseSchema, (await request(app).delete(`/api/tag-rules/${rule.body.uuid}`).expect(200)).body);
    fits(tagDoneResponseSchema, (await request(app).delete(`/api/tags/transaction/${transaction.uuid}/tag/${child.body.id}`).expect(200)).body);
    fits(tagDoneResponseSchema, (await request(app).delete(`/api/tags/${child.body.uuid}`).expect(200)).body);
  });
});
