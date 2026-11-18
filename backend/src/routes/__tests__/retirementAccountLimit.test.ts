import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { RETIREMENT_LIMITS, type RetirementModelAnswer } from '@nuggets/shared';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { createAccountsRoutes } from '../accounts.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * The 40-account limit's guard: a write that can include an account (a plan's row, a reset of
 * one, an account's facts) is refused when it would push out an account the model keeps now, and
 * nothing it wrote stays; a row that only repeats the default is no choice, even after the default
 * changes; and a kept account turned off by mistake can be turned back on.
 */
describe('Retirement plan account limit', () => {
  let app: Express;
  let tenant: TestTenant;
  let base: { uuid: string; id: number };
  type Ref = { id: number; uuid: string };
  const one = async <T = Ref>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
  const get = (url: string) => request(app).get(url);
  const post = (url: string, body: object) => request(app).post(url).send(body);
  const put = (url: string, body: object) => request(app).put(url).send(body);
  const del = (url: string) => request(app).delete(url);
  const limit = RETIREMENT_LIMITS.plan_accounts;

  /** An account with a balance (dollars), included by default unless hidden or given a treatment of none. */
  const account = async (name: string, dollars: number, extra: { hidden?: boolean; treatment?: string | null; split?: string | null } = {}) => {
    const made = await one(
      `INSERT INTO accounts (name, account_type, account_group, type, hide_account, tax_treatment, tax_split) VALUES ($1, 'investment', 'investments', 'Asset', $2, $3, $4) RETURNING id, uuid`,
      [name, extra.hidden ?? false, extra.treatment === undefined ? 'taxable' : extra.treatment, extra.split ?? null],
    );
    if (dollars !== 0) await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, $2, app_today() - 30, 'starting balance', 'Start')`, [made.id, dollars]);
    return made;
  };
  const model = async (planUuid = base.uuid) => (await get(`/api/retirement/plans/${planUuid}/model`).expect(200)).body as RetirementModelAnswer;
  const keptNames = async (planUuid = base.uuid) =>
    (await model(planUuid)).model.accounts
      .filter((a) => a.included)
      .map((a) => a.name)
      .sort();
  const leftOut = async (uuid: string, planUuid = base.uuid) => (await model(planUuid)).accounts.find((a) => a.account_uuid === uuid)?.left_out_for_limit;

  let fillers: Ref[];

  beforeAll(async () => {
    tenant = await createTestTenant('Retirement account limit');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    });
    app.use('/api/household-people', createHouseholdPeopleRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    app.use('/api/accounts', createAccountsRoutes());
    const created = (await post('/api/retirement/plans', { name: 'Limited' }).expect(201)).body as { uuid: string };
    base = { uuid: created.uuid, id: (await one<{ id: number }>('SELECT id FROM retirement_plans WHERE uuid = $1', [created.uuid])).id };
  });

  beforeEach(async () => {
    // Each case starts from 40 included accounts, F01 the smallest balance and F40 the largest.
    await tenant.pool.query('DELETE FROM retirement_plans WHERE parent_plan_id IS NOT NULL');
    await tenant.pool.query('DELETE FROM retirement_account_settings');
    await tenant.pool.query('DELETE FROM transactions');
    await tenant.pool.query('DELETE FROM accounts');
    fillers = [];
    for (let i = 1; i <= limit; i += 1) fillers.push(await account(`F${String(i).padStart(2, '0')}`, 1000 * i));
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  const fillerNames = () => fillers.map((_, i) => `F${String(i + 1).padStart(2, '0')}`);

  it('refuses a facts change that makes an unusable included account usable when it would push a kept one out, and writes nothing', async () => {
    // Its treatment is none: the model can't have it, so including it isn't counted.
    const later = await account('Big later', 1_000_000, { treatment: 'none' });
    await put(`/api/retirement/plans/${base.uuid}/accounts/${later.uuid}`, { included: true }).expect(200);
    expect(await keptNames()).toEqual(fillerNames());

    const refused = await put(`/api/accounts/${later.uuid}/retirement`, { tax_treatment: 'taxable' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'PLAN_ACCOUNT_LIMIT', limit, plan_name: 'Limited', pushed_account_uuids: [fillers[0]!.uuid] });
    expect(refused.body.message).toContain('“F01”');
    expect((await one<{ t: string }>('SELECT tax_treatment AS t FROM accounts WHERE id = $1', [later.id])).t).toBe('none');
    expect(await keptNames()).toEqual(fillerNames());

    // A mixed account whose split doesn't add up likewise: fixing the split is refused.
    const mixed = await account('Mixed later', 2_000_000, { treatment: 'mixed', split: '{"traditional": 60, "roth": 30}' });
    expect(await keptNames()).toEqual(fillerNames());
    const split = await put(`/api/accounts/${mixed.uuid}/retirement`, { tax_split: { traditional: 70, roth: 30 }, tax_split_as_of: '2026-01-01' });
    expect(split.status).toBe(409);
    expect(split.body.code).toBe('PLAN_ACCOUNT_LIMIT');
    expect((await one<{ s: unknown }>('SELECT tax_split AS s FROM accounts WHERE id = $1', [mixed.id])).s).toEqual({ traditional: 60, roth: 30 });

    // With a filler left out first, the change fits.
    await put(`/api/retirement/plans/${base.uuid}/accounts/${fillers[0]!.uuid}`, { included: false }).expect(200);
    await put(`/api/accounts/${later.uuid}/retirement`, { tax_treatment: 'taxable' }).expect(200);
    expect(await keptNames()).toContain('Big later');
  });

  it('refuses the whole-account PUT that sends a treatment pushing a kept account out', async () => {
    const later = await account('Whole later', 1_000_000, { treatment: 'none' });
    const refused = await put(`/api/accounts/${later.uuid}`, { name: 'Whole later', account_type: 'investment', account_group: 'investments', type: 'Asset', is_active: true, tax_treatment: 'taxable' });
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.code).toBe('PLAN_ACCOUNT_LIMIT');
    expect((await one<{ t: string }>('SELECT tax_treatment AS t FROM accounts WHERE id = $1', [later.id])).t).toBe('none');
  });

  it('serializes guarded writes: an account’s facts and a plan’s row at once can’t both pass, together pushing a kept account out', async () => {
    // Room for one: the base leaves F01 out, so 39 are included.
    await put(`/api/retirement/plans/${base.uuid}/accounts/${fillers[0]!.uuid}`, { included: false }).expect(200);
    const big = await account('Becomes taxable', 2_000_000, { treatment: 'none' });
    const hidden = await account('Hidden chosen', 3_000_000, { hidden: true });
    for (let round = 0; round < 6; round += 1) {
      await tenant.pool.query(`UPDATE accounts SET tax_treatment = 'none' WHERE id = $1`, [big.id]);
      await tenant.pool.query('DELETE FROM retirement_account_settings WHERE account_id = $1', [hidden.id]);
      // Each alone fits (a fortieth account); the two together would push F02 out.
      const [facts, row] = await Promise.all([
        put(`/api/accounts/${big.uuid}/retirement`, { tax_treatment: 'taxable' }),
        put(`/api/retirement/plans/${base.uuid}/accounts/${hidden.uuid}`, { included: true }),
      ]);
      expect([facts.status, row.status].sort(), `round ${round}: ${JSON.stringify([facts.body, row.body])}`).toEqual([200, 409]);
      const refused = facts.status === 409 ? facts : row;
      expect(refused.body.code).toBe('PLAN_ACCOUNT_LIMIT');
      expect((await model()).model.accounts.filter((a) => a.included)).toHaveLength(limit);
      expect(await leftOut(fillers[1]!.uuid)).toBe(false);
    }
    // The same account from both sides at once: one after the other, neither deadlocks.
    await tenant.pool.query(`UPDATE accounts SET tax_treatment = 'none', hide_account = true WHERE id = $1`, [big.id]);
    await tenant.pool.query('DELETE FROM retirement_account_settings WHERE account_id IN ($1, $2)', [big.id, hidden.id]);
    const [facts, row] = await Promise.all([
      put(`/api/accounts/${big.uuid}/retirement`, { tax_treatment: 'taxable' }),
      put(`/api/retirement/plans/${base.uuid}/accounts/${big.uuid}`, { included: true }),
    ]);
    expect(facts.status, JSON.stringify(facts.body)).toBe(200);
    expect(row.status, JSON.stringify(row.body)).toBe(200);
  });

  describe('a whole-account PUT that changes what the default includes', () => {
    const whole = (fields: Record<string, unknown> = {}) => ({ name: 'Edited', account_type: 'investment', account_group: 'investments', type: 'Asset', is_active: true, hide_account: false, ...fields });
    const facts = async (id: number) =>
      one<{ name: string; hide_account: boolean; close_account: boolean; account_type: string; type: string }>('SELECT name, hide_account, close_account, account_type, type FROM accounts WHERE id = $1', [id]);

    it('refuses showing a hidden account that would push a kept one out, and writes nothing', async () => {
      const hidden = await account('Hidden big', 1_000_000, { hidden: true });
      const refused = await put(`/api/accounts/${hidden.uuid}`, whole());
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body).toMatchObject({ code: 'PLAN_ACCOUNT_LIMIT', pushed_account_uuids: [fillers[0]!.uuid] });
      expect(await facts(hidden.id)).toMatchObject({ name: 'Hidden big', hide_account: true });
      // An ordinary edit that sends it hidden still, as it is, saves.
      await put(`/api/accounts/${hidden.uuid}`, whole({ hide_account: true })).expect(200);
      expect(await facts(hidden.id)).toMatchObject({ name: 'Edited', hide_account: true });
    });

    it('refuses reopening a closed account that would push a kept one out', async () => {
      const closed = await account('Closed big', 1_000_000);
      await tenant.pool.query('UPDATE accounts SET close_account = true WHERE id = $1', [closed.id]);
      const refused = await put(`/api/accounts/${closed.uuid}`, whole());
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body.code).toBe('PLAN_ACCOUNT_LIMIT');
      expect(await facts(closed.id)).toMatchObject({ name: 'Closed big', close_account: true });
      await put(`/api/accounts/${closed.uuid}`, whole({ is_active: false })).expect(200);
    });

    it('refuses a change of type that makes the suggested treatment one the plan includes', async () => {
      // No treatment set, and a type that suggests none: the plans leave it out.
      const other = await account('Other big', 1_000_000, { treatment: null });
      await tenant.pool.query(`UPDATE accounts SET account_type = 'other', account_group = 'credit_cards' WHERE id = $1`, [other.id]);
      expect(await keptNames()).toEqual(fillerNames());
      const refused = await put(`/api/accounts/${other.uuid}`, whole());
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body.code).toBe('PLAN_ACCOUNT_LIMIT');
      expect(await facts(other.id)).toMatchObject({ name: 'Other big', account_type: 'other' });
      // A subtype that suggests a treatment likewise.
      const subtype = await put(`/api/accounts/${other.uuid}`, whole({ account_type: 'other', account_group: 'credit_cards', subtype: 'Roth IRA' }));
      expect(subtype.status, JSON.stringify(subtype.body)).toBe(409);
      // Resending its type as it is saves.
      await put(`/api/accounts/${other.uuid}`, whole({ account_type: 'other', account_group: 'credit_cards' })).expect(200);
      expect(await facts(other.id)).toMatchObject({ name: 'Edited', account_type: 'other' });
    });

    it('saves an edit of a kept account that resends its facts unchanged', async () => {
      const saved = await put(`/api/accounts/${fillers[0]!.uuid}`, whole({ tax_treatment: 'taxable' }));
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(await keptNames()).toContain('Edited');
    });
  });

  it('creates an account past the limit (never refused): the plan’s model leaves the smallest out and warns, naming it', async () => {
    const created = await post('/api/accounts', { name: 'New big', account_type: 'investment', account_group: 'investments', type: 'Asset', initial_balance: 5_000_000 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const answer = await model();
    expect(answer.model.accounts.filter((a) => a.included).map((a) => a.name)).toContain('New big');
    const warning = answer.warnings.find((w) => w.code === 'PLAN_ACCOUNT_LIMIT');
    expect(warning?.message).toContain('F01');
    expect(await leftOut(fillers[0]!.uuid)).toBe(true);
  });

  it('keeps a row saved only for its contributions no choice when the account is hidden and shown again', async () => {
    const small = await account('Small', 1);
    const saved = await put(`/api/retirement/plans/${base.uuid}/accounts/${small.uuid}`, { annual_contribution: 100 });
    expect(saved.body).toMatchObject({ included: true, included_chosen: false });
    // 41 included: the smallest, Small, is left out.
    expect(await leftOut(small.uuid)).toBe(true);
    await tenant.pool.query('UPDATE accounts SET hide_account = true WHERE id = $1', [small.id]);
    // Hidden, it follows the default (left out): it doesn't become a choice that outranks the others.
    let answer = await model();
    expect(answer.model.accounts.find((a) => a.uuid === small.uuid)?.included).toBe(false);
    expect(answer.accounts.find((a) => a.account_uuid === small.uuid)?.settings?.included).toBe(false);
    expect(await keptNames()).toEqual(fillerNames());
    await tenant.pool.query('UPDATE accounts SET hide_account = false WHERE id = $1', [small.id]);
    // Shown again: included by default, ranked by its balance, so still the one left out.
    answer = await model();
    expect(answer.accounts.find((a) => a.account_uuid === small.uuid)?.left_out_for_limit).toBe(true);
    expect(await keptNames()).toEqual(fillerNames());
  });

  it('says whether included is the base plan’s choice', async () => {
    const shown = await account('Shown', 5);
    const off = await put(`/api/retirement/plans/${base.uuid}/accounts/${shown.uuid}`, { included: false });
    expect(off.body).toMatchObject({ included: false, included_chosen: true });
    // Sending what the row reads already changes nothing.
    expect((await put(`/api/retirement/plans/${base.uuid}/accounts/${shown.uuid}`, { included: false })).body).toMatchObject({ included_chosen: true });
    // Back to the default's value: no choice any more (and nothing pushed out: Shown is the smallest but one).
    await put(`/api/retirement/plans/${base.uuid}/accounts/${fillers[0]!.uuid}`, { included: false }).expect(200);
    const on = await put(`/api/retirement/plans/${base.uuid}/accounts/${shown.uuid}`, { included: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body).toMatchObject({ included: true, included_chosen: false });
  });

  it('refuses including an account in the base plan that would push a kept one out, or that the limit would leave out itself', async () => {
    const hidden = await account('Hidden big', 1_000_000, { hidden: true });
    const refused = await put(`/api/retirement/plans/${base.uuid}/accounts/${hidden.uuid}`, { included: true });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'PLAN_ACCOUNT_LIMIT', pushed_account_uuids: [fillers[0]!.uuid] });
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM retirement_account_settings WHERE account_id = $1', [hidden.id])).n).toBe(0);
    // One the default includes but the limit leaves out: saying "include it" would change nothing, so it is refused, naming it.
    const tiny = await account('Tiny', 0);
    const self = await put(`/api/retirement/plans/${base.uuid}/accounts/${tiny.uuid}`, { included: true });
    expect(self.status).toBe(409);
    expect(self.body.pushed_account_uuids).toEqual([tiny.uuid]);
  });

  it('lets the base plan turn back on an account its row left out (the default includes it)', async () => {
    const big = await account('Big back', 1_000_000);
    // Leave it out, which lets a fortieth account in, then turn it back on: allowed, and the smallest is left out again.
    await put(`/api/retirement/plans/${base.uuid}/accounts/${big.uuid}`, { included: false }).expect(200);
    expect(await keptNames()).toEqual(fillerNames());
    await put(`/api/retirement/plans/${base.uuid}/accounts/${big.uuid}`, { included: true }).expect(200);
    expect(await leftOut(fillers[0]!.uuid)).toBe(true);
    expect(await keptNames()).toContain('Big back');
  });

  it('in a scenario at the limit, turns a kept account turned off by mistake back on', async () => {
    const extra = await account('Extra small', 1);
    const scenario = (await post('/api/retirement/plans', { name: 'Mistake', parent_plan_uuid: base.uuid }).expect(201)).body as { uuid: string };
    // 41 included: Extra small is left out.
    expect(await leftOut(extra.uuid, scenario.uuid)).toBe(true);
    const kept = fillers[limit - 1]!;
    await put(`/api/retirement/plans/${scenario.uuid}/accounts/${kept.uuid}`, { included: false }).expect(200);
    // Extra small is kept now, in its place.
    expect(await leftOut(extra.uuid, scenario.uuid)).toBe(false);
    const back = await put(`/api/retirement/plans/${scenario.uuid}/accounts/${kept.uuid}`, { included: true });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await keptNames(scenario.uuid)).toContain('F40');
    expect(await leftOut(extra.uuid, scenario.uuid)).toBe(true);

    // "Use base" of just its inclusion does the same.
    await put(`/api/retirement/plans/${scenario.uuid}/accounts/${kept.uuid}`, { included: false, annual_contribution: 50 }).expect(200);
    await del(`/api/retirement/plans/${scenario.uuid}/accounts/${kept.uuid}?fields=included`).expect(200);
    expect(await keptNames(scenario.uuid)).toContain('F40');

    // A new choice in the scenario that would push a kept account out is refused.
    const hidden = await account('Scenario hidden', 500_000, { hidden: true });
    const refused = await put(`/api/retirement/plans/${scenario.uuid}/accounts/${hidden.uuid}`, { included: true });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'PLAN_ACCOUNT_LIMIT', plan_name: 'Mistake' });
  });

  it('checks a reset of a row: a scenario’s "use base" that would leave out the account it chose is refused', async () => {
    // Room for one: the base leaves F01 out.
    await put(`/api/retirement/plans/${base.uuid}/accounts/${fillers[0]!.uuid}`, { included: false }).expect(200);
    const chosen = await account('Chosen tiny', 1);
    const scenario = (await post('/api/retirement/plans', { name: 'Chooser', parent_plan_uuid: base.uuid }).expect(201)).body as { uuid: string };
    // The scenario's choice to include it ranks it first; an account added since (smaller than every filler) is then the one left out.
    await put(`/api/retirement/plans/${scenario.uuid}/accounts/${chosen.uuid}`, { included: true }).expect(200);
    const later = await account('Later', 2);
    expect(await leftOut(later.uuid, scenario.uuid)).toBe(true);
    expect(await leftOut(chosen.uuid, scenario.uuid)).toBe(false);
    for (const url of [`/api/retirement/plans/${scenario.uuid}/accounts/${chosen.uuid}`, `/api/retirement/plans/${scenario.uuid}/accounts/${chosen.uuid}?fields=included`]) {
      const reset = await del(url);
      expect(reset.status).toBe(409);
      expect(reset.body).toMatchObject({ code: 'PLAN_ACCOUNT_LIMIT', pushed_account_uuids: [chosen.uuid] });
    }
    expect(await leftOut(chosen.uuid, scenario.uuid)).toBe(false);
    // With room, the reset goes through.
    await put(`/api/retirement/plans/${scenario.uuid}/accounts/${later.uuid}`, { included: false }).expect(200);
    await del(`/api/retirement/plans/${scenario.uuid}/accounts/${chosen.uuid}`).expect(200);
  });

  it('sets several accounts at once, all or none, naming the one refused', async () => {
    const saved = await put(`/api/retirement/plans/${base.uuid}/accounts`, { account_uuids: [fillers[0]!.uuid, fillers[1]!.uuid], settings: { annual_contribution: 250 } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toEqual({ saved: 2 });
    const rows = await tenant.pool.query('SELECT annual_contribution::text AS c FROM retirement_account_settings WHERE plan_id = $1 ORDER BY id', [base.id]);
    expect(rows.rows.map((r) => r.c)).toEqual(['250.00', '250.00']);

    const hidden = await account('Bulk hidden', 900_000, { hidden: true });
    const refused = await put(`/api/retirement/plans/${base.uuid}/accounts`, { account_uuids: [fillers[2]!.uuid, hidden.uuid], settings: { included: true } });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'PLAN_ACCOUNT_LIMIT', account_uuid: hidden.uuid });
    // Nothing of it stayed, the first account's row included.
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM retirement_account_settings WHERE account_id IN ($1, $2)', [fillers[2]!.id, hidden.id])).n).toBe(0);

    const unknown = await put(`/api/retirement/plans/${base.uuid}/accounts`, { account_uuids: ['00000000-0000-7000-8000-000000000000'], settings: { included: false } });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'account_uuids' });
    const empty = await put(`/api/retirement/plans/${base.uuid}/accounts`, { account_uuids: [fillers[0]!.uuid], settings: {} });
    expect(empty.status).toBe(400);
    const twice = await put(`/api/retirement/plans/${base.uuid}/accounts`, { account_uuids: [fillers[0]!.uuid, fillers[0]!.uuid], settings: { included: false } });
    expect(twice.status).toBe(400);
  });
});
