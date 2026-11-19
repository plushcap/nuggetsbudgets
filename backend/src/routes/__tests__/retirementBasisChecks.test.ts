import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { BasisEntry, RetirementBasisAnswer, RetirementModelAnswer } from '@nuggets/shared';
import { createRetirementBasisRoutes } from '../retirementBasis.js';
import { createRetirementRoutes } from '../retirement.js';
import { createTransactionsRoutes } from '../transactions.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * What a retirement account's basis must not get wrong: a rollover, a transfer or a market move
 * split as contributions; an opening basis sent as an entry not counting as one; a backdoor
 * conversion owing the 10%; entries that no longer fit their transaction counting in full; the
 * untagged count disagreeing with the list to tag; and the inputs refused. Made-up figures.
 */

type Ref = { id: number; uuid: string };

describe('retirement basis: what it must not get wrong', () => {
  let app: Express;
  let tenant: TestTenant;
  let k401: Ref;
  let oldPlan: Ref;
  let roth: Ref;
  let planUuid: string;
  const one = async (text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as Ref;
  const tx = (account: Ref, amount: string, date: string, description: string, type = 'income', from: Ref | null = null) =>
    one(`INSERT INTO transactions (account_id, amount, transaction_date, type, description, transfer_source_account_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, uuid`, [
      account.id,
      amount,
      date,
      type,
      description,
      from?.id ?? null,
    ]);
  const basis = async (account: Ref): Promise<RetirementBasisAnswer> => {
    const res = await request(app).get(`/api/retirement-basis/accounts/${account.uuid}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as RetirementBasisAnswer;
  };
  const entriesOf = async (t: Ref): Promise<BasisEntry[]> => (await request(app).get(`/api/retirement-basis/transactions/${t.uuid}`)).body.entries as BasisEntry[];
  const modelAccount = async (account: Ref) => {
    const model = (await request(app).get(`/api/retirement/plans/${planUuid}/model`)).body as RetirementModelAnswer;
    return { account: model.model.accounts.find((a) => a.uuid === account.uuid), warnings: model.warnings };
  };

  beforeAll(async () => {
    tenant = await createTestTenant('retirement basis checks');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/retirement-basis', createRetirementBasisRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    app.use('/api/transactions', createTransactionsRoutes());
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    k401 = await one(
      `INSERT INTO accounts (name, account_type, account_group, type, subtype, tax_treatment, tax_split) VALUES ('Work 401(k)', 'investment', 'investments', 'Asset', '401k', 'mixed', '{"traditional": 50, "roth": 50}') RETURNING id, uuid`,
    );
    oldPlan = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Old plan', 'investment', 'investments', 'Asset') RETURNING id, uuid`);
    roth = await one(`INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('A Roth IRA', 'investment', 'investments', 'Asset', 'Roth IRA') RETURNING id, uuid`);
    await tx(roth, '20000.00', '2024-01-02', 'Start', 'starting balance');
    const plan = await request(app).post('/api/retirement/plans').send({ name: 'Base' });
    expect(plan.status, JSON.stringify(plan.body)).toBe(201);
    planUuid = plan.body.uuid as string;
    const put = await request(app)
      .put(`/api/retirement/plans/${planUuid}/accounts/${k401.uuid}`)
      .send({ annual_contribution: '6000.00', annual_employer_contribution: '3000.00', contribution_split: { traditional: 50, roth: 50 }, employer_contribution_treatment: 'traditional' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  describe('the plan’s split', () => {
    it('never splits a rollover, a transfer or a market move as contributions; an ordinary contribution still is', async () => {
      const rollover = await tx(k401, '90000.00', '2026-02-01', 'ROLLOVER FROM PRIOR PLAN', 'transfer', oldPlan);
      const transfer = await tx(k401, '500.00', '2026-02-02', 'Transfer in');
      const market = await tx(k401, '1234.56', '2026-03-01', 'Change in Market Value');
      const gain = await tx(k401, '40.00', '2026-03-02', 'Realized gain/loss');
      const pay = await tx(k401, '900.00', '2026-03-13', 'PAYROLL CONTRIB');
      await request(app).post(`/api/retirement-basis/accounts/${k401.uuid}/apply-rules`).expect(200);
      expect(await entriesOf(rollover)).toEqual([]);
      expect(await entriesOf(transfer)).toEqual([]);
      expect(await entriesOf(market)).toEqual([]);
      expect(await entriesOf(gain)).toEqual([]);
      expect((await entriesOf(pay)).map((e) => [e.source, e.amount]).sort()).toEqual([
        ['employer', '300.00'],
        ['pre_tax', '300.00'],
        ['roth', '300.00'],
      ]);
      // The rollover and the transfer wait to be tagged; a market move or a gain is never basis.
      const list = await request(app).get('/api/transactions/paginated').query({ basis_to_tag: 'true', limit: 100 });
      const uuids = (list.body.transactions as { uuid: string }[]).map((t) => t.uuid);
      expect(uuids).toEqual(expect.arrayContaining([rollover.uuid, transfer.uuid]));
      expect(uuids).not.toContain(market.uuid);
      expect(uuids).not.toContain(gain.uuid);
    });
  });

  describe('the plan’s split is an allowlist', () => {
    it('splits only a deposit that says it is a contribution; anything else waits to be tagged', async () => {
      const untouched = ['Earnings', 'Loan Repayment', 'In-Plan Roth Conversion', 'Transferred In', 'Exchange In', 'Contribution Adjustment', 'Contribution Reversal', 'Appreciation', 'Fund Exchange'];
      const split = ['Payroll Contribution', 'Employer Match', 'Salary Deferral'];
      const made = new Map<string, Ref>();
      for (const d of [...untouched, ...split]) made.set(d, await tx(k401, '90.00', '2026-05-04', d));
      await request(app).post(`/api/retirement-basis/accounts/${k401.uuid}/apply-rules`).expect(200);
      for (const d of untouched) expect(await entriesOf(made.get(d) as Ref), d).toEqual([]);
      for (const d of split) expect((await entriesOf(made.get(d) as Ref)).length, d).toBeGreaterThan(0);
      const list = await request(app).get('/api/transactions/paginated').query({ basis_to_tag: 'true', account_uuid: k401.uuid, limit: 200 });
      const listed = new Set((list.body.transactions as { uuid: string }[]).map((t) => t.uuid));
      // Each one the split didn't touch is listed to tag, but a description of investment income, which is never suggested.
      for (const d of untouched.filter((d) => d !== 'Earnings' && d !== 'Appreciation')) expect(listed.has((made.get(d) as Ref).uuid), d).toBe(true);
    });

    it('tags a description that names its source as that source, whole', async () => {
      const cases: [string, [string, string][]][] = [
        ['Roth Deferral', [['roth', '90.00']]],
        ['EE PRE-TAX', [['pre_tax', '90.00']]],
        ['After-Tax Contribution', [['after_tax', '90.00']]],
        ['ER Match', [['employer', '90.00']]],
        ['Safe Harbor Nonelective', [['employer', '90.00']]],
        ['Payroll Contribution', [['employer', '30.00'], ['pre_tax', '30.00'], ['roth', '30.00']]],
        ['Contribution Adjustment', []],
        ['TRNSFR IN', []],
        ['Matching gift', []],
      ];
      const made = new Map<string, Ref>();
      for (const [d] of cases) made.set(d, await tx(k401, '90.00', '2026-06-04', d));
      await request(app).post(`/api/retirement-basis/accounts/${k401.uuid}/apply-rules`).expect(200);
      for (const [d, want] of cases) {
        const got = (await entriesOf(made.get(d) as Ref)).map((e) => [e.source, e.amount]).sort();
        expect(got, d).toEqual(want);
      }
    });

    it('counts a member’s entries whatever the description says (“…Interest Fund”)', async () => {
      const ira = await one(`INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Words Roth', 'investment', 'investments', 'Asset', 'Roth IRA') RETURNING id, uuid`);
      const deposit = await tx(ira, '700.00', '2026-02-02', 'Payroll Contribution - Stable Value Interest Fund');
      await request(app).put(`/api/retirement-basis/transactions/${deposit.uuid}`).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2026, amount: '700.00' }] }).expect(200);
      expect((await basis(ira)).layers.contributions_cents).toBe(70_000);
    });
  });

  describe('editing an entry', () => {
    it('keeps a conversion’s taxable part fitting its amount, or refuses with a 400', async () => {
      const ira = await one(`INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Edit Roth', 'investment', 'investments', 'Asset', 'Roth IRA') RETURNING id, uuid`);
      const all = await request(app).post(`/api/retirement-basis/accounts/${ira.uuid}/conversions`).send({ amount: '2000.00', tax_year: 2025, entry_date: '2025-03-01' });
      const allRoth = (all.body.entries as BasisEntry[]).find((e) => e.source === 'roth') as BasisEntry;
      // All of it taxable: the taxable part follows the amount down, and up.
      const down = await request(app).patch(`/api/retirement-basis/entries/${allRoth.uuid}`).send({ amount: '500.00' });
      expect(down.status, JSON.stringify(down.body)).toBe(200);
      expect(down.body.taxable_amount).toBeNull();
      const up = await request(app).patch(`/api/retirement-basis/entries/${allRoth.uuid}`).send({ amount: '3000.00' });
      expect(up.body).toMatchObject({ amount: '3000.00', taxable_amount: null });
      expect((await basis(ira)).layers.conversions).toContainEqual({ tax_year: 2025, cents: 300_000, taxable_cents: 300_000 });
      // A part that equals the amount is all of it.
      const whole = await request(app).patch(`/api/retirement-basis/entries/${allRoth.uuid}`).send({ taxable_amount: '3000.00' });
      expect(whole.body.taxable_amount).toBeNull();
      const part = await request(app).post(`/api/retirement-basis/accounts/${ira.uuid}/conversions`).send({ amount: '2000.00', tax_year: 2026, entry_date: '2026-03-01', taxable_amount: '1500.00' });
      const partRoth = (part.body.entries as BasisEntry[]).find((e) => e.source === 'roth') as BasisEntry;
      const refused = await request(app).patch(`/api/retirement-basis/entries/${partRoth.uuid}`).send({ amount: '500.00' });
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe('INVALID_BASIS_ENTRY');
      const both = await request(app).patch(`/api/retirement-basis/entries/${partRoth.uuid}`).send({ amount: '500.00', taxable_amount: '100.00' });
      expect(both.status, JSON.stringify(both.body)).toBe(200);
      expect(both.body).toMatchObject({ amount: '500.00', taxable_amount: '100.00' });
      const kept = await request(app).patch(`/api/retirement-basis/entries/${partRoth.uuid}`).send({ notes: 'From the 1099-R' });
      expect(kept.body.taxable_amount).toBe('100.00');
    });

    it('refuses an edit that turns money in into money out: the transaction is tagged again', async () => {
      const ira = await one(`INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Flip Roth', 'investment', 'investments', 'Asset', 'Roth IRA') RETURNING id, uuid`);
      const deposit = await tx(ira, '6000.00', '2024-03-01', 'Contribution');
      await request(app).put(`/api/retirement-basis/transactions/${deposit.uuid}`).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2024, amount: '6000.00' }] }).expect(200);
      await tenant.pool.query(`UPDATE transactions SET amount = -600, type = 'expense' WHERE id = $1`, [deposit.id]);
      const entry = (await entriesOf(deposit))[0] as BasisEntry;
      expect(entry.stale).toBe(true);
      const flip = await request(app).patch(`/api/retirement-basis/entries/${entry.uuid}`).send({ amount: '-600.00' });
      expect(flip.status).toBe(400);
      expect(flip.body.code).toBe('INVALID_BASIS_ENTRY');
      expect((await request(app).patch(`/api/retirement-basis/entries/${entry.uuid}`).send({ notes: 'Retag it' })).status).toBe(200);
    });

    it('checks a correction against the basis it stands on, the opening basis first', async () => {
      const ira = await one(`INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Order Roth', 'investment', 'investments', 'Asset', 'Roth IRA') RETURNING id, uuid`);
      await request(app).put(`/api/retirement-basis/accounts/${ira.uuid}/opening`).send({ as_of: '2020-01-01', roth_contributions: '10000', conversions: [], first_tax_year: 2010 }).expect(200);
      await tx(ira, '30000', '2020-01-02', 'Start', 'starting balance');
      const out = await tx(ira, '-15000', '2026-02-01', 'Withdrawal', 'expense');
      await request(app).put(`/api/retirement-basis/transactions/${out.uuid}`).send({ entries: [{ kind: 'distribution', source: 'roth', tax_year: 2026, amount: '-15000.00' }] }).expect(200);
      // Before the withdrawal the contributions were 10,000: 2,000 less is fine.
      const before = await request(app).post(`/api/retirement-basis/accounts/${ira.uuid}/entries`).send({ kind: 'correction', source: 'roth', tax_year: 2020, amount: '-2000.00', entry_date: '2020-06-01' });
      expect(before.status, JSON.stringify(before.body)).toBe(201);
      // Before the opening basis's day there is nothing to correct: said, not taken in silence.
      const early = await request(app).post(`/api/retirement-basis/accounts/${ira.uuid}/entries`).send({ kind: 'correction', source: 'roth', tax_year: 2019, amount: '-100.00', entry_date: '2019-12-31' });
      expect(early.status).toBe(400);
      expect(early.body.code).toBe('INVALID_BASIS_ENTRY');
      // After it they are 0: nothing to correct down.
      const after = await request(app).post(`/api/retirement-basis/accounts/${ira.uuid}/entries`).send({ kind: 'correction', source: 'roth', tax_year: 2026, amount: '-100.00', entry_date: '2026-03-01' });
      expect(after.status).toBe(400);
      expect(after.body.code).toBe('BASIS_BELOW_ZERO');
    });
  });

  describe('the one check of the basis, as the layers read it', () => {
    it('takes a correction after an opening dated after a conversion and a withdrawal', async () => {
      const ira = await one(`INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Late opening', 'investment', 'investments', 'Asset', 'Roth IRA') RETURNING id, uuid`);
      await request(app).post(`/api/retirement-basis/accounts/${ira.uuid}/conversions`).send({ amount: '20000.00', tax_year: 2024, entry_date: '2024-03-01', from_source: 'after_tax' }).expect(201);
      const out = await tx(ira, '-15000.00', '2025-01-02', 'Withdrawal', 'expense');
      await request(app).put(`/api/retirement-basis/transactions/${out.uuid}`).send({ entries: [{ kind: 'distribution', source: 'roth', tax_year: 2025, amount: '-15000.00' }] }).expect(200);
      await request(app).put(`/api/retirement-basis/accounts/${ira.uuid}/opening`).send({ as_of: '2026-06-01', roth_contributions: '10000.00', conversions: [], first_tax_year: 2020 }).expect(200);
      const ok = await request(app).post(`/api/retirement-basis/accounts/${ira.uuid}/entries`).send({ kind: 'correction', source: 'roth', tax_year: 2026, amount: '-5000.00', entry_date: '2026-07-01' });
      expect(ok.status, JSON.stringify(ok.body)).toBe(201);
      expect((await basis(ira)).layers.contributions_cents).toBe(500_000);
    });

    it('checks an after-tax correction against the running total after it too', async () => {
      const ira = await one(`INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('After-tax IRA', 'investment', 'investments', 'Asset', 'IRA') RETURNING id, uuid`);
      await request(app).put(`/api/retirement-basis/accounts/${ira.uuid}/opening`).send({ as_of: '2026-01-01', roth_contributions: '0.00', after_tax_basis: '1000.00', conversions: [], first_tax_year: null }).expect(200);
      const later = await request(app).post(`/api/retirement-basis/accounts/${ira.uuid}/entries`).send({ kind: 'correction', source: 'after_tax', tax_year: 2026, amount: '-1000.00', entry_date: '2026-06-01' });
      expect(later.status, JSON.stringify(later.body)).toBe(201);
      // 500 less in March leaves 500 then, and the June correction takes it to −500.
      const backdated = await request(app).post(`/api/retirement-basis/accounts/${ira.uuid}/entries`).send({ kind: 'correction', source: 'after_tax', tax_year: 2026, amount: '-500.00', entry_date: '2026-03-01' });
      expect(backdated.status).toBe(400);
      expect(backdated.body.code).toBe('BASIS_BELOW_ZERO');
    });

    it('re-checks lowering or deleting a deposit’s entry that a later correction stands on', async () => {
      const ira = await one(`INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Held up', 'investment', 'investments', 'Asset', 'Roth IRA') RETURNING id, uuid`);
      const deposit = await tx(ira, '1000.00', '2026-01-10', 'Contribution');
      await request(app).put(`/api/retirement-basis/transactions/${deposit.uuid}`).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2026, amount: '1000.00' }] }).expect(200);
      await request(app).post(`/api/retirement-basis/accounts/${ira.uuid}/entries`).send({ kind: 'correction', source: 'roth', tax_year: 2026, amount: '-800.00', entry_date: '2026-02-01' }).expect(201);
      const entry = (await entriesOf(deposit))[0] as BasisEntry;
      const lower = await request(app).patch(`/api/retirement-basis/entries/${entry.uuid}`).send({ amount: '500.00' });
      expect(lower.status).toBe(400);
      expect(lower.body.code).toBe('BASIS_BELOW_ZERO');
      const remove = await request(app).delete(`/api/retirement-basis/entries/${entry.uuid}`);
      expect(remove.status).toBe(400);
      const clear = await request(app).put(`/api/retirement-basis/transactions/${deposit.uuid}`).send({ entries: [] });
      expect(clear.status).toBe(400);
      expect((await request(app).patch(`/api/retirement-basis/entries/${entry.uuid}`).send({ amount: '900.00' })).status).toBe(200);
    });
  });

  describe('an opening basis', () => {
    it('counts as one when it comes as an entry (the MCP tool’s way), so the plan reads the layers', async () => {
      const res = await request(app).post(`/api/retirement-basis/accounts/${roth.uuid}/entries`).send({ kind: 'opening', source: 'roth', tax_year: 2023, amount: '8000.00', entry_date: '2023-12-31' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.opening).toBe(true);
      expect((await basis(roth)).layers).toMatchObject({ opening_recorded: true, contributions_cents: 800_000 });
      const { account, warnings } = await modelAccount(roth);
      expect(account?.roth_layers).toMatchObject({ contributions_cents: 800_000 });
      expect(warnings.some((w) => w.code === 'ROTH_BASIS_MISSING' && w.account_uuid === roth.uuid)).toBe(false);
    });

    it('refuses an opening dated in the future, and a correction that takes a source below zero', async () => {
      const future = await request(app).put(`/api/retirement-basis/accounts/${roth.uuid}/opening`).send({ as_of: '2999-01-01', roth_contributions: '1.00', conversions: [], first_tax_year: null });
      expect(future.status).toBe(400);
      expect(future.body.code).toBe('INVALID_BASIS_ENTRY');
      const entry = await request(app).post(`/api/retirement-basis/accounts/${roth.uuid}/entries`).send({ kind: 'opening', source: 'roth', tax_year: 2024, amount: '1.00', entry_date: '2999-01-01' });
      expect(entry.status).toBe(400);
      const below = await request(app).post(`/api/retirement-basis/accounts/${roth.uuid}/entries`).send({ kind: 'correction', source: 'roth', tax_year: 2024, amount: '-99999.00', entry_date: '2024-06-01' });
      expect(below.status).toBe(400);
      expect(below.body.code).toBe('BASIS_BELOW_ZERO');
      const fine = await request(app).post(`/api/retirement-basis/accounts/${roth.uuid}/entries`).send({ kind: 'correction', source: 'roth', tax_year: 2024, amount: '-100.00', entry_date: '2024-06-01' });
      expect(fine.status, JSON.stringify(fine.body)).toBe(201);
    });
  });

  describe('a conversion’s taxable part', () => {
    it('records a backdoor (after-tax) conversion as not taxable, and a pre-tax one as all taxable', async () => {
      const backdoor = await request(app).post(`/api/retirement-basis/accounts/${roth.uuid}/conversions`).send({ amount: '6000.00', tax_year: 2025, entry_date: '2025-01-15', from_source: 'after_tax' });
      expect(backdoor.status, JSON.stringify(backdoor.body)).toBe(201);
      expect(backdoor.body.entries.find((e: BasisEntry) => e.source === 'roth').taxable_amount).toBe('0.00');
      const pretax = await request(app).post(`/api/retirement-basis/accounts/${roth.uuid}/conversions`).send({ amount: '2000.00', tax_year: 2026, entry_date: '2026-01-15' });
      // All of it taxable is said as null: one way to say it.
      expect(pretax.body.entries.find((e: BasisEntry) => e.source === 'roth').taxable_amount).toBeNull();
      const layers = (await basis(roth)).layers;
      expect(layers.conversions).toEqual([
        { tax_year: 2025, cents: 600_000, taxable_cents: 0 },
        { tax_year: 2026, cents: 200_000, taxable_cents: 200_000 },
      ]);
      const { account } = await modelAccount(roth);
      expect(account?.roth_layers?.conversions).toEqual([
        { tax_year: 2025, cents: 600_000, taxable_cents: 0 },
        { tax_year: 2026, cents: 200_000, taxable_cents: 200_000 },
      ]);
    });
  });

  describe('entries that no longer fit their transaction', () => {
    it('stop counting, are said, can still be edited, and count again once they fit', async () => {
      const deposit = await tx(roth, '3000.00', '2024-03-01', 'Contribution');
      await request(app).put(`/api/retirement-basis/transactions/${deposit.uuid}`).send({ entries: [{ kind: 'contribution', source: 'roth', tax_year: 2024, amount: '3000.00' }] }).expect(200);
      const before = (await basis(roth)).layers.contributions_cents;
      const edit = await request(app).put(`/api/transactions/${deposit.uuid}`).send({ amount: '300.00' });
      expect(edit.status, JSON.stringify(edit.body)).toBe(200);
      const stale = await basis(roth);
      expect(stale.layers.stale).toBe(1);
      expect(stale.layers.contributions_cents).toBe(before - 300_000);
      const entry = stale.entries.find((e) => e.transaction_uuid === deposit.uuid);
      expect(entry?.stale).toBe(true);
      // A note is no problem; bringing the amount down to fit fixes it.
      expect((await request(app).patch(`/api/retirement-basis/entries/${entry?.uuid}`).send({ notes: 'The bank corrected it' })).status).toBe(200);
      const fixed = await request(app).patch(`/api/retirement-basis/entries/${entry?.uuid}`).send({ amount: '300.00' });
      expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
      const after = await basis(roth);
      expect(after.layers.stale).toBe(0);
      expect(after.layers.contributions_cents).toBe(before - 300_000 + 30_000);
    });
  });

  describe('the untagged count', () => {
    it('counts what the list to tag lists: deposits and withdrawals alike', async () => {
      const ira = await one(`INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Count Roth', 'investment', 'investments', 'Asset', 'Roth IRA') RETURNING id, uuid`);
      const deposit = await tx(ira, '100.00', '2026-04-01', 'Deposit');
      const withdrawal = await tx(ira, '-40.00', '2026-04-02', 'Withdrawal', 'expense');
      const answer = await basis(ira);
      expect(answer.layers.untagged).toEqual({ count: 2, cents: 14_000 });
      const list = await request(app).get('/api/transactions/paginated').query({ basis_to_tag: 'true', account_uuid: ira.uuid, limit: 100 });
      expect((list.body.transactions as { uuid: string }[]).map((t) => t.uuid).sort()).toEqual([deposit.uuid, withdrawal.uuid].sort());
    });
  });
});
