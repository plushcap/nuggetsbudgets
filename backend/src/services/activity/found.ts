import { sql } from 'kysely';
import {
  activityGroupOf,
  activityKind,
  activitySignUnusual,
  activitySource,
  hasActivitySources,
  suggestActivity,
  type ActivityCandidate,
  type ActivityDetail,
  type ActivityKind,
  type ActivitySource,
  type TransactionActivityResponse,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { dividendText, dividendsIn, investmentAccounts, payingSecurities, type AccountDividends, type DividendAccount } from '../dividends/found.js';
import { activityNames, type ActivityNames } from './types.js';
import { activityWordings, type StoredActivity } from './wordings.js';

/**
 * What the transactions of the investment accounts are, worked out when read: a person's answer
 * (or an imported file's), else their answer for the wording, else what the wording, the linked
 * transaction and the dividends found say (@nuggets/shared investmentActivity.ts).
 */

interface Detail {
  uuid: string;
  source: ActivitySource | null;
  investment: string | null;
  shares: string | null;
  /** Null for the transaction's own amount. */
  cents: number | null;
  imported: boolean;
}

export interface FoundActivity {
  id: number;
  uuid: string;
  accountId: number;
  date: string;
  text: string;
  type: string;
  /** The transaction's own amount. */
  cents: number;
  stored: StoredActivity | null;
  setBy: 'person' | 'wording' | 'found' | null;
  details: Detail[];
}

/** What the reports count of a row: its details' amounts, else its own. */
export const countedCents = ({ cents, details }: FoundActivity): number => (details.length === 0 ? cents : details.reduce((sum, detail) => sum + (detail.cents ?? cents), 0));
export const signUnusual = (row: FoundActivity): boolean => activitySignUnusual(row.stored?.kind ?? null, countedCents(row));

const storedOf = (kind: ActivityKind | null, typeId: number | null = null): StoredActivity | null => (kind === null ? null : { kind, typeId });

/** The rows of `accounts`, or those of them in `ids`, with what each is. `dividends` are the accounts' own (dividendsIn). */
export async function activityIn(accounts: readonly DividendAccount[], dividends: readonly AccountDividends[], ids?: readonly number[]): Promise<FoundActivity[]> {
  if (accounts.length === 0 || ids?.length === 0) return [];
  const accountIds = accounts.map((account) => account.id);
  const only = ids === undefined ? sql`` : sql` AND t.id = ANY (${[...ids]}::int[])`;
  const { rows } = await sql<{ id: number; uuid: string; account_id: number; date: string; amount: string; type: string; text: string; paired: boolean | null; kind: string | null; type_id: number | null }>`
    SELECT t.id, t.uuid, t.account_id, t.transaction_date AS date, t.amount, t.type, ${dividendText} AS text,
           CASE WHEN pair.account_id <> t.account_id
                THEN COALESCE(other.account_type = 'investment' OR other.account_group = 'investments', false) END AS paired,
           act.kind, act.activity_type_id AS type_id
      FROM transactions t
      LEFT JOIN transactions pair ON pair.id = t.transfer_transaction_id
      LEFT JOIN accounts other ON other.id = pair.account_id
      LEFT JOIN transaction_activities act ON act.transaction_id = t.id
     WHERE t.account_id = ANY (${accountIds}::int[]) AND t.parent_transaction_id IS NULL${only}
     ORDER BY t.transaction_date, t.id
  `.execute(getDb());
  const { rows: details } = await sql<{ transaction_id: number; uuid: string; source: string | null; investment: string | null; shares: string | null; amount: string | null; imported: boolean }>`
    SELECT t.transaction_id, t.uuid, t.source, t.investment, t.shares, t.amount, t.external_id IS NOT NULL AS imported
      FROM investment_activity_details t
     WHERE t.account_id = ANY (${accountIds}::int[]) AND t.transaction_id IS NOT NULL${ids === undefined ? sql`` : sql` AND t.transaction_id = ANY (${[...ids]}::int[])`}
     ORDER BY t.id
  `.execute(getDb());
  const detailsOf = new Map<number, Detail[]>();
  for (const { transaction_id, amount, source, ...detail } of details) {
    const one = { ...detail, source: source === null ? null : activitySource.parse(source), cents: amount === null ? null : numericToCents(amount) };
    const own = detailsOf.get(transaction_id);
    if (own) own.push(one);
    else detailsOf.set(transaction_id, [one]);
  }

  const paid = new Map<number, ActivityCandidate['dividend']>();
  for (const found of dividends) {
    for (const { transactionId } of found.possible) paid.set(transactionId, 'possible');
    for (const id of found.untaxed) paid.set(id, 'dividend');
    for (const { transactionId, purchaseId } of found.dividends) {
      paid.set(transactionId, 'dividend');
      if (purchaseId !== null) paid.set(purchaseId, 'reinvestment');
    }
  }
  const wordings = await activityWordings(accountIds);
  return rows.map((row) => {
    const cents = numericToCents(row.amount);
    const person = storedOf(row.kind === null ? null : activityKind.parse(row.kind), row.type_id);
    const wording = person ? null : wordings.of(row.account_id, row.text, cents);
    const found = person || wording ? null : storedOf(suggestActivity({ text: row.text, cents, type: row.type, dividend: paid.get(row.id) ?? null, pairedWithInvestment: row.paired }));
    return {
      id: row.id,
      uuid: row.uuid,
      accountId: row.account_id,
      date: row.date,
      text: row.text,
      type: row.type,
      cents,
      stored: person ?? wording ?? found,
      setBy: person ? 'person' : wording ? 'wording' : found ? 'found' : null,
      details: detailsOf.get(row.id) ?? [],
    };
  });
}

/** Every row of the investment accounts, or of those of `accountIds`, with what each is. */
export async function readActivity(accountIds?: readonly number[]): Promise<{ accounts: DividendAccount[]; rows: FoundActivity[] }> {
  const accounts = await investmentAccounts(accountIds);
  return { accounts, rows: await activityIn(accounts, await dividendsIn(accounts, await payingSecurities())) };
}

/** The kinds of accounts whose rows have a source: the retirement ones. */
export async function sourceAccountIds(accountIds: readonly number[]): Promise<Set<number>> {
  if (accountIds.length === 0) return new Set();
  const rows = await getDb().selectFrom('accounts').select(['id', 'type', 'account_type', 'subtype', 'tax_treatment']).where('id', 'in', [...accountIds]).execute();
  return new Set(rows.filter(hasActivitySources).map((row) => row.id));
}

/** The activity field of the transactions' answers, by transaction id; null for one that has none. */
export async function activityOf(ids: readonly number[], accounts: readonly DividendAccount[], dividends: readonly AccountDividends[]): Promise<(id: number) => TransactionActivityResponse> {
  const rows = await activityIn(accounts, dividends, ids);
  if (rows.length === 0) return () => ({ activity: null });
  const names = await activityNames();
  const withSource = await sourceAccountIds(accounts.map((account) => account.id));
  const answers = new Map(rows.map((row) => [row.id, answerOf(row, names, withSource.has(row.accountId))]));
  return (id) => ({ activity: answers.get(id) ?? null });
}

function answerOf(row: FoundActivity, names: ActivityNames, takesSource: boolean): NonNullable<TransactionActivityResponse['activity']> {
  const { stored, details } = row;
  const type = names.type(stored?.typeId ?? null);
  return {
    kind: stored?.kind ?? null,
    type_uuid: type?.uuid ?? null,
    name: stored ? names.nameOf(stored.kind, stored.typeId, details.map((detail) => detail.source)) : null,
    group: stored ? activityGroupOf(stored.kind) : null,
    set_by: row.setBy,
    amount: centsToNumber(countedCents(row)),
    sign_unusual: signUnusual(row),
    takes_source: takesSource,
    details: details.map(
      ({ uuid, source, investment, shares, cents }): ActivityDetail => ({ uuid, source, investment, shares: shares === null ? null : Number(shares), amount: cents === null ? null : centsToNumber(cents) })
    ),
  };
}

/** The transactions the list's `activity` filter keeps: a kind (its own types with it), a type's uuid, 'none' or 'sign'. */
export async function transactionIdsOfActivity(wanted: string): Promise<number[]> {
  const { rows } = await readActivity();
  const names = await activityNames();
  const lower = wanted.toLowerCase();
  const fits = (row: FoundActivity): boolean => {
    if (wanted === 'none') return row.stored === null;
    if (wanted === 'sign') return signUnusual(row);
    return row.stored?.kind === wanted || (row.stored !== null && names.type(row.stored.typeId)?.uuid === lower);
  };
  return rows.filter(fits).map((row) => row.id);
}
