import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { simulationFailed } from '../../services/retirement/RetirementError.js';

// The worker failing (out of memory, say: simulationRunner.test.ts makes one run out) as the routes see it.
vi.mock('../../services/retirement/simulationRunner.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/retirement/simulationRunner.js')>();
  return {
    ...actual,
    runProjection: vi.fn(async () => {
      throw simulationFailed();
    }),
    runClaiming: vi.fn(async () => {
      throw simulationFailed();
    }),
  };
});

/**
 * A worker that fails answers the projection and the claiming routes a 503 SIMULATION_FAILED
 * refusal in the error shape ({ error, code, message, requestId }), with nothing of the cause.
 */
describe('Retirement routes when the engine’s worker fails', () => {
  let app: Express;
  let tenant: TestTenant;
  let plan: string;

  beforeAll(async () => {
    tenant = await createTestTenant('Retirement worker failure');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    });
    app.use('/api/household-people', createHouseholdPeopleRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    await request(app).post('/api/household-people').send({ name: 'Avery', birth_date: '1970-01-10', relationship: 'self' }).expect(201);
    plan = (await request(app).post('/api/retirement/plans').send({ name: 'Plan' }).expect(201)).body.uuid as string;
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it.each(['projection', 'claiming'])('answers GET …/%s a 503 SIMULATION_FAILED', async (route) => {
    const res = await request(app).get(`/api/retirement/plans/${plan}/${route}`);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'SIMULATION_FAILED' });
    expect(typeof res.body.error).toBe('string');
    expect(JSON.stringify(res.body)).not.toMatch(/ERR_WORKER|at .*\.ts|stack/);
  });
});
