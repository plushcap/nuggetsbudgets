import { sql } from 'kysely';
import {
  BUDGET_RULE_CONFLICT_WINDOW_DAYS,
  type BudgetRuleConflict,
  type BudgetRuleConflictReason,
  type BudgetRuleConflicts,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { addDays } from '../../utils/calendarDate.js';
import { createLogger } from '../../utils/logger.js';
import { MAX_REGEX_RULES_PER_TENANT, matchUserPatterns, type PatternOutcome } from '../../utils/userRegex.js';
import { KNOWN_METHODS, readBudgetRules, RuleStages, ruleSizeCents, textVerdict, type EvaluatedRule } from './ruleEvaluation.js';

const logger = createLogger({ service: 'BudgetItemRuleConflicts' });

/**
 * Conflicts between budget matching rules: two rules for different budget items that both
 * match one transaction, so the one an import tries first files it and the other never does.
 * What counts is set out with the answer's schema (budgetRuleConflicts.ts in @nuggets/shared).
 *
 * The rules are tried by the evaluator BudgetItemMatcher's rule step itself uses
 * (ruleEvaluation.ts: which rules run, the lists and their order, the amount bounds, the text
 * methods, the regex cap), on the ledger's recent transactions as an import read them (the
 * bank's description and amount, `import_description` and `import_amount`, else the
 * transaction's own) with their merchant as it is now.
 *
 * A regex rule runs where the matcher runs it: matchUserPatterns (utils/userRegex.ts), a
 * worker with a time limit per pattern, never this thread. Postgres's `~*` reads some
 * patterns otherwise (`\b` is a backspace there), so it would find conflicts an import
 * doesn't have and miss some it has. Patterns run only for a transaction where they could
 * make a conflict (it has a regex rule that could take it, and two budget items among the
 * rules that could), once per description, and all of them within REGEX_TIME_BUDGET_MS:
 * a regex rule that didn't finish on a transaction (it ran past its limit, the call's budget
 * or this one's) makes no pair there, and the transaction is counted in `unchecked`. A pattern
 * that runs past its limit once isn't run again in this check, so one that backtracks costs one
 * time limit and can't hold the request; it isn't put on the worker's skip list
 * (`rememberSlow: false`), since a check only reports and mustn't change what an import runs.
 *
 * Bounded: the newest TRANSACTION_LIMIT transactions of the window, fewer when the ledger has
 * so many rules that the comparisons would pass MAX_COMPARISONS; the event loop is let go
 * every YIELD_EVERY transactions. Runs on the request's tenant transaction (getDb(), RLS): only
 * this ledger's rules and transactions are read.
 */

/** The most transactions tried. */
export const TRANSACTION_LIMIT = 2000;
/** The most rule-by-transaction comparisons one check makes: the limit falls as rules grow. */
export const MAX_COMPARISONS = 2_000_000;
/** The fewest transactions tried, however many rules. */
const MIN_TRANSACTIONS = 100;
/** How long one check may spend running regex rules in all. */
export const REGEX_TIME_BUDGET_MS = 3000;
/** The most pairs one answer lists. */
export const MAX_CONFLICTS = 200;
const YIELD_EVERY = 200;

interface Rule extends EvaluatedRule {
  /** Its budget item (a rule that runs has one). */
  itemId: number;
  /** Its place in the matcher's order. */
  order: number;
}

interface Pair {
  winner: Rule;
  loser: Rule;
  sameCondition: boolean;
  count: number;
  example: BudgetRuleConflict['example'];
}

/** Why `winner` is tried before `loser` (it is: winner comes first in the matcher's order). */
function reasonOf(winner: Rule, loser: Rule): BudgetRuleConflictReason {
  if (winner.merchantId !== null && loser.merchantId === null) return 'merchant_first';
  return winner.priority !== loser.priority ? 'priority' : 'older';
}

/**
 * Whether a pattern compiles as the worker compiles it (an invalid one matches nothing).
 * Compiling runs no match, so it is safe on this thread (regexRuleProblem does the same).
 */
function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern, 'i');
    return true;
  } catch {
    return false;
  }
}

/** The condition two rules of one list share when any transaction one takes the other takes too. */
const conditionKey = (rule: Rule): string =>
  rule.method === 'merchant_exact' ? 'merchant_exact' : rule.method === 'regex' ? `regex:${rule.pattern}` : `${rule.method}:${rule.text}`;

/** Whether two rules' amount ranges share a size a transaction can have (0 or more). */
function rangesOverlap(a: Rule, b: Rule): boolean {
  const low = Math.max(a.minCents ?? 0, b.minCents ?? 0, 0);
  const high = Math.min(a.maxCents ?? Infinity, b.maxCents ?? Infinity);
  return low <= high;
}

export interface ConflictOptions {
  /** Tests: another budget for the regex rules. */
  regexBudgetMs?: number;
  /** Tests: fewer transactions. */
  transactionLimit?: number;
}

export async function findRuleConflicts(options: ConflictOptions = {}): Promise<BudgetRuleConflicts> {
  const days = BUDGET_RULE_CONFLICT_WINDOW_DAYS;
  const today = await appToday();
  const window = { start_date: addDays(today, -(days - 1)), end_date: today };

  const rules: Rule[] = (await readBudgetRules('runnable')).map((rule, order) => ({
    ...rule,
    itemId: rule.budgetItemId as number, // a rule that runs has an item
    order,
  }));
  const stages = new RuleStages(rules);

  const pairs = new Map<string, Pair>();
  const pairOf = (winner: Rule, loser: Rule): Pair => {
    const key = `${winner.id}:${loser.id}`;
    let pair = pairs.get(key);
    if (!pair) {
      pair = { winner, loser, sameCondition: false, count: 0, example: null };
      pairs.set(key, pair);
    }
    return pair;
  };

  const limit = Math.min(
    options.transactionLimit ?? TRANSACTION_LIMIT,
    Math.max(MIN_TRANSACTIONS, Math.floor(MAX_COMPARISONS / Math.max(1, rules.length)))
  );
  // The list order's index (tenant_id, transaction_date DESC, created_at DESC, id DESC) WHERE
  // parent_transaction_id IS NULL serves the range and the order; every condition is leakproof.
  const transactions = (
    await sql<{ uuid: string; merchant_id: number | null; subject: string; size: string; description: string | null; amount: string; transaction_date: string }>`
      SELECT t.uuid, t.merchant_id, COALESCE(t.import_description, t.description, '') AS subject,
             COALESCE(t.import_amount, t.amount) AS size,
             t.description, t.amount, t.transaction_date::text AS transaction_date
      FROM transactions t
      WHERE t.tenant_id = current_tenant_id()
        AND t.parent_transaction_id IS NULL
        AND t.transaction_date BETWEEN ${window.start_date}::date AND ${window.end_date}::date
      ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC
      LIMIT ${limit + 1}
    `.execute(getDb())
  ).rows;
  const truncated = transactions.length > limit;
  if (truncated) transactions.length = limit;

  const deadline = Date.now() + (options.regexBudgetMs ?? REGEX_TIME_BUDGET_MS);
  // What each pattern made of each description: one run per description and pattern.
  const outcomes = new Map<string, Map<string, PatternOutcome>>();
  /** Patterns that ran past their time limit here: not run again in this check. */
  const tooSlow = new Set<string>();
  const uncheckedRules = new Set<string>();
  let unchecked = 0;

  for (const [index, transaction] of transactions.entries()) {
    if (index > 0 && index % YIELD_EVERY === 0) await new Promise((resolve) => setImmediate(resolve));
    if (rules.length < 2) break;
    // The rules the matcher would try, in its order (the amount's, under each list's regex cap).
    const candidates = stages.for(transaction.merchant_id, ruleSizeCents(transaction.size)).flat();
    const subject = transaction.subject.toLowerCase();

    const regexRules = candidates.filter((rule) => rule.method === 'regex');
    const textMatched = new Set(candidates.filter((rule) => textVerdict(rule, subject) === true).map((rule) => rule.id));
    // Two budget items among the rules that could take it, or no conflict whatever the regexes say.
    const possible = new Set(candidates.filter((rule) => rule.method === 'regex' || textMatched.has(rule.id)).map((rule) => rule.itemId));
    if (possible.size < 2) continue;

    // What each regex rule made of it: true or false (an invalid pattern matches nothing, as in
    // the matcher), or null when it didn't finish (its limit, the call's budget or this check's).
    let known = new Map<string, PatternOutcome>();
    if (regexRules.length > 0) {
      known = outcomes.get(transaction.subject) ?? known;
      outcomes.set(transaction.subject, known);
      for (const pattern of tooSlow) if (!known.has(pattern)) known.set(pattern, 'timeout');
      const todo = [...new Set(regexRules.map((rule) => rule.pattern))].filter((pattern) => !known.has(pattern));
      if (todo.length > 0 && Date.now() < deadline) {
        // The description as the matcher passes it: the worker's patterns ignore case.
        const results = await matchUserPatterns(todo, transaction.subject, { rememberSlow: false });
        todo.forEach((pattern, k) => {
          const outcome = results[k] ?? 'skipped';
          known.set(pattern, outcome);
          if (outcome === 'timeout') tooSlow.add(pattern);
        });
      }
    }
    const matches = (rule: Rule): boolean | null => {
      if (rule.method !== 'regex') return textMatched.has(rule.id);
      const outcome = known.get(rule.pattern);
      if (outcome === true) return true;
      if (outcome === false || outcome === 'invalid') return false;
      return null;
    };

    // The winner is the first that matches, once every rule before it is known not to. A pair
    // is reported only when both sides are known to match; a rule not known that could make
    // one (before the winner, or after it for another item) leaves the transaction unchecked.
    let winner: Rule | null = null;
    let undecided = false;
    const losers: Rule[] = [];
    for (const rule of candidates) {
      if (winner !== null && rule.itemId === winner.itemId) continue;
      const verdict = matches(rule);
      if (verdict === null) {
        undecided = true;
        if (winner === null) break;
      } else if (verdict && winner === null) {
        winner = rule;
      } else if (verdict) {
        losers.push(rule);
      }
    }
    // A budget run out isn't the pattern's fault: try it again on the next description.
    for (const [pattern, outcome] of known) if (outcome === 'skipped') known.delete(pattern);
    if (undecided) {
      unchecked++;
      // Every regex rule that could take it and didn't finish, not just the first one met.
      for (const rule of regexRules) {
        const outcome = known.get(rule.pattern);
        if (outcome !== true && outcome !== false && outcome !== 'invalid') uncheckedRules.add(rule.uuid);
      }
    }
    if (winner === null) continue;
    for (const loser of losers) {
      const pair = pairOf(winner, loser);
      pair.count++;
      // Newest first: the first one seen is the newest.
      pair.example ??= {
        uuid: transaction.uuid,
        transaction_date: transaction.transaction_date,
        description: transaction.description,
        amount: Number(transaction.amount),
      };
    }
  }

  // By their conditions: within one list (the merchant's, or the general one), the same
  // condition with overlapping ranges. A list with more regex rules than run skips its regex
  // ones, since which run depends on the amount; a rule that matches nothing (an unknown
  // method, a pattern that doesn't compile: the matcher skips both) has no condition to share.
  // After the transactions, so a pair they found is only marked; at most MAX_CONFLICTS new
  // pairs and MAX_COMPARISONS comparisons (thousands of rules with one condition would
  // otherwise take seconds and a pair object each), the event loop let go between groups.
  let structuralPairs = 0;
  let comparisons = 0;
  let structuralLimited = false;
  structural: for (const list of stages.lists()) {
    const regexCount = list.filter((rule) => rule.method === 'regex').length;
    const groups = new Map<string, Rule[]>();
    for (const rule of list) {
      if (rule.method === 'regex' && (regexCount > MAX_REGEX_RULES_PER_TENANT || !compiles(rule.pattern))) continue;
      if (!KNOWN_METHODS.has(rule.method)) continue;
      const key = conditionKey(rule);
      const group = groups.get(key) ?? [];
      group.push(rule);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      await new Promise((resolve) => setImmediate(resolve));
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          if (++comparisons > MAX_COMPARISONS) {
            structuralLimited = true;
            break structural;
          }
          const [first, second] = [group[i] as Rule, group[j] as Rule];
          if (first.itemId === second.itemId || !rangesOverlap(first, second)) continue;
          const found = pairs.get(`${first.id}:${second.id}`);
          if (found) {
            found.sameCondition = true;
          } else if (structuralPairs >= MAX_CONFLICTS) {
            structuralLimited = true;
            break structural;
          } else {
            structuralPairs++;
            pairOf(first, second).sameCondition = true;
          }
        }
      }
    }
  }

  if (unchecked > 0) logger.info({ unchecked, rules: uncheckedRules.size }, 'Rule conflicts: some transactions were not fully checked, a regex rule did not finish in time');

  const all = [...pairs.values()].sort(
    (a, b) =>
      b.count - a.count ||
      Number(b.sameCondition) - Number(a.sameCondition) ||
      a.winner.order - b.winner.order ||
      a.loser.order - b.loser.order
  );
  return {
    window: { start_date: window.start_date, end_date: window.end_date, days },
    transactions: transactions.length,
    limit,
    truncated,
    unchecked,
    unchecked_rule_uuids: [...uncheckedRules],
    conflicts: all.slice(0, MAX_CONFLICTS).map((pair) => ({
      winner_uuid: pair.winner.uuid,
      loser_uuid: pair.loser.uuid,
      reason: reasonOf(pair.winner, pair.loser),
      same_condition: pair.sameCondition,
      transaction_count: pair.count,
      example: pair.example,
    })),
    conflicts_limited: all.length > MAX_CONFLICTS || structuralLimited,
  };
}
