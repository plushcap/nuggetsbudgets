import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { promises as fsp } from 'fs';
import {
  answerProblem,
  attachmentUploadResponseSchema,
  stockGrantDetailSchema,
  stockGrantLastDayResponseSchema,
  stockGrantListResponseSchema,
  stockPriceFillResponseSchema,
  stockVestDetailSchema,
  type StockGrantDetail,
  type StockVestDetail,
} from '@nuggets/shared';
import type { z } from 'zod';
import { createStockGrantRoutes, createStockVestRoutes } from '../stockGrants.js';
import { createEmployersRoutes, createPaychecksRoutes } from '../paychecks.js';
import { createInvestmentsRoutes } from '../investments.js';
import { createHouseholdPeopleRoutes } from '../retirement.js';
import { rejectMalformedIds as ids } from '../../middleware/routeParams.js';
import { answerError } from '../../utils/apiError.js';
import { addDays } from '../../utils/calendarDate.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';
import { SecurityService } from '../../services/investments/SecurityService.js';
import { PriceHistoryService, type PriceHistory } from '../../services/investments/PriceHistoryService.js';
import { withTenant } from '../../db/withTenant.js';

/**
 * Stock grants through their routes (services/stockGrants): a grant with its vests created, read,
 * replaced and deleted; a vest's status worked out from its day; what is refused; the last day at a
 * job; the typical price and withholding its estimates read; the folder its documents go in; a
 * year of closes fetched for its stock; and the employer, person and security a grant keeps.
 * Made-up figures.
 */

type Ref = { id: number; uuid: string };

function parsed<T extends z.ZodType>(schema: T, res: request.Response): z.infer<T> {
  expect(answerProblem(schema, res.body), JSON.stringify(res.body).slice(0, 500)).toBeNull();
  return schema.parse(res.body);
}

describe('stock grant routes', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let today: string;
  let person: Ref;
  let spouse: Ref;
  let employer: Ref;
  let elsewhere: Ref;
  let stock: Ref;
  let theirs: Ref;
  const written: string[] = [];
  const missing = '01a00000-0000-7000-8000-000000000000';
  let made = 0;
  /** A made-up statement of its own bytes each time (one the library has already isn't stored again). */
  const pdf = () => Buffer.from(`%PDF-1.4 made-up grant statement ${(made += 1)}`);
  const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query(text, params)).rows[0] as Ref;
  const day = (offset: number) => addDays(today, offset);
  let ticker = 0;
  const newStock = () => one(tenant, `INSERT INTO securities (ticker, name) VALUES ($1, 'Another Made-up Co') RETURNING id, uuid`, [`MADE${++ticker}`]);
  const newPerson = (name: string) => one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ($1, '1985-04-01', 'other') RETURNING id, uuid`, [name]);

  const form = (overrides: Record<string, unknown> = {}) => ({
    person_uuid: person.uuid,
    employer_uuid: employer.uuid,
    security_uuid: stock.uuid,
    grant_date: '2025-05-15',
    shares: '100',
    vests: [
      { vest_date: day(-30), shares: '10' },
      { vest_date: day(150), shares: 40 },
      { vest_date: day(330), shares: '30.5' },
    ],
    ...overrides,
  });
  const create = async (overrides: Record<string, unknown> = {}): Promise<StockGrantDetail> => {
    const res = await request(app).post('/api/stock-grants').send(form(overrides));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return parsed(stockGrantDetailSchema, res);
  };
  const read = async (uuid: string) => parsed(stockGrantDetailSchema, await request(app).get(`/api/stock-grants/${uuid}`).expect(200));
  const list = async () => parsed(stockGrantListResponseSchema, await request(app).get('/api/stock-grants').expect(200));
  const vest = async (uuid: string): Promise<StockVestDetail> => parsed(stockVestDetailSchema, await request(app).get(`/api/stock-vests/${uuid}`).expect(200));
  const patch = (uuid: string, body: object) => request(app).patch(`/api/stock-vests/${uuid}`).send(body);
  const refusal = (res: request.Response) => [res.status, res.body.code];
  const priced = (security: Ref, closes: [string, number][]) =>
    tenant.pool.query(`INSERT INTO security_prices (security_id, price_date, close, source) SELECT $1, d, c, 'manual' FROM unnest($2::date[], $3::numeric[]) AS t(d, c)`, [
      security.id,
      closes.map(([d]) => d),
      closes.map(([, c]) => c),
    ]);

  beforeAll(async () => {
    tenant = await createTestTenant('stock grant routes');
    other = await createTestTenant('stock grant routes other');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: false };
      next();
    });
    app.use('/api/stock-grants', ids(createStockGrantRoutes()));
    app.use('/api/stock-vests', ids(createStockVestRoutes()));
    app.use('/api/investments', createInvestmentsRoutes());
    app.use('/api/employers', ids(createEmployersRoutes()));
    app.use('/api/paychecks', ids(createPaychecksRoutes()));
    app.use('/api/household-people', ids(createHouseholdPeopleRoutes()));
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    await fsp.mkdir(UPLOAD_DIR, { recursive: true });

    today = (await tenant.pool.query<{ today: string }>('SELECT app_today() AS today')).rows[0]!.today;
    person = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Alex', '1985-04-01', 'self') RETURNING id, uuid`);
    spouse = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Sam', '1987-09-12', 'spouse') RETURNING id, uuid`);
    employer = await one(tenant, `INSERT INTO employers (name) VALUES ('Made-up Co') RETURNING id, uuid`);
    elsewhere = await one(tenant, `INSERT INTO employers (name) VALUES ('Elsewhere Inc') RETURNING id, uuid`);
    stock = await one(tenant, `INSERT INTO securities (ticker, name) VALUES ('MADE', 'Made-up Co') RETURNING id, uuid`);
    const theirPerson = await one(other, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Theirs', '1980-01-01', 'self') RETURNING id, uuid`);
    const theirEmployer = await one(other, `INSERT INTO employers (name) VALUES ('Theirs') RETURNING id, uuid`);
    const theirStock = await one(other, `INSERT INTO securities (ticker, name) VALUES ('THEIRS', 'Theirs') RETURNING id, uuid`);
    theirs = await one(other, `INSERT INTO stock_grants (person_id, employer_id, security_id, grant_date, shares) VALUES ($1, $2, $3, '2025-01-01', 5) RETURNING id, uuid`, [theirPerson.id, theirEmployer.id, theirStock.id]);
  });

  afterAll(async () => {
    await Promise.all(written.map((file) => fsp.unlink(path.join(UPLOAD_DIR, file)).catch(() => undefined)));
    await tenant?.cleanup();
    await other?.cleanup();
  });

  describe('a grant', () => {
    it('is created with its vests, whose status is their day’s, and counts the shares of each', async () => {
      const { grant, price } = await create({ security_uuid: (await newStock()).uuid, notes: '  sign-on  ' });
      expect(grant).toMatchObject({ grant_date: '2025-05-15', shares: 100, vested_shares: 10, upcoming_shares: 70.5, forfeited_shares: 0, unscheduled_shares: 19.5, notes: 'sign-on', attachments: [] });
      expect(grant.vests.map((v) => [v.vest_date, v.status, v.shares])).toEqual([[day(-30), 'vested', 10], [day(150), 'upcoming', 40], [day(330), 'upcoming', 30.5]]);
      expect(price).toBeNull();
      expect(grant.vests.every((v) => v.value === null)).toBe(true);
      expect((await list()).grants.map((g) => g.uuid)).toContain(grant.uuid);
    });

    it('vests today when its day is today', async () => {
      const { grant } = await create({ vests: [{ vest_date: today, shares: 1 }, { vest_date: day(1), shares: 1 }] });
      expect(grant.vests.map((v) => v.status)).toEqual(['vested', 'upcoming']);
    });

    it('is replaced whole: a vest named by its uuid keeps what is recorded, one left out goes, days may be swapped', async () => {
      const { grant } = await create();
      const [first, second, third] = grant.vests;
      await patch(first!.uuid, { price_per_share: '200.1234', shares_withheld: '3' }).expect(200);
      const put = await request(app).put(`/api/stock-grants/${grant.uuid}`).send(form({ shares: 120, vests: [{ uuid: first!.uuid, vest_date: first!.vest_date, shares: 10 }, { uuid: second!.uuid, vest_date: third!.vest_date, shares: 5 }, { vest_date: second!.vest_date, shares: 6 }] }));
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      const after = parsed(stockGrantDetailSchema, put).grant;
      expect(after.vests.map((v) => [v.vest_date, v.shares])).toEqual([[day(-30), 10], [day(150), 6], [day(330), 5]]);
      expect(after.vests[0]).toMatchObject({ uuid: first!.uuid, price_per_share: 200.1234, shares_withheld: 3 });
      expect(after.vests[2]!.uuid).toBe(second!.uuid);
      expect((await request(app).get(`/api/stock-vests/${third!.uuid}`)).status).toBe(404);
      // A vest of another grant isn't this one's to move.
      const stranger = (await create()).grant.vests[0]!;
      expect(refusal(await request(app).put(`/api/stock-grants/${grant.uuid}`).send(form({ vests: [{ uuid: stranger.uuid, vest_date: day(-3), shares: 1 }] })))).toEqual([400, 'INVALID_REFERENCE']);
    });

    it('refuses more vesting than was granted, two vests on a day, and what isn’t there', async () => {
      expect(refusal(await request(app).post('/api/stock-grants').send(form({ shares: 80 })))).toEqual([400, 'VESTS_EXCEED_GRANT']);
      expect((await request(app).post('/api/stock-grants').send(form({ vests: [{ vest_date: day(9), shares: 1 }, { vest_date: day(9), shares: 2 }] }))).status).toBe(400);
      for (const shares of [0, '-1', '1.1234567', 'many']) expect((await request(app).post('/api/stock-grants').send(form({ shares, vests: [] }))).status, String(shares)).toBe(400);
      for (const field of ['person_uuid', 'employer_uuid', 'security_uuid']) expect(refusal(await request(app).post('/api/stock-grants').send(form({ [field]: missing }))), field).toEqual([400, 'INVALID_REFERENCE']);
      for (const uuid of [missing, theirs.uuid]) {
        expect((await request(app).get(`/api/stock-grants/${uuid}`)).status).toBe(404);
        expect((await request(app).put(`/api/stock-grants/${uuid}`).send(form())).status).toBe(404);
        expect((await request(app).delete(`/api/stock-grants/${uuid}`)).status).toBe(404);
        expect((await request(app).post(`/api/stock-grants/${uuid}/attachments`).attach('attachments', pdf(), 'grant.pdf')).status).toBe(404);
      }
      expect((await list()).grants.map((g) => g.uuid)).not.toContain(theirs.uuid);
    });

    it('has its number once per person and employer', async () => {
      const first = await create({ grant_number: ' G-1001 ' });
      expect(first.grant.grant_number).toBe('G-1001');
      const again = await request(app).post('/api/stock-grants').send(form({ grant_number: 'G-1001' }));
      expect([...refusal(again), again.body.uuid]).toEqual([409, 'GRANT_NUMBER_TAKEN', first.grant.uuid]);
      await create({ grant_number: 'G-1001', person_uuid: spouse.uuid });
      await request(app).put(`/api/stock-grants/${first.grant.uuid}`).send(form({ grant_number: 'G-1001' })).expect(200);
    });

    it('is deleted with its vests; its documents stay in the library', async () => {
      const { grant } = await create();
      const upload = parsed(attachmentUploadResponseSchema, await request(app).post(`/api/stock-vests/${grant.vests[0]!.uuid}/attachments`).attach('attachments', pdf(), 'vest.pdf').expect(201));
      written.push(...upload.attachments.map((a) => a.safe_filename));
      expect((await request(app).delete(`/api/stock-grants/${grant.uuid}`).expect(200)).body).toEqual({ deleted: true, uuid: grant.uuid });
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM stock_vests WHERE uuid = ANY($1::uuid[])', [grant.vests.map((v) => v.uuid)])).rows[0].n).toBe(0);
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM attachments WHERE uuid = $1', [upload.attachments[0]!.uuid])).rows[0].n).toBe(1);
    });
  });

  describe('a vest', () => {
    it('records its price, withheld shares, paycheck and shares’ event, offered from what is near its day', async () => {
      const { grant } = await create();
      const uuid = grant.vests[0]!.uuid;
      const pay = (on: Ref, from: Ref, date: string) => one(tenant, `INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, $3, 0, 0) RETURNING id, uuid`, [on.id, from.id, date]);
      const [near, far, spouses] = [await pay(person, employer, day(-28)), await pay(person, employer, day(-90)), await pay(spouse, employer, day(-28))];
      const account = await one(tenant, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Brokerage', 'investment', 'investments', 'Asset') RETURNING id, uuid`);
      const event = (security: Ref) =>
        one(tenant, `INSERT INTO holding_events (account_id, security_id, event_type, event_date, shares, price_per_share, total_amount) VALUES ($1, $2, 'transfer_in', $3, 7, 200, 1400) RETURNING id, uuid`, [account.id, security.id, day(-29)]);
      const [arrived, ofAnother] = [await event(stock), await event(await newStock())];

      const before = await vest(uuid);
      expect(before.nearby_paychecks.map((p) => p.uuid)).toEqual([near.uuid]);
      expect(before.nearby_holding_events.map((e) => e.uuid)).toEqual([arrived.uuid]);

      const res = await patch(uuid, { price_per_share: 200, shares_withheld: 3, paycheck_uuid: near.uuid, holding_event_uuid: arrived.uuid });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(parsed(stockVestDetailSchema, res).vest).toMatchObject({ value: 2000, value_after_withholding: 1400, paycheck: { uuid: near.uuid }, holding_event: { uuid: arrived.uuid, shares: 7, account: { uuid: account.uuid } } });

      expect(refusal(await patch(uuid, { shares_withheld: 11 }))).toEqual([400, 'WITHHELD_EXCEEDS_VEST']);
      for (const body of [{ paycheck_uuid: spouses.uuid }, { paycheck_uuid: missing }, { holding_event_uuid: ofAnother.uuid }, { holding_event_uuid: missing }]) expect(refusal(await patch(uuid, body)), JSON.stringify(body)).toEqual([400, 'INVALID_REFERENCE']);
      // Not offered, but the household may know better: a paycheck further off is still the grant's person's.
      await patch(uuid, { paycheck_uuid: far.uuid }).expect(200);
      // That paycheck stays its person's and employer's while the vest names it.
      const salary = await one(tenant, `SELECT id, uuid FROM paycheck_categories WHERE default_key = 'regular_pay'`);
      const moved = (to: Ref) => request(app).put(`/api/paychecks/${far.uuid}`).send({ person_uuid: to.uuid, employer_uuid: employer.uuid, pay_date: day(-91), gross_pay: 1, net_pay: 1, line_items: [{ category_uuid: salary.uuid, amount: 1 }] });
      expect(refusal(await moved(spouse))).toEqual([409, 'PAYCHECK_PAYS_VEST']);
      await moved(person).expect(200);
      expect(refusal(await patch(grant.vests[1]!.uuid, { price_per_share: 1 }))).toEqual([400, 'VEST_NOT_DUE']);
      expect((await patch(uuid, {})).status).toBe(400);
      expect((await patch(missing, { price_per_share: 1 })).status).toBe(404);

      // A deleted paycheck leaves the vest; null takes a fact off.
      await tenant.pool.query('DELETE FROM paychecks WHERE id = $1', [far.id]);
      expect((await vest(uuid)).vest.paycheck).toBeNull();
      expect(parsed(stockVestDetailSchema, await patch(uuid, { price_per_share: null, shares_withheld: null, holding_event_uuid: null }).expect(200)).vest).toMatchObject({ value: null, price_per_share: null, holding_event: null });
    });
  });

  it.each([[{}, 200], [{ link: true }, 400]])('changes a vest while its paycheck is being deleted (%o)', async ({ link }: { link?: boolean }, status) => {
    const { grant } = await create();
    const uuid = grant.vests[0]!.uuid;
    const stub = await one(tenant, `INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, $3, 0, 0) RETURNING id, uuid`, [person.id, employer.id, day(-27)]);
    await patch(uuid, { paycheck_uuid: stub.uuid }).expect(200);
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM paychecks WHERE id = $1', [stub.id]);
      const priced = patch(uuid, { price_per_share: 5, ...(link ? { paycheck_uuid: stub.uuid } : {}) }).then((res) => res);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await client.query('COMMIT');
      const res = await priced;
      expect(res.status, JSON.stringify(res.body)).toBe(status);
      if (status === 200) expect(res.body.vest).toMatchObject({ price_per_share: 5, paycheck: null });
    } finally {
      client.release();
    }
  });

  describe('the last day at a job', () => {
    it('forfeits that person’s later vests from that employer, moves, and is taken back', async () => {
      const worker = await newPerson('Leaver');
      const { grant } = await create({ person_uuid: worker.uuid });
      const kept = await create({ person_uuid: worker.uuid, employer_uuid: elsewhere.uuid });
      const lastDay = async (last_day: string | null) =>
        parsed(stockGrantLastDayResponseSchema, await request(app).post('/api/stock-grants/last-day').send({ person_uuid: worker.uuid, employer_uuid: employer.uuid, last_day }).expect(200)).forfeited;
      const statuses = async (uuid: string) => (await read(uuid)).grant.vests.map((v) => v.status);

      expect(await lastDay(day(150))).toBe(1);
      expect(await statuses(grant.uuid)).toEqual(['vested', 'upcoming', 'forfeited']);
      expect(await lastDay(day(10))).toBe(2);
      expect((await read(grant.uuid)).grant).toMatchObject({ vested_shares: 10, upcoming_shares: 0, forfeited_shares: 70.5 });
      expect(await statuses(kept.grant.uuid)).toEqual(['vested', 'upcoming', 'upcoming']);
      // One recorded after it has the same last day; one at another job hasn’t.
      const late = await create({ person_uuid: worker.uuid });
      expect(late.grant.vests.map((v) => v.status)).toEqual(['vested', 'forfeited', 'forfeited']);
      expect((await create({ person_uuid: worker.uuid, employer_uuid: elsewhere.uuid })).grant.vests.map((v) => v.status)).toEqual(['vested', 'upcoming', 'upcoming']);
      await request(app).delete(`/api/stock-grants/${late.grant.uuid}`).expect(200);
      expect(await lastDay(day(-40))).toBe(3);
      expect(refusal(await patch(grant.vests[0]!.uuid, { price_per_share: 5 }))).toEqual([409, 'VEST_FORFEITED']);
      expect(await lastDay(null)).toBe(0);
      expect(await statuses(grant.uuid)).toEqual(['vested', 'upcoming', 'upcoming']);

      await patch(grant.vests[0]!.uuid, { price_per_share: 5 }).expect(200);
      expect(refusal(await request(app).post('/api/stock-grants/last-day').send({ person_uuid: worker.uuid, employer_uuid: employer.uuid, last_day: day(-40) }))).toEqual([409, 'VEST_RECORDED']);
      expect(refusal(await request(app).post('/api/stock-grants/last-day').send({ person_uuid: missing, employer_uuid: employer.uuid, last_day: today }))).toEqual([400, 'INVALID_REFERENCE']);
    });
  });

  it('of another job once moved there, forfeits by that job’s last day', async () => {
    const worker = await newPerson('Mover');
    const at = { person_uuid: worker.uuid, vests: form().vests };
    const { grant } = await create(at);
    await create({ ...at, employer_uuid: elsewhere.uuid });
    const lastDay = (employer_uuid: string, last_day: string) => request(app).post('/api/stock-grants/last-day').send({ person_uuid: worker.uuid, employer_uuid, last_day }).expect(200);
    const put = async (over: object) => {
      const vests = grant.vests.map(({ uuid, vest_date, shares }) => ({ uuid, vest_date, shares }));
      const res = await request(app).put(`/api/stock-grants/${grant.uuid}`).send(form({ ...at, vests, ...over }));
      return parsed(stockGrantDetailSchema, res).grant.vests.map((v) => v.status);
    };
    await lastDay(employer.uuid, day(10));
    expect(await put({ employer_uuid: elsewhere.uuid })).toEqual(['vested', 'upcoming', 'upcoming']);
    await lastDay(elsewhere.uuid, day(200));
    expect(await put({ employer_uuid: elsewhere.uuid })).toEqual(['vested', 'upcoming', 'forfeited']);
    expect(await put({ person_uuid: spouse.uuid })).toEqual(['vested', 'upcoming', 'upcoming']);
  });

  it('has the shares still to vest changed by a split of its stock', async () => {
    const security = await newStock();
    const { grant } = await create({ security_uuid: security.uuid, shares: '100' });
    const split = (body: object) => request(app).post('/api/investments/corporate-actions/split').send({ security_uuid: security.uuid, ...body });
    const now = async () => {
      const { shares, vests } = (await read(grant.uuid)).grant;
      return [shares, ...vests.map((v) => v.shares)];
    };
    // Entered today: a split of today or before is already in its statement’s shares.
    await split({ action_date: day(-1), numerator: 2, denominator: 1 }).expect(201);
    expect(await now()).toEqual([100, 10, 40, 30.5]);
    await tenant.pool.query(`UPDATE stock_grants SET created_at = now() - interval '60 days' WHERE uuid = $1`, [grant.uuid]);
    await split({ action_date: day(0), numerator: 4, denominator: 1, dry_run: true }).expect(200);
    expect(await now()).toEqual([100, 10, 40, 30.5]);
    await split({ action_date: day(0), numerator: 4, denominator: 1 }).expect(201);
    // The 19.5 no vest is planned for split too.
    expect(await now()).toEqual([10 + 4 * 90, 10, 160, 122]);
  });

  describe('what the estimates read', () => {
    it('is the year’s closes from the last split on: their median, average and latest', async () => {
      const security = await newStock();
      await priced(security, [[day(-400), 9000], [day(-300), 2000], [day(-100), 100], [day(-50), 120], [day(-10), 170], [day(-1), 90], [day(3), 5000]]);
      const { grant, price } = await create({ security_uuid: security.uuid, person_uuid: (await newPerson('Estimated')).uuid });
      expect(price).toMatchObject({ latest: 90, latest_date: day(-1), median: 120, average: 496, closes: 5, since: day(-300) });
      expect(grant.vests[1]).toMatchObject({ value: 3600, value_after_withholding: Math.round(3600 * (1 - 0.2345) * 100) / 100 });
      await tenant.pool.query(`INSERT INTO security_corporate_actions (security_id, action_type, action_date, denominator, numerator) VALUES ($1, 'split', $2, 1, 20)`, [security.id, day(-200)]);
      expect((await read(grant.uuid)).price).toMatchObject({ median: 110, average: 120, closes: 4, since: day(-100) });
    });

    it('withholds what that person’s past vests there lost, or the flat rate without one', async () => {
      const worker = await newPerson('Withheld');
      const first = await create({ person_uuid: worker.uuid });
      expect(first.withholding).toMatchObject({ rate: 0.2345, from_past_vests: false });
      await patch(first.grant.vests[0]!.uuid, { shares_withheld: 4 }).expect(200);
      expect((await read(first.grant.uuid)).withholding).toMatchObject({ rate: 0.4, from_past_vests: true });
      expect((await list()).withholding.filter((w) => w.person_uuid === worker.uuid)).toEqual([{ person_uuid: worker.uuid, employer_uuid: employer.uuid, rate: 0.4, from_past_vests: true }]);
    });
  });

  describe('documents', () => {
    const upload = async (at: string, name = 'statement.pdf') => {
      const { attachments } = parsed(attachmentUploadResponseSchema, await request(app).post(`${at}`).attach('attachments', pdf(), name).expect(201));
      written.push(...attachments.map((a) => a.safe_filename));
      return (await tenant.pool.query<{ folder: string | null; parent: string | null }>(
        `SELECT f.name AS folder, p.default_key AS parent FROM attachments a LEFT JOIN document_folders f ON f.id = a.folder_id LEFT JOIN document_folders p ON p.id = f.parent_id WHERE a.uuid = $1`, [attachments[0]!.uuid])).rows[0]!;
    };

    it('go in the grant’s own folder in RSUs, named by its year and month, its vests’ too', async () => {
      const { grant } = await create({ grant_date: '2021-05-15' });
      expect(await upload(`/api/stock-vests/${grant.vests[0]!.uuid}/attachments`)).toEqual({ folder: '2021.05', parent: 'rsus' });
      expect(await upload(`/api/stock-grants/${grant.uuid}/attachments`)).toEqual({ folder: '2021.05', parent: 'rsus' });
      const base64 = await request(app).post(`/api/stock-grants/${grant.uuid}/attachments/base64`).send({ file_name: 'agent.pdf', content_base64: pdf().toString('base64') }).expect(201);
      written.push(...parsed(attachmentUploadResponseSchema, base64).attachments.map((a) => a.safe_filename));
      const after = await read(grant.uuid);
      expect([after.grant.attachments.length, after.grant.attachment_count, after.grant.vests[0]!.attachment_count]).toEqual([2, 2, 1]);
      expect((await vest(grant.vests[0]!.uuid)).vest.attachments).toHaveLength(1);

      // Renamed and moved, it is still the grant's; a folder chosen wins.
      await tenant.pool.query(`UPDATE document_folders SET name = 'My grant', parent_id = NULL WHERE stock_grant_id = (SELECT id FROM stock_grants WHERE uuid = $1)`, [grant.uuid]);
      expect(await upload(`/api/stock-grants/${grant.uuid}/attachments`)).toEqual({ folder: 'My grant', parent: null });
      expect(await upload(`/api/stock-grants/${grant.uuid}/attachments?folder=none`)).toEqual({ folder: null, parent: null });
    });

    it('of a second grant in the month go in a folder of its own, counted', async () => {
      const grants = [await create({ grant_date: '2022-11-01' }), await create({ grant_date: '2022-11-15' }), await create({ grant_date: '2022-11-15' })];
      // At once: the tree's lock keeps two from taking one name.
      const folders = await Promise.all(grants.map(({ grant }) => upload(`/api/stock-grants/${grant.uuid}/attachments`)));
      expect(folders.map((f) => f.folder).sort()).toEqual(['2022.11', '2022.11 (2)', '2022.11 (3)']);
    });

    it('take a folder of that name made by hand, and the library’s top once RSUs is deleted', async () => {
      const own = await createTestTenant('stock grant folders');
      try {
        const rsus = (await tenant.pool.query<Ref>(`SELECT id, uuid FROM document_folders WHERE default_key = 'rsus'`)).rows[0]!;
        const made = await one(tenant, `INSERT INTO document_folders (name, parent_id, sort_order) VALUES ('2019.03', $1, 99) RETURNING id, uuid`, [rsus.id]);
        const { grant } = await create({ grant_date: '2019-03-01' });
        await upload(`/api/stock-grants/${grant.uuid}/attachments`);
        expect((await tenant.pool.query(`SELECT f.uuid FROM document_folders f JOIN stock_grants g ON g.id = f.stock_grant_id WHERE g.uuid = $1`, [grant.uuid])).rows).toEqual([{ uuid: made.uuid }]);
        await tenant.pool.query(`UPDATE document_folders SET default_key = NULL WHERE id = $1`, [rsus.id]);
        const late = await create({ grant_date: '2018-03-01' });
        expect(await upload(`/api/stock-grants/${late.grant.uuid}/attachments`)).toEqual({ folder: null, parent: null });
        await tenant.pool.query(`UPDATE document_folders SET default_key = 'rsus' WHERE id = $1`, [rsus.id]);
      } finally {
        await own.cleanup();
      }
    });
  });

  describe('a year of closes', () => {
    it('is fetched for the granted stocks that lack one: only the days without a close, none before a split', async () => {
      const [security, failing, custom] = [await newStock(), await newStock(), await newStock()];
      await tenant.pool.query('UPDATE securities SET is_custom = true WHERE id = $1', [custom.id]);
      for (const s of [security, failing, custom]) await create({ security_uuid: s.uuid });
      await priced(security, [[day(-2), 111]]);
      await tenant.pool.query(`INSERT INTO security_corporate_actions (security_id, action_type, action_date, denominator, numerator) VALUES ($1, 'split', $2, 1, 2)`, [security.id, day(-5)]);
      const tickers = new Map((await tenant.pool.query<{ id: number; ticker: string }>('SELECT id, ticker FROM securities')).rows.map((r) => [r.id, r.ticker]));
      const asked: string[] = [];
      const service = new PriceHistoryService(async (symbol): Promise<PriceHistory> => {
        asked.push(symbol);
        if (symbol === tickers.get(security.id)) return { currency: 'USD', closes: [-6, -4, -2].map((d) => ({ date: day(d), close: 50.123456, volume: 10 })) };
        if (symbol === tickers.get(failing.id)) return { currency: 'EUR', closes: [{ date: day(-4), close: 1, volume: null }] };
        return { currency: 'USD', closes: [] };
      });
      const result = await service.fillYear(tenant.tenantId);
      expect(result).toMatchObject({ closes: 1, failed: 1 });
      expect(asked).not.toContain(tickers.get(custom.id));
      const rows = await tenant.pool.query('SELECT price_date, close::float AS close, source FROM security_prices WHERE security_id = $1 ORDER BY price_date', [security.id]);
      expect(rows.rows).toEqual([{ price_date: day(-4), close: 50.1235, source: 'yahoo' }, { price_date: day(-2), close: 111, source: 'manual' }]);
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM security_prices WHERE security_id = $1', [failing.id])).rows[0].n).toBe(0);
    });

    it('answers the route’s counts', async () => {
      const own = await createTestTenant('stock grant prices');
      try {
        const bare = express();
        bare.use(own.context());
        bare.use((req: Request, _res: Response, next: NextFunction) => {
          (req as TenantRequest).tenant = { id: own.tenantId, isAdmin: false };
          next();
        });
        bare.use('/api/stock-grants', createStockGrantRoutes());
        // No grants, so nothing is asked for.
        expect(parsed(stockPriceFillResponseSchema, await request(bare).post('/api/stock-grants/prices').expect(200))).toEqual({ securities: 0, closes: 0, failed: 0 });
      } finally {
        await own.cleanup();
      }
    });
  });

  it('keeps its employer, person and stock from being deleted', async () => {
    const worker = await newPerson('Kept');
    const security = await newStock();
    const job = await one(tenant, `INSERT INTO employers (name) VALUES ('Kept Co') RETURNING id, uuid`);
    const { grant } = await create({ person_uuid: worker.uuid, employer_uuid: job.uuid, security_uuid: security.uuid });
    const employerDelete = await request(app).delete(`/api/employers/${job.uuid}`);
    expect([...refusal(employerDelete), employerDelete.body.stock_grant_count]).toEqual([409, 'EMPLOYER_HAS_STOCK_GRANTS', 1]);
    expect(refusal(await request(app).delete(`/api/household-people/${worker.uuid}`))).toEqual([409, 'PERSON_HAS_STOCK_GRANTS']);
    await expect(withTenant(tenant.tenantId, () => new SecurityService().delete(security.uuid))).rejects.toMatchObject({ status: 409 });
    await request(app).delete(`/api/stock-grants/${grant.uuid}`).expect(200);
    await request(app).delete(`/api/employers/${job.uuid}`).expect(200);
    await request(app).delete(`/api/household-people/${worker.uuid}`).expect(200);
  });
});
