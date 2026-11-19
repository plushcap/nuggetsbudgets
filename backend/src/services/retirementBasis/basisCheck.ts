import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { numericToCents } from '../../utils/money.js';
import { basisAccountsByIds, basisTransactionSql, staleEntriesSql } from './basisAccounts.js';
import { layersOf, type LayerEntry } from './layers.js';
import { lockAccountBasis } from './tagger.js';
import { basisBelowZero, invalidBasisEntry } from './RetirementBasisError.js';

/**
 * One check for every change of an account's entries (a create, an edit, a delete, a
 * transaction's replace): the layers are worked out as they are and with the change made, the
 * same way the layers read the entries (those that count, by date: layersOf, as rothLayers runs
 * it), and the change is refused if it takes a source of the account below zero at any point that
 * wasn't before. Run under the account's basis lock, so two changes are checked one after the other.
 */

/** An entry as the check reads it: the layers' entry, with its id (null for one the change adds) and whether it is opening basis. */
export interface CheckEntry extends LayerEntry {
  id: number | null;
  transaction_id: number | null;
  opening: boolean;
}

const SOURCE_WORDS = { roth: 'Roth contributions', after_tax: 'after-tax basis', pre_tax: 'pre-tax money' } as const;

export async function refuseBasisBelowZero(accountId: number, change: (entries: CheckEntry[]) => CheckEntry[]): Promise<void> {
  await lockAccountBasis(accountId);
  const [account] = await basisAccountsByIds([accountId]);
  if (!account) return;
  const rows = await sql<{ id: number; transaction_id: number | null; entry_date: string; kind: string; source: string; tax_year: number; amount: string; taxable_amount: string | null; opening: boolean }>`
    SELECT e.id, e.transaction_id, COALESCE(t.transaction_date, e.entry_date)::text AS entry_date, e.kind, e.source, e.tax_year, e.amount::text AS amount,
           e.taxable_amount::text AS taxable_amount, e.opening
      FROM retirement_basis_entries e
      LEFT JOIN transactions t ON t.id = e.transaction_id
     WHERE e.account_id = ${accountId}
       AND (e.transaction_id IS NULL OR (${basisTransactionSql('t')} AND NOT ${staleEntriesSql('t')}))
     ORDER BY 2, e.id
  `.execute(getDb());
  const entries: CheckEntry[] = rows.rows.map((r) => ({
    id: r.id,
    transaction_id: r.transaction_id,
    entry_date: r.entry_date,
    kind: r.kind,
    source: r.source,
    tax_year: r.tax_year,
    cents: numericToCents(r.amount),
    taxable_cents: r.taxable_amount === null ? null : numericToCents(r.taxable_amount),
    needs_confirmation: false,
    opening: r.opening,
  }));
  // Stable by date: an entry the change adds goes after those of its day, as an insert would.
  const byDate = (list: CheckEntry[]) => list.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => (a.entry_date < b.entry_date ? -1 : a.entry_date > b.entry_date ? 1 : i - j)).map(([e]) => e);
  const before = layersOf(account.ordering, entries, () => null).belowZero;
  const after = layersOf(account.ordering, byDate(change(entries.slice())), () => null).belowZero;
  for (const source of after) {
    if (!before.has(source)) throw basisBelowZero(SOURCE_WORDS[source]);
  }
}

/**
 * A correction dated before the account's opening basis of its source corrects nothing (the
 * opening is what the account held from that day): refused, saying the day to date it from.
 */
export async function refuseBeforeOpening(accountId: number, source: string, entryDate: string): Promise<void> {
  const opening = await getDb()
    .selectFrom('retirement_basis_entries')
    .select(sql<string | null>`max(entry_date)::text`.as('day'))
    .where('account_id', '=', accountId)
    .where('opening', '=', true)
    .where('source', '=', source)
    .executeTakeFirst();
  const day = opening?.day ?? null;
  if (day !== null && entryDate < day) {
    throw invalidBasisEntry('entry_date', `The opening basis is as of ${day}: a correction dated before it has nothing to correct. Date it ${day} or later, or change the opening basis.`);
  }
}
