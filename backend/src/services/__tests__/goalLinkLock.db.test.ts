import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

// The app pool's lock_timeout, short here so a wait for a held goal ends in this test's time
// (and still longer than deadlock_timeout); db.ts reads it as it's imported.
const previousLockTimeout = vi.hoisted(() => {
  const previous = process.env.DB_LOCK_TIMEOUT_MS;
  process.env.DB_LOCK_TIMEOUT_MS = '3000';
  return previous;
});

import { withTenant } from '../../db/withTenant.js';
import { GoalService } from '../GoalService.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A change of a goal's links locks the goal's row first (goals, FOR NO KEY UPDATE), so two
 * changes of one goal's links run one after the other. One that waits past the lock timeout,
 * another change holding the goal, is a 409 RECORD_BUSY to try again, never a 500.
 */
describe("a change of a goal's links", () => {
  let tenant: TestTenant;

  beforeAll(async () => {
    tenant = await createTestTenant('Goal link lock');
  });

  afterAll(async () => {
    await tenant?.cleanup();
    if (previousLockTimeout === undefined) delete process.env.DB_LOCK_TIMEOUT_MS;
    else process.env.DB_LOCK_TIMEOUT_MS = previousLockTimeout;
  });

  /** What a call ended with: ok, a refusal's status and code, or an error's class and code. */
  const ending = (promise: Promise<unknown>) =>
    promise.then(
      () => 'ok',
      (err: { status?: number; code?: string; constructor: { name: string } }) =>
        err.status !== undefined ? `${err.status} ${err.code}` : `${err.constructor.name} ${err.code ?? ''}`.trim()
    );

  it('that waits past the lock timeout for the goal is a 409, not a 500, and links nothing', async () => {
    const goal = (await tenant.pool.query<{ id: number }>(`INSERT INTO goals (name, target_amount, target_date) VALUES ('Lock goal', 1000, '2027-06-30') RETURNING id`)).rows[0]!;
    const account = (
      await tenant.pool.query<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Lock savings', 'savings', 'cash', 'Asset') RETURNING id`)
    ).rows[0]!;
    const holder = await tenant.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM goals WHERE id = $1 FOR NO KEY UPDATE', [goal.id]);
      expect(await ending(withTenant(tenant.tenantId, () => new GoalService().associateAccount(goal.id, account.id)))).toBe('409 RECORD_BUSY');
      expect(await ending(withTenant(tenant.tenantId, () => new GoalService().removeAccountAssociation(goal.id, account.id)))).toBe('409 RECORD_BUSY');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
    expect((await tenant.pool.query('SELECT 1 FROM goal_accounts WHERE goal_id = $1', [goal.id])).rowCount).toBe(0);
    // Once the goal is free, the link is made.
    expect(await ending(withTenant(tenant.tenantId, () => new GoalService().associateAccount(goal.id, account.id)))).toBe('ok');
  }, 30_000);
});
