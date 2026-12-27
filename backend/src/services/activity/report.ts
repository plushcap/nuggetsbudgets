import { sql } from 'kysely';
import { activityGroupOf, activityKind, activitySignUnusual, activitySource, type ActivityKind, type ActivityReport, type ActivityReportRow, type ActivitySource } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { accountIdByUuid } from '../accounts/AccountQueries.js';
import { readActivity, type FoundActivity } from './found.js';
import { activityNames } from './types.js';

/** One amount the report counts. */
interface Entry {
  accountId: number;
  date: string;
  kind: ActivityKind | null;
  typeId: number | null;
  source: ActivitySource | null;
  cents: number;
}

const entriesOf = (row: FoundActivity): Entry[] => {
  const base = { accountId: row.accountId, date: row.date, kind: row.stored?.kind ?? null, typeId: row.stored?.typeId ?? null };
  return row.details.length === 0 ? [{ ...base, source: null, cents: row.cents }] : row.details.map((detail) => ({ ...base, source: detail.source, cents: detail.cents ?? row.cents }));
};

/**
 * GET /api/investments/reports/activity: what the investment accounts' transactions add up to by
 * account, year, type and source, with the imported records that moved no money, and what the
 * shares sold made or lost.
 */
export async function activityReport(opts: { startDate?: string; endDate?: string; accountUuid?: string } = {}): Promise<ActivityReport> {
  const only = opts.accountUuid ? [await accountIdByUuid(opts.accountUuid)] : undefined;
  const { accounts, rows } = await readActivity(only);
  const accountIds = accounts.map((account) => account.id);
  if (accountIds.length === 0) return { rows: [], shares: [] };
  const names = await activityNames();
  const accountOf = new Map(accounts.map((account) => [account.id, account]));

  const { rows: records } = await sql<{ account_id: number; date: string; kind: string; source: string | null; amount: string }>`
    SELECT account_id, record_date AS date, record_kind AS kind, source, amount
      FROM investment_activity_details
     WHERE transaction_id IS NULL AND account_id = ANY (${accountIds}::int[])
    UNION ALL
    SELECT e.account_id, e.event_date, 'realized_gain', NULL, c.realized_gain_loss
      FROM lot_consumptions c
      JOIN holding_events e ON e.id = c.sell_event_id
     WHERE e.account_id = ANY (${accountIds}::int[])
  `.execute(getDb());
  const entries = [
    ...rows.flatMap(entriesOf),
    ...records.map((record): Entry => ({ accountId: record.account_id, date: record.date, kind: activityKind.parse(record.kind), typeId: null, source: record.source === null ? null : activitySource.parse(record.source), cents: numericToCents(record.amount) })),
  ];

  const totals = new Map<string, { entry: Entry; cents: number; count: number; unusual: number }>();
  for (const entry of entries) {
    if ((opts.startDate && entry.date < opts.startDate) || (opts.endDate && entry.date > opts.endDate)) continue;
    const key = [entry.accountId, entry.date.slice(0, 4), entry.kind, entry.typeId, entry.source].join('|');
    const total = totals.get(key) ?? { entry, cents: 0, count: 0, unusual: 0 };
    total.cents += entry.cents;
    total.count += 1;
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
      ({ entry, cents, count, unusual }): ActivityReportRow => ({
        ...named(entry.accountId),
        year: Number(entry.date.slice(0, 4)),
        kind: entry.kind,
        type_uuid: names.type(entry.typeId)?.uuid ?? null,
        name: entry.kind === null ? null : names.nameOf(entry.kind, entry.typeId, [entry.source]),
        group: entry.kind === null ? null : activityGroupOf(entry.kind),
        source: entry.source,
        count,
        amount: centsToNumber(cents),
        sign_unusual: unusual,
      })
    ),
    shares: shares.map((row) => ({ ...named(row.account_id), investment: row.investment, source: row.source === null ? null : activitySource.parse(row.source), shares: Number(row.shares) })),
  };
}
