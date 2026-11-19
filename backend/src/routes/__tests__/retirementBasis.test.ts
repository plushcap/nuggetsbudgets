import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { RetirementBasisAnswer, RetirementModelAnswer, TransactionBasisAnswer } from '@nuggets/shared';
import { createRetirementBasisRoutes } from '../retirementBasis.js';
import { createRetirementRoutes } from '../retirement.js';
import { createTransactionsRoutes } from '../transactions.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { layersOf } from '../../services/retirementBasis/layers.js';

/**
 * A retirement account's tax basis through its routes (RetirementBasisService): a transaction's
 * entries and their checks, entries with no transaction (an opening basis, a conversion inside the
 * account), the layers they make (an IRA's ordering, a workplace plan's pro rata), the rules and the
 * tagger, the to-tag list, the plan's model, and another ledger's rows unseen. Made-up figures.
 */

type Ref = { id: number; uuid: string };

describe('retirement basis routes', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let rothIra: Ref;
  let k401: Ref;
  let checking: Ref;
  let brokerage: Ref;
  let othersAccount: Ref;
  const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query(text, params)).rows[0] as Ref;
  const tx = (account: Ref, amount: string, date: string, description: string, type = 'income') =>
    one(tenant, `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, $2, $3, $4, $5) RETURNING id, uuid`, [account.id, amount, date, type, description]);
  const basis = async (account: Ref): Promise<RetirementBasisAnswer> => {
    const res = await request(app).get(`/api/retirement-basis/accounts/${account.uuid}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as RetirementBasisAnswer;
  };

  beforeAll(async () => {
    tenant = await createTestTenant('retirement basis routes');
    other = await createTestTenant('retirement basis routes other');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/retirement-basis', createRetirementBasisRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    app.use('/api/transactions', createTransactionsRoutes());
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    rothIra = await one(tenant, `INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Roth IRA', 'investment', 'investments', 'Asset', 'Roth IRA') RETURNING id, uuid`);
    k401 = await one(
      tenant,
      `INSERT INTO accounts (name, account_type, account_group, type, subtype, tax_treatment, tax_split) VALUES ('401(k)', 'investment', 'investments', 'Asset', '401k', 'mixed', '{"traditional": 75, "roth": 25}') RETURNING id, uuid`,
    );
    checking = await one(tenant, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    brokerage = await one(tenant, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Brokerage', 'investment', 'investments', 'Asset') RETURNING id, uuid`);
    othersAccount = await one(other, `INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Their Roth', 'investment', 'investments', 'Asset', 'Roth IRA') RETURNING id, uuid`);
    // The Roth IRA: $10,000 of a starting balance (market history), then deposits.
    await tx(rothIra, '10000.00', '2024-01-02', 'Start', 'starting balance');
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  describe('a transaction’s entries', () => {
    it('records a deposit as a Roth contribution, which the layers count', async () => {
      const deposit = await tx(rothIra, '6000.00', '2024-03-01', 'Contribution');
      const put = await request(app)
        .put(`/api/retirement-basis/transactions/${deposit.uuid}`)
        .send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2023, amount: '6000.00' }] });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      const answer = put.body as TransactionBasisAnswer;
      expect(answer.eligible).toBe(true);
      expect(answer.entries).toEqual([expect.objectContaining({ kind: 'contribution', source: 'roth', tax_year: 2023, amount: '6000.00', origin: 'member', entry_date: '2024-03-01' })]);
      const layers = (await basis(rothIra)).layers;
      expect(layers).toMatchObject({ ordering: 'ira', contributions_cents: 600_000, first_tax_year: 2023, roth_balance_cents: 1_600_000, earnings_cents: 1_000_000 });
    });

    it('replaces them all on a second PUT, and clears them with none', async () => {
      const deposit = await tx(rothIra, '100.00', '2024-04-01', 'Deposit');
      const url = `/api/retirement-basis/transactions/${deposit.uuid}`;
      await request(app).put(url).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2024, amount: '100.00' }] }).expect(200);
      const second = await request(app).put(url).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2024, amount: '60.00' }, { kind: 'rollover_in', source: 'roth', tax_year: 2024, amount: '40.00' }] });
      expect(second.body.entries).toHaveLength(2);
      const cleared = await request(app).put(url).send({ entries: [] });
      expect(cleared.body.entries).toEqual([]);
    });

    it('refuses more than the transaction, the wrong sign or kind, and a balance adjustment', async () => {
      const deposit = await tx(rothIra, '50.00', '2024-05-01', 'Deposit');
      const url = `/api/retirement-basis/transactions/${deposit.uuid}`;
      const over = await request(app).put(url).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2024, amount: '30.00' }, { kind: 'contribution', source: 'roth', tax_year: 2024, amount: '30.00' }] });
      expect(over.status).toBe(400);
      expect(over.body.code).toBe('BASIS_OVER_TRANSACTION');
      const negative = await request(app).put(url).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2024, amount: '-5.00' }] });
      expect(negative.body.code).toBe('INVALID_BASIS_ENTRY');
      const distribution = await request(app).put(url).send({ entries: [{ kind: 'distribution', source: 'roth', tax_year: 2024, amount: '5.00' }] });
      expect(distribution.body.code).toBe('INVALID_BASIS_ENTRY');
      const adjustment = await tx(rothIra, '75.00', '2024-05-02', 'Market', 'balance adjustment');
      const refused = await request(app).put(`/api/retirement-basis/transactions/${adjustment.uuid}`).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2024, amount: '75.00' }] });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('NOT_BASIS_TRANSACTION');
      await request(app).delete(`/api/transactions/${adjustment.uuid}`);
    });

    it('refuses an account that isn’t a retirement one', async () => {
      const pay = await tx(checking, '100.00', '2024-05-01', 'Pay');
      const res = await request(app).put(`/api/retirement-basis/transactions/${pay.uuid}`).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2024, amount: '100.00' }] });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('NOT_RETIREMENT_ACCOUNT');
      expect((await request(app).get(`/api/retirement-basis/accounts/${brokerage.uuid}/`)).body.layers).toBeDefined();
      expect((await request(app).post(`/api/retirement-basis/accounts/${brokerage.uuid}/entries`).send({ kind: 'opening', source: 'roth', tax_year: 2024, amount: '1.00', entry_date: '2024-01-01' })).body.code).toBe(
        'NOT_RETIREMENT_ACCOUNT',
      );
    });
  });

  describe('entries with no transaction, and the layers', () => {
    it('records a conversion inside the account as its two sides', async () => {
      const res = await request(app).post(`/api/retirement-basis/accounts/${k401.uuid}/conversions`).send({ amount: '1000.00', tax_year: 2024, entry_date: '2024-06-01' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.entries.map((e: { source: string; amount: string }) => [e.source, e.amount]).sort()).toEqual([['pre_tax', '-1000.00'], ['roth', '1000.00']]);
      const layers = (await basis(k401)).layers;
      expect(layers.ordering).toBe('pro_rata');
      expect(layers.conversions).toEqual([{ tax_year: 2024, cents: 100_000, taxable_cents: 100_000 }]);
      expect(layers.pre_tax_recorded_cents).toBe(-100_000);
    });

    it('sets an opening basis, replacing the one before, and the first Roth year', async () => {
      const url = `/api/retirement-basis/accounts/${rothIra.uuid}/opening`;
      await request(app).put(url).send({ as_of: '2023-12-31', roth_contributions: '1.00', conversions: [], first_tax_year: null }).expect(200);
      const res = await request(app)
        .put(url)
        .send({ as_of: '2023-12-31', roth_contributions: '2000.00', conversions: [{ tax_year: 2021, amount: '500.00' }, { tax_year: 2019, amount: '300.00' }], first_tax_year: 2015 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const answer = res.body as RetirementBasisAnswer;
      expect(answer.entries.filter((e) => e.opening)).toHaveLength(3);
      expect(answer.layers).toMatchObject({ first_tax_year: 2015, first_tax_year_set: 2015, contributions_cents: 800_000, conversions: [{ tax_year: 2019, cents: 30_000, taxable_cents: 30_000 }, { tax_year: 2021, cents: 50_000, taxable_cents: 50_000 }] });
    });

    it('takes a Roth IRA distribution from the contributions, then the conversions oldest first', async () => {
      // Contributions 8,000 (6,000 + the opening 2,000), conversions 300 (2019) and 500 (2021): take 8,500.
      const out = await tx(rothIra, '-8500.00', '2024-07-01', 'Withdrawal', 'expense');
      await request(app).put(`/api/retirement-basis/transactions/${out.uuid}`).send({ entries: [{ kind: 'distribution', source: 'roth', tax_year: 2024, amount: '-8500.00' }] }).expect(200);
      const layers = (await basis(rothIra)).layers;
      expect(layers.contributions_cents).toBe(0);
      expect(layers.conversions).toEqual([{ tax_year: 2021, cents: 30_000, taxable_cents: 30_000 }]);
    });

    it('edits an entry, which becomes the member’s, and deletes one', async () => {
      const made = await request(app).post(`/api/retirement-basis/accounts/${rothIra.uuid}/entries`).send({ kind: 'correction', source: 'roth', tax_year: 2024, amount: '10.00', entry_date: '2024-08-01' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const patched = await request(app).patch(`/api/retirement-basis/entries/${made.body.uuid}`).send({ amount: '12.50', notes: 'Statement says so' });
      expect(patched.body).toMatchObject({ amount: '12.50', notes: 'Statement says so', origin: 'member' });
      const refused = await request(app).post(`/api/retirement-basis/accounts/${rothIra.uuid}/entries`).send({ kind: 'opening', source: 'roth', tax_year: 2024, amount: '-1.00', entry_date: '2024-08-01' });
      expect(refused.body.code).toBe('INVALID_BASIS_ENTRY');
      await request(app).delete(`/api/retirement-basis/entries/${made.body.uuid}`).expect(200);
      expect((await request(app).delete(`/api/retirement-basis/entries/${made.body.uuid}`)).status).toBe(404);
    });
  });

  describe('rules and the tagger', () => {
    it('tags untagged deposits by the first matching rule, asking about an early-year IRA deposit', async () => {
      const rule = await request(app)
        .post(`/api/retirement-basis/accounts/${rothIra.uuid}/rules`)
        .send({ name: 'From checking', direction: 'in', match_method: 'contains', match_text: 'ira contrib', result_kind: 'contribution', result_source: 'roth', tax_year_rule: 'ask_if_before_april_15' });
      expect(rule.status, JSON.stringify(rule.body)).toBe(201);
      const early = await tx(rothIra, '700.00', '2025-02-10', 'IRA CONTRIB ONLINE');
      const later = await tx(rothIra, '300.00', '2025-06-10', 'IRA Contrib online');
      const dividend = await tx(rothIra, '12.00', '2025-06-30', 'IRA contrib dividend reinvest');
      const res = await request(app).post(`/api/retirement-basis/accounts/${rothIra.uuid}/apply-rules`);
      expect(res.body).toEqual({ tagged: 2, entries: 2 });
      const entries = (await basis(rothIra)).entries;
      expect(entries.find((e) => e.transaction_uuid === early.uuid)).toMatchObject({ origin: 'rule', tax_year: 2025, needs_confirmation: true, rule_uuid: rule.body.uuid });
      expect(entries.find((e) => e.transaction_uuid === later.uuid)).toMatchObject({ needs_confirmation: false });
      expect(entries.some((e) => e.transaction_uuid === dividend.uuid)).toBe(false);
      // The to-tag list: the early one, to confirm, and untagged deposits; never the dividend.
      const list = await request(app).get('/api/transactions/paginated').query({ basis_to_tag: 'true', limit: 100 });
      expect(list.status, JSON.stringify(list.body)).toBe(200);
      const uuids = (list.body.transactions as { uuid: string }[]).map((t) => t.uuid);
      expect(uuids).toContain(early.uuid);
      expect(uuids).not.toContain(later.uuid);
      expect(uuids).not.toContain(dividend.uuid);
      // Confirming it takes it off.
      const entry = entries.find((e) => e.transaction_uuid === early.uuid);
      await request(app).patch(`/api/retirement-basis/entries/${entry?.uuid}`).send({ needs_confirmation: false }).expect(200);
      const after = await request(app).get('/api/transactions/paginated').query({ basis_to_tag: 'true', limit: 100 });
      expect((after.body.transactions as { uuid: string }[]).map((t) => t.uuid)).not.toContain(early.uuid);
    });

    it('never retags a transaction a member tagged', async () => {
      const deposit = await tx(rothIra, '20.00', '2025-07-01', 'IRA contrib');
      await request(app).put(`/api/retirement-basis/transactions/${deposit.uuid}`).send({ entries: [{ kind: 'rollover_in', source: 'roth', tax_year: 2025, amount: '20.00' }] }).expect(200);
      await request(app).post(`/api/retirement-basis/accounts/${rothIra.uuid}/apply-rules`).expect(200);
      const entries = (await request(app).get(`/api/retirement-basis/transactions/${deposit.uuid}`)).body.entries;
      expect(entries).toEqual([expect.objectContaining({ kind: 'rollover_in', origin: 'member' })]);
    });

    it('splits a workplace plan’s deposit by the base plan’s contribution split, else its tax split', async () => {
      const pay = await tx(k401, '400.00', '2025-01-15', 'Contribution');
      const res = await request(app).post(`/api/retirement-basis/accounts/${k401.uuid}/apply-rules`);
      expect(res.body.tagged).toBeGreaterThanOrEqual(1);
      const entries = (await request(app).get(`/api/retirement-basis/transactions/${pay.uuid}`)).body.entries as { source: string; amount: string; origin: string }[];
      expect(entries.map((e) => [e.source, e.amount, e.origin]).sort()).toEqual([
        ['pre_tax', '300.00', 'default_split'],
        ['roth', '100.00', 'default_split'],
      ]);
    });

    it('refuses a rule that doesn’t fit together, and a counterpart of another ledger', async () => {
      const url = `/api/retirement-basis/accounts/${rothIra.uuid}/rules`;
      const mismatch = await request(app).post(url).send({ name: 'x', direction: 'out', result_kind: 'contribution', result_source: 'roth' });
      expect(mismatch.status).toBe(400);
      const regex = await request(app).post(url).send({ name: 'x', direction: 'in', match_method: 'regex', match_text: '(a+)+$', result_kind: 'contribution', result_source: 'roth' });
      expect(regex.status).toBe(400);
      const foreign = await request(app).post(url).send({ name: 'x', direction: 'in', counterpart_account_uuid: othersAccount.uuid, result_kind: 'contribution', result_source: 'roth' });
      expect(foreign.status).toBe(400);
      const made = await request(app).post(url).send({ name: 'Out', direction: 'out', counterpart_account_uuid: checking.uuid, result_kind: 'distribution', result_source: 'roth', priority: 5 });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      expect(made.body).toMatchObject({ counterpart_account_uuid: checking.uuid, counterpart_account_name: 'Checking' });
      const patched = await request(app).patch(`/api/retirement-basis/rules/${made.body.uuid}`).send({ direction: 'in' });
      expect(patched.status).toBe(400);
      const renamed = await request(app).patch(`/api/retirement-basis/rules/${made.body.uuid}`).send({ name: 'Withdrawals', is_active: false });
      expect(renamed.body).toMatchObject({ name: 'Withdrawals', is_active: false });
      await request(app).delete(`/api/retirement-basis/rules/${made.body.uuid}`).expect(200);
    });
  });

  describe('the plan’s model', () => {
    it('carries the layers and the untagged deposits of a Roth account', async () => {
      await tx(rothIra, '55.00', '2025-08-01', 'Mystery deposit');
      const plan = await request(app).post('/api/retirement/plans').send({ name: 'Base' });
      expect(plan.status, JSON.stringify(plan.body)).toBe(201);
      const model = (await request(app).get(`/api/retirement/plans/${plan.body.uuid}/model`)).body as RetirementModelAnswer;
      const account = model.model.accounts.find((a) => a.uuid === rothIra.uuid);
      expect(account?.roth_layers).toMatchObject({ ordering: 'ira', first_tax_year: 2015 });
      expect(account?.untagged_transactions?.count).toBeGreaterThanOrEqual(1);
      expect(model.warnings.some((w) => w.code === 'ROTH_UNTAGGED' && w.account_uuid === rothIra.uuid)).toBe(true);
      // The 401(k)'s entries are only of its synced history, with no opening basis: no layers yet,
      // which would count the Roth money already there as earnings.
      expect(model.model.accounts.find((a) => a.uuid === k401.uuid)?.roth_layers).toBeUndefined();
      // An account with nothing recorded has no layers: the brokerage's money isn't Roth.
      expect(model.model.accounts.find((a) => a.uuid === brokerage.uuid)?.roth_layers).toBeUndefined();
    });
  });

  describe('a workplace deposit with the base plan’s settings', () => {
    it('splits the employer’s share out by what each pays a year, then the member’s by their split', async () => {
      const plans = await request(app).get('/api/retirement/plans');
      const planUuid = (plans.body.base?.uuid as string | undefined) ?? (await request(app).post('/api/retirement/plans').send({ name: 'Base' })).body.uuid;
      // The member pays 6,000 a year half Roth, the employer 3,000 pre-tax.
      const put = await request(app)
        .put(`/api/retirement/plans/${planUuid}/accounts/${k401.uuid}`)
        .send({ annual_contribution: '6000.00', annual_employer_contribution: '3000.00', contribution_split: { traditional: 50, roth: 50 }, employer_contribution_treatment: 'traditional' });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      const pay = await tx(k401, '900.00', '2026-02-13', 'PAYROLL CONTRIB');
      await request(app).post(`/api/retirement-basis/accounts/${k401.uuid}/apply-rules`).expect(200);
      const entries = (await request(app).get(`/api/retirement-basis/transactions/${pay.uuid}`)).body.entries as { source: string; amount: string; needs_confirmation: boolean }[];
      expect(entries.map((e) => [e.source, e.amount]).sort()).toEqual([
        ['employer', '300.00'],
        ['pre_tax', '300.00'],
        ['roth', '300.00'],
      ]);
      expect(entries.every((e) => !e.needs_confirmation)).toBe(true);
    });

    it('counts a deposit saved partly split as untagged, by what is left', async () => {
      const deposit = await tx(rothIra, '500.00', '2026-03-02', 'Partly said');
      await request(app).put(`/api/retirement-basis/transactions/${deposit.uuid}`).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2026, amount: '200.00' }] }).expect(200);
      const answer = await basis(rothIra);
      expect(answer.untagged_transactions.find((d) => d.transaction_uuid === deposit.uuid)?.amount).toBe('300.00');
    });
  });

  describe('another ledger', () => {
    it('can’t see or write this one’s, nor this one theirs', async () => {
      expect((await request(app).get(`/api/retirement-basis/accounts/${othersAccount.uuid}`)).status).toBe(404);
      const theirs = await one(other, `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 10, '2025-01-01', 'income', 'x') RETURNING id, uuid`, [othersAccount.id]);
      expect((await request(app).put(`/api/retirement-basis/transactions/${theirs.uuid}`).send({ entries: [] })).status).toBe(404);
      const seen = await other.pool.query('SELECT count(*)::int AS n FROM retirement_basis_entries');
      expect(seen.rows[0].n).toBe(0);
    });
  });
});

describe('layersOf, a workplace plan’s pro rata distribution', () => {
  it('takes the basis by its share of the Roth balance the day before, each layer by its share', () => {
    const entries = [
      { entry_date: '2024-01-01', kind: 'contribution', source: 'roth', tax_year: 2024, cents: 30_000, taxable_cents: null, needs_confirmation: false },
      { entry_date: '2024-01-01', kind: 'conversion', source: 'roth', tax_year: 2022, cents: 10_000, taxable_cents: null, needs_confirmation: false },
      { entry_date: '2025-01-01', kind: 'distribution', source: 'roth', tax_year: 2025, cents: -50_000, taxable_cents: null, needs_confirmation: false },
    ];
    // Basis 40,000 of a 100,000 balance: 40% of the 50,000 taken is basis, 20,000: half of each layer.
    const layers = layersOf('pro_rata', entries, () => 100_000);
    expect(layers.contributions).toBe(15_000);
    expect(layers.conversions.get(2022)).toEqual({ cents: 5_000, taxable: 5_000 });
    expect(layersOf('ira', entries, () => null).contributions).toBe(0);
    expect(layersOf('ira', entries, () => null).conversions.get(2022)).toEqual({ cents: 0, taxable: 0 });
  });
});
