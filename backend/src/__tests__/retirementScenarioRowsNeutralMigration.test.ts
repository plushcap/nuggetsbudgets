import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * The migration that clears what a scenario's rows stored in the person-naming fields they don't
 * override (a milestone, a cash flow's start, end and owner): run inside one transaction that is
 * rolled back (a migration's test, so it runs alone), over rows as an earlier release wrote them.
 * A base plan's rows, and a scenario's fields it does override, are left as they are.
 */

const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;

const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261117135709_retirement_scenario_rows_neutral.sql');

describeDb('the retirement scenario rows migration', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('retirement scenario rows migration');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });

  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  it('clears the people a scenario row names only in fields it doesn’t override', async () => {
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      const id = async (text: string, params: unknown[] = []) => (await client.query(text, params)).rows[0].id as number;
      const kid = await id(`INSERT INTO household_people (tenant_id, name, birth_date, relationship) VALUES ($1, 'Kid', '2015-01-01', 'child') RETURNING id`, [tenant.tenantId]);
      const base = await id(`INSERT INTO retirement_plans (tenant_id, name) VALUES ($1, 'Base') RETURNING id`, [tenant.tenantId]);
      const scenario = await id(`INSERT INTO retirement_plans (tenant_id, name, parent_plan_id) VALUES ($1, 'Scenario', $2) RETURNING id`, [tenant.tenantId, base]);
      const item = await id(`INSERT INTO budget_items (tenant_id, name, expense_type) VALUES ($1, 'School', 'Expense') RETURNING id`, [tenant.tenantId]);
      const item2 = await id(`INSERT INTO budget_items (tenant_id, name, expense_type) VALUES ($1, 'Camp', 'Expense') RETURNING id`, [tenant.tenantId]);
      const fate = (plan: number, budgetItem: number, overridden: string[]) =>
        id(
          `INSERT INTO retirement_spending_items (tenant_id, plan_id, budget_item_id, fate, milestone_kind, milestone_person_id, milestone_age_years, inflation_class, overridden_fields)
           VALUES ($1, $2, $3, 'ends', 'person_age', $4, 18, 'education', $5) RETURNING id`,
          [tenant.tenantId, plan, budgetItem, kid, overridden],
        );
      const baseFate = await fate(base, item, []);
      // As an earlier release wrote a scenario's row: the merged row whole, only the inflation overridden.
      const staleFate = await fate(scenario, item, ['inflation_class']);
      const ownFate = await fate(scenario, item2, ['fate', 'change_percent', 'milestone_kind', 'milestone_person_id', 'milestone_age_years', 'milestone_date']);
      const flow = (plan: number, overrides: number | null, overridden: string[]) =>
        id(
          `INSERT INTO retirement_cash_flows (tenant_id, plan_id, name, direction, kind, amount, frequency, start_kind, start_person_id, start_age_years,
                                              end_kind, end_person_id, end_age_years, owner_person_id, overrides_cash_flow_id, overridden_fields)
           VALUES ($1, $2, 'Allowance', 'expense', 'expense', 100, 'monthly', 'person_age', $3, 10, 'person_age', $3, 18, $3, $4, $5) RETURNING id`,
          [tenant.tenantId, plan, kid, overrides, overridden],
        );
      const baseFlow = await flow(base, null, []);
      const otherBase = await flow(base, null, []);
      const staleChange = await flow(scenario, baseFlow, ['amount']);
      const endChange = await flow(scenario, otherBase, ['end_kind', 'end_person_id', 'end_age_years', 'end_date']);
      const addition = await flow(scenario, null, []);

      await client.query(up);

      const fates = (await client.query('SELECT id, fate, milestone_kind, milestone_person_id, inflation_class FROM retirement_spending_items WHERE id = ANY($1) ORDER BY id', [[baseFate, staleFate, ownFate]])).rows;
      expect(fates).toEqual([
        { id: baseFate, fate: 'ends', milestone_kind: 'person_age', milestone_person_id: kid, inflation_class: 'education' },
        { id: staleFate, fate: 'continues', milestone_kind: null, milestone_person_id: null, inflation_class: 'education' },
        { id: ownFate, fate: 'ends', milestone_kind: 'person_age', milestone_person_id: kid, inflation_class: 'education' },
      ]);
      const flows = (
        await client.query('SELECT id, start_kind, start_person_id, end_kind, end_person_id, owner_person_id FROM retirement_cash_flows WHERE id = ANY($1) ORDER BY id', [
          [baseFlow, otherBase, staleChange, endChange, addition],
        ])
      ).rows;
      const full = { start_kind: 'person_age', start_person_id: kid, end_kind: 'person_age', end_person_id: kid, owner_person_id: kid };
      expect(flows).toEqual([
        { id: baseFlow, ...full },
        { id: otherBase, ...full },
        { id: staleChange, start_kind: 'now', start_person_id: null, end_kind: 'never', end_person_id: null, owner_person_id: null },
        { id: endChange, start_kind: 'now', start_person_id: null, end_kind: 'person_age', end_person_id: kid, owner_person_id: null },
        { id: addition, ...full },
      ]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
