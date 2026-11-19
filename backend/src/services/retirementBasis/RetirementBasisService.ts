import { sql } from 'kysely';
import {
  BASIS_MAX_RULES_PER_ACCOUNT,
  BASIS_UNTAGGED_SHOWN,
  basisEntryKind,
  basisRuleProblem,
  transactionType,
  type BasisApplyRulesAnswer,
  type BasisConversionBody,
  type BasisEntry,
  type BasisEntryCreateBody,
  type BasisEntryKind,
  type BasisEntryUpdateBody,
  type BasisMatchMethod,
  type BasisOpeningBody,
  type BasisOrigin,
  type BasisRule,
  type BasisRuleCreateBody,
  type BasisRuleDirection,
  type BasisRuleKind,
  type BasisRuleSource,
  type BasisRuleUpdateBody,
  type BasisSource,
  type BasisTaxYearRule,
  type BasisTransactionEntriesBody,
  type RetirementBasisAnswer,
  type TransactionBasisAnswer,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { centsToAmount, numericToCents, toCents } from '../../utils/money.js';
import { basisAccountByUuid, basisAccountsByIds, basisCandidateSql, remainderSql, staleEntriesSql, untaggedSql, type BasisAccount } from './basisAccounts.js';
import { rothLayers } from './layers.js';
import { refuseBasisBelowZero, refuseBeforeOpening, type CheckEntry } from './basisCheck.js';
import { lockAccountBasis, tagTransactions } from './tagger.js';
import {
  basisAccountNotFound,
  basisEntryNotFound,
  basisOverTransaction,
  basisRuleLimit,
  basisRuleNotFound,
  basisTransactionNotFound,
  invalidBasisEntry,
  invalidBasisRule,
  notBasisTransaction,
  notRetirementAccount,
} from './RetirementBasisError.js';

/**
 * What a retirement account's money counts as for tax (retirement_basis_entries, _rules): the
 * account's basis answer, a transaction's entries, entries without one (an opening basis, a
 * correction, a conversion inside the account), and the rules the bank sync tags by. Every query
 * runs on getDb() (the request's ledger, under RLS). Nothing here writes a transaction or a budget
 * event, so a closed budget period doesn't stop it.
 *
 * The checks, which the database's CHECKs leave to the service: an account's entries are a
 * retirement account's; a transaction's entries are of its own account and its date, each in its
 * sign (a deposit's a contribution, conversion or rollover; a withdrawal's a distribution), adding
 * up to at most its amount; an entry without a transaction is an opening basis, a correction, or a
 * conversion or rollover inside the account, a conversion's Roth side above 0 and the side it came
 * from below.
 */

/** Who writes: the user, and whether through an agent's token (origin `agent`) or a member's session. */
export interface BasisActor {
  userId: number;
  origin: Extract<BasisOrigin, 'member' | 'agent'>;
}

const ENTRY_SELECT = sql`
  SELECT e.uuid, a.uuid AS account_uuid, t.uuid AS transaction_uuid, t.description AS transaction_description, t.amount::text AS transaction_amount,
         COALESCE(t.transaction_date, e.entry_date)::text AS entry_date, e.kind, e.source, e.tax_year, e.amount::text AS amount,
         e.taxable_amount::text AS taxable_amount, e.origin, r.uuid AS rule_uuid, r.name AS rule_name,
         e.needs_confirmation, e.opening, (t.id IS NOT NULL AND ${staleEntriesSql('t')}) AS stale, e.notes, e.created_at, e.updated_at
    FROM retirement_basis_entries e
    JOIN accounts a ON a.id = e.account_id
    LEFT JOIN transactions t ON t.id = e.transaction_id
    LEFT JOIN retirement_basis_rules r ON r.id = e.rule_id`;

interface EntryRow extends Omit<BasisEntry, 'created_at' | 'updated_at' | 'kind' | 'source' | 'origin'> {
  kind: string;
  source: string;
  origin: string;
  created_at: Date;
  updated_at: Date;
}

const entryAnswer = (row: EntryRow): BasisEntry => ({
  ...row,
  kind: row.kind as BasisEntryKind,
  source: row.source as BasisSource,
  origin: row.origin as BasisOrigin,
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

const RULE_SELECT = sql`
  SELECT r.uuid, a.uuid AS account_uuid, r.name, r.priority, r.is_active, r.direction, c.uuid AS counterpart_account_uuid, c.name AS counterpart_account_name,
         r.match_method, r.match_text, r.result_kind, r.result_source, r.tax_year_rule, r.created_at, r.updated_at
    FROM retirement_basis_rules r
    JOIN accounts a ON a.id = r.account_id
    LEFT JOIN accounts c ON c.id = r.counterpart_account_id`;

interface RuleRow extends Omit<BasisRule, 'created_at' | 'updated_at' | 'direction' | 'match_method' | 'result_kind' | 'result_source' | 'tax_year_rule'> {
  direction: string;
  match_method: string | null;
  result_kind: string;
  result_source: string;
  tax_year_rule: string;
  created_at: Date;
  updated_at: Date;
}

const ruleAnswer = (row: RuleRow): BasisRule => ({
  ...row,
  direction: row.direction as BasisRuleDirection,
  match_method: row.match_method as BasisMatchMethod | null,
  result_kind: row.result_kind as BasisRuleKind,
  result_source: row.result_source as BasisRuleSource,
  tax_year_rule: row.tax_year_rule as BasisTaxYearRule,
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

async function entriesWhere(condition: ReturnType<typeof sql>): Promise<BasisEntry[]> {
  const result = await sql<EntryRow>`${ENTRY_SELECT} WHERE ${condition} ORDER BY e.entry_date DESC, e.id DESC`.execute(getDb());
  return result.rows.map(entryAnswer);
}

async function entryByUuid(uuid: string): Promise<BasisEntry> {
  const [entry] = await entriesWhere(sql`e.uuid = ${uuid}`);
  if (!entry) throw basisEntryNotFound();
  return entry;
}

async function ruleByUuid(uuid: string): Promise<BasisRule> {
  const result = await sql<RuleRow>`${RULE_SELECT} WHERE r.uuid = ${uuid}`.execute(getDb());
  const row = result.rows[0];
  if (!row) throw basisRuleNotFound();
  return ruleAnswer(row);
}

/** The account, a retirement one, or the refusal. */
async function eligibleAccount(uuid: string, lock = false): Promise<BasisAccount> {
  const account = await basisAccountByUuid(uuid, lock);
  if (!account) throw basisAccountNotFound();
  if (!account.eligible) throw notRetirementAccount();
  return account;
}

/** An amount a body sent, in cents (toCents: at most 2 decimals, within DECIMAL(12,2)), else 400 naming the field. */
function centsOf(value: unknown, field: string): number {
  const cents = toCents(value);
  if (cents === null) throw invalidBasisEntry(field, `${field} must be an amount with at most 2 decimals`);
  return cents;
}

/** GET …/accounts/:accountUuid: the account, its layers today, its entries and its rules. */
export async function accountBasis(accountUuid: string): Promise<RetirementBasisAnswer> {
  const account = await basisAccountByUuid(accountUuid);
  if (!account) throw basisAccountNotFound();
  const today = await appToday();
  const layers = (await rothLayers([account.id], today)).get(account.id);
  if (!layers) throw basisAccountNotFound();
  const entries = await entriesWhere(sql`e.account_id = ${account.id}`);
  const rules = await sql<RuleRow>`${RULE_SELECT} WHERE r.account_id = ${account.id} ORDER BY r.priority, r.id`.execute(getDb());
  // The untagged transactions the layers count, newest first: what of each isn't said, and the other account of a transfer.
  const untagged = account.rothRelevant
    ? await sql<{ transaction_uuid: string; transaction_date: string; amount: string; from_account_name: string | null }>`
        SELECT t.uuid AS transaction_uuid, t.transaction_date::text AS transaction_date, (sign(t.amount) * ${remainderSql('t')})::text AS amount, f.name AS from_account_name
          FROM transactions t
          LEFT JOIN transactions o ON o.id = t.transfer_transaction_id
          LEFT JOIN accounts f ON f.id = COALESCE(t.transfer_source_account_id, o.account_id)
         WHERE t.account_id = ${account.id} AND t.transaction_date <= ${today} AND ${basisCandidateSql('t')} AND ${untaggedSql('t')}
         ORDER BY t.transaction_date DESC, t.id DESC
         LIMIT ${BASIS_UNTAGGED_SHOWN}
      `.execute(getDb())
    : { rows: [] };
  return {
    account: { uuid: account.uuid, name: account.name, tax_treatment: account.treatment, workplace: account.workplace },
    as_of: today,
    layers,
    untagged_transactions: untagged.rows.map((r) => ({ ...r, amount: centsToAmount(numericToCents(r.amount)) })),
    entries,
    rules: rules.rows.map(ruleAnswer),
  };
}

/**
 * A conversion's Roth side's taxable part, checked: 0 to its amount, only on a conversion's Roth
 * side; null (all of it) when not given.
 */
function taxableOf(value: unknown, field: string, kind: string, source: string, cents: number): string | null {
  if (value === undefined || value === null) return null;
  if (kind !== 'conversion' || source !== 'roth') throw invalidBasisEntry(field, 'Only a conversion’s Roth side has a taxable part.');
  const taxable = centsOf(value, field);
  if (taxable < 0 || taxable > cents) throw invalidBasisEntry(field, 'A conversion’s taxable part is from 0 to its amount.');
  // All of it is stored as null: one way to say it, which follows the amount when it changes.
  return taxable === cents ? null : centsToAmount(taxable);
}

/** A day after the household's today can't be as-of: an opening basis is of what is already there. */
async function refuseFuture(day: string, field: string): Promise<void> {
  if (day > (await appToday())) throw invalidBasisEntry(field, 'An opening basis is as of today or before.');
}

/** The sign rules of an entry without a transaction. */
function checkStandalone(kind: BasisEntryKind, source: BasisSource, cents: number): void {
  if (cents === 0) throw invalidBasisEntry('amount', 'amount can’t be 0');
  if ((kind === 'opening' || kind === 'rollover_in') && cents < 0) throw invalidBasisEntry('amount', 'An opening basis or a rollover in is above 0.');
  if (kind === 'conversion' && source === 'roth' && cents < 0) throw invalidBasisEntry('amount', 'A conversion’s Roth side is above 0.');
  if (kind === 'conversion' && source !== 'roth' && cents > 0) throw invalidBasisEntry('amount', 'A conversion’s pre-tax (or after-tax) side is below 0: the money left it.');
}

/** POST …/accounts/:accountUuid/entries: an entry without a transaction. */
export async function createEntry(accountUuid: string, body: BasisEntryCreateBody, actor: BasisActor): Promise<BasisEntry> {
  const account = await eligibleAccount(accountUuid, true);
  const cents = centsOf(body.amount, 'amount');
  checkStandalone(body.kind, body.source, cents);
  // An opening entry is the opening basis, however it comes (the MCP tool sends one this way): it
  // counts as one, and setting the opening basis replaces it.
  const opening = body.kind === basisEntryKind.enum.opening;
  if (opening) await refuseFuture(body.entry_date, 'entry_date');
  if (body.kind === basisEntryKind.enum.correction) await refuseBeforeOpening(account.id, body.source, body.entry_date);
  const added: CheckEntry = {
    id: null,
    transaction_id: null,
    entry_date: body.entry_date,
    kind: body.kind,
    source: body.source,
    tax_year: body.tax_year,
    cents,
    taxable_cents: null,
    needs_confirmation: false,
    opening,
  };
  await refuseBasisBelowZero(account.id, (entries) => [...entries, added]);
  const row = await getDb()
    .insertInto('retirement_basis_entries')
    .values({
      account_id: account.id,
      entry_date: body.entry_date,
      kind: body.kind,
      source: body.source,
      tax_year: body.tax_year,
      amount: centsToAmount(cents),
      taxable_amount: taxableOf(body.taxable_amount, 'taxable_amount', body.kind, body.source, cents),
      opening,
      origin: actor.origin,
      notes: body.notes ?? null,
      created_by_user_id: actor.userId,
      updated_by_user_id: actor.userId,
    })
    .returning('uuid')
    .executeTakeFirstOrThrow();
  return entryByUuid(row.uuid);
}

/** The transaction's row for its entries, locked against another replace: or the refusals. */
async function basisTransaction(transactionUuid: string, lock: boolean) {
  const tx = await getDb()
    .selectFrom('transactions as t')
    .innerJoin('accounts as a', 'a.id', 't.account_id')
    .select(['t.id', 't.uuid', 't.account_id', 't.amount', 't.transaction_date', 't.type', 't.parent_transaction_id', 'a.uuid as account_uuid', 'a.name as account_name'])
    .where('t.uuid', '=', transactionUuid)
    .executeTakeFirst();
  if (!tx) throw basisTransactionNotFound();
  if (lock) {
    await lockAccountBasis(tx.account_id);
    // Its amount, sign and type held to the end of the replace, so the checks are of what it is.
    const held = await getDb().selectFrom('transactions').select(['amount', 'type', 'transaction_date', 'parent_transaction_id']).where('id', '=', tx.id).forShare().executeTakeFirst();
    if (!held) throw basisTransactionNotFound();
    Object.assign(tx, held);
  }
  const [account] = await basisAccountsByIds([tx.account_id]);
  const cents = numericToCents(tx.amount);
  const reason =
    tx.parent_transaction_id !== null
      ? 'This is a part of a split transaction: record the tax source on the transaction it is split from.'
      : tx.type === transactionType.enum['balance adjustment'] || tx.type === transactionType.enum['starting balance']
        ? 'A balance adjustment or a starting balance isn’t money put in or taken out, so it has no tax source. Record an opening basis on the account instead.'
        : cents === 0
          ? 'A transaction of 0 has nothing to record.'
          : null;
  return { tx, account, cents, reason };
}

/** GET …/transactions/:transactionUuid: the transaction's entries, and whether it takes any. */
export async function transactionBasis(transactionUuid: string): Promise<TransactionBasisAnswer> {
  const { tx, account, cents, reason } = await basisTransaction(transactionUuid, false);
  const entries = await entriesWhere(sql`e.transaction_id = ${tx.id}`);
  // The rule that filled it in, while every entry is still the rule's own.
  const ruleUuid = entries.length > 0 && entries.every((e) => e.origin === 'rule' && e.rule_uuid === entries[0]?.rule_uuid) ? (entries[0]?.rule_uuid ?? null) : null;
  const ruleOf = ruleUuid ? await ruleByUuid(ruleUuid) : null;
  return {
    transaction_uuid: tx.uuid,
    account_uuid: tx.account_uuid,
    account_name: tx.account_name,
    eligible: account?.eligible ?? false,
    ineligible_reason: account?.eligible ? reason : 'This account isn’t a retirement account.',
    workplace: account?.workplace ?? false,
    amount: centsToAmount(cents),
    transaction_date: tx.transaction_date,
    entries,
    rule: ruleOf,
  };
}

/** PUT …/transactions/:transactionUuid: replace the transaction's entries with these (checked whole). */
export async function putTransactionEntries(transactionUuid: string, body: BasisTransactionEntriesBody, actor: BasisActor): Promise<TransactionBasisAnswer> {
  const { tx, account, cents, reason } = await basisTransaction(transactionUuid, true);
  if (!account?.eligible) throw notRetirementAccount();
  if (reason) throw notBasisTransaction(reason);
  let total = 0;
  const rows = body.entries.map((entry, i) => {
    const amount = centsOf(entry.amount, `entries[${i}].amount`);
    if (amount === 0) throw invalidBasisEntry(`entries[${i}].amount`, 'An entry’s amount can’t be 0.');
    if (Math.sign(amount) !== Math.sign(cents)) {
      throw invalidBasisEntry(`entries[${i}].amount`, cents > 0 ? 'This is a deposit: each part of it is above 0.' : 'This is a withdrawal: each part of it is below 0.');
    }
    if ((entry.kind === 'distribution') !== (cents < 0)) {
      throw invalidBasisEntry(`entries[${i}].kind`, cents > 0 ? 'A deposit is a contribution, a conversion or a rollover in.' : 'A withdrawal is a distribution.');
    }
    total += amount;
    return {
      account_id: tx.account_id,
      transaction_id: tx.id,
      entry_date: tx.transaction_date,
      kind: entry.kind,
      source: entry.source,
      tax_year: entry.tax_year,
      amount: centsToAmount(amount),
      taxable_amount: taxableOf(entry.taxable_amount, `entries[${i}].taxable_amount`, entry.kind, entry.source, amount),
      origin: actor.origin,
      notes: entry.notes ?? null,
      created_by_user_id: actor.userId,
      updated_by_user_id: actor.userId,
    };
  });
  if (Math.abs(total) > Math.abs(cents)) throw basisOverTransaction(total, cents);
  // The layers with the transaction's entries replaced: taking a deposit's entries away can take a later correction below zero.
  await refuseBasisBelowZero(tx.account_id, (entries) => [
    ...entries.filter((e) => e.transaction_id !== tx.id),
    ...rows.map(
      (row): CheckEntry => ({
        id: null,
        transaction_id: tx.id,
        entry_date: tx.transaction_date,
        kind: row.kind,
        source: row.source,
        tax_year: row.tax_year,
        cents: numericToCents(row.amount),
        taxable_cents: null,
        needs_confirmation: false,
        opening: false,
      }),
    ),
  ]);
  await getDb().deleteFrom('retirement_basis_entries').where('transaction_id', '=', tx.id).execute();
  if (rows.length > 0) await getDb().insertInto('retirement_basis_entries').values(rows).execute();
  return transactionBasis(transactionUuid);
}

/** PATCH …/entries/:uuid. A transaction's entry stays within the transaction (its sign, its sum); it becomes the writer's (origin). */
export async function updateEntry(uuid: string, body: BasisEntryUpdateBody, actor: BasisActor): Promise<BasisEntry> {
  const found = await getDb()
    .selectFrom('retirement_basis_entries')
    .select(['id', 'account_id', 'transaction_id', 'kind', 'source', 'amount', 'taxable_amount', 'entry_date'])
    .where('uuid', '=', uuid)
    .executeTakeFirst();
  if (!found) throw basisEntryNotFound();
  const before = numericToCents(found.amount);
  let cents = before;
  if (body.amount !== undefined) cents = centsOf(body.amount, 'amount');
  const source = (body.source ?? found.source) as BasisSource;
  // An entry keeps its kind, so its sign stays: money in can't become money out by an edit (a
  // contribution with a negative amount); the transaction is tagged again on its Tax source instead.
  if (cents !== 0 && Math.sign(cents) !== Math.sign(before)) {
    throw invalidBasisEntry('amount', 'That would turn money in into money out (or back), which this entry’s kind can’t be: tag the transaction again on its Tax source instead.');
  }
  const taxable = taxableAfterEdit(found, body, source, cents);
  if (found.transaction_id !== null) {
    if (body.entry_date !== undefined) throw invalidBasisEntry('entry_date', 'A transaction’s entry is dated as the transaction is.');
    await lockAccountBasis(found.account_id);
    // Its amount held to the end of the edit, as a replace holds it.
    const tx = await getDb().selectFrom('transactions').select('amount').where('id', '=', found.transaction_id).forShare().executeTakeFirstOrThrow();
    const txCents = numericToCents(tx.amount);
    // An entry whose transaction changed since (stale) can still take a note, a source or a year;
    // a change of its amount must leave the entries fitting, or at least nearer to it. One whose
    // transaction's sign flipped is tagged again on the transaction (its kind no longer fits).
    if (cents === 0) throw invalidBasisEntry('amount', 'An entry’s amount can’t be 0.');
    if (cents !== before && Math.sign(cents) !== Math.sign(txCents)) {
      throw invalidBasisEntry('amount', 'The transaction is now money the other way: tag it again on its Tax source, which gives each part a kind that fits.');
    }
    const others = await getDb()
      .selectFrom('retirement_basis_entries')
      .select(sql<string>`COALESCE(sum(amount), 0)::text`.as('total'))
      .where('transaction_id', '=', found.transaction_id)
      .where('id', '<>', found.id)
      .executeTakeFirstOrThrow();
    const total = numericToCents(others.total) + cents;
    const totalBefore = numericToCents(others.total) + before;
    if (cents !== before && Math.abs(total) > Math.abs(txCents) && Math.abs(total) >= Math.abs(totalBefore)) throw basisOverTransaction(total, txCents);
  } else {
    checkStandalone(found.kind as BasisEntryKind, source, cents);
    if (found.kind === basisEntryKind.enum.correction && body.entry_date !== undefined) await refuseBeforeOpening(found.account_id, source, body.entry_date);
  }
  // The layers with the edit made: lowering a deposit's entry can take a later correction below zero.
  await refuseBasisBelowZero(found.account_id, (entries) =>
    entries.map((e) => (e.id === found.id ? { ...e, cents, source, ...(body.entry_date !== undefined ? { entry_date: body.entry_date } : {}) } : e)),
  );
  await getDb()
    .updateTable('retirement_basis_entries')
    .set({
      ...(body.source !== undefined && { source: body.source }),
      ...(body.tax_year !== undefined && { tax_year: body.tax_year }),
      ...(body.amount !== undefined && { amount: centsToAmount(cents) }),
      taxable_amount: taxable,
      ...(body.entry_date !== undefined && { entry_date: body.entry_date }),
      ...(body.notes !== undefined && { notes: body.notes }),
      needs_confirmation: false,
      origin: actor.origin,
      rule_id: null,
      updated_by_user_id: actor.userId,
    })
    .where('id', '=', found.id)
    .execute();
  return entryByUuid(uuid);
}

/**
 * A conversion's Roth side's taxable part after an edit: the one sent (0 to the amount); else, with
 * the amount changed, the stored one if it still fits, the new amount if it was all of it (or
 * unsaid: null stays null), and a refusal if it no longer fits. Any other entry has none.
 */
function taxableAfterEdit(
  found: { kind: string; source: string; amount: string; taxable_amount: string | null },
  body: BasisEntryUpdateBody,
  source: string,
  cents: number,
): string | null {
  const conversionRoth = found.kind === basisEntryKind.enum.conversion && source === 'roth';
  if (body.taxable_amount !== undefined) {
    if (body.taxable_amount === null) return null;
    return taxableOf(body.taxable_amount, 'taxable_amount', found.kind, source, cents);
  }
  if (!conversionRoth || found.taxable_amount === null) return null;
  const stored = numericToCents(found.taxable_amount);
  // All of it (stored before it was kept as null) follows the amount up or down; a part stays while it fits.
  if (stored === numericToCents(found.amount)) return null;
  if (stored <= cents) return stored === cents ? null : centsToAmount(stored);
  throw invalidBasisEntry('taxable_amount', 'The conversion’s taxable part would be more than its amount: send the taxable part with the new amount.');
}

/** DELETE …/entries/:uuid. */
export async function deleteEntry(uuid: string): Promise<void> {
  const found = await getDb().selectFrom('retirement_basis_entries').select(['id', 'account_id']).where('uuid', '=', uuid).executeTakeFirst();
  if (!found) throw basisEntryNotFound();
  // The layers without it: a deposit's entry can hold up a later correction.
  await refuseBasisBelowZero(found.account_id, (entries) => entries.filter((e) => e.id !== found.id));
  await getDb().deleteFrom('retirement_basis_entries').where('id', '=', found.id).execute();
}

/** POST …/accounts/:accountUuid/conversions: a conversion inside the account, its two sides (no transaction). */
export async function recordConversion(accountUuid: string, body: BasisConversionBody, actor: BasisActor): Promise<BasisEntry[]> {
  const account = await eligibleAccount(accountUuid);
  const cents = centsOf(body.amount, 'amount');
  if (cents <= 0) throw invalidBasisEntry('amount', 'A conversion’s amount is above 0.');
  // After-tax money converted (a backdoor Roth) was never taxable, so none of it owes the 10%;
  // pre-tax money all of it, unless the body says how much.
  const fromSource = body.from_source ?? 'pre_tax';
  const taxable =
    body.taxable_amount !== undefined ? taxableOf(body.taxable_amount, 'taxable_amount', 'conversion', 'roth', cents) : fromSource === 'after_tax' ? centsToAmount(0) : null;
  const base = {
    account_id: account.id,
    entry_date: body.entry_date,
    kind: 'conversion',
    tax_year: body.tax_year,
    origin: actor.origin,
    notes: body.notes ?? null,
    created_by_user_id: actor.userId,
    updated_by_user_id: actor.userId,
  };
  const rows = await getDb()
    .insertInto('retirement_basis_entries')
    .values([
      { ...base, source: fromSource, amount: centsToAmount(-cents) },
      { ...base, source: 'roth', amount: centsToAmount(cents), taxable_amount: taxable },
    ])
    .returning('id')
    .execute();
  return entriesWhere(sql`e.id = ANY(${rows.map((r) => r.id)}::int[])`);
}

/** PUT …/accounts/:accountUuid/opening: replace the account's opening basis, and set its first Roth year. */
export async function putOpening(accountUuid: string, body: BasisOpeningBody, actor: BasisActor): Promise<RetirementBasisAnswer> {
  const account = await eligibleAccount(accountUuid, true);
  await refuseFuture(body.as_of, 'as_of');
  const year = Number(body.as_of.slice(0, 4));
  const contributions = centsOf(body.roth_contributions, 'roth_contributions');
  const afterTax = body.after_tax_basis === undefined ? 0 : centsOf(body.after_tax_basis, 'after_tax_basis');
  if (contributions < 0) throw invalidBasisEntry('roth_contributions', 'roth_contributions can’t be below 0.');
  if (afterTax < 0) throw invalidBasisEntry('after_tax_basis', 'after_tax_basis can’t be below 0.');
  const base = { account_id: account.id, entry_date: body.as_of, opening: true, origin: actor.origin, created_by_user_id: actor.userId, updated_by_user_id: actor.userId };
  const rows: (typeof base & { kind: string; source: string; tax_year: number; amount: string; taxable_amount?: string | null })[] = [];
  if (contributions > 0) rows.push({ ...base, kind: 'opening', source: 'roth', tax_year: year, amount: centsToAmount(contributions) });
  if (afterTax > 0) rows.push({ ...base, kind: 'opening', source: 'after_tax', tax_year: year, amount: centsToAmount(afterTax) });
  body.conversions.forEach((conversion, i) => {
    const cents = centsOf(conversion.amount, `conversions[${i}].amount`);
    if (cents <= 0) throw invalidBasisEntry(`conversions[${i}].amount`, 'A conversion’s amount is above 0.');
    if (conversion.tax_year > year) throw invalidBasisEntry(`conversions[${i}].tax_year`, 'A conversion of the opening basis is of its year or before.');
    rows.push({
      ...base,
      kind: 'conversion',
      source: 'roth',
      tax_year: conversion.tax_year,
      amount: centsToAmount(cents),
      taxable_amount: taxableOf(conversion.taxable_amount, `conversions[${i}].taxable_amount`, 'conversion', 'roth', cents),
    });
  });
  if (body.first_tax_year !== null && body.first_tax_year > year) throw invalidBasisEntry('first_tax_year', 'The first Roth contribution’s year is the opening basis’s year or before.');
  // The layers with the opening replaced: a smaller opening can take a later correction below zero.
  await refuseBasisBelowZero(account.id, (entries) => [
    ...entries.filter((e) => !e.opening),
    ...rows.map(
      (row): CheckEntry => ({
        id: null,
        transaction_id: null,
        entry_date: row.entry_date,
        kind: row.kind,
        source: row.source,
        tax_year: row.tax_year,
        cents: numericToCents(row.amount),
        taxable_cents: null,
        needs_confirmation: false,
        opening: true,
      }),
    ),
  ]);
  await getDb().deleteFrom('retirement_basis_entries').where('account_id', '=', account.id).where('opening', '=', true).execute();
  if (rows.length > 0) await getDb().insertInto('retirement_basis_entries').values(rows).execute();
  if (body.first_tax_year !== account.rothFirstTaxYear) {
    await getDb()
      .updateTable('accounts')
      .set({ roth_first_tax_year: body.first_tax_year, retirement_facts_updated_by_user_id: actor.userId, retirement_facts_updated_at: sql<Date>`now()` })
      .where('id', '=', account.id)
      .execute();
  }
  return accountBasis(accountUuid);
}

/** A counterpart account's id: one of the ledger's, not the account itself. */
async function counterpartId(uuid: string | null | undefined, accountId: number): Promise<number | null> {
  if (uuid === null || uuid === undefined) return null;
  const row = await getDb().selectFrom('accounts').select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!row) throw invalidBasisRule('counterpart_account_uuid', 'counterpart_account_uuid must be one of this tenant’s accounts.');
  if (row.id === accountId) throw invalidBasisRule('counterpart_account_uuid', 'The other account of a transfer is another account than this one.');
  return row.id;
}

/** POST …/accounts/:accountUuid/rules. */
export async function createRule(accountUuid: string, body: BasisRuleCreateBody, actor: BasisActor): Promise<BasisRule> {
  const account = await eligibleAccount(accountUuid, true);
  const count = await getDb().selectFrom('retirement_basis_rules').select(sql<string>`count(*)::text`.as('n')).where('account_id', '=', account.id).executeTakeFirstOrThrow();
  if (Number(count.n) >= BASIS_MAX_RULES_PER_ACCOUNT) throw basisRuleLimit(BASIS_MAX_RULES_PER_ACCOUNT);
  const row = await getDb()
    .insertInto('retirement_basis_rules')
    .values({
      account_id: account.id,
      name: body.name,
      priority: body.priority ?? 0,
      is_active: body.is_active ?? true,
      direction: body.direction,
      counterpart_account_id: await counterpartId(body.counterpart_account_uuid, account.id),
      match_method: body.match_method ?? null,
      match_text: body.match_text ?? null,
      result_kind: body.result_kind,
      result_source: body.result_source,
      tax_year_rule: body.tax_year_rule ?? 'date_year',
      created_by_user_id: actor.userId,
      updated_by_user_id: actor.userId,
    })
    .returning('uuid')
    .executeTakeFirstOrThrow();
  return ruleByUuid(row.uuid);
}

/** PATCH …/rules/:uuid: the rule as changed is checked whole. */
export async function updateRule(uuid: string, body: BasisRuleUpdateBody, actor: BasisActor): Promise<BasisRule> {
  const found = await getDb().selectFrom('retirement_basis_rules').selectAll().where('uuid', '=', uuid).forNoKeyUpdate().executeTakeFirst();
  if (!found) throw basisRuleNotFound();
  const merged = {
    direction: (body.direction ?? found.direction) as BasisRuleDirection,
    result_kind: (body.result_kind ?? found.result_kind) as BasisRuleKind,
    match_method: (body.match_method === undefined ? found.match_method : body.match_method) as BasisMatchMethod | null,
    match_text: body.match_text === undefined ? found.match_text : body.match_text,
    result_source: (body.result_source ?? found.result_source) as BasisRuleSource,
  };
  const problem = basisRuleProblem(merged);
  if (problem) throw invalidBasisRule(problem.field, problem.message);
  await getDb()
    .updateTable('retirement_basis_rules')
    .set({
      ...(body.name !== undefined && { name: body.name }),
      ...(body.priority !== undefined && { priority: body.priority }),
      ...(body.is_active !== undefined && { is_active: body.is_active }),
      ...(body.tax_year_rule !== undefined && { tax_year_rule: body.tax_year_rule }),
      ...(body.counterpart_account_uuid !== undefined && { counterpart_account_id: await counterpartId(body.counterpart_account_uuid, found.account_id) }),
      direction: merged.direction,
      result_kind: merged.result_kind,
      match_method: merged.match_method,
      match_text: merged.match_text,
      result_source: merged.result_source,
      updated_by_user_id: actor.userId,
    })
    .where('id', '=', found.id)
    .execute();
  return ruleByUuid(uuid);
}

/** DELETE …/rules/:uuid. The entries it made stay, no longer naming it. */
export async function deleteRule(uuid: string): Promise<void> {
  const deleted = await getDb().deleteFrom('retirement_basis_rules').where('uuid', '=', uuid).returning('id').executeTakeFirst();
  if (!deleted) throw basisRuleNotFound();
}

/** POST …/accounts/:accountUuid/apply-rules: tag the account's untagged transactions by its rules (and the plan's split), as a sync tags new ones. */
export async function applyRules(accountUuid: string): Promise<BasisApplyRulesAnswer> {
  const account = await eligibleAccount(accountUuid, true);
  return tagTransactions(account.id, 'untagged');
}
