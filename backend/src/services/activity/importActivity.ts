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
import { centsToAmount, centsToNumber, numericToCents } from '../../utils/money.js';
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
/** A bank row is looked for as the sum of any of a day's rows of a kind up to this many of them; of more, some would add up to it by chance. */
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

/** The amounts some of `rows` add up to, either way, each with the rows that do: one, a source's, an investment's, all, or else the fewest. */
function summing(rows: readonly FileRow[]): Map<number, FileRow[]> {
  const found = new Map<number, FileRow[]>();
  const add = (some: FileRow[]) => {
    const cents = Math.abs(some.reduce((sum, row) => sum + row.cents, 0));
    if (!found.has(cents)) found.set(cents, some);
  };
  for (const row of rows) add([row]);
  for (const part of [(row: FileRow) => row.source, (row: FileRow) => row.investment, () => null]) {
    for (const value of new Set(rows.map(part))) add(rows.filter((row) => part(row) === value));
  }
  if (rows.length > MAX_SUMMED) return found;
  // Each set of rows is a mask: its sum is that of the set without its first row, plus that row.
  const sums = new Float64Array(1 << rows.length);
  const sizes = new Uint8Array(sums.length);
  const best = new Map<number, number>();
  for (let mask = 1; mask < sums.length; mask += 1) {
    const others = mask & (mask - 1);
    sums[mask] = (sums[others] ?? 0) + (rows[31 - Math.clz32(mask ^ others)]?.cents ?? 0);
    sizes[mask] = (sizes[others] ?? 0) + 1;
    const cents = Math.abs(sums[mask] ?? 0);
    const before = best.get(cents);
    if (before === undefined || (sizes[mask] ?? 0) < (sizes[before] ?? 0)) best.set(cents, mask);
  }
  for (const [cents, mask] of best) if (!found.has(cents)) found.set(cents, rows.filter((_, at) => mask & (1 << at)));
  return found;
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
  // What each group's rows left add up to, by the direction asked for, until one of them is taken.
  const sums = new Map<FileRow[], Map<number, Map<number, FileRow[]>>>();
  const summed = (group: FileRow[], sign: number) => {
    const known = sums.get(group) ?? new Map<number, Map<number, FileRow[]>>();
    sums.set(group, known);
    const found = known.get(sign) ?? summing(group.filter((row) => !taken.has(row) && (sign === 0 || Math.sign(row.cents) === sign)));
    known.set(sign, found);
    return found;
  };
  // The same direction first, so the two halves of an exchange each find their own.
  for (const sameWay of [true, false]) {
    for (const { own, group } of pairs) {
      if (matched.has(own.id)) continue;
      const found = summed(group, sameWay ? Math.sign(own.cents) : 0).get(Math.abs(own.cents));
      if (!found) continue;
      sums.delete(group);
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

const descriptionOf = (row: FileRow): string => row.description || row.investment || row.kind;

interface ImportedBefore {
  /** The transaction the import added, unless the bank has taken it over; null for a row that was matched or only recorded. */
  added: { id: number; amount: string; type: string; description: string | null; date: string; kind: string | null; typeId: number | null; source: string | null; detailAmount: string | null; linked: boolean } | null;
}

/** The rows imported into the account before, by their external id. */
async function importedBefore(accountId: number): Promise<Map<string, ImportedBefore>> {
  const { rows } = await sql<{ external_id: string; id: number | null; amount: string; type: string; description: string | null; date: string; kind: string | null; type_id: number | null; source: string | null; detail_amount: string | null; linked: boolean }>`
    SELECT d.external_id, t.id, t.amount, t.type, t.description, t.transaction_date AS date, a.kind, a.activity_type_id AS type_id, d.source, d.amount AS detail_amount,
           (t.is_split_parent IS TRUE OR t.status IS DISTINCT FROM ${transactionStatus.enum.cleared} OR t.review_status IS DISTINCT FROM ${transactionReviewStatus.enum.reviewed} OR t.merchant_id IS NOT NULL OR t.transfer_transaction_id IS NOT NULL OR t.budget_item_id IS NOT NULL
            -- Its month's period alone is the budget's doing, when the period was made; in a closed one it stays.
            OR EXISTS (SELECT 1 FROM budget_period p JOIN transactions f ON f.budget_period_id = p.id WHERE f.id IN (t.id, d.offset_transaction_id) AND p.closed_at IS NOT NULL)
            OR t.notes IS NOT NULL OR t.assigned_to IS NOT NULL OR t.external_link IS NOT NULL
            OR EXISTS (SELECT 1 FROM taggings g WHERE g.taggable_type = 'transaction' AND g.taggable_id = t.id AND g.type IS DISTINCT FROM 'auto' AND g.tag_rule_id IS NULL)
            OR EXISTS (SELECT 1 FROM annotations n WHERE n.subject_type = 'transaction' AND n.subject_id = t.id)
            OR EXISTS (SELECT 1 FROM transaction_categories c WHERE c.transaction_id = t.id AND c.type = 'manual' AND c.tag_rule_id IS NULL)
            OR EXISTS (SELECT 1 FROM transaction_tax_types x WHERE x.transaction_id = t.id)
            OR EXISTS (SELECT 1 FROM attachment_links l WHERE l.transaction_id = t.id)
            OR EXISTS (SELECT 1 FROM conversation_message_links l WHERE l.transaction_id = t.id)
            OR EXISTS (SELECT 1 FROM agent_run_items i WHERE i.transaction_id = t.id)
            OR EXISTS (SELECT 1 FROM paycheck_deposits p WHERE p.transaction_id = t.id)
            OR EXISTS (SELECT 1 FROM tax_payments p WHERE p.transaction_id = t.id)
            OR EXISTS (SELECT 1 FROM bill_occurrence_transactions b WHERE b.transaction_id = t.id)) AS linked
      FROM investment_activity_details d
      LEFT JOIN transactions t ON t.id = d.transaction_id AND t.external_transaction_id = ${ADDED_PREFIX} || d.external_id
           AND t.import_transaction_id IS NULL AND t.is_import IS NOT TRUE
      LEFT JOIN transaction_activities a ON a.transaction_id = t.id
     WHERE d.account_id = ${accountId} AND d.external_id IS NOT NULL
  `.execute(getDb());
  return new Map(rows.map(({ external_id, id, type_id, detail_amount, ...row }) => [external_id, { added: id === null ? null : { ...row, id, typeId: type_id, detailAmount: detail_amount } }]));
}

/** Whether a person has changed or used the transaction an import added for `row`. */
const isTouched = (before: ImportedBefore | undefined, row: FileRow): boolean => {
  const added = before?.added;
  if (!added) return false;
  return added.linked || added.type !== typeOf(row.kind, row.cents) || added.description !== descriptionOf(row) || numericToCents(added.amount) !== row.cents || added.date !== row.date || added.kind !== row.kind || added.typeId !== null || added.source !== row.source || added.detailAmount !== null;
};

/** POST /api/investments/activity/import. Everything is decided before the first write, so a dry run answers what the import would. */
export async function importActivity(body: ActivityImportBody, userId: number): Promise<ActivityImportResult> {
  const known = await getDb().selectFrom('accounts').select('id').where('uuid', '=', body.account_uuid).$if(!body.dry_run, (query) => query.forNoKeyUpdate()).executeTakeFirst();
  const days = body.rows.map((row) => row.date).sort();
  const [first, last] = [addDays(present(days[0], 'a first day'), -DAYS_BEFORE), addDays(present(days.at(-1), 'a last day'), DAYS_AFTER)];
  if (known && !body.dry_run) {
    // What an earlier import added, and the bank's rows of these days, are held before they are read: an edit or a delete made meanwhile is seen, or waits.
    await lockTransactions((eb) => eb('id', 'in', eb.selectFrom('investment_activity_details').select((e) => e.ref('transaction_id').$notNull().as('id')).where('account_id', '=', known.id).where('offset_transaction_id', 'is not', null).where('transaction_id', 'is not', null)));
    await lockTransactionsForReference((eb) => eb.and([eb('account_id', '=', known.id), eb('transaction_date', '>=', first), eb('transaction_date', '<=', last)]));
  }
  const { accounts, rows: own } = await readActivity(known ? [known.id] : []);
  const account = accounts[0];
  if (!account) throw activityAccountMissing();

  const rows = fileRows(account.uuid, body.rows);
  const imported = await importedBefore(account.id);
  const fresh = rows.filter((row) => !imported.has(row.externalId));
  const movesNothing = (row: FileRow) => RECORDED.has(row.kind) || row.cents === 0;
  const recorded = fresh.filter(movesNothing);
  const money = fresh.filter((row) => !movesNothing(row));

  const bank = own.filter(
    (row) => row.date >= first && row.date <= last && row.cents !== 0 && !row.details.some((detail) => detail.imported) && row.type !== transactionType.enum['starting balance'] && row.type !== transactionType.enum['balance adjustment']
  );
  // The bank may post what an earlier import added: its row then stands for that one.
  const addedBefore = (touched: boolean) => rows.filter((row) => imported.get(row.externalId)?.added && isTouched(imported.get(row.externalId), row) === touched);
  const replaceable = addedBefore(false);
  const matched = matchRows(bank, [...money, ...replaceable]);
  const matchOf = new Map(bank.flatMap((row) => (matched.get(row.id) ?? []).map((one) => [one, row] as const)));
  // Not one a person has worked on since: it stays beside the bank's, with any other the same bank row adds up, and the answer says so.
  const touched = new Set(addedBefore(true));
  const twice = [...matchRows(bank.filter((row) => !matched.has(row.id)), [...replaceable.filter((row) => !matchOf.has(row)), ...touched])].filter(([, some]) => some.some((row) => touched.has(row)));
  const twiceInBank = new Set(twice.map(([id]) => id));
  const twiceAdded = new Set(twice.flatMap(([, some]) => some.flatMap((row) => imported.get(row.externalId)?.added?.id ?? [])));
  const added = money.filter((row) => !matchOf.has(row));
  const replaced = replaceable.filter((row) => matchOf.has(row)).flatMap((row) => imported.get(row.externalId)?.added?.id ?? []);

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
    unmatched: bank.filter((row) => row.stored?.kind === 'contribution' && !matched.has(row.id) && !twiceInBank.has(row.id)).map(shown),
    counted_twice: own.filter((row) => twiceAdded.has(row.id)).map(shown),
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
  /** The adjustment beside each added row, by the row's place in `added`. */
  let offsets: { id: number }[] = [];
  const detail = (row: FileRow, transactionId: number | null, cents: number | null, offsetId: number | null = null) => ({
    account_id: accountId,
    transaction_id: transactionId,
    offset_transaction_id: offsetId,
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
      .values(added.map((row) => ({ ...base, amount: centsToAmount(row.cents), type: typeOf(row.kind, row.cents), transaction_date: row.date, description: descriptionOf(row), external_transaction_id: `${ADDED_PREFIX}${row.externalId}` })))
      .returning(['id'])
      .execute();
    if (keepBalance) {
      const merchantId = await balanceAdjustmentMerchantId();
      offsets = await db
        .insertInto('transactions')
        .values(added.map((row) => ({ ...base, merchant_id: merchantId, amount: centsToAmount(-row.cents), type: transactionType.enum['balance adjustment'], transaction_date: row.date, description: 'Keeps the balance: imported activity already in it' })))
        .returning('id')
        .execute();
    }
    for (const [at, row] of added.entries()) {
      const { id } = present(inserted[at], 'a row for each insert');
      details.push(detail(row, id, null, offsets[at]?.id ?? null));
      kinds.push({ transaction_id: id, kind: row.kind, user_id: userId });
    }
  }
  if (details.length > 0) await db.insertInto('investment_activity_details').values(details).execute();
  // A type a person gave a matched row stays.
  if (kinds.length > 0) await db.insertInto('transaction_activities').values(kinds).onConflict((oc) => oc.columns(['tenant_id', 'transaction_id']).doNothing()).execute();
}
