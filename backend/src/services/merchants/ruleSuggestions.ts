import { sql } from 'kysely';
import type { z } from 'zod';
import type { CountedMerchantRuleMethod, merchantRuleMatchCountSchema } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { oneRow } from '../../utils/present.js';
import { merchantRuleCondition } from '../merchantRuleMatch.js';
import { autoCreatedMerchantIds } from './autoCreatedMerchants.js';
import { merchantNotFoundBrief } from './MerchantError.js';
import { merchantIdOf } from './MerchantService.js';
import { nameWords, proposedMethod, resemblingRun } from './payeeText.js';

/**
 * Merchant rules suggested before they are saved, and what a rule would match.
 *
 * Counted among the ledger's imported transactions (`is_import`, not a split's part) dated in
 * the last twelve months of the household's calendar, by the bank text the import matched rules
 * against (its payee, else its description as the bank sent it, each trimmed: MerchantMatcher)
 * and the import's own conditions (merchantRuleCondition), so a count is what that rule matches
 * there. Not regex rules: the import runs them in JavaScript, which the database can't count. Each count
 * says apart the transactions without a merchant (what the rule would give the merchant), the
 * merchant's own, those under merchants the import created and nobody touched
 * (autoCreatedMerchants.ts: the rule may take them, and merge those merchants away,
 * takeRuleMatches.ts), and other merchants' (which it would also match: shown, never taken).
 *
 * A suggestion starts from the newest transactions without a merchant or under an auto-created
 * one (at most {@link RULE_SUGGESTION_LIMITS}.scan), keeps those whose bank text has words that stand for
 * the merchant's name or its rules' words (payeeText.ts), groups them by those words, and
 * proposes for each group the words as the bank wrote them, which the database then counts.
 * Everything runs under RLS on the request's transaction.
 */
export const RULE_SUGGESTION_LIMITS = {
  /** How many transactions without a merchant (or under an auto-created one) a suggestion reads. */
  scan: 2000,
  /** How many groups of them are counted. */
  candidates: 8,
  /** How many suggestions are answered. */
  suggestions: 5,
  /** Example transactions per count. */
  examples: 3,
  /** Other merchants named per count. */
  otherMerchants: 3,
  /** Auto-created merchants named per count. */
  autoCreatedMerchants: 5,
  /** Ids of matches without a merchant answered for an "apply it now". */
  unmatchedIds: 500,
} as const;

/** The characters JavaScript's String.prototype.trim() removes, by code point. */
export const TRIM_CODES = [32, 9, 10, 11, 12, 13, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279] as const;

/**
 * What JavaScript's trim() takes off (the import trims its text): its WhiteSpace and
 * LineTerminator characters, the no-break and other Unicode spaces and the BOM included.
 */
const TRIMMED = sql.raw(TRIM_CODES.map((code) => `chr(${code})`).join(' || '));

/**
 * The bank text a rule is matched against, as the import read it (MerchantMatcher): the
 * provider's payee, trimmed, else the bank's description (not the one a member may have edited
 * since), trimmed.
 */
export const matchSignal = sql`COALESCE(NULLIF(btrim(t.import_payee, ${TRIMMED}), ''), btrim(COALESCE(t.import_description, t.description), ${TRIMMED}))`;

/** A rule's count as the routes send it (amounts as pg's text). */
export type RuleMatchCount = z.input<typeof merchantRuleMatchCountSchema>;

/** The first day counted: twelve months before the household's today. */
export async function windowStart(): Promise<string> {
  const rows = (await sql<{ since: string }>`SELECT (app_today() - interval '12 months')::date AS since`.execute(getDb())).rows;
  return oneRow(rows, 'rule suggestion window').since;
}

/**
 * The imported transactions (not split parts) dated from `since` that the rule `method` / `text`
 * matches, as the import would match them, on `transactions as t`.
 */
export function ruleMatches(method: CountedMerchantRuleMethod, text: string, since: string) {
  const condition = merchantRuleCondition(method, matchSignal, text);
  if (!condition) throw new Error(`No condition for merchant rule method ${method}`);
  return getDb()
    .selectFrom('transactions as t')
    .where('t.is_import', '=', true)
    .where('t.parent_transaction_id', 'is', null)
    .where('t.transaction_date', '>=', since)
    .where(condition);
}

/** On `transactions as t`: under an auto-created merchant other than `merchantId`. */
const underAutoCreated = (merchantId: number | null) =>
  sql<boolean>`(t.merchant_id IN (${autoCreatedMerchantIds()}) AND t.merchant_id IS DISTINCT FROM ${merchantId}::int)`;

/** On `transactions as t`: one a rule for `merchantId` may take: no merchant, or an auto-created one. */
export const takeable = (merchantId: number | null) => sql<boolean>`(t.merchant_id IS NULL OR ${underAutoCreated(merchantId)})`;

/** The ledger's closed periods' ids, as an array read once per query (an InitPlan). */
const closedPeriodIds = sql`ARRAY(SELECT bp.id FROM budget_period bp WHERE bp.closed_at IS NOT NULL)`;
/**
 * On `transactions as t` (not a split part): a closed budget period holds it, as a change to it
 * would be refused (assertTransactionsOpen, closedPeriods.ts): it, one of its splits, the other
 * side of its transfer or one of that side's splits is filed under a closed period. Never null
 * (a row without a period would be, while one is closed), so the token names every row.
 *
 * Each lookup is by an index whatever the statistics say: the closed periods are read once; a
 * row's splits by (tenant_id, parent_transaction_id), idx_transactions_tenant_parent_id, which
 * serves both of the lookup's conditions, so the ledger's own index with the parent as a filter
 * (a read of the whole ledger per row, which the planner chose while the statistics didn't know
 * a new ledger) is never the cheaper one; the other side of a transfer by its id.
 */
const inClosedPeriod = sql<boolean>`COALESCE(
  t.budget_period_id = ANY (${closedPeriodIds})
  OR EXISTS (SELECT 1 FROM transactions c WHERE c.parent_transaction_id = t.id AND c.budget_period_id = ANY (${closedPeriodIds}))
  OR (t.transfer_transaction_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM transactions s WHERE s.id = t.transfer_transaction_id AND s.budget_period_id = ANY (${closedPeriodIds}))
    OR EXISTS (SELECT 1 FROM transactions c WHERE c.parent_transaction_id = t.transfer_transaction_id AND c.budget_period_id = ANY (${closedPeriodIds}))
  )),
  false
)`;

/**
 * What names a set of takeable transactions (`pool`, on `transactions as t`) as a count shows
 * it: each one's id, merchant and whether a closed period holds it, in id order, and each of
 * their merchants' number of transactions in all (whether it would be emptied, and merged away),
 * hashed. The count answers it and a take compares it, under its locks, with the set as it is
 * then.
 */
export async function takeableToken(pool: ReturnType<typeof ruleMatches>): Promise<string> {
  const rows = pool.select(['t.id', 't.merchant_id', inClosedPeriod.as('closed')]);
  const result = await sql<{ token: string }>`
    WITH pool AS (${rows}),
    -- the pool's merchants as an array, read once: while the statistics don't know the ledger
    -- (inClosedPeriod), a join to the pool may be a loop reading it for each of its transactions
    totals AS (
      SELECT x.merchant_id, count(*) AS n
        FROM transactions x
       WHERE x.merchant_id = ANY (ARRAY(SELECT DISTINCT p.merchant_id FROM pool p WHERE p.merchant_id IS NOT NULL))
       GROUP BY x.merchant_id
    )
    SELECT md5(
      COALESCE((SELECT string_agg(p.id::text || ':' || COALESCE(p.merchant_id::text, '') || ':' || p.closed::text, ',' ORDER BY p.id) FROM pool p), '')
      || '|' ||
      COALESCE((SELECT string_agg(s.merchant_id::text || ':' || s.n::text, ',' ORDER BY s.merchant_id) FROM totals s), '')
    ) AS token
  `.execute(getDb());
  return oneRow(result.rows, 'rule matches token').token;
}

/**
 * What the rule `method` / `text` matches from `since`, apart by whose the transactions are:
 * with up to `unmatchedLimit` of those without a merchant, newest first.
 */
async function countRule(
  method: CountedMerchantRuleMethod,
  text: string,
  merchantId: number | null,
  since: string,
  unmatchedLimit: number
): Promise<{ count: RuleMatchCount; unmatchedIds: number[]; matchesToken: string }> {
  const matched = () => ruleMatches(method, text, since);
  const auto = underAutoCreated(merchantId);

  const counts = await matched()
    .select([
      sql<string>`count(*) FILTER (WHERE t.merchant_id IS NULL)`.as('unmatched'),
      sql<string>`count(*) FILTER (WHERE t.merchant_id = ${merchantId}::int)`.as('mine'),
      sql<string>`count(*) FILTER (WHERE ${auto})`.as('auto'),
      sql<string>`count(DISTINCT t.merchant_id) FILTER (WHERE ${auto})`.as('auto_merchants'),
      sql<string>`count(*) FILTER (WHERE ${takeable(merchantId)} AND ${inClosedPeriod})`.as('closed'),
      sql<string>`count(*) FILTER (WHERE t.merchant_id IS NOT NULL AND t.merchant_id IS DISTINCT FROM ${merchantId}::int AND NOT ${auto})`.as('other'),
    ])
    .executeTakeFirstOrThrow();
  const otherMerchantCount = Number(counts.other);
  const autoCreatedCount = Number(counts.auto);
  const matchesToken = await takeableToken(matched().where(takeable(merchantId)));

  // The merchants it would also match, most first: chosen from the transactions alone, then named.
  const otherMerchants =
    otherMerchantCount === 0
      ? []
      : await getDb()
        .selectFrom(
          matched()
            .select(['t.merchant_id', sql<string>`count(*)`.as('n')])
            .where('t.merchant_id', 'is not', null)
            .where(sql<boolean>`NOT ${auto}`)
            .$if(merchantId !== null, (qb) => qb.where('t.merchant_id', '!=', merchantId as number))
            .groupBy('t.merchant_id')
            .orderBy(sql`count(*)`, 'desc')
            .orderBy('t.merchant_id')
            .limit(RULE_SUGGESTION_LIMITS.otherMerchants)
            .as('o')
        )
        .innerJoin('merchants as m', 'm.id', 'o.merchant_id')
        .select(['m.uuid', 'm.name', 'o.n'])
        .orderBy('o.n', 'desc')
        .orderBy('m.id')
        .execute();

  // The auto-created merchants it matches, most first, each with all its transactions counted.
  const autoCreatedMerchants =
    autoCreatedCount === 0
      ? []
      : await getDb()
        .selectFrom(
          matched()
            .select(['t.merchant_id', sql<string>`count(*)`.as('n'), sql<string>`count(*) FILTER (WHERE ${inClosedPeriod})`.as('closed')])
            .where(auto)
            .groupBy('t.merchant_id')
            .orderBy(sql`count(*)`, 'desc')
            .orderBy('t.merchant_id')
            .limit(RULE_SUGGESTION_LIMITS.autoCreatedMerchants)
            .as('a')
        )
        .innerJoin('merchants as m', 'm.id', 'a.merchant_id')
        .select([
          'm.uuid',
          'm.name',
          'a.n',
          'a.closed',
          (eb) => eb.selectFrom('transactions as x').select(sql<string>`count(*)`.as('total')).whereRef('x.merchant_id', '=', 'm.id').as('total'),
        ])
        .orderBy('a.n', 'desc')
        .orderBy('m.id')
        .execute();

  const unmatched = await matched()
    .select(['t.id', 't.uuid', matchSignal.as('bank_text'), 't.transaction_date', 't.amount'])
    .where('t.merchant_id', 'is', null)
    .orderBy('t.transaction_date', 'desc')
    .orderBy('t.id', 'desc')
    .limit(Math.max(unmatchedLimit, RULE_SUGGESTION_LIMITS.examples))
    .execute();

  const count: RuleMatchCount = {
    method,
    matching_text: text,
    since,
    unmatchedCount: Number(counts.unmatched),
    thisMerchantCount: Number(counts.mine),
    autoCreatedCount,
    autoCreatedMerchantCount: Number(counts.auto_merchants),
    autoCreatedMerchants: autoCreatedMerchants.map((row) => ({
      uuid: row.uuid,
      name: row.name,
      count: Number(row.n),
      total: Number(row.total),
      closedCount: Number(row.closed),
    })),
    closedCount: Number(counts.closed),
    otherMerchantCount,
    otherMerchants: otherMerchants.map((row) => ({ uuid: row.uuid, name: row.name, count: Number(row.n) })),
    examples: unmatched.slice(0, RULE_SUGGESTION_LIMITS.examples).map((row) => ({
      id: row.id,
      uuid: row.uuid,
      bank_text: (row.bank_text as string | null) ?? null,
      transaction_date: row.transaction_date,
      amount: row.amount,
    })),
  };
  return { count, unmatchedIds: unmatched.slice(0, unmatchedLimit).map((row) => row.id), matchesToken };
}

/** Whether a saved rule already matches `payee`, ignoring case (a regex rule isn't tried). */
function ruleMatchesText(rule: { method: string; matching_text: string }, payee: string): boolean {
  const subject = payee.toLowerCase();
  const text = rule.matching_text.toLowerCase();
  switch (rule.method) {
    case 'exact':
      return subject === text;
    case 'contains':
      return subject.includes(text);
    case 'starts_with':
      return subject.startsWith(text);
    case 'ends_with':
      return subject.endsWith(text);
    default:
      return false;
  }
}

export class MerchantRuleSuggestionService {
  /**
   * What the rule `method` / `text` would match (GET /merchants/rule-matches), for the merchant
   * `merchantUuid` names when given (404 when it names none of the ledger's).
   */
  async count(
    method: CountedMerchantRuleMethod,
    text: string,
    merchantUuid?: string
  ): Promise<RuleMatchCount & { unmatchedIds: number[]; matchesToken: string }> {
    let merchantId: number | null = null;
    if (merchantUuid !== undefined) {
      merchantId = await merchantIdOf(merchantUuid);
      if (!merchantId) throw merchantNotFoundBrief();
    }
    const { count, unmatchedIds, matchesToken } = await countRule(method, text, merchantId, await windowStart(), RULE_SUGGESTION_LIMITS.unmatchedIds);
    return { ...count, unmatchedIds, matchesToken };
  }

  /**
   * Rules that would give the merchant `merchantUuid` names imported transactions without one,
   * or under auto-created merchants (but its own).
   */
  async suggest(merchantUuid: string): Promise<{ since: string; scanned: number; scanLimited: boolean; suggestions: RuleMatchCount[] }> {
    const merchantId = await merchantIdOf(merchantUuid);
    if (!merchantId) throw merchantNotFoundBrief();
    const merchant = await getDb().selectFrom('merchants').select('name').where('id', '=', merchantId).executeTakeFirstOrThrow();
    const rules = await getDb()
      .selectFrom('merchant_matching_rules')
      .select(['method', 'matching_text'])
      .where('merchant_id', '=', merchantId)
      .execute();
    const name = nameWords(
      merchant.name,
      rules.filter((rule) => rule.method !== 'regex').map((rule) => rule.matching_text)
    );
    const since = await windowStart();

    const rows = await getDb()
      .selectFrom('transactions as t')
      .select(['t.id', matchSignal.as('bank_text')])
      .where('t.is_import', '=', true)
      .where('t.parent_transaction_id', 'is', null)
      .where(takeable(merchantId))
      .where('t.transaction_date', '>=', since)
      .orderBy('t.transaction_date', 'desc')
      .orderBy('t.id', 'desc')
      .limit(RULE_SUGGESTION_LIMITS.scan + 1)
      .execute();
    const scanLimited = rows.length > RULE_SUGGESTION_LIMITS.scan;
    const scanned = rows.slice(0, RULE_SUGGESTION_LIMITS.scan);
    if (name.keys.size === 0 && name.squashed === '') return { since, scanned: scanned.length, scanLimited, suggestions: [] };

    // Group the bank texts by the words in them that stand for the merchant.
    const groups = new Map<string, { payees: string[]; texts: Map<string, number> }>();
    for (const row of scanned) {
      const payee = row.bank_text as string | null;
      if (!payee) continue;
      const run = resemblingRun(payee, name);
      if (!run) continue;
      const group = groups.get(run.key) ?? { payees: [], texts: new Map<string, number>() };
      group.payees.push(payee);
      group.texts.set(run.text, (group.texts.get(run.text) ?? 0) + 1);
      groups.set(run.key, group);
    }

    const proposals: Array<{ method: CountedMerchantRuleMethod; text: string }> = [];
    const proposed = new Set<string>();
    const largestFirst = [...groups.entries()].sort(([keyA, a], [keyB, b]) => b.payees.length - a.payees.length || keyA.localeCompare(keyB));
    for (const [, group] of largestFirst) {
      if (proposals.length >= RULE_SUGGESTION_LIMITS.candidates) break;
      // The bank's most common way of writing the words (first in order of the text, of two as common).
      const [text] = [...group.texts.entries()].sort(([a, n], [b, m]) => m - n || a.localeCompare(b))[0] ?? [];
      if (!text) continue;
      // Already covered: the merchant's rules match every one (Find transactions applies them).
      if (group.payees.every((payee) => rules.some((rule) => ruleMatchesText(rule, payee)))) continue;
      const method = proposedMethod(text, group.payees);
      const id = `${method}\u0000${text.toLowerCase()}`;
      if (proposed.has(id)) continue;
      if (rules.some((rule) => rule.method === method && rule.matching_text.toLowerCase() === text.toLowerCase())) continue;
      proposed.add(id);
      proposals.push({ method, text });
    }

    const counted: RuleMatchCount[] = [];
    for (const proposal of proposals) {
      const { count } = await countRule(proposal.method, proposal.text, merchantId, since, 0);
      if (count.unmatchedCount + count.autoCreatedCount > 0) counted.push(count);
    }
    // Those that would match no other merchant's transactions first, then the most they would take.
    counted.sort(
      (a, b) =>
        Number(a.otherMerchantCount > 0) - Number(b.otherMerchantCount > 0) ||
        b.unmatchedCount + b.autoCreatedCount - (a.unmatchedCount + a.autoCreatedCount) ||
        a.matching_text.localeCompare(b.matching_text)
    );
    return { since, scanned: scanned.length, scanLimited, suggestions: counted.slice(0, RULE_SUGGESTION_LIMITS.suggestions) };
  }
}
