import { sql } from 'kysely';
import { type BasisRuleSource, type BasisSource, type EmployerContributionTreatment, type ModelTaxTreatment } from '@nuggets/shared';
import { depositParts, expectedYearly, namedSource, namesEmployer, ordinaryContribution, type PlanContributions } from './depositSplit.js';
import { getDb } from '../../db/withTenant.js';
import { centsToAmount, numericToCents } from '../../utils/money.js';
import { matchUserPatterns } from '../../utils/userRegex.js';
import { readSplit } from '../retirement/accountReading.js';
import { basisAccountsByIds, basisCandidateSql, noEntriesSql, type BasisAccount } from './basisAccounts.js';

/**
 * The bank sync's tagger: after the importer adds an account's transactions (in the sync's own
 * transaction, no network I/O), each new one of a retirement account that can be basis and has no
 * entry yet is tagged:
 *  1. by the account's first active rule that matches (priority, then id): its direction, the
 *     other account of a transfer, its description (contains, ignoring case; or a regular
 *     expression, run off the main thread with a time limit: matchUserPatterns). An entry of the
 *     whole amount, origin `rule`; a deposit dated January 1 to April 15 into an IRA under a rule
 *     that asks is given its date's year and flagged to confirm.
 *  2. else, a deposit into a workplace plan whose description says it is a contribution (an
 *     allowlist: ordinaryContribution): split into the member's part and the employer's by
 *     what the base plan says each pays in a year, the member's by their contribution split (else
 *     the account's tax split, else all pre-tax) and the employer's by its treatment
 *     (depositSplit.ts); without plan amounts, the whole by the member's split, to confirm. Origin
 *     `default_split`, unless its
 *     description reads as investment income or a fee.
 *  3. else left untagged, for a member (the to-tag list on Tasks).
 * A transaction that has an entry (a member's, an agent's, or one tagged before) is never touched.
 */

/** pg_advisory_xact_lock's class for an account's transaction entries ('RBAS'): a replace and the tagger don't interleave. */
export const BASIS_LOCK_CLASS = 0x52424153;

/** Lock the account's transaction entries to the end of the transaction (a replace, an edit, a tagging). */
export const lockAccountBasis = async (accountId: number): Promise<void> => {
  await sql`SELECT pg_advisory_xact_lock(${BASIS_LOCK_CLASS}::int, ${accountId}::int)`.execute(getDb());
};

interface Candidate {
  id: number;
  amount: string;
  type: string;
  transaction_date: string;
  description: string | null;
  import_description: string | null;
  counterpart_account_id: number | null;
}

interface RuleRow {
  id: number;
  direction: string;
  counterpart_account_id: number | null;
  match_method: string | null;
  match_text: string | null;
  result_kind: string;
  result_source: string;
  tax_year_rule: string;
}

const SOURCE_OF: Partial<Record<ModelTaxTreatment, BasisSource>> = { traditional: 'pre_tax', roth: 'roth', taxable: 'after_tax' };

/** What the base plan says of the account's deposits: the member's split by source, and the yearly amounts of each payer (null: not said). */
export interface PlanDeposits {
  memberSplit: [BasisSource, number][];
  contributions: PlanContributions | null;
  /** Where the employer's money goes (the plan's row; traditional without one), and whether the base plan has a row for the account at all. */
  employerTreatment: EmployerContributionTreatment;
  settingsFound: boolean;
}

/**
 * The base plan's row for the account: the member's contribution split (else the account's tax
 * split, else all pre-tax, or all Roth for a Roth account), and what the member and the employer
 * pay in a year (depositSplit.ts), a percent read on the owner's salary in that plan.
 */
export async function planDepositsOf(account: BasisAccount): Promise<PlanDeposits> {
  const row = await getDb()
    .selectFrom('retirement_account_settings as s')
    .innerJoin('retirement_plans as p', 'p.id', 's.plan_id')
    .innerJoin('accounts as a', 'a.id', 's.account_id')
    .leftJoin('retirement_plan_people as pp', (join) => join.onRef('pp.plan_id', '=', 's.plan_id').onRef('pp.person_id', '=', 'a.owner_person_id'))
    .select([
      's.contribution_split',
      's.annual_contribution',
      's.contribution_percent',
      's.annual_employer_contribution',
      's.employer_match_percent',
      's.employer_match_limit_percent',
      's.employer_contribution_treatment',
      'pp.annual_salary',
    ])
    .where('s.account_id', '=', account.id)
    .where('p.parent_plan_id', 'is', null)
    .orderBy('p.id')
    .executeTakeFirst();
  const split = readSplit(row?.contribution_split ?? null) ?? readSplit(account.taxSplit);
  let memberSplit: [BasisSource, number][];
  if (!split) {
    memberSplit = [[account.treatment === 'roth' ? 'roth' : 'pre_tax', 1]];
  } else {
    const bySource = new Map<BasisSource, number>();
    for (const [treatment, fraction] of Object.entries(split) as [ModelTaxTreatment, number][]) {
      const source = SOURCE_OF[treatment] ?? 'pre_tax';
      bySource.set(source, (bySource.get(source) ?? 0) + fraction);
    }
    memberSplit = [...bySource.entries()].sort((a, b) => b[1] - a[1]);
  }
  const salary = row?.annual_salary === null || row?.annual_salary === undefined ? null : numericToCents(row.annual_salary);
  return {
    memberSplit,
    contributions: row ? expectedYearly(row, salary !== null && salary > 0 ? salary : null) : null,
    employerTreatment: row?.employer_contribution_treatment === 'roth' ? 'roth' : 'traditional',
    settingsFound: row !== undefined,
  };
}

/** Whether the day is January 1 to April 15: an IRA contribution then may be for the year before. */
const beforeApril16 = (day: string): boolean => day.slice(5) <= '04-15';

/**
 * Tag the account's transactions: those of `transactionIds` (the ones a sync just added), or with
 * `'untagged'` every one it has without an entry. How many it tagged, and the entries it wrote.
 */
export async function tagTransactions(accountId: number, transactionIds: readonly number[] | 'untagged'): Promise<{ tagged: number; entries: number }> {
  const [account] = await basisAccountsByIds([accountId]);
  if (!account?.eligible) return { tagged: 0, entries: 0 };
  if (transactionIds !== 'untagged' && transactionIds.length === 0) return { tagged: 0, entries: 0 };
  const select = (ids: readonly number[] | 'untagged') => sql<Candidate>`
    SELECT t.id, t.amount, t.type, t.transaction_date::text AS transaction_date, t.description, t.import_description,
           COALESCE(t.transfer_source_account_id, (SELECT o.account_id FROM transactions o WHERE o.id = t.transfer_transaction_id)) AS counterpart_account_id
      FROM transactions t
     WHERE t.account_id = ${accountId} AND ${basisCandidateSql('t')} AND ${noEntriesSql('t')}
       ${ids === 'untagged' ? sql`` : sql`AND t.id = ANY(${[...ids]}::int[])`}
     ORDER BY t.id
  `.execute(getDb());
  // Locked first, as a replace locks it: a transaction a member tags meanwhile is left as they said.
  await lockAccountBasis(accountId);
  const candidates = await select(transactionIds);
  if (candidates.rows.length === 0) return { tagged: 0, entries: 0 };
  const rules: RuleRow[] = await getDb()
    .selectFrom('retirement_basis_rules')
    .select(['id', 'direction', 'counterpart_account_id', 'match_method', 'match_text', 'result_kind', 'result_source', 'tax_year_rule'])
    .where('account_id', '=', accountId)
    .where('is_active', '=', true)
    .orderBy('priority')
    .orderBy('id')
    .execute();
  let plan: PlanDeposits | null = null;
  const values: {
    account_id: number;
    transaction_id: number;
    entry_date: string;
    kind: string;
    source: string;
    tax_year: number;
    amount: string;
    origin: string;
    rule_id: number | null;
    needs_confirmation: boolean;
  }[] = [];
  let tagged = 0;
  for (const tx of candidates.rows) {
    const cents = numericToCents(tx.amount);
    const direction = cents > 0 ? 'in' : 'out';
    const subject = tx.description ?? tx.import_description ?? '';
    const year = Number(tx.transaction_date.slice(0, 4));
    const rule = await firstMatch(rules, direction, tx.counterpart_account_id, subject);
    const base = { account_id: accountId, transaction_id: tx.id, entry_date: tx.transaction_date, tax_year: year };
    if (rule) {
      // Only an IRA contribution may count for the year before (until the filing deadline).
      const ask = rule.tax_year_rule === 'ask_if_before_april_15' && rule.result_kind === 'contribution' && !account.workplace && beforeApril16(tx.transaction_date);
      let parts: [BasisSource, number][] = [[rule.result_source as Exclude<BasisRuleSource, 'plan_split'>, cents]];
      let confirm = ask;
      if (rule.result_source === 'plan_split') {
        plan ??= await planDepositsOf(account);
        const split = depositParts(cents, plan.memberSplit, plan.contributions);
        parts = split.parts;
        confirm = confirm || split.confirm;
      }
      for (const [source, share] of parts) {
        values.push({ ...base, kind: rule.result_kind, source, amount: centsToAmount(share), origin: 'rule', rule_id: rule.id, needs_confirmation: confirm });
      }
      tagged += 1;
      continue;
    }
    if (direction === 'in' && account.workplace && ordinaryContribution(tx)) {
      plan ??= await planDepositsOf(account);
      // A description that names its source (Roth, pre-tax, after-tax, the employer's) is that
      // source whole; the employer's asked about when the plan doesn't say where its money goes.
      const named = namedSource([tx.description, tx.import_description], plan.employerTreatment);
      const split = named
        ? { parts: [[named, cents]] as [BasisSource, number][], confirm: !plan.settingsFound && namesEmployer([tx.description, tx.import_description]) }
        : depositParts(cents, plan.memberSplit, plan.contributions);
      for (const [source, share] of split.parts) {
        values.push({ ...base, kind: 'contribution', source, amount: centsToAmount(share), origin: 'default_split', rule_id: null, needs_confirmation: split.confirm });
      }
      tagged += 1;
    }
  }
  if (values.length > 0) await getDb().insertInto('retirement_basis_entries').values(values).execute();
  return { tagged, entries: values.length };
}

/** The first rule (in order) that matches the transaction. A regex that fails or runs out of time doesn't match. */
async function firstMatch(rules: readonly RuleRow[], direction: string, counterpart: number | null, subject: string): Promise<RuleRow | null> {
  for (const rule of rules) {
    if (rule.direction !== direction) continue;
    if (rule.counterpart_account_id !== null && rule.counterpart_account_id !== counterpart) continue;
    if (rule.match_method === 'contains' && rule.match_text !== null) {
      if (!subject.toLowerCase().includes(rule.match_text.toLowerCase())) continue;
    } else if (rule.match_method === 'regex' && rule.match_text !== null) {
      const [outcome] = await matchUserPatterns([rule.match_text], subject);
      if (outcome !== true) continue;
    }
    return rule;
  }
  return null;
}
