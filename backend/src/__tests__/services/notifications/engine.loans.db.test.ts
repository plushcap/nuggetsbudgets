import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { answerProblem, defaultLoanNotificationRules, queuedNotificationDataSchemas } from '@nuggets/shared';
import { getDb, withTenant } from '../../../db/withTenant.js';
import type { EmailDeliveryService } from '../../../services/EmailDeliveryService.js';
import { EmailTemplateService } from '../../../services/EmailTemplateService.js';
import { NotificationQueueService } from '../../../services/NotificationQueueService.js';
import { NotificationRulesEngine } from '../../../services/NotificationRulesEngine.js';
import { loadLoanSubjects } from '../../../services/loans/loanNotices.js';
import { NotificationRuleService } from '../../../services/notifications/NotificationRuleService.js';
import type { PushNotificationService } from '../../../services/PushNotificationService.js';
import { createTestTenant, type TestTenant } from '../../../test/testTenant.js';
import { appDateOf } from '../../../utils/appDate.js';

/**
 * The default loan notices through the rules engine: a loan that reaches a milestone is told once,
 * one added past it isn't, and one whose payment doesn't cover its interest is told once a month.
 */
describe('NotificationRulesEngine loan notices (database)', () => {
  const now = new Date();
  let tenant: TestTenant;
  let today = '';
  const ruleService = new NotificationRuleService(async () => 'a-test-secret-that-is-at-least-32-chars');
  const email = { isConfigured: vi.fn().mockResolvedValue(true), sendEmailWithRetry: vi.fn().mockResolvedValue('msg-1') };
  const push = { sendToUser: vi.fn().mockResolvedValue({ sent: 0, failed: 0, removed: 0 }) };
  const engine = new NotificationRulesEngine(
    new NotificationQueueService(),
    new EmailTemplateService(),
    email as unknown as EmailDeliveryService,
    push as unknown as PushNotificationService,
    ruleService
  );
  const inTenant = <T>(fn: () => Promise<T>) => withTenant(tenant.tenantId, fn);
  const one = async <T>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
  const deliveries = async () =>
    (await tenant.pool.query<{ rule_key: string; subject_key: string }>('SELECT rule_key, subject_key FROM notification_deliveries ORDER BY id')).rows;

  /** A $10,000 loan at 12% opened 60 days ago with `owed`, paid `payment` a month. */
  async function addLoan(name: string, owed: number, payment: number, openedDaysAgo = 60) {
    const account = await one<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, 'loan', 'loans', 'Liability') RETURNING id`, [name]);
    await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type) VALUES ($1, $2, app_today() - $3::int, 'starting balance')`, [account.id, -owed, openedDaysAgo]);
    const bill = await one<{ id: number }>(
      `INSERT INTO budget_items (name, expense_type, type, isbill, recurring_payment_frequency, recurring_payment_amount, default_budget_amount, recurring_next_payment_date)
       VALUES ($1, 'Expense', 'Monthly', true, 1, $2, $2, app_today() + 40) RETURNING id`,
      [`${name} payment`, payment]
    );
    const loan = await one<{ id: number; uuid: string }>('INSERT INTO loans (account_id, budget_item_id, name, original_amount) VALUES ($1, $2, $3, 10000) RETURNING id, uuid', [account.id, bill.id, name]);
    await tenant.pool.query(`INSERT INTO loan_rates (loan_id, effective_date, rate) VALUES ($1, '2020-01-01', 12)`, [loan.id]);
    return { ...loan, accountId: account.id };
  }

  beforeAll(async () => {
    tenant = await createTestTenant('Loan notices');
    today = await inTenant(() => appDateOf(now));
    await inTenant(() => ruleService.saveRules({ rules: defaultLoanNotificationRules }, tenant.userId));
  });
  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('says a milestone once, the week it is reached, with where the loan stands', async () => {
    const loan = await addLoan('Truck', 5100, 400);
    // A loan added when it is half paid: nothing reached.
    await addLoan('Boat', 4000, 400, 2);
    expect(await inTenant(() => engine.queueDueNotifications(now))).toBe(0);

    await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type) VALUES ($1, 200, app_today(), 'balance adjustment')`, [loan.accountId]);
    expect(await inTenant(() => engine.queueDueNotifications(now))).toBe(1);
    expect(await inTenant(() => engine.queueDueNotifications(now))).toBe(0);
    expect(await deliveries()).toEqual([{ rule_key: 'loan_milestone', subject_key: `loan:${loan.uuid}:50` }]);
    const [queued] = await inTenant(() => getDb().selectFrom('notifications').select(['notification_type', 'template_data']).execute());
    expect(queued?.notification_type).toBe('loan');
    expect(answerProblem(queuedNotificationDataSchemas.loan, queued?.template_data)).toBeNull();

    expect(await engine.processNotificationQueue(tenant.tenantId, now)).toMatchObject({ sent: 1 });
    expect(email.sendEmailWithRetry).toHaveBeenCalledWith(
      tenant.userEmail,
      'A loan milestone: Truck',
      expect.stringMatching(/Truck is 50% paid off\. \$4,900\.00 is still owed\. At \$400\.00 a month it is paid off in \w+ \d{4}\./),
      expect.any(String),
      expect.any(Number),
      expect.any(Object)
    );
  });

  it('says a payment doesn’t cover the interest once a month, and not once it does', async () => {
    // $9,000 at 12% is $90 of interest a month.
    const loan = await addLoan('Shrinking? No', 9000, 90);
    expect(await inTenant(() => engine.queueDueNotifications(now))).toBe(1);
    expect((await deliveries()).at(-1)).toEqual({ rule_key: 'loan_not_shrinking', subject_key: `loan:${loan.uuid}:${today.slice(0, 7)}` });
    const [subject] = await inTenant(() => loadLoanSubjects(today, loan.uuid));
    expect(subject?.facts).toMatchObject({ owed: 9000, percent_paid: 10, new_milestone: 0, months_left: null, payment_covers_interest: false, days_since_balance_update: 60 });

    // Paid more before it goes: it doesn't.
    await tenant.pool.query(`UPDATE budget_items SET default_budget_amount = 300, recurring_payment_amount = 300 WHERE id = (SELECT budget_item_id FROM loans WHERE id = $1)`, [loan.id]);
    email.sendEmailWithRetry.mockClear();
    expect(await engine.processNotificationQueue(tenant.tenantId, now)).toMatchObject({ sent: 0 });
    expect(email.sendEmailWithRetry).not.toHaveBeenCalled();
  });

  it('says nothing of an archived loan', async () => {
    const loan = await addLoan('Old', 9000, 50);
    await tenant.pool.query(`UPDATE loans SET status = 'archived' WHERE id = $1`, [loan.id]);
    expect(await inTenant(() => engine.queueDueNotifications(now))).toBe(0);
  });
});
