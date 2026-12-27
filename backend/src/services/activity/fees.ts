import { sql } from 'kysely';
import { isFeeKind, type FeeKind, type ReportFeeType } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { daysBetween } from '../../utils/calendarDate.js';
import { numericToCents } from '../../utils/money.js';
import { countedCents, readActivity, type FoundActivity } from './found.js';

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

const TYPE_OF: Readonly<Record<FeeKind, ReportFeeType>> = { fee: 'unspecified', advisory_fee: 'advisory', trading_fee: 'commission', plan_fee: 'account_maintenance', regulatory_fee: 'regulatory' };

/** How many days apart a fee recorded by hand and its transaction may be: a weekend and a holiday. */
const SAME_FEE_DAYS = 5;

/**
 * The fees of the accounts of `rows` (readActivity), or of those `accountIds`: the ones recorded by
 * hand (holding_events), and the fee transactions. One recorded by hand stands for the transaction
 * of its account and amount within a few days, so it isn't counted twice.
 */
export async function feesIn(rows: readonly FoundActivity[], accountIds: readonly number[] | null): Promise<{ recorded: (CountedFee & { hasTransaction: boolean })[]; others: CountedFee[] }> {
  const { rows: events } = await sql<{ account_id: number; security_id: number | null; fee_type: ReportFeeType; date: string; amount: string }>`
    SELECT account_id, security_id, fee_type, event_date AS date, total_amount AS amount
      FROM holding_events
     WHERE event_type = 'fee'${accountIds === null ? sql`` : sql` AND account_id = ANY (${[...accountIds]}::int[])`}
     ORDER BY event_date, id
  `.execute(getDb());
  const others: CountedFee[] = rows.flatMap((row) => {
    const kind = row.stored?.kind ?? null;
    const cents = -countedCents(row);
    return isFeeKind(kind) && cents !== 0 ? [{ accountId: row.accountId, securityId: null, type: TYPE_OF[kind], date: row.date, cents }] : [];
  });
  const recorded = events.map((event) => {
    const cents = numericToCents(event.amount);
    const same = others.findIndex((fee) => fee.accountId === event.account_id && fee.cents === cents && Math.abs(daysBetween(fee.date, event.date)) <= SAME_FEE_DAYS);
    const [transaction] = same >= 0 ? others.splice(same, 1) : [];
    // The day of its transaction, so both reports count it in the same year.
    return { accountId: event.account_id, securityId: event.security_id, type: event.fee_type, date: transaction?.date ?? event.date, cents, hasTransaction: transaction !== undefined };
  });
  return { recorded, others };
}

/** The investment accounts' fees, each once. */
export async function countedFees({ startDate, endDate, accountId = null }: FeeRange = {}): Promise<CountedFee[]> {
  const only = accountId === null ? null : [accountId];
  const { recorded, others } = await feesIn((await readActivity(only ?? undefined)).rows, only);
  return [...recorded, ...others].filter((fee) => (!startDate || fee.date >= startDate) && (!endDate || fee.date <= endDate));
}
