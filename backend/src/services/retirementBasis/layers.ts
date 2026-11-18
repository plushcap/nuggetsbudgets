import { sql } from 'kysely';
import { basisEntryKind, type RetirementModelRothLayers, type RothLayersAnswer, type RothOrdering } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { addDays } from '../../utils/calendarDate.js';
import { numericToCents } from '../../utils/money.js';
import { readSplit } from '../retirement/accountReading.js';
import { basisAccountsByIds, basisCandidateSql, basisTransactionSql, remainderSql, staleEntriesSql, untaggedSql, type BasisAccount } from './basisAccounts.js';

/** An entry as the layers read it. */
export interface LayerEntry {
  entry_date: string;
  kind: string;
  source: string;
  tax_year: number;
  cents: number;
  /** A conversion's Roth side: the part that was taxable when converted; null: all of it. */
  taxable_cents: number | null;
  needs_confirmation: boolean;
}

/** A conversion's layer: what is left of it, and of that the part that was taxable when converted (it comes out first). */
export interface ConversionLayer {
  cents: number;
  taxable: number;
}

/**
 * An account's layers from its entries, dated on or before the as-of day (the caller's), in date
 * order. Pure. A Roth contribution, rollover in, opening or correction moves the contributions; a
 * Roth conversion its tax year's layer, with its taxable part (a wrong one is edited or deleted); a
 * Roth distribution takes the layers in the IRS's order: an IRA's contributions first, then
 * conversions oldest first, each its taxable part first (Treas. Reg. 1.408A-6, Q&A 8), then
 * earnings (26 USC 408A(d)(4)); a workplace plan's pro rata,
 * its basis's share of the Roth balance the day before (`rothBalanceBefore`, 26 USC 72(e)(8)), and
 * within the basis each layer by its share. Never a layer below 0.
 */
export function layersOf(
  ordering: RothOrdering,
  entries: readonly LayerEntry[],
  rothBalanceBefore: (day: string) => number | null,
): {
  contributions: number;
  contributionYears: { first: number; last: number } | null;
  conversions: Map<number, ConversionLayer>;
  afterTax: number;
  preTax: number;
  firstRothYear: number | null;
  /**
   * The sources an entry took below 0 where it stands, in date order (the layers keep the Roth
   * contributions at 0): `roth` (its contributions), `after_tax`, `pre_tax` (the member's and the
   * employer's). A change that adds one is refused (basisCheck.ts).
   */
  belowZero: Set<'roth' | 'after_tax' | 'pre_tax'>;
} {
  const belowZero = new Set<'roth' | 'after_tax' | 'pre_tax'>();
  let contributionYears: { first: number; last: number } | null = null;
  let contributions = 0;
  const conversions = new Map<number, ConversionLayer>();
  let afterTax = 0;
  let preTax = 0;
  let firstRothYear: number | null = null;
  const basisOf = () => contributions + [...conversions.values()].reduce((sum, c) => sum + c.cents, 0);
  /** Take `piece` of a conversion, its taxable part first. */
  const takeConversion = (year: number, layer: ConversionLayer, piece: number) => {
    conversions.set(year, { cents: layer.cents - piece, taxable: Math.max(0, layer.taxable - piece) });
  };
  for (const entry of entries) {
    if (entry.source === 'after_tax') {
      afterTax += entry.cents;
      if (afterTax < 0) belowZero.add('after_tax');
      continue;
    }
    if (entry.source === 'pre_tax' || entry.source === 'employer') {
      preTax += entry.cents;
      if (preTax < 0) belowZero.add('pre_tax');
      continue;
    }
    // Roth money.
    if (entry.cents > 0 && entry.kind !== basisEntryKind.enum.correction) firstRothYear = firstRothYear === null ? entry.tax_year : Math.min(firstRothYear, entry.tax_year);
    if (entry.kind === 'conversion') {
      const layer = conversions.get(entry.tax_year) ?? { cents: 0, taxable: 0 };
      const cents = Math.max(0, layer.cents + entry.cents);
      const taxable = entry.cents > 0 ? layer.taxable + Math.min(entry.cents, Math.max(0, entry.taxable_cents ?? entry.cents)) : layer.taxable + entry.cents;
      conversions.set(entry.tax_year, { cents, taxable: Math.min(cents, Math.max(0, taxable)) });
      continue;
    }
    if (entry.kind !== 'distribution') {
      if (contributions + entry.cents < 0) belowZero.add('roth');
      contributions = Math.max(0, contributions + entry.cents);
      if (entry.cents > 0 && entry.kind !== basisEntryKind.enum.correction) {
        contributionYears = contributionYears
          ? { first: Math.min(contributionYears.first, entry.tax_year), last: Math.max(contributionYears.last, entry.tax_year) }
          : { first: entry.tax_year, last: entry.tax_year };
      }
      continue;
    }
    let taken = -entry.cents;
    if (ordering === 'pro_rata') {
      const basis = basisOf();
      const balance = rothBalanceBefore(entry.entry_date);
      // The basis's share of what was there; with no balance to say (or a basis above it), the take is all basis.
      const basisTaken = basis <= 0 ? 0 : balance === null || balance <= basis ? Math.min(taken, basis) : Math.min(basis, Math.round((taken * basis) / balance));
      const share = basis > 0 ? basisTaken / basis : 0;
      let fromConversions = 0;
      for (const [year, layer] of conversions) {
        const piece = Math.min(layer.cents, Math.round(layer.cents * share));
        takeConversion(year, layer, piece);
        fromConversions += piece;
      }
      // The rest of the basis taken comes off the contributions, so the basis falls by basisTaken.
      contributions = Math.max(0, contributions - Math.max(0, basisTaken - fromConversions));
      continue;
    }
    const fromContributions = Math.min(taken, contributions);
    contributions -= fromContributions;
    taken -= fromContributions;
    for (const year of [...conversions.keys()].sort((a, b) => a - b)) {
      if (taken <= 0) break;
      const layer = conversions.get(year) ?? { cents: 0, taxable: 0 };
      const piece = Math.min(taken, layer.cents);
      takeConversion(year, layer, piece);
      taken -= piece;
    }
    // The rest is earnings, which the layers don't keep.
  }
  return { contributions, contributionYears, conversions, afterTax, preTax, firstRothYear, belowZero };
}

/** A mixed account's Roth share of its balance (its stored split), a Roth account's whole; null for any other. */
function rothShareOf(account: BasisAccount): number | null {
  if (account.treatment === 'roth') return 1;
  if (account.treatment !== 'mixed') return null;
  return readSplit(account.taxSplit)?.roth ?? 0;
}

/**
 * The layers of the accounts as of `asOf` (the household's today, for the plan), each with its
 * Roth balance by the one balance definition (account_balances_as_of: the balance at the end of
 * the day), and the deposits and withdrawals no entry says all of. The answer per account id; an account that
 * isn't one of the ledger's is left out.
 */
export async function rothLayers(accountIds: readonly number[], asOf: string): Promise<Map<number, RothLayersAnswer>> {
  const accounts = await basisAccountsByIds(accountIds);
  const out = new Map<number, RothLayersAnswer>();
  if (accounts.length === 0) return out;
  const ids = accounts.map((a) => a.id);
  // An entry of a transaction is dated as the transaction is now, and counts only while the
  // transaction can be basis (one retyped a balance adjustment since, or split, no longer does).
  // Entries that no longer fit their transaction (its amount or sign changed since) don't count
  // until they're fixed: `stale` says how many transactions have them.
  const rows = await sql<{
    account_id: number;
    entry_date: string;
    kind: string;
    source: string;
    tax_year: number;
    amount: string;
    taxable_amount: string | null;
    needs_confirmation: boolean;
    opening: boolean;
  }>`
    SELECT e.account_id, COALESCE(t.transaction_date, e.entry_date)::text AS entry_date, e.kind, e.source, e.tax_year, e.amount::text AS amount,
           e.taxable_amount::text AS taxable_amount, e.needs_confirmation, e.opening
      FROM retirement_basis_entries e
      LEFT JOIN transactions t ON t.id = e.transaction_id
     WHERE e.account_id = ANY(${ids}::int[])
       AND COALESCE(t.transaction_date, e.entry_date) <= ${asOf}
       AND (e.transaction_id IS NULL OR (${basisTransactionSql('t')} AND NOT ${staleEntriesSql('t')}))
     ORDER BY 2, e.id
  `.execute(getDb()).then((r) => r.rows);
  const stale = await sql<{ account_id: number; count: string }>`
    SELECT t.account_id, count(*)::text AS count FROM transactions t
     WHERE t.account_id = ANY(${ids}::int[]) AND ${staleEntriesSql('t')}
     GROUP BY t.account_id
  `.execute(getDb());
  const staleOf = new Map(stale.rows.map((r) => [r.account_id, Number(r.count)]));
  const openingOf = new Set(rows.filter((r) => r.opening).map((r) => r.account_id));
  const byAccount = new Map<number, LayerEntry[]>();
  for (const row of rows) {
    const list = byAccount.get(row.account_id) ?? [];
    list.push({
      entry_date: row.entry_date,
      kind: row.kind,
      source: row.source,
      tax_year: row.tax_year,
      cents: numericToCents(row.amount),
      taxable_cents: row.taxable_amount === null ? null : numericToCents(row.taxable_amount),
      needs_confirmation: row.needs_confirmation,
    });
    byAccount.set(row.account_id, list);
  }
  // The balances: at the as-of day, and the day before each pro rata distribution.
  const dates = new Set<string>([asOf]);
  for (const account of accounts) {
    if (account.ordering !== 'pro_rata') continue;
    for (const entry of byAccount.get(account.id) ?? []) if (entry.kind === 'distribution' && entry.source === 'roth') dates.add(addDays(entry.entry_date, -1));
  }
  const balances = await sql<{ account_id: number; as_of: string; balance: string }>`
    SELECT account_id, as_of::text AS as_of, balance FROM account_balances_as_of(${ids}::int[], ${[...dates]}::date[])
  `.execute(getDb());
  const balanceOf = new Map<string, number>();
  for (const row of balances.rows) balanceOf.set(`${row.account_id}:${row.as_of}`, numericToCents(row.balance));
  const untagged = await sql<{ account_id: number; count: string; cents: string }>`
    SELECT t.account_id, count(*)::text AS count, COALESCE(sum(${remainderSql('t')}), 0)::text AS cents
      FROM transactions t
     WHERE t.account_id = ANY(${ids}::int[]) AND t.transaction_date <= ${asOf} AND ${basisCandidateSql('t')} AND ${untaggedSql('t')}
     GROUP BY t.account_id
  `.execute(getDb());
  const untaggedOf = new Map(untagged.rows.map((r) => [r.account_id, { count: Number(r.count), cents: numericToCents(r.cents) }]));

  for (const account of accounts) {
    const entries = byAccount.get(account.id) ?? [];
    const share = rothShareOf(account);
    const rothBalance = (day: string): number | null => {
      const balance = balanceOf.get(`${account.id}:${day}`);
      return share === null || balance === undefined ? null : Math.round(balance * share);
    };
    const layers = layersOf(account.ordering, entries, rothBalance);
    const conversions = [...layers.conversions.entries()]
      .filter(([, layer]) => layer.cents > 0)
      .sort(([a], [b]) => a - b)
      .map(([tax_year, layer]) => ({ tax_year, cents: layer.cents, taxable_cents: layer.taxable }));
    const basis = layers.contributions + conversions.reduce((sum, c) => sum + c.cents, 0);
    const rothBalanceNow = rothBalance(asOf);
    out.set(account.id, {
      ordering: account.ordering,
      first_tax_year: account.rothFirstTaxYear ?? layers.firstRothYear,
      first_tax_year_set: account.rothFirstTaxYear,
      contributions_cents: layers.contributions,
      contribution_years: layers.contributionYears,
      conversions,
      basis_cents: basis,
      after_tax_basis_cents: Math.max(0, layers.afterTax),
      pre_tax_recorded_cents: layers.preTax,
      roth_balance_cents: rothBalanceNow,
      earnings_cents: rothBalanceNow === null ? null : Math.max(0, rothBalanceNow - basis),
      basis_over_balance_cents: rothBalanceNow === null ? 0 : Math.max(0, basis - Math.max(0, rothBalanceNow)),
      untagged: account.rothRelevant ? (untaggedOf.get(account.id) ?? { count: 0, cents: 0 }) : { count: 0, cents: 0 },
      to_confirm: entries.filter((e) => e.needs_confirmation).length,
      stale: staleOf.get(account.id) ?? 0,
      entry_count: entries.length,
      opening_recorded: openingOf.has(account.id) || account.rothFirstTaxYear !== null,
    });
  }
  return out;
}

/**
 * An account's layers as the engine reads them: only once its basis before the ledger's history is
 * recorded (an opening basis, or a first Roth year set). Entries of the synced history alone would
 * count the Roth money already there as earnings and start the five-year clock at the sync's year,
 * so without that the account has none, and the plan says so (ROTH_BASIS_MISSING).
 */
export function modelLayersOf(answer: RothLayersAnswer): RetirementModelRothLayers | null {
  if (!answer.opening_recorded || answer.first_tax_year === null) return null;
  return {
    ordering: answer.ordering,
    first_tax_year: answer.first_tax_year,
    contributions_cents: answer.contributions_cents,
    conversions: answer.conversions.map((c) => ({ tax_year: c.tax_year, cents: c.cents, taxable_cents: c.taxable_cents })),
  };
}
