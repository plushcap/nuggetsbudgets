import { sql } from 'kysely';
import { activityGroupOf, activityKind, activitySignUnusual, activitySource, type ActivityKind, type ActivityReport, type ActivityReportRow, type ActivitySource, type ReportFeeType } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { daysBetween } from '../../utils/calendarDate.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { accountIdByUuid } from '../accounts/AccountQueries.js';
import { feesIn } from './fees.js';
import { countedParts, readActivity, type FoundActivity } from './found.js';
import { activityNames } from './types.js';

/** One amount the report counts. */
interface Entry {
  accountId: number;
  date: string;
  kind: ActivityKind | null;
  typeId: number | null;
  source: ActivitySource | null;
  cents: number;
  /** Null for a record that is no transaction. */
  transactionId: number | null;
}

const entriesOf = (row: FoundActivity): Entry[] => {
  const base = { accountId: row.accountId, date: row.date, kind: row.stored?.kind ?? null, typeId: row.stored?.typeId ?? null };
  return countedParts(row).map((part) => ({ ...base, ...part, transactionId: row.id }));
};

/** The kind a fee recorded by hand counts as. */
const KIND_OF_FEE: Partial<Record<ReportFeeType, ActivityKind>> = { advisory: 'advisory_fee', commission: 'trading_fee', account_maintenance: 'plan_fee' };

/** An imported realized gain and a recorded sale of the same gain this many days apart are one sale. */
const SAME_SALE_DAYS = 5;

interface GainRecord {
  account_id: number;
  date: string;
  kind: string;
  amount: string;
  investment: string | null;
  /** Whether it is a sale recorded by hand, and not an imported record. */
  is_sale: boolean;
}

/**
 * The records without the recorded sales whose gain was imported too: as one record, as a day's
 * for the investment, by source, or as one total of a day's sales. Each imported one stands for one
 * sale, the earliest that fits.
 */
export function withoutImportedSales<T extends GainRecord>(records: readonly T[]): T[] {
  const gains = records.filter((record) => record.kind === 'realized_gain').sort((a, b) => a.date.localeCompare(b.date));
  let sales = gains.filter((record) => record.is_sale);
  let imported = gains.filter((record) => !record.is_sale);
  const stoodFor = new Set<T>();
  const inGroups = (ones: readonly T[], keyOf: (one: T) => unknown): T[][] => {
    const groups = new Map<unknown, T[]>();
    for (const one of ones) groups.set(keyOf(one), [...(groups.get(keyOf(one)) ?? []), one]);
    return [...groups.values()];
  };
  const centsOf = (ones: readonly T[]) => ones.reduce((sum, one) => sum + numericToCents(one.amount), 0);
  const alone = (one: T) => one;
  const day = (one: T) => `${one.account_id}|${one.date}`;
  const ways: [(sale: T) => unknown, (gain: T) => unknown][] = [[alone, alone], [alone, (gain) => `${day(gain)}|${gain.investment ?? ''}`], [alone, day], [day, day]];
  for (const [saleKey, gainKey] of ways) {
    for (const some of inGroups(sales, saleKey)) {
      const [sale] = some;
      const same = inGroups(imported, gainKey).find(([gain, ...rest]) => sale && gain && gain.account_id === sale.account_id && Math.abs(daysBetween(gain.date, sale.date)) <= SAME_SALE_DAYS && centsOf([gain, ...rest]) === centsOf(some));
      if (!same) continue;
      some.forEach((one) => stoodFor.add(one));
      imported = imported.filter((gain) => !same.includes(gain));
    }
    sales = sales.filter((one) => !stoodFor.has(one));
  }
  return records.filter((record) => !stoodFor.has(record));
}

/**
 * GET /api/investments/reports/activity: what the investment accounts' transactions add up to by
 * account, year, type and source, with the imported records that moved no money, the fees recorded
 * by hand that no transaction has, and what the shares sold made or lost.
 */
export async function activityReport(opts: { startDate?: string; endDate?: string; accountUuid?: string } = {}): Promise<ActivityReport> {
  const only = opts.accountUuid ? [await accountIdByUuid(opts.accountUuid)] : undefined;
  const { accounts, rows } = await readActivity(only);
  const accountIds = accounts.map((account) => account.id);
  if (accountIds.length === 0) return { rows: [], shares: [] };
  const names = await activityNames();
  const accountOf = new Map(accounts.map((account) => [account.id, account]));

  const { rows: records } = await sql<{ account_id: number; date: string; kind: string; source: string | null; amount: string; investment: string | null; is_sale: boolean }>`
    SELECT account_id, record_date AS date, record_kind AS kind, source, amount, investment, false AS is_sale
      FROM investment_activity_details
     WHERE transaction_id IS NULL AND account_id = ANY (${accountIds}::int[])
    UNION ALL
    SELECT e.account_id, e.event_date, 'realized_gain', NULL, SUM(c.realized_gain_loss), NULL, true
      FROM lot_consumptions c
      JOIN holding_events e ON e.id = c.sell_event_id
     WHERE e.account_id = ANY (${accountIds}::int[])
     GROUP BY e.id
  `.execute(getDb());
  const { recorded: fees } = await feesIn(rows, accountIds);
  const entries = [
    ...rows.flatMap(entriesOf),
    ...withoutImportedSales(records).map((record): Entry => ({ accountId: record.account_id, date: record.date, kind: activityKind.parse(record.kind), typeId: null, source: record.source === null ? null : activitySource.parse(record.source), cents: numericToCents(record.amount), transactionId: null })),
    ...fees.filter((fee) => !fee.hasTransaction).map((fee): Entry => ({ accountId: fee.accountId, date: fee.date, kind: KIND_OF_FEE[fee.type] ?? 'fee', typeId: null, source: null, cents: -fee.cents, transactionId: null })),
  ];

  const totals = new Map<string, { entry: Entry; cents: number; count: number; transactions: Set<number>; unusual: number }>();
  for (const entry of entries) {
    if ((opts.startDate && entry.date < opts.startDate) || (opts.endDate && entry.date > opts.endDate)) continue;
    const key = [entry.accountId, entry.date.slice(0, 4), entry.kind, entry.typeId, entry.source].join('|');
    const total = totals.get(key) ?? { entry, cents: 0, count: 0, transactions: new Set(), unusual: 0 };
    total.cents += entry.cents;
    total.count += 1;
    if (entry.transactionId !== null) total.transactions.add(entry.transactionId);
    if (activitySignUnusual(entry.kind, entry.cents)) total.unusual += 1;
    totals.set(key, total);
  }
  const { rows: shares } = await sql<{ account_id: number; investment: string; source: string | null; shares: string }>`
    SELECT d.account_id, d.investment, d.source, SUM(d.shares) AS shares
      FROM investment_activity_details d
      LEFT JOIN transactions t ON t.id = d.transaction_id
     WHERE d.account_id = ANY (${accountIds}::int[]) AND d.investment IS NOT NULL AND d.shares IS NOT NULL
       ${opts.endDate ? sql`AND COALESCE(d.record_date, t.transaction_date) <= ${opts.endDate}::date` : sql``}
     GROUP BY d.account_id, d.investment, d.source
    HAVING SUM(d.shares) <> 0
     ORDER BY d.investment, d.source
  `.execute(getDb());

  const named = (accountId: number) => ({ account_uuid: accountOf.get(accountId)?.uuid ?? '', account_name: accountOf.get(accountId)?.name ?? '' });
  return {
    rows: [...totals.values()].map(
      ({ entry, cents, count, transactions, unusual }): ActivityReportRow => ({
        ...named(entry.accountId),
        year: Number(entry.date.slice(0, 4)),
        kind: entry.kind,
        type_uuid: names.type(entry.typeId)?.uuid ?? null,
        name: entry.kind === null ? null : names.nameOf(entry.kind, entry.typeId, [entry.source]),
        group: entry.kind === null ? null : activityGroupOf(entry.kind),
        source: entry.source,
        count,
        transactions: transactions.size,
        amount: centsToNumber(cents),
        sign_unusual: unusual,
      })
    ),
    shares: shares.map((row) => ({ ...named(row.account_id), investment: row.investment, source: row.source === null ? null : activitySource.parse(row.source), shares: Number(row.shares) })),
  };
}
