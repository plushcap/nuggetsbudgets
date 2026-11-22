import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { PAYCHECK_BUILTIN_TYPES } from '@nuggets/shared';

/**
 * The built-in paycheck types as the database checks them (the paychecks migration's
 * paycheck_builtin_group and paycheck_builtin_treatment_fixed, which a line's, a rule's and a
 * detail's CHECKs call) are PAYCHECK_BUILTIN_TYPES in @nuggets/shared: each key's group, and
 * whether its treatment is its meaning. A key added to one and not the other fails here (the
 * key lists themselves are vocabulary.db.test.ts's).
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

describeDb('the built-in paycheck types in the database', () => {
  let owner: Pool;

  beforeAll(() => {
    owner = new Pool({ connectionString, max: 1 });
  });

  afterAll(async () => {
    await owner?.end();
  });

  it('give every key the group and fixed treatment shared gives it', async () => {
    const keys = PAYCHECK_BUILTIN_TYPES.map((type) => type.key);
    const { rows } = await owner.query<{ key: string; line_group: string | null; fixed: boolean | null }>(
      `SELECT k AS key, paycheck_builtin_group(k) AS line_group, paycheck_builtin_treatment_fixed(k) AS fixed FROM unnest($1::text[]) AS k`,
      [keys],
    );
    expect(rows.map((r) => [r.key, r.line_group, r.fixed])).toEqual(PAYCHECK_BUILTIN_TYPES.map((type) => [type.key, type.group, type.treatmentFixed]));
  });

  it('know no other key', async () => {
    const { rows } = await owner.query(`SELECT paycheck_builtin_group('salary') AS line_group, paycheck_builtin_treatment_fixed('salary') AS fixed`);
    expect(rows[0]).toEqual({ line_group: null, fixed: false });
  });
});
