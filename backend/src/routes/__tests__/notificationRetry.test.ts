import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import { defaultNotificationRules, notificationRulesSchema } from '@nuggets/shared';
import { createNotificationRoutes } from '../notifications.js';
import { withTenant, getDb, inTenantTransaction } from '../../db/withTenant.js';
import { NotificationRulesEngine } from '../../services/NotificationRulesEngine.js';
import { NotificationQueueService } from '../../services/NotificationQueueService.js';
import { EmailTemplateService } from '../../services/EmailTemplateService.js';
import { EmailDeliveryService } from '../../services/EmailDeliveryService.js';
import type { PushNotificationService } from '../../services/PushNotificationService.js';
import { NotificationRuleService } from '../../services/notifications/NotificationRuleService.js';
import { addDays } from '../../services/notifications/schedule.js';
import { appDateOf } from '../../utils/appDate.js';
import { rejectMalformedIds } from '../../middleware/routeParams.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { fixtureAccountId } from '../../test/fixtureAccount.js';

// Whether the deployment's notifications are on (system_settings is shared by every test
// file, so this one doesn't write it): on unless a test turns it off.
const system = vi.hoisted(() => ({ enabled: 'true' as string | null }));
vi.mock('../../services/systemSettings.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/systemSettings.js')>();
  return {
    ...actual,
    readSystemSetting: async (key: string, ...rest: unknown[]) =>
      key === 'notification_system_enabled'
        ? system.enabled
        : (actual.readSystemSetting as (k: string, ...r: unknown[]) => Promise<string | null | undefined>)(key, ...rest),
  };
});

/**
 * POST /api/notifications/history/:uuid/retry: a tenant admin sends one of the ledger's failed
 * notifications again, through the queue's own steps. Only a failed one, only the ledger's own,
 * once however often it is clicked, with no ledger transaction open while the mail server
 * answers, and never the mail server's own text in the answer.
 */
describe('Retrying a failed notification', () => {
  const now = new Date();
  let tenant: TestTenant;
  let otherTenant: TestTenant;
  let app: Express;
  let uuid: string;
  let otherUuid: string;
  const ruleService = new NotificationRuleService(async () => 'a-test-secret-that-is-at-least-32-chars');
  const push = { sendToUser: vi.fn().mockResolvedValue({ sent: 0, failed: 0, removed: 0 }) };

  const as = (tenantAdmin: boolean) => (req: Request, _res: Response, next: NextFunction) => {
    Object.assign(req, { tenant: { id: tenant.tenantId, isAdmin: tenantAdmin }, isDeploymentAdmin: false });
    next();
  };
  const row = async (of: TestTenant = tenant) =>
    (
      await of.pool.query<{ uuid: string; status: string; retry_count: number; error_message: string | null }>(
        'SELECT uuid, status, retry_count, error_message FROM notifications ORDER BY id'
      )
    ).rows;

  beforeAll(async () => {
    tenant = await createTestTenant('Notification retry');
    otherTenant = await createTestTenant('Notification retry other');
    // One notification the over-budget rule queues: a budget item over its budget.
    await withTenant(tenant.tenantId, async () => {
      const db = getDb();
      const today = await appDateOf(now);
      const period = await db
        .insertInto('budget_period')
        .values({ name: `Retry ${Date.now()}`, month: 'Test', year: 2026, month_number: 1, start_date: addDays(today, -9), end_date: addDays(today, 20) })
        .returning('id')
        .executeTakeFirstOrThrow();
      const item = await db.insertInto('budget_items').values({ name: 'Groceries', expense_type: 'Expense', type: 'Monthly' }).returning('id').executeTakeFirstOrThrow();
      const pi = await db.insertInto('budget_period_items').values({ budget_period_id: period.id, budget_item_id: item.id }).returning('id').executeTakeFirstOrThrow();
      await db
        .insertInto('budget_period_transactions')
        .values({ budget_period_item_id: pi.id, budget_item_id: item.id, transaction_type: 'add', type: 'budget_update', amount: '500.00' })
        .execute();
      await db
        .insertInto('transactions')
        .values({ account_id: await fixtureAccountId(db), type: 'expense', amount: '-650.00', transaction_date: today, budget_item_id: item.id, budget_period_id: period.id, budget_period_item_id: pi.id, review_status: 'reviewed' })
        .execute();
      await ruleService.saveRules(
        notificationRulesSchema.parse({ rules: defaultNotificationRules.rules.filter((r) => r.key === 'over_budget') }),
        tenant.userId
      );
    });
    // Email is set up, so the rule queues it for email.
    vi.spyOn(EmailDeliveryService.prototype, 'isConfigured').mockResolvedValue(true);
    const queuer = new NotificationRulesEngine(
      new NotificationQueueService(),
      new EmailTemplateService(),
      new EmailDeliveryService(),
      push as unknown as PushNotificationService,
      ruleService
    );
    expect(await withTenant(tenant.tenantId, () => queuer.queueDueNotifications(now))).toBe(1);
    uuid = (await row())[0]!.uuid;

    // Another ledger's failed notification: never this ledger's admin's to retry.
    await otherTenant.pool.query(
      `INSERT INTO notifications (user_id, recipient_email, notification_type, subject, template_data, status, error_message)
       VALUES ($1, $2, 'budget_item', 'Other', '{}', 'failed', 'The mail server could not be reached')`,
      [otherTenant.userId, otherTenant.userEmail]
    );
    otherUuid = (await row(otherTenant))[0]!.uuid;

    const routes = rejectMalformedIds(createNotificationRoutes({ notificationRuleService: ruleService, pushService: push as unknown as PushNotificationService }));
    const context = tenant.context();
    app = express();
    app.use(express.json());
    app.use('/member', context, as(false), routes);
    app.use('/admin', context, as(true), routes);
  });

  beforeEach(async () => {
    system.enabled = 'true';
    vi.spyOn(EmailDeliveryService.prototype, 'isConfigured').mockResolvedValue(true);
    await tenant.pool.query(
      "UPDATE notifications SET status = 'failed', retry_count = 1, error_message = 'The mail server could not be reached', last_attempt_at = now() - interval '1 hour', scheduled_for = now() - interval '1 hour'"
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    push.sendToUser.mockClear();
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await otherTenant?.cleanup();
  });

  const retry = (who: 'member' | 'admin', id: string = uuid) => request(app).post(`/${who}/history/${id}/retry`);

  it('refuses a member: the history is the admins’', async () => {
    const send = vi.spyOn(EmailDeliveryService.prototype, 'sendEmailWithRetry');
    const res = await retry('member').expect(403);
    expect(res.body.code).toBe('TENANT_ADMIN_REQUIRED');
    expect(send).not.toHaveBeenCalled();
    expect((await row())[0]).toMatchObject({ status: 'failed', retry_count: 1 });
  });

  it('sends a failed notification again, with no ledger transaction open while it goes, and records it sent', async () => {
    const open: boolean[] = [];
    const send = vi.spyOn(EmailDeliveryService.prototype, 'sendEmailWithRetry').mockImplementation(async () => {
      open.push(inTenantTransaction());
      return 'retry-message-id';
    });
    const res = await retry('admin').expect(200);
    expect(res.body).toEqual({ success: true, status: 'sent', sent: true, message: 'Sent' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toBe(tenant.userEmail);
    expect(open).toEqual([false]);
    // Counted as an attempt, as the queue counts one.
    expect((await row())[0]).toMatchObject({ status: 'sent', retry_count: 2, error_message: null });
  });

  it('refuses a second retry of one already sent (400), and sends nothing', async () => {
    vi.spyOn(EmailDeliveryService.prototype, 'sendEmailWithRetry').mockResolvedValue('retry-message-id');
    await retry('admin').expect(200);
    const res = await retry('admin').expect(400);
    expect(res.body.code).toBe('NOTIFICATION_NOT_FAILED');
    expect(EmailDeliveryService.prototype.sendEmailWithRetry).toHaveBeenCalledTimes(1);
  });

  it('sends once when two retries arrive together (a double click)', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const send = vi.spyOn(EmailDeliveryService.prototype, 'sendEmailWithRetry').mockImplementation(async () => {
      await held;
      return 'retry-message-id';
    });
    const both = Promise.all([retry('admin'), retry('admin')]);
    // Let both reach the database; the second waits on the first's row lock, then finds it claimed.
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1), { timeout: 5000 });
    release();
    const statuses = (await both).map((res) => res.status).sort();
    expect(statuses).toEqual([200, 400]);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await row())[0]).toMatchObject({ status: 'sent' });
  });

  it('refuses one that is waiting or being sent (400)', async () => {
    const send = vi.spyOn(EmailDeliveryService.prototype, 'sendEmailWithRetry');
    for (const status of ['pending', 'processing']) {
      await tenant.pool.query('UPDATE notifications SET status = $1', [status]);
      const res = await retry('admin').expect(400);
      expect(res.body.code).toBe('NOTIFICATION_NOT_FAILED');
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("answers another ledger's notification, one that doesn't exist and a malformed id 404, and touches none", async () => {
    const send = vi.spyOn(EmailDeliveryService.prototype, 'sendEmailWithRetry');
    expect((await retry('admin', otherUuid).expect(404)).body.code).toBe('NOTIFICATION_NOT_FOUND');
    expect((await retry('admin', '00000000-0000-7000-8000-000000000000').expect(404)).body.code).toBe('NOTIFICATION_NOT_FOUND');
    await retry('admin', 'not-a-uuid').expect(404);
    expect(send).not.toHaveBeenCalled();
    expect((await row(otherTenant))[0]).toMatchObject({ status: 'failed', retry_count: 0 });
  });

  it("says why it failed again in the history's words, never the mail server's", async () => {
    vi.spyOn(EmailDeliveryService.prototype, 'sendEmailWithRetry').mockRejectedValue(
      Object.assign(new Error('Invalid login: 535 Authentication failed for smtp-user-secret'), { code: 'EAUTH', responseCode: 535 })
    );
    const res = await retry('admin').expect(200);
    expect(res.body).toMatchObject({ success: true, sent: false, message: expect.stringContaining('check the SMTP username and password') });
    expect(['failed', 'pending']).toContain(res.body.status);
    expect(res.text).not.toContain('smtp-user-secret');
    expect((await row())[0]!.error_message).not.toContain('smtp-user-secret');
  });

  it('refuses while the deployment’s notifications are off (409), and sends nothing', async () => {
    system.enabled = 'false';
    const send = vi.spyOn(EmailDeliveryService.prototype, 'sendEmailWithRetry');
    const res = await retry('admin').expect(409);
    expect(res.body.code).toBe('NOTIFICATIONS_OFF');
    expect(send).not.toHaveBeenCalled();
    expect((await row())[0]).toMatchObject({ status: 'failed', retry_count: 1 });
  });
});
