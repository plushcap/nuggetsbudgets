import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { isLockConflict } from '../transactions/locks.js';
import { payYearBusy, payYearClosed } from './PayYearError.js';

/**
 * A closed pay year is read-only: its person's paychecks paid in it (by pay date) and W-2s of it
 * (by tax year) don't change until a ledger admin reopens it (payYears.ts). The rule is enforced
 * here, by the paycheck and W-2 services that write them; the pages only mirror it.
 *
 * The paycheck categories stay the ledger admins' to change: a category's counts_as or tax
 * treatment, and a merge that moves its line items (a closed year's too) under another category,
 * change how the stubs are read, not what they say. A closed year shows what that moved since its
 * close (`since_close`).
 *
 * Every write of a paycheck or a W-2 asks {@link assertPayYearsOpen} first, naming each year it
 * touches: a create its own, a change both the year it leaves and the year it lands in (a pay
 * date or a person moved, a tax year changed), a delete its own. Linking a paycheck's deposits and
 * attaching documents to a paycheck or a W-2 change no figure, and don't ask.
 *
 * The pay_years row may not exist yet (a row is made by the first close), so a row lock can't
 * serialize a write with a close as budget periods do. Each (person, year) has a transaction
 * advisory lock instead: a write takes it shared, then reads whether the year is closed, and
 * holds it to its COMMIT; a close or a reopen takes it exclusive before it reads or writes
 * anything of the year. So a close waits for every write under way in the year (and then counts
 * what it wrote), and a write that comes after waits for the close, then finds the year closed. A
 * wait past the pool's lock_timeout is a 409 RECORD_BUSY to try again.
 *
 * The lock order: a write locks its paycheck's or W-2's row and its person's (FOR KEY SHARE)
 * first, then the years; a close takes its person FOR KEY SHARE, then its year, and waits for no
 * row a write holds.
 */

const logger = createLogger({ service: 'PayYearLocks' });

/**
 * pg_advisory_xact_lock's key space for pay years: one bigint key per (person, year), the class
 * ('PY', 0x5059) in the bits above 45, the person's id (a serial, unique across ledgers) in bits
 * 14 to 44, the year (0 to 16383) below. The bigint form is apart from the two-int form the
 * ledger-wide locks use.
 */
const PAY_YEAR_LOCK_CLASS = 0x5059;

/** A person's year, by the person's id. */
export interface PayYearRef {
  personId: number;
  taxYear: number;
}

const lockKey = (ref: PayYearRef) =>
  sql`((${PAY_YEAR_LOCK_CLASS}::bigint << 45) | (${ref.personId}::bigint << 14) | ${ref.taxYear}::bigint)`;

/** A paycheck's year: its pay date's. */
export const payDateYear = (payDate: string): number => Number(payDate.slice(0, 4));

/** The refs once each, in (person, year) order. */
function distinct(refs: Iterable<PayYearRef>): PayYearRef[] {
  const seen = new Map<string, PayYearRef>();
  for (const ref of refs) seen.set(`${ref.personId}:${ref.taxYear}`, { personId: ref.personId, taxYear: ref.taxYear });
  return [...seen.values()].sort((a, b) => a.personId - b.personId || a.taxYear - b.taxYear);
}

/**
 * Refuse (409 PAY_YEAR_CLOSED, naming the person and the year) a write to any of these years
 * while it is closed; each stays locked open (shared) until the write's transaction ends. A lock
 * not had in time is a 409 RECORD_BUSY.
 */
export async function assertPayYearsOpen(refs: Iterable<PayYearRef>): Promise<void> {
  const wanted = distinct(refs);
  if (wanted.length === 0) return;
  try {
    for (const ref of wanted) await sql`SELECT pg_advisory_xact_lock_shared(${lockKey(ref)})`.execute(getDb());
  } catch (err) {
    if (!isLockConflict(err)) throw err;
    logger.warn({ err }, 'Could not lock a pay year in time; nothing saved');
    throw payYearBusy('nothing was saved');
  }
  const { rows } = await sql<{ person_uuid: string; tax_year: number }>`
    SELECT hp.uuid AS person_uuid, y.tax_year
      FROM pay_years y
      JOIN household_people hp ON hp.id = y.person_id
     WHERE y.closed_at IS NOT NULL
       AND (y.person_id, y.tax_year) IN (
             SELECT * FROM unnest(${wanted.map((ref) => ref.personId)}::int[], ${wanted.map((ref) => ref.taxYear)}::int[]))
     ORDER BY y.person_id, y.tax_year
     LIMIT 1
  `.execute(getDb());
  const [closed] = rows;
  if (closed) throw payYearClosed(closed.person_uuid, closed.tax_year);
}

/**
 * The year's lock, exclusive, to the end of the transaction: what a close or a reopen holds
 * while it decides, so no write of the year is under way beside it.
 */
export async function lockPayYear(ref: PayYearRef, nothingDone: string): Promise<void> {
  try {
    await sql`SELECT pg_advisory_xact_lock(${lockKey(ref)})`.execute(getDb());
  } catch (err) {
    if (!isLockConflict(err)) throw err;
    logger.warn({ err, personId: ref.personId, taxYear: ref.taxYear }, 'Could not lock the pay year in time');
    throw payYearBusy(nothingDone);
  }
}
