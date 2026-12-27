import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { promises as fsp } from 'fs';
import {
  answerProblem,
  attachmentListResponseSchema,
  attachmentUploadResponseSchema,
  employerResponseSchema,
  w2DeletedResponseSchema,
  w2ListResponseSchema,
  w2ResponseSchema,
  w2SummaryResponseSchema,
  type W2ListItem,
  type W2Response,
} from '@nuggets/shared';
import { z } from 'zod';
import { createW2Routes } from '../w2s.js';
import { createEmployersRoutes } from '../paychecks.js';
import { createHouseholdPeopleRoutes } from '../retirement.js';
import { createAttachmentRoutes } from '../attachments.js';
import { rejectMalformedIds as ids } from '../../middleware/routeParams.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';

/**
 * W-2s through their routes (services/w2s): a W-2's boxes and lines, created, read, listed
 * (filtered, in order, paged), replaced whole and deleted with its lines and documents; one per
 * person, employer, tax year and sequence (409 W2_ALREADY_RECORDED with the uuid already there);
 * references to another ledger's person or employer refused as no row; the database's CHECKs
 * (each box's columns, the box 12 codes, amounts never negative, a state or a locality, the EIN's
 * form); documents as a form and as base64; an employer's EIN; and the employer and person a W-2
 * keeps. Made-up figures.
 */

type Ref = { id: number; uuid: string };

const employerListSchema = z.object({ employers: z.array(employerResponseSchema) });

/** The answer as `schema` reads it, with nothing it would drop: the answers are the contract's exactly. */
function parsed<T extends z.ZodType>(schema: T, res: request.Response): z.infer<T> {
  expect(answerProblem(schema, res.body), JSON.stringify(res.body).slice(0, 500)).toBeNull();
  return schema.parse(res.body);
}

describe('W-2 routes', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let person: Ref;
  let person2: Ref;
  let othersPerson: Ref;
  let employer: string;
  let employer2: string;
  let othersEmployer: Ref;
  const written: string[] = [];
  const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query(text, params)).rows[0] as Ref;

  /** Alex's W-2 from Acme for `tax_year`: every box, the box 13 retirement plan, and a line of each box. */
  const form = (tax_year: number, overrides: Record<string, unknown> = {}) => ({
    person_uuid: person.uuid,
    employer_uuid: employer,
    tax_year,
    employer_ein: '123456789',
    wages: '78450.12',
    federal_income_tax: '8123.45',
    social_security_wages: '85450.12',
    social_security_tax: '5297.91',
    medicare_wages: '85450.12',
    medicare_tax: '1239.03',
    social_security_tips: '0',
    allocated_tips: 0,
    dependent_care_benefits: '2500.00',
    nonqualified_plans: '0.00',
    retirement_plan: true,
    notes: 'From the payroll portal',
    lines: [
      { box: 'box_12', code: 'D', amount: '7000.00' },
      { box: 'box_12', code: 'DD', amount: 6421.6 },
      { box: 'box_14', label: 'CASDI', amount: '1012.50' },
      { box: 'state_local', state: 'ca', employer_state_id: '123-4567-8', state_wages: '78450.12', state_income_tax: '3456.78' },
      { box: 'state_local', locality: 'SF PAYROLL', local_wages: '78450.12', local_income_tax: '0.00' },
    ],
    ...overrides,
  });

  const create = async (body: object): Promise<W2Response> => {
    const res = await request(app).post('/api/w2s').send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return parsed(w2ResponseSchema, res);
  };
  const linesOf = async (w2: Ref | W2Response) => (await tenant.pool.query('SELECT box, position FROM w2_lines WHERE w2_id = (SELECT id FROM w2s WHERE uuid = $1) ORDER BY position', [w2.uuid])).rows;

  beforeAll(async () => {
    tenant = await createTestTenant('w2 routes');
    other = await createTestTenant('w2 routes other');
    app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(tenant.context());
    // What requireTenantMember sets: a member is enough for every W-2 route.
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: false };
      next();
    });
    app.use('/api/w2s', ids(createW2Routes()));
    app.use('/api/employers', ids(createEmployersRoutes()));
    app.use('/api/household-people', ids(createHouseholdPeopleRoutes()));
    app.use('/api/attachments', ids(createAttachmentRoutes()));
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));

    person = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Alex', '1985-04-01', 'self') RETURNING id, uuid`);
    person2 = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Sam', '1987-09-12', 'spouse') RETURNING id, uuid`);
    employer = parsed(employerResponseSchema, await request(app).post('/api/employers').send({ name: 'Acme Corp', ein: '12-3456789' }).expect(201)).uuid;
    employer2 = parsed(employerResponseSchema, await request(app).post('/api/employers').send({ name: 'Side Gig LLC' }).expect(201)).uuid;

    othersPerson = await one(other, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Theirs', '1980-01-01', 'self') RETURNING id, uuid`);
    othersEmployer = await one(other, `INSERT INTO employers (name, ein) VALUES ('Their employer', '98-7654321') RETURNING id, uuid`);
  });

  afterAll(async () => {
    await Promise.all(written.map((file) => fsp.unlink(path.join(UPLOAD_DIR, file)).catch(() => undefined)));
    await tenant?.cleanup();
    await other?.cleanup();
  });

  describe('a W-2', () => {
    it('is created with its boxes and lines, and answered whole', async () => {
      const w2 = await create(form(2024));
      expect(w2).toMatchObject({
        person: { uuid: person.uuid, name: 'Alex' },
        employer: { uuid: employer, name: 'Acme Corp', ein: '12-3456789' },
        tax_year: 2024,
        sequence: 1,
        // Nine digits are stored as printed.
        employer_ein: '12-3456789',
        corrected: false,
        wages: 78450.12,
        federal_income_tax: 8123.45,
        social_security_wages: 85450.12,
        social_security_tax: 5297.91,
        medicare_wages: 85450.12,
        medicare_tax: 1239.03,
        social_security_tips: 0,
        allocated_tips: 0,
        dependent_care_benefits: 2500,
        nonqualified_plans: 0,
        statutory_employee: false,
        retirement_plan: true,
        third_party_sick_pay: false,
        notes: 'From the payroll portal',
        line_count: 5,
        attachment_count: 0,
        attachments: [],
      });
      expect(w2.lines.map(({ uuid: _uuid, ...line }) => line)).toEqual([
        { position: 0, box: 'box_12', code: 'D', amount: 7000 },
        { position: 1, box: 'box_12', code: 'DD', amount: 6421.6 },
        { position: 2, box: 'box_14', label: 'CASDI', amount: 1012.5 },
        // The state is read in upper case; a blank box is none.
        { position: 3, box: 'state_local', state: 'CA', employer_state_id: '123-4567-8', state_wages: 78450.12, state_income_tax: 3456.78, local_wages: null, local_income_tax: null, locality: null },
        { position: 4, box: 'state_local', state: null, employer_state_id: null, state_wages: null, state_income_tax: null, local_wages: 78450.12, local_income_tax: 0, locality: 'SF PAYROLL' },
      ]);
      expect(parsed(w2ResponseSchema, await request(app).get(`/api/w2s/${w2.uuid}`).expect(200))).toEqual(w2);
      // A box left out is 0, a checkbox unchecked, and no lines are none.
      const bare = await create({ person_uuid: person2.uuid, employer_uuid: employer2, tax_year: 2024 });
      expect(bare).toMatchObject({ wages: 0, medicare_tax: 0, employer_ein: null, retirement_plan: false, notes: null, lines: [], line_count: 0 });
      expect((await request(app).get(`/api/w2s/${'0'.repeat(8)}-0000-7000-8000-000000000000`)).body.code).toBe('W2_NOT_FOUND');
    });

    it('is one per person, employer, tax year and sequence: a second answers 409 W2_ALREADY_RECORDED with the first’s uuid', async () => {
      const first = await create(form(2023));
      const again = await request(app).post('/api/w2s').send(form(2023, { wages: '1.00' }));
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'W2_ALREADY_RECORDED', uuid: first.uuid });
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM w2s WHERE tax_year = 2023')).rows[0].n).toBe(1);
      // A second W-2 from the employer for the year is sequence 2; another person's, or another employer's, is its own.
      const second = await create(form(2023, { sequence: 2, lines: [{ box: 'box_12', code: 'W', amount: '1200.00' }] }));
      expect(second.sequence).toBe(2);
      await create(form(2023, { person_uuid: person2.uuid }));
      await create(form(2023, { employer_uuid: employer2 }));
    });

    it('refuses another ledger’s person and employer as if they weren’t there', async () => {
      const theirPerson = await request(app).post('/api/w2s').send(form(2022, { person_uuid: othersPerson.uuid }));
      expect(theirPerson.status).toBe(400);
      expect(theirPerson.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'person_uuid' });
      const theirEmployer = await request(app).post('/api/w2s').send(form(2022, { employer_uuid: othersEmployer.uuid }));
      expect(theirEmployer.status).toBe(400);
      expect(theirEmployer.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'employer_uuid' });
      const none = await request(app).post('/api/w2s').send(form(2022, { employer_uuid: `${'0'.repeat(8)}-0000-7000-8000-000000000000` }));
      expect(none.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'employer_uuid' });
      // And on a replace.
      const mine = await create(form(2022));
      const replaced = await request(app).put(`/api/w2s/${mine.uuid}`).send(form(2022, { person_uuid: othersPerson.uuid }));
      expect(replaced.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'person_uuid' });
      expect((await other.pool.query('SELECT count(*)::int AS n FROM w2s')).rows[0].n).toBe(0);
    });

    it('is replaced whole by PUT, fields and lines, its identity kept unique', async () => {
      const w2 = await create(form(2021));
      const before = await linesOf(w2);
      expect(before).toHaveLength(5);
      // A W-2c: its corrected figures replace the W-2's, and its lines all of them.
      const corrected = parsed(
        w2ResponseSchema,
        await request(app)
          .put(`/api/w2s/${w2.uuid}`)
          .send({
            person_uuid: person.uuid,
            employer_uuid: employer,
            tax_year: 2021,
            corrected: true,
            employer_ein: '12-3456789',
            wages: '79000.00',
            federal_income_tax: '8200.00',
            lines: [
              { box: 'box_14', label: 'UNION DUES', amount: '480.00' },
              { box: 'box_12', code: 'AA', amount: '1500.00' },
            ],
          })
          .expect(200),
      );
      expect(corrected).toMatchObject({ uuid: w2.uuid, corrected: true, sequence: 1, wages: 79000, federal_income_tax: 8200, medicare_wages: 0, retirement_plan: false, notes: null, line_count: 2 });
      expect(corrected.lines.map((line) => [line.position, line.box])).toEqual([[0, 'box_14'], [1, 'box_12']]);
      expect(await linesOf(w2)).toEqual([{ box: 'box_14', position: 0 }, { box: 'box_12', position: 1 }]);
      // Without a sequence it keeps its own; with one it takes it, unless another W-2 has that identity.
      const second = await create(form(2021, { sequence: 2 }));
      const kept = parsed(w2ResponseSchema, await request(app).put(`/api/w2s/${second.uuid}`).send(form(2021, { sequence: undefined, notes: 'Kept' })).expect(200));
      expect(kept).toMatchObject({ sequence: 2, notes: 'Kept' });
      // Blank notes are none.
      expect(parsed(w2ResponseSchema, await request(app).put(`/api/w2s/${second.uuid}`).send(form(2021, { sequence: undefined, notes: '   ' })).expect(200)).notes).toBeNull();
      const taken = await request(app).put(`/api/w2s/${second.uuid}`).send(form(2021, { sequence: 1 }));
      expect(taken.status).toBe(409);
      expect(taken.body).toMatchObject({ code: 'W2_ALREADY_RECORDED', uuid: w2.uuid });
      parsed(w2ResponseSchema, await request(app).put(`/api/w2s/${second.uuid}`).send(form(2021, { sequence: 3 })).expect(200));
      const missing = await request(app).put(`/api/w2s/${'0'.repeat(8)}-0000-7000-8000-000000000000`).send(form(2021));
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe('W2_NOT_FOUND');
    });

    it('is deleted with its lines, leaving its documents in the library, linked to nothing', async () => {
      const w2 = await create(form(2020));
      const pdf = Buffer.from('%PDF-1.4 a W-2 of 2020');
      const attached = parsed(
        attachmentUploadResponseSchema,
        await request(app).post(`/api/w2s/${w2.uuid}/attachments/base64`).send({ file_name: 'w2-2020.pdf', content_base64: pdf.toString('base64') }).expect(201),
      ).attachments;
      written.push(...attached.map((a) => a.safe_filename));
      const id = (await tenant.pool.query('SELECT id FROM w2s WHERE uuid = $1', [w2.uuid])).rows[0].id as number;
      expect(parsed(w2DeletedResponseSchema, await request(app).delete(`/api/w2s/${w2.uuid}`).expect(200))).toEqual({ deleted: true, uuid: w2.uuid });
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM w2_lines WHERE w2_id = $1', [id])).rows[0].n).toBe(0);
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM attachment_links WHERE w2_id = $1', [id])).rows[0].n).toBe(0);
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM attachments WHERE uuid = ANY($1::uuid[])', [attached.map((a) => a.uuid)])).rows[0].n).toBe(attached.length);
      for (const file of attached) await expect(fsp.stat(path.join(UPLOAD_DIR, file.safe_filename))).resolves.toBeDefined();
      expect((await request(app).get(`/api/w2s/${w2.uuid}`)).status).toBe(404);
      expect((await request(app).delete(`/api/w2s/${w2.uuid}`)).body.code).toBe('W2_NOT_FOUND');
    });
  });

  describe('the list', () => {
    it('lists newest year first, then by person, employer and sequence, by person, employer and years, paged', async () => {
      const all = parsed(w2ListResponseSchema, await request(app).get('/api/w2s?limit=200').expect(200));
      expect(all.pagination).toMatchObject({ page: 1, limit: 200, total: all.w2s.length });
      const personIds = new Map([[person.uuid, person.id], [person2.uuid, person2.id]]);
      const employerIds = new Map((await tenant.pool.query<{ uuid: string; id: number }>('SELECT uuid, id FROM employers')).rows.map((r) => [r.uuid, r.id]));
      const keys = all.w2s.map((w) => [-w.tax_year, personIds.get(w.person.uuid) ?? 0, employerIds.get(w.employer.uuid) ?? 0, w.sequence]);
      const sorted = [...keys].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
      expect(keys).toEqual(sorted);
      expect(all.w2s[0]?.tax_year).toBe(2024);
      // A list row is the W-2 without its lines and notes: counted.
      const first = all.w2s.find((w) => w.tax_year === 2024 && w.person.uuid === person.uuid);
      expect(first).toMatchObject({ employer: { name: 'Acme Corp', ein: '12-3456789' }, wages: 78450.12, retirement_plan: true, line_count: 5, attachment_count: 0 });
      expect(first).not.toHaveProperty('lines');
      expect(first).not.toHaveProperty('notes');

      const byPerson = parsed(w2ListResponseSchema, await request(app).get(`/api/w2s?person=${person2.uuid}`).expect(200)).w2s;
      expect(byPerson.length).toBeGreaterThan(0);
      expect(byPerson.every((w) => w.person.uuid === person2.uuid)).toBe(true);
      const byEmployer = parsed(w2ListResponseSchema, await request(app).get(`/api/w2s?employer=${employer2}`).expect(200)).w2s;
      expect(byEmployer.length).toBeGreaterThan(0);
      expect(byEmployer.every((w) => w.employer.uuid === employer2)).toBe(true);
      const year = parsed(w2ListResponseSchema, await request(app).get('/api/w2s?year=2023').expect(200)).w2s;
      expect(year.map((w) => [w.tax_year, w.sequence, w.person.name, w.employer.name])).toEqual([
        [2023, 1, 'Alex', 'Acme Corp'],
        [2023, 2, 'Alex', 'Acme Corp'],
        [2023, 1, 'Alex', 'Side Gig LLC'],
        [2023, 1, 'Sam', 'Acme Corp'],
      ]);
      const range = parsed(w2ListResponseSchema, await request(app).get('/api/w2s?from_year=2021&to_year=2022').expect(200)).w2s;
      expect(new Set(range.map((w) => w.tax_year))).toEqual(new Set([2021, 2022]));
      // Paged: the second page of two is the list's third and fourth.
      const page = parsed(w2ListResponseSchema, await request(app).get('/api/w2s?limit=2&page=2').expect(200));
      expect(page.pagination).toEqual({ page: 2, limit: 2, total: all.w2s.length });
      expect(page.w2s.map((w) => w.uuid)).toEqual(all.w2s.slice(2, 4).map((w) => w.uuid));
      expect((await request(app).get('/api/w2s?year=1969')).status).toBe(400);
      expect((await request(app).get('/api/w2s?person=nope')).status).toBe(400);
    });

    it('adds up each tax year’s W-2s, oldest first, a person’s or an employer’s, with box 1 of those showing federal tax apart', async () => {
      // A W-2 entered with its wages alone: counted in the year's wages, not in the wages the withholding rate reads.
      const wagesOnly = await create(form(2010, { person_uuid: person2.uuid, employer_uuid: employer2, federal_income_tax: '0', lines: [] }));
      try {
        const all = parsed(w2ListResponseSchema, await request(app).get('/api/w2s?limit=200').expect(200)).w2s;
        const cents = (amount: number) => Math.round(amount * 100);
        const added = (w2s: readonly W2ListItem[]) =>
          [...new Set(w2s.map((w) => w.tax_year))]
            .sort((a, b) => a - b)
            .map((tax_year) => {
              const of = w2s.filter((w) => w.tax_year === tax_year);
              const sum = (pick: (w: W2ListItem) => number) => of.reduce((total, w) => total + cents(pick(w)), 0) / 100;
              return {
                tax_year,
                wages: sum((w) => w.wages),
                federal_income_tax: sum((w) => w.federal_income_tax),
                wages_with_federal_tax: sum((w) => (w.federal_income_tax === 0 ? 0 : w.wages)),
              };
            });
        const summary = async (query = '') => parsed(w2SummaryResponseSchema, await request(app).get(`/api/w2s/summary${query}`).expect(200)).years;

        expect(await summary()).toEqual(added(all));
        expect((await summary()).find((year) => year.tax_year === 2010)).toEqual({ tax_year: 2010, wages: 78450.12, federal_income_tax: 0, wages_with_federal_tax: 0 });
        // The list's filters (its own tests try each): a person's and an employer's together.
        expect(await summary(`?person=${person2.uuid}&employer=${employer2}`)).toEqual(added(all.filter((w) => w.person.uuid === person2.uuid && w.employer.uuid === employer2)));
        expect((await request(app).get('/api/w2s/summary?person=nope')).status).toBe(400);
      } finally {
        await request(app).delete(`/api/w2s/${wagesOnly.uuid}`).expect(200);
      }
    });
  });

  describe('what a W-2 can hold', () => {
    it('refuses in the request what the form never prints: a negative box, a code that isn’t one, a line of boxes 15-20 with neither state nor locality, an EIN of another form', async () => {
      const refused = async (body: object, field: RegExp) => {
        const res = await request(app).post('/api/w2s').send(body);
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        expect(res.body.code).toBe('VALIDATION_ERROR');
        expect(JSON.stringify(res.body.details)).toMatch(field);
      };
      await refused(form(2019, { wages: '-1.00' }), /wages/);
      await refused(form(2019, { lines: [{ box: 'box_12', code: 'X', amount: '1.00' }] }), /lines\.0\.code/);
      await refused(form(2019, { lines: [{ box: 'box_12', amount: '1.00' }] }), /lines\.0\.code/);
      await refused(form(2019, { lines: [{ box: 'box_12', code: 'D', amount: '-5.00' }] }), /lines\.0\.amount/);
      await refused(form(2019, { lines: [{ box: 'box_14', label: '  ', amount: '1.00' }] }), /lines\.0\.label/);
      await refused(form(2019, { lines: [{ box: 'state_local', state: '', locality: ' ', state_wages: '1.00' }] }), /lines\.0\.state/);
      await refused(form(2019, { lines: [{ box: 'state_local', state: 'CAL' }] }), /lines\.0\.state/);
      await refused(form(2019, { lines: [{ box: 'box_13', amount: '1.00' }] }), /lines\.0/);
      await refused(form(2019, { employer_ein: '12-345678' }), /employer_ein/);
      await refused(form(2019, { tax_year: 1969 }), /tax_year/);
      await refused(form(2019, { lines: Array.from({ length: 41 }, () => ({ box: 'box_12', code: 'D', amount: '1.00' })) }), /lines/);
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM w2s WHERE tax_year = 2019')).rows[0].n).toBe(0);
    });

    it('is checked by the database too: each box’s columns, the codes, amounts never negative, a state or a locality, the EIN', async () => {
      const client = await tenant.pool.connect();
      /** `text` in a transaction of its own, rolled back: refused with `constraint`. */
      const refused = async (text: string, params: unknown[], constraint: string) => {
        await client.query('BEGIN');
        try {
          await expect(client.query(text, params)).rejects.toMatchObject({ code: '23514', constraint });
        } finally {
          await client.query('ROLLBACK');
        }
      };
      try {
        const w2 = (await client.query(`INSERT INTO w2s (person_id, employer_id, tax_year) VALUES ($1, (SELECT id FROM employers WHERE uuid = $2), 2018) RETURNING id`, [person.id, employer])).rows[0].id;
        const line = (columns: string, values: string) => `INSERT INTO w2_lines (w2_id, position, box, ${columns}) VALUES ($1, 0, ${values})`;
        await refused(line('amount', `'box_12', 1`), [w2], 'w2_lines_box_12_fields_check');
        await refused(line('code, amount', `'box_12', 'X', 1`), [w2], 'w2_lines_code_check');
        await refused(line('code, amount', `'box_12', 'D', -1`), [w2], 'w2_lines_amount_check');
        await refused(line('code, amount, state', `'box_12', 'D', 1, 'CA'`), [w2], 'w2_lines_box_12_fields_check');
        await refused(line('amount', `'box_14', 1`), [w2], 'w2_lines_box_14_fields_check');
        await refused(line('label, amount, code', `'box_14', 'CASDI', 1, 'D'`), [w2], 'w2_lines_box_14_fields_check');
        await refused(line('state_wages', `'state_local', 1`), [w2], 'w2_lines_state_local_fields_check');
        await refused(line('state, amount', `'state_local', 'CA', 1`), [w2], 'w2_lines_state_local_fields_check');
        await refused(line('state', `'state_local', 'ca'`), [w2], 'w2_lines_state_check');
        await refused(line('state, state_wages', `'state_local', 'CA', -1`), [w2], 'w2_lines_state_wages_check');
        await refused(line('code, amount', `'box_15', 'D', 1`), [w2], 'w2_lines_box_check');
        await refused('UPDATE w2s SET wages = -0.01 WHERE id = $1', [w2], 'w2s_wages_check');
        await refused('UPDATE w2s SET medicare_tax = -1 WHERE id = $1', [w2], 'w2s_medicare_tax_check');
        await refused(`UPDATE w2s SET employer_ein = '123456789' WHERE id = $1`, [w2], 'w2s_employer_ein_check');
        await refused('UPDATE w2s SET tax_year = 1969 WHERE id = $1', [w2], 'w2s_tax_year_check');
        await refused('UPDATE w2s SET sequence = 100 WHERE id = $1', [w2], 'w2s_sequence_check');
        await refused(`UPDATE employers SET ein = '12-345678' WHERE uuid = $1`, [employer2], 'employers_ein_check');
        // Each box's own columns are taken.
        await client.query(line('code, amount', `'box_12', 'D', 1`), [w2]);
        await client.query(`INSERT INTO w2_lines (w2_id, position, box, label, amount) VALUES ($1, 1, 'box_14', 'SDI', 0)`, [w2]);
        await client.query(`INSERT INTO w2_lines (w2_id, position, box, locality, local_income_tax) VALUES ($1, 2, 'state_local', 'CITY', 5)`, [w2]);
        await client.query('DELETE FROM w2s WHERE id = $1', [w2]);
      } finally {
        client.release();
      }
    });
  });

  describe('documents', () => {
    const pdf = Buffer.from('%PDF-1.4 a W-2');
    // Every file this sends is named with this run's mark: other files' tests upload at the same time.
    const MARK = `w2${process.pid}${Date.now().toString(36)}`;
    const named = (name: string) => `${MARK}-${name}`;
    const missing = `${'0'.repeat(8)}-0000-7000-8000-000000000000`;

    it('attaches the form as base64 and as a form, checks its bytes, lists and serves it', async () => {
      const w2 = await create(form(2017));
      const base64 = await request(app)
        .post(`/api/w2s/${w2.uuid}/attachments/base64`)
        .send({ file_name: named('w2-2017.pdf'), content_base64: pdf.toString('base64'), notes: 'From the agent' });
      expect(base64.status, JSON.stringify(base64.body)).toBe(201);
      const attached = parsed(attachmentUploadResponseSchema, base64).attachments;
      written.push(...attached.map((a) => a.safe_filename));
      expect(attached[0]).toMatchObject({ name: named('w2-2017.pdf'), original_filename: named('w2-2017.pdf'), notes: 'From the agent', file_size: pdf.length, mime_type: 'application/pdf' });
      expect(await fsp.readFile(path.join(UPLOAD_DIR, attached[0]?.safe_filename ?? ''))).toEqual(pdf);
      const upload = await request(app).post(`/api/w2s/${w2.uuid}/attachments`).field('name', 'W-2c').attach('attachments', Buffer.from('%PDF-1.4 a W-2c'), named('w2c-2017.pdf'));
      expect(upload.status, JSON.stringify(upload.body)).toBe(201);
      const uploaded = parsed(attachmentUploadResponseSchema, upload).attachments;
      written.push(...uploaded.map((a) => a.safe_filename));

      const listed = parsed(attachmentListResponseSchema, await request(app).get(`/api/w2s/${w2.uuid}/attachments`).expect(200)).attachments;
      expect(listed.map((a) => a.uuid)).toEqual([uploaded[0]?.uuid, attached[0]?.uuid]);
      const whole = parsed(w2ResponseSchema, await request(app).get(`/api/w2s/${w2.uuid}`).expect(200));
      expect(whole.attachment_count).toBe(2);
      expect(whole.attachments.map((a) => a.name)).toEqual(['W-2c', named('w2-2017.pdf')]);
      const download = await request(app)
        .get(`/api/attachments/file/${attached[0]?.uuid}`)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect((download.body as Buffer).equals(pdf)).toBe(true);
    });

    /** Where a document is filed, from the top: `Taxes/2015/W2s`. */
    const filedIn = async (uuid: string) =>
      (
        await tenant.pool.query<{ path: string | null }>(
          `WITH RECURSIVE up(id, parent_id, path) AS (
               SELECT f.id, f.parent_id, f.name::text FROM attachments a JOIN document_folders f ON f.id = a.folder_id WHERE a.uuid = $1
             UNION ALL SELECT f.id, f.parent_id, f.name || '/' || up.path FROM document_folders f JOIN up ON up.parent_id = f.id)
           SELECT (SELECT path FROM up WHERE parent_id IS NULL) AS path`,
          [uuid]
        )
      ).rows[0]!.path;

    it('files the form in Taxes, by its year', async () => {
      const w2 = await create(form(2012));
      const send = async (name: string) => {
        const { attachments } = parsed(attachmentUploadResponseSchema, await request(app).post(`/api/w2s/${w2.uuid}/attachments`).attach('attachments', Buffer.from(`%PDF-1.4 ${name}`), named(name)).expect(201));
        written.push(...attachments.map((a) => a.safe_filename));
        return filedIn(attachments[0]!.uuid);
      };
      const goesTo = async () => parsed(attachmentListResponseSchema, await request(app).get(`/api/w2s/${w2.uuid}/attachments`).expect(200)).upload_folder;
      const taxes = (await tenant.pool.query<{ id: number; uuid: string }>(`SELECT id, uuid FROM document_folders WHERE default_key = 'taxes'`)).rows[0]!;
      expect(await goesTo()).toEqual({ folder_uuid: taxes.uuid, new_folder_name: '2012 › W2s' });
      expect(await send('first.pdf')).toBe('Taxes/2012/W2s');
      const made = (await tenant.pool.query<{ uuid: string }>(`SELECT f.uuid FROM document_folders f JOIN document_folders y ON y.id = f.parent_id WHERE y.name = '2012' AND f.name = 'W2s'`)).rows;
      expect(made).toHaveLength(1);
      expect(await goesTo()).toEqual({ folder_uuid: made[0]!.uuid, new_folder_name: null });
      expect(await send('second.pdf')).toBe('Taxes/2012/W2s');

      // With Taxes no longer the default folder, the library's top.
      await tenant.pool.query('UPDATE document_folders SET default_key = NULL WHERE id = $1', [taxes.id]);
      try {
        expect(await send('third.pdf')).toBeNull();
      } finally {
        await tenant.pool.query(`UPDATE document_folders SET default_key = 'taxes' WHERE id = $1`, [taxes.id]);
      }
    });

    it('refuses bytes that aren’t what the name says, a kind uploads don’t take, text that isn’t base64, and a W-2 that isn’t there', async () => {
      const w2 = await create(form(2016));
      const lying = await request(app).post(`/api/w2s/${w2.uuid}/attachments/base64`).send({ file_name: named('w2.pdf'), content_base64: Buffer.from('<html>').toString('base64') });
      expect(lying.status).toBe(400);
      expect(lying.body.code).toBe('UPLOAD_REJECTED');
      const svg = await request(app).post(`/api/w2s/${w2.uuid}/attachments/base64`).send({ file_name: named('w2.svg'), content_base64: pdf.toString('base64') });
      expect(svg.status).toBe(400);
      expect(svg.body.code).toBe('UPLOAD_REJECTED');
      expect((await request(app).post(`/api/w2s/${w2.uuid}/attachments/base64`).send({ file_name: named('w2.pdf'), content_base64: 'not base64!' })).body.code).toBe('UPLOAD_REJECTED');
      expect((await request(app).post(`/api/w2s/${w2.uuid}/attachments/base64`).send({ file_name: named('w2.pdf'), content_base64: '' })).status).toBe(400);
      const formLying = await request(app).post(`/api/w2s/${w2.uuid}/attachments`).attach('attachments', Buffer.from('<html>'), named('w2.pdf'));
      expect(formLying.body.code).toBe('UPLOAD_REJECTED');
      // Another ledger's W-2, or none: nothing is written.
      const theirs = await one(other, `INSERT INTO w2s (person_id, employer_id, tax_year) VALUES ($1, $2, 2016) RETURNING id, uuid`, [othersPerson.id, othersEmployer.id]);
      for (const target of [missing, theirs.uuid]) {
        expect((await request(app).post(`/api/w2s/${target}/attachments/base64`).send({ file_name: named('w2.pdf'), content_base64: pdf.toString('base64') })).status).toBe(404);
        expect((await request(app).post(`/api/w2s/${target}/attachments`).attach('attachments', pdf, named('w2.pdf'))).status).toBe(404);
        expect((await request(app).get(`/api/w2s/${target}/attachments`)).status).toBe(404);
      }
      expect((await other.pool.query('SELECT count(*)::int AS n FROM attachment_links WHERE w2_id = $1', [theirs.id])).rows[0].n).toBe(0);
      expect((await request(app).post('/api/w2s/not-a-uuid/attachments').attach('attachments', pdf, named('w2.pdf'))).status).toBe(404);
      const temporary = (await fsp.readdir(UPLOAD_DIR)).filter((f) => f.includes(MARK) && !written.includes(f));
      expect(temporary).toEqual([]);
      expect(parsed(w2ResponseSchema, await request(app).get(`/api/w2s/${w2.uuid}`).expect(200)).attachment_count).toBe(0);
    });

    it('refuses a decoded file over 5 MB', async () => {
      const w2 = await create(form(2015));
      const big = Buffer.alloc(5 * 1024 * 1024 + 3, 32);
      big.write('%PDF-1.4');
      // Past the test app's 1 MB parser: the route's own reads up to 8 MB (the app's skips it).
      const local = express();
      local.use(tenant.context());
      local.use('/api/w2s', ids(createW2Routes()));
      local.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
      const res = await request(local).post(`/api/w2s/${w2.uuid}/attachments/base64`).send({ file_name: named('big.pdf'), content_base64: big.toString('base64') });
      expect(res.status).toBe(413);
      expect(res.body.code).toBe('UPLOAD_REJECTED');
    });
  });

  describe('employers and people', () => {
    it('keeps an employer’s EIN: given, answered, listed, changed and cleared, as printed', async () => {
      const made = parsed(employerResponseSchema, await request(app).post('/api/employers').send({ name: 'Payroll Partners', ein: '987654321' }).expect(201));
      expect(made).toMatchObject({ name: 'Payroll Partners', ein: '98-7654321', paycheck_count: 0, w2_count: 0 });
      const listed = parsed(employerListSchema, await request(app).get('/api/employers').expect(200)).employers;
      expect(listed.find((e) => e.uuid === made.uuid)?.ein).toBe('98-7654321');
      expect(listed.find((e) => e.uuid === employer2)?.ein).toBeNull();
      expect(parsed(employerResponseSchema, await request(app).put(`/api/employers/${made.uuid}`).send({ ein: ' 11-2223333 ' }).expect(200)).ein).toBe('11-2223333');
      // Left out, it stays; null or empty clears it.
      expect(parsed(employerResponseSchema, await request(app).put(`/api/employers/${made.uuid}`).send({ notes: 'Their payroll company' }).expect(200)).ein).toBe('11-2223333');
      expect(parsed(employerResponseSchema, await request(app).put(`/api/employers/${made.uuid}`).send({ ein: null }).expect(200)).ein).toBeNull();
      await request(app).put(`/api/employers/${made.uuid}`).send({ ein: '11-2223333' }).expect(200);
      expect(parsed(employerResponseSchema, await request(app).put(`/api/employers/${made.uuid}`).send({ ein: '' }).expect(200)).ein).toBeNull();
      for (const ein of ['12-345678', '12-34567890', 'AB-1234567', '123-456789']) {
        const res = await request(app).post('/api/employers').send({ name: `Bad EIN ${ein}`, ein });
        expect(res.status, ein).toBe(400);
        expect(res.body.details, ein).toEqual([expect.objectContaining({ field: 'ein' })]);
      }
      // Not unique: two records may name one employer.
      parsed(employerResponseSchema, await request(app).post('/api/employers').send({ name: 'Acme Corp (old payroll)', ein: '12-3456789' }).expect(201));
      // A W-2 answers its employer's EIN beside its own box b.
      const w2 = await create(form(2014, { employer_uuid: made.uuid, employer_ein: '55-5555555' }));
      expect(w2.employer).toEqual({ uuid: made.uuid, name: 'Payroll Partners', ein: null });
      expect(w2.employer_ein).toBe('55-5555555');
    });

    it('keeps an employer and a person a W-2 names: archived, never deleted', async () => {
      const issuer = parsed(employerResponseSchema, await request(app).post('/api/employers').send({ name: 'Former Employer Inc' }).expect(201));
      const earner = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Jo', '2004-02-03', 'child') RETURNING id, uuid`);
      await create(form(2013, { person_uuid: earner.uuid, employer_uuid: issuer.uuid }));
      expect(parsed(employerListSchema, await request(app).get('/api/employers').expect(200)).employers.find((e) => e.uuid === issuer.uuid)?.w2_count).toBe(1);
      const employerDelete = await request(app).delete(`/api/employers/${issuer.uuid}`);
      expect(employerDelete.status).toBe(409);
      expect(employerDelete.body).toMatchObject({ code: 'EMPLOYER_HAS_W2S', w2_count: 1 });
      const personDelete = await request(app).delete(`/api/household-people/${earner.uuid}`);
      expect(personDelete.status).toBe(409);
      expect(personDelete.body).toMatchObject({ code: 'PERSON_HAS_W2S', w2_count: 1 });
      parsed(employerResponseSchema, await request(app).put(`/api/employers/${issuer.uuid}`).send({ archived: true }).expect(200));
    });
  });

  describe('another ledger', () => {
    it('sees none of these W-2s', async () => {
      const theirs = express();
      theirs.use(express.json());
      theirs.use(other.context());
      theirs.use('/api/w2s', ids(createW2Routes()));
      theirs.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
      const ours = parsed(w2ListResponseSchema, await request(app).get('/api/w2s?limit=200').expect(200)).w2s;
      const mine = ours[0];
      // Theirs: only their own (the one the documents test made), none of ours.
      const theirList = parsed(w2ListResponseSchema, await request(theirs).get('/api/w2s').expect(200));
      expect(theirList.pagination.total).toBe(1);
      expect(theirList.w2s.map((w) => w.person.uuid)).toEqual([othersPerson.uuid]);
      expect(theirList.w2s.filter((w) => ours.some((o) => o.uuid === w.uuid))).toEqual([]);
      const theirSummary = parsed(w2SummaryResponseSchema, await request(theirs).get('/api/w2s/summary').expect(200)).years;
      expect(theirSummary).toEqual(
        theirList.w2s.map((w) => ({ tax_year: w.tax_year, wages: w.wages, federal_income_tax: w.federal_income_tax, wages_with_federal_tax: w.federal_income_tax === 0 ? 0 : w.wages })),
      );
      expect((await request(theirs).get(`/api/w2s/${mine?.uuid}`)).status).toBe(404);
      expect((await request(theirs).put(`/api/w2s/${mine?.uuid}`).send(form(2024, { person_uuid: othersPerson.uuid, employer_uuid: othersEmployer.uuid }))).status).toBe(404);
      expect((await request(theirs).delete(`/api/w2s/${mine?.uuid}`)).status).toBe(404);
      expect((await request(app).get(`/api/w2s/${mine?.uuid}`)).status).toBe(200);
    });
  });
});
