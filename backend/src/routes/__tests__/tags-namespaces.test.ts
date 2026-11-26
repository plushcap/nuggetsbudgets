import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import { Pool } from 'pg';
import { createTagsRoutes } from '../tags.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Integration tests for report-namespace endpoints.
 *
 * Requires DATABASE_URL pointing at a database that has the
 * tag report namespaces (the baseline schema does).
 *
 * Input-validation tests run without fixtures. Happy-path tests
 * for namespace tagging create real fixtures and clean up after. A transaction or budget item
 * has at most one tag of each report root: a tag of the root put on by hand replaces the one
 * there.
 */
describe('Tags: report namespaces', () => {
  let app: Express;
  let pool: Pool;
  let tenant: TestTenant;

  beforeAll(async () => {
    tenant = await createTestTenant('Tags report namespaces');
    pool = tenant.pool;
    // The namespace tests tag a budget item, so the tenant needs an active one.
    await pool.query(`INSERT INTO budget_items (name, status) VALUES ('NS fixture item', 'active')`);

    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/tags', createTagsRoutes());
  });

  afterAll(async () => {
    await tenant.cleanup();
  });

  describe('PUT /api/tags/:uuid/report-root', () => {
    it('returns 400 when is_report_root is missing', async () => {
      const fakeUuid = '00000000-0000-0000-0000-000000000000';
      const res = await request(app)
        .put(`/api/tags/${fakeUuid}/report-root`)
        .send({})
        .expect(400);
      expect(res.body.message).toContain('is_report_root');
    });

    it('returns 400 when report_flow_measure is invalid', async () => {
      const fakeUuid = '00000000-0000-0000-0000-000000000000';
      const res = await request(app)
        .put(`/api/tags/${fakeUuid}/report-root`)
        .send({ is_report_root: true, report_flow_measure: 'bogus' })
        .expect(400);
      expect(res.body.message).toContain('report_flow_measure');
    });

    it('returns 404 for non-existent tag', async () => {
      const fakeUuid = '00000000-0000-0000-0000-000000000000';
      await request(app)
        .put(`/api/tags/${fakeUuid}/report-root`)
        .send({ is_report_root: true })
        .expect(404);
    });

    it('marks a top-level tag as a report root and persists flow_measure', async () => {
      const created = await request(app)
        .post('/api/tags')
        .send({ name: 'NS Test Root', color: '#FF8800', icon: 'Layers' })
        .expect(201);
      const uuid = created.body.uuid;

      try {
        const res = await request(app)
          .put(`/api/tags/${uuid}/report-root`)
          .send({ is_report_root: true, report_flow_measure: 'actual' })
          .expect(200);
        expect(res.body.is_report_root).toBe(true);
        expect(res.body.report_flow_measure).toBe('actual');
      } finally {
        await request(app).delete(`/api/tags/${uuid}`);
      }
    });

    it('rejects marking a non-level-0 tag as report root', async () => {
      const parent = await request(app)
        .post('/api/tags')
        .send({ name: 'NS Parent', color: '#FF0000', icon: 'Tag' })
        .expect(201);
      const child = await request(app)
        .post('/api/tags')
        .send({ name: 'NS Child', color: '#00FF00', icon: 'Tag', parent_id: parent.body.id })
        .expect(201);

      try {
        await request(app)
          .put(`/api/tags/${child.body.uuid}/report-root`)
          .send({ is_report_root: true })
          .expect(400);
      } finally {
        await request(app).delete(`/api/tags/${child.body.uuid}`);
        await request(app).delete(`/api/tags/${parent.body.uuid}`);
      }
    });
  });

  describe('GET /api/tags/report-roots', () => {
    it('returns an array (possibly empty) without 500ing', async () => {
      const res = await request(app)
        .get('/api/tags/report-roots')
        .expect(200);
      expect(Array.isArray(res.body)).toBe(true);
    });

    it('includes a tag after it is marked as a report root', async () => {
      const created = await request(app)
        .post('/api/tags')
        .send({ name: 'NS Discoverable', color: '#3366FF', icon: 'Compass' })
        .expect(201);
      const uuid = created.body.uuid;

      try {
        await request(app)
          .put(`/api/tags/${uuid}/report-root`)
          .send({ is_report_root: true })
          .expect(200);

        const res = await request(app)
          .get('/api/tags/report-roots')
          .expect(200);
        const found = res.body.find((t: { uuid: string }) => t.uuid === uuid);
        expect(found).toBeDefined();
        expect(found.report_flow_measure).toBe('actual');
      } finally {
        await request(app).delete(`/api/tags/${uuid}`);
      }
    });
  });

  describe('tagging by hand with a tag of a report root', () => {
    let account: number;
    const transaction = async () =>
      (
        await pool.query<{ id: number; uuid: string }>(
          `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -12, '2026-06-02', 'expense', 'NS purchase') RETURNING id, uuid`,
          [account]
        )
      ).rows[0];
    const tag = async (name: string, parentId: number | null = null) =>
      (await request(app).post('/api/tags').send({ name, color: '#AAAAAA', icon: 'Tag', parent_id: parentId }).expect(201)).body as {
        id: number;
        uuid: string;
      };

    beforeAll(async () => {
      account = (
        await pool.query<{ id: number }>(
          `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('NS checking', 'checking', 'cash', 'Asset') RETURNING id`
        )
      ).rows[0].id;
    });

    it('returns 404 for a budget item or transaction that does not exist', async () => {
      const fakeUuid = '00000000-0000-0000-0000-000000000000';
      const leaf = await tag('NS Missing leaf');
      await request(app).post(`/api/tags/budget-items/${fakeUuid}/tags`).send({ tag_id: leaf.id }).expect(404);
      await request(app).post(`/api/tags/transaction/${fakeUuid}`).send({ tag_id: leaf.id }).expect(404);
    });

    it("replaces the root's tag a budget item or a transaction had, keeps its other tags, and refuses the same tag twice", async () => {
      const item = (await pool.query<{ id: number; uuid: string }>(`SELECT id, uuid FROM budget_items WHERE status = 'active' LIMIT 1`)).rows[0];
      const spent = await transaction();
      const root = await tag('NS Roundtrip Root');
      const leafA = await tag('NS Roundtrip A', root.id);
      const leafB = await tag('NS Roundtrip B', root.id);
      const elsewhere = await tag('NS Elsewhere');
      await request(app).put(`/api/tags/${root.uuid}/report-root`).send({ is_report_root: true, report_flow_measure: 'allocated' }).expect(200);

      for (const subject of [
        { path: `/api/tags/budget-items/${item.uuid}/tags`, list: `/api/tags/budget-items/${item.uuid}/tags`, duplicate: 'Duplicate tag' },
        { path: `/api/tags/transaction/${spent.uuid}`, list: `/api/tags/transaction/${spent.uuid}`, duplicate: 'Tag already added' },
      ]) {
        // A budget item's tags come by namespace, a transaction's by name.
        const names = async () => ((await request(app).get(subject.list).expect(200)).body as { name: string }[]).map((t) => t.name).sort();
        await request(app).post(subject.path).send({ tag_id: elsewhere.id }).expect(201);
        await request(app).post(subject.path).send({ tag_id: leafA.id }).expect(201);
        expect(await names()).toEqual(['NS Elsewhere', 'NS Roundtrip A']);

        // Another tag of the root replaces it: a thing has one tag of each report root.
        await request(app).post(subject.path).send({ tag_id: leafB.id }).expect(201);
        expect(await names()).toEqual(['NS Elsewhere', 'NS Roundtrip B']);

        // The tag it has already is a plain duplicate.
        const duplicate = await request(app).post(subject.path).send({ tag_id: leafB.id }).expect(409);
        expect(duplicate.body.error).toBe(subject.duplicate);
      }

      await request(app).delete(`/api/tags/budget-items/${item.uuid}/tags/${leafB.id}`).expect(200);
      expect(((await request(app).get(`/api/tags/budget-items/${item.uuid}/tags`).expect(200)).body as { name: string }[]).map((t) => t.name)).toEqual([
        'NS Elsewhere',
      ]);
      // Taken off by hand, it stays off: no rule puts it back.
      const excluded = await pool.query(`SELECT 1 FROM tag_exclusions WHERE taggable_type = 'budget_item' AND taggable_id = $1 AND tag_id = $2`, [
        item.id,
        leafB.id,
      ]);
      expect(excluded.rowCount).toBe(1);
    });

    it('adds tags of a tag that is not a report root side by side', async () => {
      const spent = await transaction();
      const parent = await tag('NS Plain parent');
      const one = await tag('NS Plain one', parent.id);
      const two = await tag('NS Plain two', parent.id);
      await request(app).post(`/api/tags/transaction/${spent.uuid}`).send({ tag_id: one.id }).expect(201);
      await request(app).post(`/api/tags/transaction/${spent.uuid}`).send({ tag_id: two.id }).expect(201);
      const names = ((await request(app).get(`/api/tags/transaction/${spent.uuid}`).expect(200)).body as { name: string }[]).map((t) => t.name);
      expect(names).toEqual(['NS Plain one', 'NS Plain two']);
    });
  });
});
