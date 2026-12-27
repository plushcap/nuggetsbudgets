import { sql } from 'kysely';
import { isFeeKind, type ActivityKind, type ReportFeeType } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { daysBetween } from '../../utils/calendarDate.js';
import { numericToCents } from '../../utils/money.js';
import { countedCents, readActivity } from './found.js';

/** A fee as the reports count it, in cents: above 0 for a charge, below for one given back. */
export interface CountedFee {
  accountId: number;
  securityId: number | null;
  type: ReportFeeType;
  date: string;
  cents: number;
}

export interface FeeRange {
  startDate?: string;
  endDate?: string;
  accountId?: number | null;
}

const TYPE_OF: Partial<Record<ActivityKind, ReportFeeType>> = { advisory_fee: 'advisory', trading_fee: 'commission', plan_fee: 'account_maintenance', regulatory_fee: 'regulatory' };

/** How many days apart a fee recorded by hand and its transaction may be: a weekend and a holiday. */
const SAME_FEE_DAYS = 5;

/**
 * The investment accounts' fees: the ones recorded by hand (holding_events), and the fee
 * transactions. One recorded by hand stands for the transaction of its account and amount within a
 * few days, so it isn't counted twice.
 */
export async function countedFees({ startDate, endDate, accountId = null }: FeeRange = {}): Promise<CountedFee[]> {
  const { rows: recorded } = await sql<{ account_id: number; security_id: number | null; fee_type: ReportFeeType; date: string; amount: string }>`
    SELECT account_id, security_id, fee_type, event_date AS date, total_amount AS amount
      FROM holding_events
     WHERE event_type = 'fee'${accountId === null ? sql`` : sql` AND account_id = ${accountId}`}
     ORDER BY event_date, id
  `.execute(getDb());
  const { rows } = await readActivity(accountId === null ? undefined : [accountId]);
  const left: CountedFee[] = rows.flatMap((row) => {
    const kind = row.stored?.kind ?? null;
    const cents = -countedCents(row);
    return kind !== null && isFeeKind(kind) && cents !== 0 ? [{ accountId: row.accountId, securityId: null, type: TYPE_OF[kind] ?? 'unspecified', date: row.date, cents }] : [];
  });
  const fees = recorded.map((row): CountedFee => {
    const cents = numericToCents(row.amount);
    const same = left.findIndex((fee) => fee.accountId === row.account_id && fee.cents === cents && Math.abs(daysBetween(fee.date, row.date)) <= SAME_FEE_DAYS);
    if (same >= 0) left.splice(same, 1);
    return { accountId: row.account_id, securityId: row.security_id, type: row.fee_type, date: row.date, cents };
  });
  return [...fees, ...left].filter((fee) => (!startDate || fee.date >= startDate) && (!endDate || fee.date <= endDate));
}
