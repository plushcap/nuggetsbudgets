import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import { defaultNotificationRules, starterNotificationRules, type NotificationRule } from '@nuggets/shared';
import { createNotificationRoutes } from '../notifications.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { NotificationRuleService } from '../../services/notifications/NotificationRuleService.js';

/**
 * POST /api/notifications/rules/starter: a ledger whose rules were emptied gets the three
 * starter rules (a bill due soon, a budget item over budget, transactions waiting for
 * review) in one request, once however often it is asked, after any rules it has; another
 * ledger's rules are never touched, and a member who isn't a ledger admin is refused.
 */
describe('Starter notification rules', () => {
  let tenant: TestTenant;
  let other: TestTenant;
  let app: Express;
  let otherApp: Express;

  // Stands in for resolveTenant: requireTenantAdmin reads req.tenant.
  const asMember = (on: () => TestTenant, isAdmin: boolean) => (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { tenant: unknown }).tenant = { id: on().tenantId, isAdmin };
    next();
  };

  const mount = (on: () => TestTenant) => {
    const routes = createNotificationRoutes({ notificationRuleService: new NotificationRuleService() });
    const mounted = express();
    mounted.use(express.json());
    mounted.use('/admin', on().context(), asMember(on, true), routes);
    mounted.use('/member', on().context(), asMember(on, false), routes);
    return mounted;
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Starter notification rules');
    other = await createTestTenant('Starter notification rules, other ledger');
    app = mount(() => tenant);
    otherApp = mount(() => other);
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  /** The ledger's saved rule set as stored, or null when it has never saved one. */
  const stored = async (on: TestTenant) =>
    (await on.pool.query<{ rules: { rules: NotificationRule[] }; updated_by_user_id: number | null }>(
      'SELECT rules, updated_by_user_id FROM notification_rule_sets'
    )).rows[0] ?? null;

  it('are the bill due soon, over budget and review reminder defaults, in that order', () => {
    expect(starterNotificationRules.map((rule) => rule.key)).toEqual(['bill_due_soon', 'over_budget', 'review_reminder']);
    for (const rule of starterNotificationRules) {
      expect(rule).toEqual(defaultNotificationRules.rules.find((candidate) => candidate.key === rule.key));
      expect(rule.enabled).toBe(true);
    }
  });

  it('adds nothing to a ledger that never saved its rules: the defaults hold all three', async () => {
    const res = await request(app).post('/admin/rules/starter').expect(200);
    expect(res.body).toEqual(defaultNotificationRules);
    // No rule set written: the ledger keeps following the defaults.
    expect(await stored(tenant)).toBeNull();
  });

  it('refuses a member who is not a ledger admin', async () => {
    await request(app).put('/admin/rules').send({ rules: [] }).expect(200);
    await request(app).post('/member/rules/starter').expect(403);
    expect((await stored(tenant))?.rules).toEqual({ rules: [] });
  });

  it('adds all three to an emptied ledger in one request, and only once however often asked', async () => {
    await request(app).put('/admin/rules').send({ rules: [] }).expect(200);
    const otherBefore = await stored(other);

    const first = await request(app).post('/admin/rules/starter').expect(200);
    expect(first.body).toEqual({ rules: starterNotificationRules });
    expect((await stored(tenant))?.rules).toEqual({ rules: starterNotificationRules });
    expect((await stored(tenant))?.updated_by_user_id).toBe(tenant.userId);

    // Again: still the three, no rule twice.
    await request(app).post('/admin/rules/starter').expect(200);
    expect((await stored(tenant))?.rules).toEqual({ rules: starterNotificationRules });

    // Emptied again, then asked twice at once: each request writes the whole list, so the
    // three, once each.
    await request(app).put('/admin/rules').send({ rules: [] }).expect(200);
    const both = await Promise.all([request(app).post('/admin/rules/starter'), request(app).post('/admin/rules/starter')]);
    expect(both.map((res) => res.status)).toEqual([200, 200]);
    expect((await stored(tenant))?.rules).toEqual({ rules: starterNotificationRules });
    expect((await request(app).get('/member/rules').expect(200)).body).toEqual({ rules: starterNotificationRules });

    // The other ledger's rules are as they were.
    expect(await stored(other)).toEqual(otherBefore);
    expect((await request(otherApp).get('/member/rules').expect(200)).body).toEqual(defaultNotificationRules);
  });

  it('two emptied ledgers each get their own, and adding them to one leaves the other alone', async () => {
    await request(app).put('/admin/rules').send({ rules: [] }).expect(200);
    await request(otherApp).put('/admin/rules').send({ rules: [] }).expect(200);

    await request(app).post('/admin/rules/starter').expect(200);
    expect((await stored(other))?.rules).toEqual({ rules: [] });

    await request(otherApp).post('/admin/rules/starter').expect(200);
    expect((await stored(other))?.rules).toEqual({ rules: starterNotificationRules });
    expect((await stored(tenant))?.rules).toEqual({ rules: starterNotificationRules });
  });

  it('keeps the rules a ledger has, edited ones included, and adds only the starters it lacks', async () => {
    const edited = { ...starterNotificationRules[1]!, label: 'Overspent, our way' };
    const digest = defaultNotificationRules.rules.find((rule) => rule.key === 'weekly_digest')!;
    await request(app).put('/admin/rules').send({ rules: [digest, edited] }).expect(200);

    const res = await request(app).post('/admin/rules/starter').expect(200);
    expect(res.body.rules.map((rule: NotificationRule) => rule.key)).toEqual(['weekly_digest', 'over_budget', 'bill_due_soon', 'review_reminder']);
    // The edited rule of a starter's key stays as the ledger saved it.
    expect(res.body.rules[1]).toEqual(edited);
  });

  it('refuses, and changes nothing, when the saved rules no longer validate', async () => {
    await request(app).put('/admin/rules').send({ rules: [] }).expect(200);
    const damaged = { rules: [{ key: 'gone_kind', kind: 'no_such_kind' }] };
    await tenant.pool.query('UPDATE notification_rule_sets SET rules = $1', [JSON.stringify(damaged)]);

    const res = await request(app).post('/admin/rules/starter').expect(409);
    expect(res.body).toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/can’t be read/) });
    expect((await stored(tenant))?.rules).toEqual(damaged);
  });

  it('refuses, and changes nothing, when the starters would take a ledger past 20 rules', async () => {
    const many = Array.from({ length: 19 }, (_, index) => ({ ...defaultNotificationRules.rules[3]!, key: `digest_${index}` }));
    await request(app).put('/admin/rules').send({ rules: many }).expect(200);

    const res = await request(app).post('/admin/rules/starter').expect(400);
    expect(res.body).toMatchObject({ code: 'BAD_REQUEST' });
    expect(res.body.message).toMatch(/up to 20 rules/);
    expect((await stored(tenant))?.rules.rules.map((rule) => rule.key)).toEqual(many.map((rule) => rule.key));
  });
});
