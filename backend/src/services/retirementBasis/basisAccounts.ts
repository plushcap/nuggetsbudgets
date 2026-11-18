import { sql, type RawBuilder } from 'kysely';
import {
  ACCOUNT_SUBTYPES,
  NOT_BASIS_SQL_PATTERN,
  earlyAccessOfSubtype,
  isRetirementBasisTreatment,
  suggestedTaxTreatment,
  transactionType,
  type RothOrdering,
  type TaxTreatment,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';

/**
 * Which accounts take tax entries, and how they read: the account's tax treatment (its own, else
 * the one suggested for it), whether it is a workplace plan (a 401(k), 403(b), 457(b), TSP, or a
 * mixed account: its Roth money comes out pro rata, and its deposits are split by the plan's
 * contribution split), and the SQL that says which transactions are basis.
 */

export interface BasisAccount {
  id: number;
  uuid: string;
  name: string;
  treatment: TaxTreatment;
  /** A retirement treatment: its transactions take entries. */
  eligible: boolean;
  /** Its money may hold Roth layers: a Roth or a mixed account. */
  rothRelevant: boolean;
  workplace: boolean;
  ordering: RothOrdering;
  rothFirstTaxYear: number | null;
  /** A mixed account's stored split, in percent by treatment; null for any other. */
  taxSplit: unknown;
}

export function readBasisAccount(row: {
  id: number;
  uuid: string;
  name: string;
  type: string | null;
  account_type: string;
  subtype: string | null;
  tax_treatment: string | null;
  tax_split: unknown;
  roth_first_tax_year: number | null;
}): BasisAccount {
  const treatment = (row.tax_treatment as TaxTreatment | null) ?? suggestedTaxTreatment(row);
  const workplace = treatment === 'mixed' || earlyAccessOfSubtype(row.subtype).rule_of_55;
  return {
    id: row.id,
    uuid: row.uuid,
    name: row.name,
    treatment,
    eligible: isRetirementBasisTreatment(treatment),
    rothRelevant: treatment === 'roth' || treatment === 'mixed',
    workplace,
    ordering: workplace ? 'pro_rata' : 'ira',
    rothFirstTaxYear: row.roth_first_tax_year,
    taxSplit: treatment === 'mixed' ? row.tax_split : null,
  };
}

const accountColumns = ['id', 'uuid', 'name', 'type', 'account_type', 'subtype', 'tax_treatment', 'tax_split', 'roth_first_tax_year'] as const;

/** The accounts with these ids (under RLS), read for their basis. */
export async function basisAccountsByIds(ids: readonly number[]): Promise<BasisAccount[]> {
  if (ids.length === 0) return [];
  const rows = await getDb().selectFrom('accounts').select(accountColumns).where('id', 'in', [...ids]).orderBy('id').execute();
  return rows.map(readBasisAccount);
}

/** The account with this uuid, or null. `lock`: its row FOR NO KEY UPDATE (the opening basis writes it). */
export async function basisAccountByUuid(uuid: string, lock = false): Promise<BasisAccount | null> {
  let query = getDb().selectFrom('accounts').select(accountColumns).where('uuid', '=', uuid);
  if (lock) query = query.forNoKeyUpdate();
  const row = await query.executeTakeFirst();
  return row ? readBasisAccount(row) : null;
}

/** The subtypes whose suggested treatment is Roth, lower case, as suggestedTaxTreatment compares them. */
const ROTH_SUBTYPES = ACCOUNT_SUBTYPES.filter((s) => s.tax_treatment === 'roth').map((s) => s.value.toLowerCase());

/**
 * Whether account `a` may hold Roth layers, in SQL: a Roth or mixed treatment, or no treatment and
 * a subtype that suggests Roth (suggestedTaxTreatment, which never suggests mixed), not a liability.
 */
export function rothRelevantAccountSql(alias: string): RawBuilder<boolean> {
  const a = sql.ref(alias);
  return sql<boolean>`(${a}.tax_treatment IN ('roth', 'mixed') OR (${a}.tax_treatment IS NULL AND COALESCE(${a}.type, '') <> 'Liability' AND lower(trim(COALESCE(${a}.subtype, ''))) = ANY(${ROTH_SUBTYPES}::text[])))`;
}

/**
 * Whether transaction `t` can carry tax entries at all: a top-level row (not a split's part) of a
 * non-zero amount, not a balance adjustment or a starting balance. A member's or an agent's
 * entries on such a transaction always count, whatever its description says.
 */
export function basisTransactionSql(alias: string): RawBuilder<boolean> {
  const t = sql.ref(alias);
  return sql<boolean>`(${t}.parent_transaction_id IS NULL
    AND ${t}.amount <> 0
    AND ${t}.type NOT IN (${transactionType.enum['balance adjustment']}, ${transactionType.enum['starting balance']}))`;
}

/**
 * Whether transaction `t` is one to suggest for tagging (the to-tag list, the untagged count, the
 * tagger): one that can carry entries (basisTransactionSql) and isn't described as investment
 * income, a market move or a fee (NOT_BASIS_SQL_PATTERN). It only shapes what is automatic and
 * suggested; it never stops entries someone wrote on a transaction from counting.
 */
export function basisCandidateSql(alias: string): RawBuilder<boolean> {
  const t = sql.ref(alias);
  return sql<boolean>`(${basisTransactionSql(alias)}
    AND COALESCE(${t}.description, '') !~* ${NOT_BASIS_SQL_PATTERN}
    AND COALESCE(${t}.import_description, '') !~* ${NOT_BASIS_SQL_PATTERN})`;
}

/** Transaction `t` has no tax entry: what the tagger may tag (it never adds to a member's). */
export function noEntriesSql(alias: string): RawBuilder<boolean> {
  const t = sql.ref(alias);
  return sql<boolean>`NOT EXISTS (SELECT 1 FROM retirement_basis_entries e WHERE e.transaction_id = ${t}.id)`;
}

/** What of transaction `t` its entries don't say yet, in its amount's units (0 when they add up to it; a deposit saved partly split keeps the rest). */
export function remainderSql(alias: string): RawBuilder<string> {
  const t = sql.ref(alias);
  return sql<string>`(abs(${t}.amount) - abs(COALESCE((SELECT sum(e.amount) FROM retirement_basis_entries e WHERE e.transaction_id = ${t}.id), 0)))`;
}

/** Transaction `t` is untagged: its entries (none, or a part of it) say less than its amount. */
export function untaggedSql(alias: string): RawBuilder<boolean> {
  return sql<boolean>`${remainderSql(alias)} > 0`;
}

/**
 * Transaction `t` has entries that no longer fit it: its amount or sign changed since they were
 * said (an edit, a bank's new amount), so they add up to more than it, or are in the other sign.
 */
export function staleEntriesSql(alias: string): RawBuilder<boolean> {
  const t = sql.ref(alias);
  return sql<boolean>`EXISTS (SELECT 1 FROM retirement_basis_entries e WHERE e.transaction_id = ${t}.id
    GROUP BY e.transaction_id
    HAVING bool_or(sign(e.amount) <> sign(${t}.amount)) OR abs(sum(e.amount)) > abs(${t}.amount))`;
}

/**
 * The transactions lists' "retirement deposits to tag" (`basis_to_tag=true`): of an account that
 * may hold Roth layers, a transaction that can be basis and has no entry (a deposit, or a
 * withdrawal, which would leave the basis overstated), one whose entries' tax year a rule asks to
 * confirm, or one whose entries no longer fit it. The Roth layers count the same untagged deposits.
 */
export function basisToTagSql(alias: string): RawBuilder<boolean> {
  const t = sql.ref(alias);
  return sql<boolean>`(${t}.account_id IN (SELECT a.id FROM accounts a WHERE ${rothRelevantAccountSql('a')})
    AND ((${basisCandidateSql(alias)} AND ${untaggedSql(alias)})
      OR EXISTS (SELECT 1 FROM retirement_basis_entries e WHERE e.transaction_id = ${t}.id AND e.needs_confirmation)
      OR ${staleEntriesSql(alias)}))`;
}
