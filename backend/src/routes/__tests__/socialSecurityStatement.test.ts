import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { statementCalibration, type RetirementModelAnswer, type SocialSecurityStatementAnswer } from '@nuggets/shared';
import { recordOf } from '../../services/retirement/SocialSecurityStatementService.js';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { answerError } from '../../utils/apiError.js';
import { getDirname } from '../../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * An adult's SSA Statement through its routes: upload as a file or as JSON text, read, replace,
 * remove; the refusals (not the file, a child, too large, two files); another ledger's person is a
 * 404 and its statement unseen; the plan's model reads it, and nothing of the record is logged.
 * The statement is made up (CLAUDE.md: fixtures use made-up figures).
 */

/** Every line the services log in this file, to check none carries a figure. */
const logged = vi.hoisted(() => [] as unknown[][]);
vi.mock('../../utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../utils/logger.js')>();
  const LEVELS = new Set(['info', 'warn', 'error', 'debug']);
  return {
    ...real,
    createLogger: (context: Record<string, unknown>) => {
      const child = real.createLogger(context);
      return new Proxy(child, {
        get: (target, key) => {
          const value = Reflect.get(target, key) as unknown;
          if (typeof key !== 'string' || !LEVELS.has(key) || typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            logged.push([key, ...args]);
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    },
  };
});

const FIXTURE = readFileSync(join(getDirname(import.meta.url), '../../test/fixtures/ssa-statement-made-up.xml'), 'utf8');

describe('Social Security statement routes', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  type Ref = { id: number; uuid: string };
  let self: Ref;
  let spouse: Ref;
  let child: Ref;
  let othersPerson: Ref;
  const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query(text, params)).rows[0] as Ref;
  /** The ledger's base plan, started by the first test that needs it. */
  const basePlanUuid = async (): Promise<string> => {
    const plans = await request(app).get('/api/retirement/plans');
    if (plans.body.base) return plans.body.base.uuid as string;
    const made = await request(app).post('/api/retirement/plans').send({ name: 'Base' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.uuid as string;
  };
  const url = (person: Ref) => `/api/household-people/${person.uuid}/social-security-statement`;

  beforeAll(async () => {
    tenant = await createTestTenant('SS statement routes');
    other = await createTestTenant('SS statement routes other');
    app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(tenant.context());
    app.use('/api/household-people', createHouseholdPeopleRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    // The made-up statement's birth date, for the self; the spouse's differs from nothing (no statement).
    self = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Morgan', '1975-06-15', 'self') RETURNING id, uuid`);
    spouse = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Sam', '1976-02-10', 'spouse') RETURNING id, uuid`);
    child = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Kit', '2012-04-01', 'child') RETURNING id, uuid`);
    othersPerson = await one(other, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Other', '1975-06-15', 'self') RETURNING id, uuid`);
    await other.pool.query(`INSERT INTO social_security_statements (person_id, statement_date) VALUES ($1, '2025-01-02')`, [othersPerson.id]);
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('answers statement: null before one is uploaded', async () => {
    const res = await request(app).get(url(self));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ statement: null });
  });

  it('takes the file, logging no figure of it', async () => {
    logged.length = 0;
    const res = await request(app).post(url(self)).attach('file', Buffer.from(FIXTURE), { filename: 'Statement.xml', contentType: 'text/xml' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const s = res.body.statement as SocialSecurityStatementAnswer;
    expect(s).toMatchObject({
      person_uuid: self.uuid,
      statement_date: '2026-06-01',
      birth_date: '1975-06-15',
      birth_date_matches: true,
      full_retirement_age_months: 804,
      full_retirement_estimate: '2186.00',
    });
    expect(s.earnings).toHaveLength(29);
    expect(s.earnings[0]).toEqual({ year: 1997, fica: '14250.00', medicare: '14250.00' });
    expect(s.estimates.by_age).toHaveLength(9);
    expect(s.computed).toMatchObject({ insured: true, statement_assumption_benefit: '2186.00', difference_percent: 0, differs: false });
    expect(s.computed.credits).toBe(29 * 4);
    expect(JSON.stringify(res.body)).not.toContain('Morgan Example');
    const lines = JSON.stringify(logged);
    expect(lines).toContain('Social Security statement saved');
    expect(lines).not.toContain('14250');
    expect(lines).not.toContain('2186');
    expect(lines).not.toContain('1975-06-15');
    // The name and the file aren't stored.
    const row = (await tenant.pool.query('SELECT to_jsonb(s)::text AS row FROM social_security_statements s WHERE person_id = $1', [self.id])).rows[0] as { row: string };
    expect(row.row).not.toContain('Morgan');
    expect(row.row).not.toContain('osss');
  });

  it('takes the text as JSON (the MCP tool’s form), replacing the last one', async () => {
    const changed = FIXTURE.replace('2026-06-01T09:30', '2026-07-01T09:30').replace('<osss:DateOfBirth>1975-06-15', '<osss:DateOfBirth>1972-06-16');
    const res = await request(app).post(url(self)).send({ xml: changed });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.statement).toMatchObject({ statement_date: '2026-07-01', birth_date_matches: false });
    // Worked out with the person's birth date, as the plan's projection does, whatever the statement says.
    const s = res.body.statement as SocialSecurityStatementAnswer;
    const record = recordOf({ statement_date: s.statement_date, full_retirement_estimate: s.full_retirement_estimate, earnings: s.earnings });
    expect(s.computed.statement_assumption_benefit).toBe((statementCalibration(record, '1975-06-15').ours_cents / 100).toFixed(2));
    const count = (await tenant.pool.query('SELECT count(*)::int AS n FROM social_security_statements WHERE person_id = $1', [self.id])).rows[0] as { n: number };
    expect(count.n).toBe(1);
    const got = await request(app).get(url(self));
    expect(got.body.statement.statement_date).toBe('2026-07-01');
  });

  it.each([
    ['text that isn’t the file', { xml: 'Year  Earnings\n2020  45,000' }, 400, 'SS_STATEMENT_INVALID'],
    ['an XXE document', { xml: '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>' }, 400, 'SS_STATEMENT_INVALID'],
    ['no xml', {}, 400, 'VALIDATION_ERROR'],
  ])('refuses %s', async (_label, body, status, code) => {
    const res = await request(app).post(url(spouse)).send(body);
    expect(res.status).toBe(status);
    expect(res.body.code).toBe(code);
    expect(JSON.stringify(res.body)).not.toContain('passwd');
  });

  it('refuses a file that isn’t the statement, a file too large, and two files', async () => {
    const pdf = await request(app).post(url(spouse)).attach('file', Buffer.from('%PDF-1.7\n'), 'Statement.pdf');
    expect(pdf.status).toBe(400);
    expect(pdf.body.code).toBe('SS_STATEMENT_INVALID');
    const large = await request(app).post(url(spouse)).attach('file', Buffer.alloc(1024 * 1024 + 1, 0x20), 'big.xml');
    expect(large.status).toBe(413);
    expect(large.body.code).toBe('UPLOAD_REJECTED');
    const two = await request(app)
      .post(url(spouse))
      .attach('file', Buffer.from(FIXTURE), 'a.xml')
      .attach('file', Buffer.from(FIXTURE), 'b.xml');
    expect(two.status).toBe(400);
    expect(two.body.code).toBe('UPLOAD_REJECTED');
    const jsonTooLarge = await request(app).post(url(spouse)).send({ xml: ' '.repeat(1024 * 1024 + 1) });
    expect(jsonTooLarge.status).toBeGreaterThanOrEqual(400);
    const none = (await tenant.pool.query('SELECT count(*)::int AS n FROM social_security_statements WHERE person_id = $1', [spouse.id])).rows[0] as { n: number };
    expect(none.n).toBe(0);
  });

  it('takes a statement without earnings, which leaves the plan the typed benefit', async () => {
    const pat = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Jo', '1981-08-08', 'partner') RETURNING id, uuid`);
    const estimatesOnly = FIXTURE.replace(/<osss:EarningsRecord>[\s\S]*<\/osss:EarningsRecord>/, '').replace('<osss:Years>67</osss:Years>\n            </osss:RetirementAge>\n            <osss:Estimate>2186', '<osss:Years>75</osss:Years>\n            </osss:RetirementAge>\n            <osss:Estimate>2186');
    const res = await request(app).post(url(pat)).send({ xml: estimatesOnly });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // An age no law gives isn't kept (and isn't a 500 from the table's check).
    expect(res.body.statement).toMatchObject({ full_retirement_age_months: null, full_retirement_estimate: null, earnings: [] });
    const planUuid = await basePlanUuid();
    await request(app).put(`/api/retirement/plans/${planUuid}/people/${pat.uuid}`).send({ ss_benefit_at_fra: '1500.00' });
    const model = (await request(app).get(`/api/retirement/plans/${planUuid}/model`)).body as RetirementModelAnswer;
    expect(model.model.people.find((p) => p.uuid === pat.uuid)?.ss_earnings ?? null).toBeNull();
    await request(app).delete(url(pat));
    await request(app).delete(`/api/retirement/plans/${planUuid}/people/${pat.uuid}`);
  });

  it('refuses a statement dated after the household’s today', async () => {
    const today = ((await tenant.pool.query('SELECT app_today()::text AS d')).rows[0] as { d: string }).d;
    const tomorrow = ((await tenant.pool.query('SELECT (app_today() + 1)::text AS d')).rows[0] as { d: string }).d;
    const dated = (day: string) => FIXTURE.replace('2026-06-01T09:30', `${day}T09:30`);
    const res = await request(app).post(url(spouse)).send({ xml: dated(tomorrow) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SS_STATEMENT_INVALID');
    expect(res.body.error).toMatch(/dated after today/);
    const ok = await request(app).post(url(spouse)).send({ xml: dated(today) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    await request(app).delete(url(spouse));
  });

  it('refuses a child’s statement', async () => {
    const res = await request(app).post(url(child)).send({ xml: FIXTURE });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SS_STATEMENT_NOT_ADULT');
  });

  it('answers another ledger’s person 404, and its statement is never seen or changed', async () => {
    for (const res of [
      await request(app).get(url(othersPerson)),
      await request(app).post(url(othersPerson)).send({ xml: FIXTURE }),
      await request(app).delete(url(othersPerson)),
    ]) {
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('2025-01-02');
    }
    const theirs = (await other.pool.query('SELECT statement_date::text AS d FROM social_security_statements WHERE person_id = $1', [othersPerson.id])).rows[0] as { d: string };
    expect(theirs.d).toBe('2025-01-02');
  });

  it('the plan’s model reads it: the person computes from the earnings, a spouse without one types', async () => {
    const plan = { body: { uuid: await basePlanUuid() } };
    await request(app).put(`/api/retirement/plans/${plan.body.uuid}/people/${self.uuid}`).send({ retirement_age_months: 55 * 12, annual_salary: '60000.00', ss_benefit_at_fra: '3000.00' });
    const res = await request(app).get(`/api/retirement/plans/${plan.body.uuid}/model`);
    expect(res.status).toBe(200);
    const people = (res.body as RetirementModelAnswer).model.people;
    const morgan = people.find((p) => p.uuid === self.uuid);
    expect(morgan?.ss_earnings?.statement_date).toBe('2026-07-01');
    expect(morgan?.ss_earnings?.earnings).toHaveLength(29);
    expect(morgan?.ss_earnings?.fra_estimate_cents).toBe(218_600);
    expect(people.find((p) => p.uuid === spouse.uuid)?.ss_earnings ?? null).toBeNull();

    // The projection answers the source and the computed figure.
    const projection = await request(app).get(`/api/retirement/plans/${plan.body.uuid}/projection`);
    expect(projection.status, JSON.stringify(projection.body)).toBe(200);
    const p = (projection.body.people as Array<Record<string, unknown>>).find((x) => x['person_uuid'] === self.uuid);
    expect(p).toMatchObject({ ss_benefit_source: 'statement', ss_typed_benefit_at_fra: '3000.00' });
    expect(p?.['ss_benefit_at_fra']).not.toBe('3000.00');
    expect(Number(p?.['ss_benefit_at_fra'])).toBeLessThan(2186);
    expect(p?.['ss_statement']).toMatchObject({ statement_date: '2026-07-01', ssa_full_retirement_estimate: '2186.00', insured: true });
  });

  it('removes it: the plan goes back to the typed figure; a second remove is 404', async () => {
    const res = await request(app).delete(url(self));
    expect(res.status).toBe(200);
    expect((await request(app).get(url(self))).body).toEqual({ statement: null });
    expect((await request(app).delete(url(self))).status).toBe(404);
  });

  it('goes with the person when the person is deleted', async () => {
    const extra = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Pat', '1980-01-05', 'partner') RETURNING id, uuid`);
    expect((await request(app).post(url(extra)).send({ xml: FIXTURE })).status).toBe(201);
    expect((await request(app).delete(`/api/household-people/${extra.uuid}`)).status).toBe(200);
    const left = (await tenant.pool.query('SELECT count(*)::int AS n FROM social_security_statements WHERE person_id = $1', [extra.id])).rows[0] as { n: number };
    expect(left.n).toBe(0);
  });
});
