import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import {
  activityGroupOf,
  transactionReviewStatus,
  transactionStatus,
  transactionType,
  type ActivityImportBody,
  type ActivityImportResult,
  type ActivityImportRow,
  type ActivityKind,
  type TransactionType,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { addDays, daysBetween } from '../../utils/calendarDate.js';
import { SHARES, requestCents, requestUnits, shareText } from '../../utils/decimal.js';
import { createLogger } from '../../utils/logger.js';
import { centsToAmount, centsToNumber } from '../../utils/money.js';
import { present } from '../../utils/present.js';
import { balanceAdjustmentMerchantId } from '../balanceAdjustmentMerchant.js';
import { lockTransactions, lockTransactionsForReference } from '../transactions/locks.js';
import { recordNetWorth } from '../transactions/lookup.js';
import { activityAccountMissing } from './activityErrors.js';
import { readActivity, type FoundActivity } from './found.js';
import { releaseOffsets } from './offsets.js';

const logger = createLogger({ service: 'ActivityImport' });

/** The external id of a transaction an import added, before the row's own. */
const ADDED_PREFIX = 'activity:';

/** How far from the file's day the bank may date a row: it posts after the provider, rarely before. */
const DAYS_BEFORE = 2;
const DAYS_AFTER = 5;
/** A bank row is looked for as the sum of a day's rows of a kind up to this many of them. */
const MAX_SUMMED = 12;

/** The kinds that move no money of the account's cash, so are never a transaction. */
const RECORDED: ReadonlySet<ActivityKind> = new Set(['opening_balance', 'realized_gain', 'stock_split']);

interface FileRow extends ActivityImportRow {
  cents: number;
  shareText: string | null;
  externalId: string;
}

const hash = (parts: readonly unknown[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/** The rows with what they are known by: their account and content, and which of several alike each is, so a file sent again adds nothing. */
function fileRows(accountUuid: string, rows: readonly ActivityImportRow[]): FileRow[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const cents = Number(requestCents(row.amount, 'amount'));
    const units = row.shares === null ? 0n : requestUnits(row.shares, 'shares', SHARES);
    const shares = units === 0n ? null : shareText(units);
    const key = hash([accountUuid.toLowerCase(), row.date, row.kind, row.source, row.investment, shares, cents, row.description]);
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    return { ...row, cents, shareText: shares, externalId: hash([key, nth]) };
  });
}

/** The fewest of `rows` whose amounts add up to `cents` either way, or null. */
function summing(rows: readonly FileRow[], cents: number): FileRow[] | null {
  const wanted = Math.abs(cents);
  if (rows.length > MAX_SUMMED) return Math.abs(rows.reduce((sum, row) => sum + row.cents, 0)) === wanted ? [...rows] : null;
  // Each set of rows is a mask: its sum is that of the set without its first row, plus that row.
  const sums = new Float64Array(1 << rows.length);
  const sizes = new Uint8Array(sums.length);
  let best = 0;
  for (let mask = 1; mask < sums.length; mask += 1) {
    const others = mask & (mask - 1);
    sums[mask] = (sums[others] ?? 0) + (rows[31 - Math.clz32(mask ^ others)]?.cents ?? 0);
    sizes[mask] = (sizes[others] ?? 0) + 1;
    if (Math.abs(sums[mask] ?? 0) === wanted && (best === 0 || (sizes[mask] ?? 0) < (sizes[best] ?? 0))) best = mask;
  }
  return best === 0 ? null : rows.filter((_, at) => best & (1 << at));
}

/** Whether the bank's row may be of the file's kind: nothing says what it is, or the same, or another move of the same group. */
const mayBe = ({ stored, setBy }: FoundActivity, kind: ActivityKind): boolean =>
  stored === null || stored.kind === kind || (setBy === 'found' && activityGroupOf(stored.kind) === activityGroupOf(kind));

/**
 * Which of the file's rows each of the bank's is: the nearest day first, then one of the same
 * direction. A bank row may add up several of a day (a paycheck's pre-tax, Roth and match), and
 * may have the wrong sign.
 */
function matchRows(bank: readonly FoundActivity[], rows: readonly FileRow[]): Map<number, FileRow[]> {
  const groups = new Map<string, FileRow[]>();
  for (const row of rows) {
    const key = `${row.date}|${row.kind}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const pairs = bank.flatMap((own) =>
    [...groups.values()].flatMap((group) => {
      const first = present(group[0], 'a row in each group');
      const days = daysBetween(first.date, own.date);
      if (days < -DAYS_BEFORE || days > DAYS_AFTER || !mayBe(own, first.kind)) return [];
      return [{ own, group, days: Math.abs(days), unsure: own.stored === null ? 1 : 0, opposite: Math.sign(own.cents) === Math.sign(group.reduce((sum, row) => sum + row.cents, 0)) ? 0 : 1 }];
    })
  );
  pairs.sort((a, b) => a.unsure - b.unsure || a.days - b.days || a.opposite - b.opposite || a.own.id - b.own.id);
  const matched = new Map<number, FileRow[]>();
  const taken = new Set<FileRow>();
  // The same direction first, so the two halves of an exchange each find their own.
  for (const sameWay of [true, false]) {
    for (const { own, group } of pairs) {
      if (matched.has(own.id)) continue;
      const left = group.filter((row) => !taken.has(row) && (!sameWay || Math.sign(row.cents) === Math.sign(own.cents)));
      const found = summing(left, own.cents);
      if (!found) continue;
      matched.set(own.id, found);
      found.forEach((row) => taken.add(row));
    }
  }
  return matched;
}

/** The type of a new row's transaction: earnings and costs are income and spending; everything else moves money. */
function typeOf(kind: ActivityKind, cents: number): TransactionType {
  const group = activityGroupOf(kind);
  if (group !== 'earnings' && group !== 'costs') return transactionType.enum.transfer;
  return cents > 0 ? transactionType.enum.income : transactionType.enum.expense;
}

/** POST /api/investments/activity/import. Everything is decided before the first write, so a dry run answers what the import would. */
export async function importActivity(body: ActivityImportBody, userId: number): Promise<ActivityImportResult> {
  const known = await getDb().selectFrom('accounts').select('id').where('uuid', '=', body.account_uuid).$if(!body.dry_run, (query) => query.forNoKeyUpdate()).executeTakeFirst();
  const { accounts, rows: own } = await readActivity(known ? [known.id] : []);
  const account = accounts[0];
  if (!account) throw activityAccountMissing();

  const rows = fileRows(account.uuid, body.rows);
  const { rows: before } = await sql<{ external_id: string; added_id: number | null }>`
    SELECT d.external_id, t.id AS added_id
      FROM investment_activity_details d
      -- One an import added that nobody has filed or changed since, nor the bank taken over.
      LEFT JOIN transactions t ON t.id = d.transaction_id AND t.external_transaction_id = ${ADDED_PREFIX} || d.external_id
           AND t.import_transaction_id IS NULL AND t.is_import IS NOT TRUE AND t.is_split_parent IS NOT TRUE AND t.transfer_transaction_id IS NULL
           AND t.budget_item_id IS NULL AND t.budget_period_id IS NULL AND t.notes IS NULL
     WHERE d.account_id = ${account.id} AND d.external_id IS NOT NULL
  `.execute(getDb());
  const imported = new Map(before.map((row) => [row.external_id, row.added_id]));
  const fresh = rows.filter((row) => !imported.has(row.externalId));
  const movesNothing = (row: FileRow) => RECORDED.has(row.kind) || row.cents === 0;
  const recorded = fresh.filter(movesNothing);
  const money = fresh.filter((row) => !movesNothing(row));

  const days = rows.map((row) => row.date).sort();
  const [first, last] = [addDays(present(days[0], 'a first day'), -DAYS_BEFORE), addDays(present(days.at(-1), 'a last day'), DAYS_AFTER)];
  const bank = own.filter(
    (row) => row.date >= first && row.date <= last && row.cents !== 0 && !row.details.some((detail) => detail.imported) && row.type !== transactionType.enum['starting balance'] && row.type !== transactionType.enum['balance adjustment']
  );
  // The bank may post what an earlier import added: its row then stands for that one.
  const addedBefore = rows.filter((row) => (imported.get(row.externalId) ?? null) !== null);
  const matched = matchRows(bank, [...money, ...addedBefore]);
  const matchOf = new Map(bank.flatMap((row) => (matched.get(row.id) ?? []).map((one) => [one, row] as const)));
  const added = money.filter((row) => !matchOf.has(row));
  const replaced = addedBefore.filter((row) => matchOf.has(row)).flatMap((row) => imported.get(row.externalId) ?? []);

  if (!body.dry_run) {
    await write(account.id, { recorded, matched, added, replaced, keepBalance: body.keep_balance }, userId);
    if (added.length > 0 || replaced.length > 0) await recordNetWorth();
    logger.info({ accountId: account.id, rows: rows.length, matched: matchOf.size, added: added.length, recorded: recorded.length }, 'Investment activity imported');
  }

  const addedCents = added.reduce((sum, row) => sum + row.cents, 0);
  const shown = (row: FoundActivity) => ({ uuid: row.uuid, date: row.date, amount: centsToNumber(row.cents), description: row.text });
  const results = rows.map((row): ActivityImportResult['rows'][number] => {
    const match = matchOf.get(row);
    if (match) return { result: 'matched', transaction: shown(match) };
    return { result: imported.has(row.externalId) ? 'skipped' : movesNothing(row) ? 'recorded' : 'added', transaction: null };
  });
  return {
    dry_run: body.dry_run,
    rows: results,
    counts: {
      matched: matchOf.size,
      added: added.length,
      recorded: recorded.length,
      skipped: rows.length - fresh.length - replaced.length,
    },
    added_amount: centsToNumber(addedCents),
    adjusted_amount: centsToNumber(body.keep_balance ? 0 - addedCents : 0),
    unmatched: bank.filter((row) => row.stored?.kind === 'contribution' && !matched.has(row.id)).map(shown),
  };
}

interface Writes {
  recorded: readonly FileRow[];
  matched: ReadonlyMap<number, readonly FileRow[]>;
  added: readonly FileRow[];
  /** The transactions an earlier import added that the bank has posted since. */
  replaced: readonly number[];
  keepBalance: boolean;
}

async function write(accountId: number, { recorded, matched, added, replaced, keepBalance }: Writes, userId: number): Promise<void> {
  const db = getDb();
  if (replaced.length > 0) {
    await lockTransactions((eb) => eb('id', 'in', [...replaced]), { forDelete: true });
    await releaseOffsets(replaced);
    await db.deleteFrom('transactions').where('id', 'in', [...replaced]).execute();
  }
  const offsetOf = new Map<string, number>();
  const detail = (row: FileRow, transactionId: number | null, cents: number | null) => ({
    account_id: accountId,
    transaction_id: transactionId,
    offset_transaction_id: transactionId !== null && cents === null ? (offsetOf.get(row.date) ?? null) : null,
    source: row.source,
    investment: row.investment || null,
    shares: row.shareText,
    amount: cents === null ? null : centsToAmount(cents),
    external_id: row.externalId,
    user_id: userId,
    record_date: transactionId === null ? row.date : null,
    record_kind: transactionId === null ? row.kind : null,
  });
  const details = recorded.map((row) => detail(row, null, row.cents));
  const kinds: { transaction_id: number; kind: string; user_id: number }[] = [];

  const matchedIds = [...matched.keys()];
  if (matchedIds.length > 0) {
    await lockTransactionsForReference((eb) => eb('id', 'in', matchedIds));
    // The file's figures replace the one source or amount a person gave the row.
    await db.deleteFrom('investment_activity_details').where('transaction_id', 'in', matchedIds).execute();
  }
  for (const [id, rows] of matched) {
    details.push(...rows.map((row) => detail(row, id, row.cents)));
    kinds.push({ transaction_id: id, kind: present(rows[0], 'a row for each match').kind, user_id: userId });
  }

  if (added.length > 0) {
    // Filed under no budget period, so a closed month's figures don't move.
    const base = { account_id: accountId, status: transactionStatus.enum.cleared, review_status: transactionReviewStatus.enum.reviewed };
    const inserted = await db
      .insertInto('transactions')
      .values(added.map((row) => ({ ...base, amount: centsToAmount(row.cents), type: typeOf(row.kind, row.cents), transaction_date: row.date, description: row.description || row.investment || row.kind, external_transaction_id: `${ADDED_PREFIX}${row.externalId}` })))
      .returning(['id'])
      .execute();
    if (keepBalance) {
      const byDay = new Map<string, number>();
      for (const row of added) byDay.set(row.date, (byDay.get(row.date) ?? 0) + row.cents);
      const days = [...byDay].filter(([, cents]) => cents !== 0);
      if (days.length > 0) {
        const merchantId = await balanceAdjustmentMerchantId();
        const offsets = await db
          .insertInto('transactions')
          .values(days.map(([date, cents]) => ({ ...base, merchant_id: merchantId, amount: centsToAmount(-cents), type: transactionType.enum['balance adjustment'], transaction_date: date, description: 'Keeps the balance: imported activity already in it' })))
          .returning(['id', 'transaction_date'])
          .execute();
        for (const offset of offsets) offsetOf.set(offset.transaction_date, offset.id);
      }
    }
    for (const [at, row] of added.entries()) {
      const { id } = present(inserted[at], 'a row for each insert');
      details.push(detail(row, id, null));
      kinds.push({ transaction_id: id, kind: row.kind, user_id: userId });
    }
  }
  if (details.length > 0) await db.insertInto('investment_activity_details').values(details).execute();
  // A type a person gave a matched row stays.
  if (kinds.length > 0) await db.insertInto('transaction_activities').values(kinds).onConflict((oc) => oc.columns(['tenant_id', 'transaction_id']).doNothing()).execute();
}
