import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { projectRetirement, type RetirementModelAnswer } from '@nuggets/shared';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A child's healthcare in a plan, through the routes: a child added to the household goes in the
 * plan with cover (the default), to the age the plan sets (healthcare_cover_until_age, 0 to 30,
 * NULL 26), which a scenario overrides like the person's other fields; the model carries it and the
 * projection buys the child's premium from it. Made-up people.
 */
describe('Retirement: a child’s healthcare', () => {
  let app: Express;
  let tenant: TestTenant;
  type Ref = { id: number; uuid: string };
  let plan: string;
  let parent: Ref;
  let child: Ref;

  const model = async (planUuid: string) => {
    const res = await request(app).get(`/api/retirement/plans/${planUuid}/model`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as RetirementModelAnswer;
  };
  const putPerson = (planUuid: string, person: Ref, body: object) => request(app).put(`/api/retirement/plans/${planUuid}/people/${person.uuid}`).send(body);

  beforeAll(async () => {
    tenant = await createTestTenant('Retirement child healthcare');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    });
    app.use('/api/household-people', createHouseholdPeopleRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    parent = (await request(app).post('/api/household-people').send({ name: 'Morgan', birth_date: '1975-04-15', relationship: 'self' }).expect(201)).body as Ref;
    child = (await request(app).post('/api/household-people').send({ name: 'Kit', birth_date: '2012-02-02', relationship: 'child' }).expect(201)).body as Ref;
    const created = await request(app).post('/api/retirement/plans').send({ name: 'Our plan' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    plan = created.body.uuid as string;
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('starts a plan with the adults only; a child put in it is covered to 26 by default', async () => {
    const before = await model(plan);
    expect(before.model.people.find((p) => p.uuid === child.uuid)).toMatchObject({ in_plan: false, healthcare: null });
    const put = await putPerson(plan, child, {});
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toMatchObject({ in_plan: true, healthcare_included: true, healthcare_cover_until_age: null });
    const kit = (await model(plan)).model.people.find((p) => p.uuid === child.uuid);
    expect(kit).toMatchObject({ in_plan: true, healthcare: { pre65_monthly_cents: null, medicare_monthly_cents: null }, healthcare_cover_until_age: null });
  });

  it('keeps the cover-until age, refuses one outside 0 to 30, and buys the child’s premium to it', async () => {
    // Morgan works to 55 (April 2030): Kit's cover runs from then to the month before 25 (February 2037).
    expect((await putPerson(plan, parent, { retirement_age_months: 55 * 12, annual_salary: '100000' })).status).toBe(200);
    const saved = await putPerson(plan, child, { healthcare_cover_until_age: 25, healthcare_pre65_monthly: '400' });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ healthcare_cover_until_age: 25, healthcare_pre65_monthly: '400.00' });
    for (const bad of [31, -1, 2.5]) {
      const refused = await putPerson(plan, child, { healthcare_cover_until_age: bad });
      expect(refused.status, String(bad)).toBe(400);
    }
    const answer = await model(plan);
    expect(answer.model.people.find((p) => p.uuid === child.uuid)?.healthcare_cover_until_age).toBe(25);
    const kit = projectRetirement(answer.model).years.flatMap((y) => y.healthcare_by_person.filter((p) => p.person_uuid === child.uuid));
    // April 2030 to January 2037: 82 months.
    expect(kit.reduce((sum, p) => sum + p.pre65_months, 0)).toBe(82);
    expect(kit.every((p) => p.medicare_months === 0)).toBe(true);
    // The database's own check.
    await expect(tenant.pool.query('UPDATE retirement_plan_people SET healthcare_cover_until_age = 31 WHERE person_id = $1', [child.id])).rejects.toThrow(/cover_until_age_check/);
  });

  it('overrides the cover-until age in a scenario, and puts the base’s back', async () => {
    const created = await request(app).post('/api/retirement/plans').send({ name: 'To 26', parent_plan_uuid: plan });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const scenario = created.body.uuid as string;
    const put = await putPerson(scenario, child, { healthcare_cover_until_age: null });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.overridden_fields).toEqual(['healthcare_cover_until_age']);
    expect((await model(scenario)).model.people.find((p) => p.uuid === child.uuid)?.healthcare_cover_until_age).toBeNull();
    expect((await model(plan)).model.people.find((p) => p.uuid === child.uuid)?.healthcare_cover_until_age).toBe(25);
    const reset = await request(app).delete(`/api/retirement/plans/${scenario}/people/${child.uuid}`).query({ fields: 'healthcare_cover_until_age' });
    expect(reset.status, JSON.stringify(reset.body)).toBeLessThan(300);
    expect((await model(scenario)).model.people.find((p) => p.uuid === child.uuid)?.healthcare_cover_until_age).toBe(25);
  });

  it('buys a child left out of the plan’s healthcare nothing', async () => {
    expect((await putPerson(plan, child, { healthcare_included: false })).status).toBe(200);
    const answer = await model(plan);
    expect(answer.model.people.find((p) => p.uuid === child.uuid)?.healthcare).toBeNull();
    expect(projectRetirement(answer.model).years.some((y) => y.healthcare_by_person.some((p) => p.person_uuid === child.uuid))).toBe(false);
  });
});
