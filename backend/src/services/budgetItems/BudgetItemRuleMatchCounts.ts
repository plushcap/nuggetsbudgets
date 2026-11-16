import { sql } from 'kysely';
import type { BudgetItemMatchingRuleCounts, RuleCountSkip } from '@nuggets/shared';
import { getDb, withTenant } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { addDays } from '../../utils/calendarDate.js';
import { createLogger } from '../../utils/logger.js';
import { MAX_REGEX_RULES_PER_TENANT, matchUserPatterns } from '../../utils/userRegex.js';
import { BudgetItemMatchingRuleError } from './BudgetItemMatchingRules.js';
import {
  firstMatchingRule,
  readBudgetRules,
  ruleApplies,
  RuleStages,
  ruleSizeCents,
  textVerdict,
  type EvaluatedRule,
} from './ruleEvaluation.js';

const logger = createLogger({ service: 'BudgetItemRuleMatchCounts' });

/**
 * How many of the ledger's recent transactions the budget matching rules would match: the
 * Rules page's test panel ("Last 90 days: 14 transactions would match"). It reads only.
 *
 * Each rule is tried on its own (`matches`: its merchant, its amount range and its text), and
 * the rules together as an import tries them (`wins`: the rule each transaction would be filed
 * by), by the evaluator BudgetItemMatcher's rule step itself uses (ruleEvaluation.ts: which
 * rules run, their order, the amount bounds, the text methods, the regex cap).
 *
 * The transactions: the ledger's own (RLS), top-level (a split's parts aren't imported, its
 * parent is), dated in the last {@link MATCH_WINDOW_DAYS} days up to the household's today,
 * the latest {@link MATCH_COUNT_LIMIT} of them. Each is read as the import read it: the bank's
 * description and amount where it has them (`import_description`, `import_amount`: what the
 * matcher was given), else its own; its merchant as it is now. They and the rules are read in
 * one short tenant transaction; the counting runs after it, holding no connection.
 *
 * A regex rule runs where an import runs it, in the regex worker (matchUserPatterns: the same
 * engine and flags, a time limit per pattern, never this thread), not in Postgres, whose
 * regex dialect differs (`\b` is a backspace there, not a word boundary). A pattern that runs
 * past its limit, or that the worker can't compile, isn't counted (`skipped`), and counts as
 * matching nothing in the wins, as the import treats it; it isn't put on the worker's skip list
 * (a count doesn't change what an import runs). The worker is the server's one regex queue,
 * which imports share, so the counts take a bounded share of it: the running rules' patterns
 * (at most MAX_REGEX_RULES_PER_TENANT) and the named item's own, one count at a time across the
 * server, all within {@link REGEX_COUNT_BUDGET_MS} of the request (waiting its turn included);
 * what isn't finished by then isn't counted, and any other regex rule isn't run (`not_counted`).
 * The counting after it yields to the event loop every few milliseconds' work and stops at
 * {@link COUNT_CPU_BUDGET_MS} more: the transactions tried by then are the ones counted (the
 * latest: `truncated`, with `limit` how many), and the rules not reached are `not_counted`.
 */

/** The window, in days, ending today. */
export const MATCH_WINDOW_DAYS = 90;
/** The most transactions counted: the latest of the window. */
export const MATCH_COUNT_LIMIT = 5000;
/** How long the regex rules may take in all, across every transaction. */
export const REGEX_COUNT_BUDGET_MS = 2000;
/** How long the counting itself may take after the regex part: a ledger may have many rules. */
export const COUNT_CPU_BUDGET_MS = 2000;
/** About how many rule checks run between yields to the event loop (a few milliseconds' work). */
const WORK_PER_YIELD = 50_000;

const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The count running its regex patterns now: one at a time across the server (imports come first in the worker's queue between its calls). */
let regexTurn: Promise<void> = Promise.resolve();

interface Tx {
  id: number;
  merchantId: number | null;
  /** The amount without its sign, in cents. */
  cents: number;
  subject: string;
  lower: string;
}

/** What a regex pattern made of the transactions: those it matched (by subject), or why it wasn't counted. */
type RegexResult = { matched: Set<string> } | { skipped: RuleCountSkip };

/**
 * Each pattern's verdict on each distinct subject, in the worker. A pattern that times out
 * or is invalid on one subject is dropped from the rest (an import skips a slow one for a
 * quarter hour after); one the worker's per-call budget didn't reach is run again on that
 * subject, while the others make progress. What isn't done by the deadline isn't counted.
 */
async function regexResults(patterns: readonly string[], subjects: readonly string[], deadline: number): Promise<Map<string, RegexResult>> {
  let release = () => {};
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const before = regexTurn;
  regexTurn = before.then(() => mine);
  try {
    // Wait for the count ahead, at most until this one's deadline.
    await Promise.race([before, new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now())).unref())]);
    return await runPatterns(patterns, subjects, deadline);
  } finally {
    release();
  }
}

async function runPatterns(patterns: readonly string[], subjects: readonly string[], deadline: number): Promise<Map<string, RegexResult>> {
  const results = new Map<string, RegexResult>();
  const matched = new Map<string, Set<string>>(patterns.map((p) => [p, new Set<string>()]));
  let live = [...matched.keys()];
  for (const subject of subjects) {
    let todo = live;
    let stalls = 0;
    while (todo.length > 0 && Date.now() < deadline) {
      const outcomes = await matchUserPatterns(todo, subject, { rememberSlow: false });
      const again: string[] = [];
      todo.forEach((pattern, i) => {
        const outcome = outcomes[i];
        if (outcome === true) matched.get(pattern)?.add(subject);
        else if (outcome === 'invalid') results.set(pattern, { skipped: 'invalid_pattern' });
        else if (outcome === 'timeout') results.set(pattern, { skipped: 'too_slow' });
        else if (outcome === 'skipped') again.push(pattern);
      });
      live = live.filter((pattern) => !results.has(pattern));
      // The call's budget reached none of them, twice running (once may be the worker starting): they are the slow ones.
      stalls = again.length > 0 && again.length === todo.length ? stalls + 1 : 0;
      if (stalls >= 2) {
        for (const pattern of again) results.set(pattern, { skipped: 'too_slow' });
        live = live.filter((pattern) => !results.has(pattern));
        break;
      }
      todo = again;
    }
    if (Date.now() >= deadline) break;
    if (live.length === 0) break;
  }
  if (Date.now() >= deadline && live.length > 0) {
    logger.warn({ patterns: live.length }, 'Regex rules not counted: the time budget ran out');
    for (const pattern of live) results.set(pattern, { skipped: 'too_slow' });
  }
  for (const pattern of patterns) {
    if (!results.has(pattern)) results.set(pattern, { matched: matched.get(pattern) ?? new Set() });
  }
  return results;
}

/** What a counted regex made of `tx`: null when it wasn't counted. */
function regexVerdictOf(rule: EvaluatedRule, tx: Tx, regex: ReadonlyMap<string, RegexResult>): boolean | null {
  const result = regex.get(rule.pattern);
  if (!result || 'skipped' in result) return null;
  return result.matched.has(tx.subject);
}

/** Whether the rule, on its own, matches `tx` (null when its regex wasn't counted). */
function ruleTakes(rule: EvaluatedRule, tx: Tx, regex: ReadonlyMap<string, RegexResult>): boolean | null {
  if (!ruleApplies(rule, tx.merchantId, tx.cents)) return false;
  const verdict = textVerdict(rule, tx.lower);
  return verdict === 'regex' ? regexVerdictOf(rule, tx, regex) : verdict;
}

/** Counts work, and yields to the event loop after each WORK_PER_YIELD of it, so a ledger with many rules doesn't hold the thread. */
function workMeter(): (units: number) => Promise<void> {
  let since = 0;
  return async (units) => {
    since += units;
    if (since < WORK_PER_YIELD) return;
    since = 0;
    await nextTick();
  };
}

export class BudgetItemRuleMatchCounts {
  /**
   * The counts for every rule of the ledger `tenantId`, and with a budget item named
   * (`budgetItemUuid`) how many its own rules would file. Opens its own short tenant
   * transaction to read (the route runs it with tenantNetworkHandler).
   */
  async counts(
    tenantId: number,
    filter: { budgetItemUuid?: string | undefined } = {},
    options: { regexBudgetMs?: number; cpuBudgetMs?: number } = {},
  ): Promise<BudgetItemMatchingRuleCounts> {
    const deadline = Date.now() + (options.regexBudgetMs ?? REGEX_COUNT_BUDGET_MS);
    const cpuDeadline = deadline + (options.cpuBudgetMs ?? COUNT_CPU_BUDGET_MS);
    const { itemId, rules, txs, truncated, start, today } = await withTenant(tenantId, () => this.read(filter));
    return this.count({ itemId, rules, txs, truncated, start, today, deadline, cpuDeadline });
  }

  /** The rules, in the matcher's order, and the window's transactions, as the import read them. */
  private async read(filter: { budgetItemUuid?: string | undefined }) {
    const db = getDb();
    let itemId: number | null = null;
    if (filter.budgetItemUuid !== undefined) {
      const item = await db.selectFrom('budget_items').select('id').where('uuid', '=', filter.budgetItemUuid).executeTakeFirst();
      if (!item) {
        throw new BudgetItemMatchingRuleError(404, 'NOT_FOUND', 'The specified budget item does not exist', {}, { heading: 'Budget item not found' });
      }
      itemId = item.id;
    }

    // In the matcher's order: the row's place is its rank. Paused rules and an archived item's
    // are counted on their own (`runs` false: they file nothing).
    const rules = await readBudgetRules('all');
    const today = await appToday();
    const start = addDays(today, -(MATCH_WINDOW_DAYS - 1));
    // The list order's index (tenant_id, transaction_date DESC, created_at DESC, id DESC) WHERE
    // parent_transaction_id IS NULL serves the date range and the order; every condition is leakproof.
    const { rows: txRows } = await sql<{ id: number; merchant_id: number | null; amount: string; subject: string }>`
      SELECT id, merchant_id, COALESCE(import_amount, amount) AS amount, COALESCE(import_description, description, '') AS subject
        FROM transactions
       WHERE tenant_id = current_tenant_id()
         AND parent_transaction_id IS NULL
         AND transaction_date >= ${start}::date
         AND transaction_date <= ${today}::date
       ORDER BY transaction_date DESC, created_at DESC, id DESC
       LIMIT ${MATCH_COUNT_LIMIT + 1}
    `.execute(db);
    const truncated = txRows.length > MATCH_COUNT_LIMIT;
    const txs: Tx[] = txRows.slice(0, MATCH_COUNT_LIMIT).map((row) => ({
      id: row.id,
      merchantId: row.merchant_id,
      cents: ruleSizeCents(row.amount),
      subject: row.subject,
      lower: row.subject.toLowerCase(),
    }));
    return { itemId, rules, txs, truncated, start, today };
  }

  /** Each rule tried on the transactions, and the rules together as the matcher tries them. */
  private async count(input: {
    itemId: number | null;
    rules: EvaluatedRule[];
    txs: Tx[];
    truncated: boolean;
    start: string;
    today: string;
    deadline: number;
    cpuDeadline: number;
  }): Promise<BudgetItemMatchingRuleCounts> {
    const { itemId, rules, txs: read, start, today, deadline, cpuDeadline } = input;
    const running = rules.filter((rule) => rule.runs);

    // The patterns run: the running rules' (the first MAX_REGEX_RULES_PER_TENANT, in the matcher's
    // order: a ledger can't save more), every one the matcher would run on one of the transactions
    // (its list's cap is counted after the amount, so a ledger with more than the cap, saved before
    // it, may run others), and the named item's own; each once, on each subject once.
    const stages = new RuleStages(running);
    const regexOf = (list: readonly EvaluatedRule[]) => list.filter((rule) => rule.method === 'regex').slice(0, MAX_REGEX_RULES_PER_TENANT);
    const tried = new Set<EvaluatedRule>();
    if (running.filter((rule) => rule.method === 'regex').length > MAX_REGEX_RULES_PER_TENANT) {
      for (const tx of read) for (const list of stages.for(tx.merchantId, tx.cents)) for (const rule of list) if (rule.method === 'regex') tried.add(rule);
    }
    const patterns = [
      ...new Set([...regexOf(running), ...tried, ...regexOf(rules.filter((rule) => itemId !== null && rule.budgetItemId === itemId))].map((rule) => rule.pattern)),
    ];
    const regex =
      patterns.length > 0 && read.length > 0
        ? await regexResults(patterns, [...new Set(read.map((tx) => tx.subject))], deadline)
        : new Map<string, RegexResult>(patterns.map((pattern) => [pattern, { matched: new Set<string>() }]));

    const wins = new Map<number, number>();
    let matched = 0;
    let itemMatched = 0;
    const work = workMeter();
    // Out of time part way, the latest transactions tried so far are the ones counted.
    let counted = read.length;
    for (const [i, tx] of read.entries()) {
      if (Date.now() >= cpuDeadline) {
        counted = i;
        logger.warn({ counted, transactions: read.length }, 'Rule counts stopped part way: the time budget ran out');
        break;
      }
      const lists = stages.for(tx.merchantId, tx.cents);
      await work(lists.reduce((sum, list) => sum + list.length, 0));
      const winner = await firstMatchingRule(lists, tx.subject, (rule) => regexVerdictOf(rule, tx, regex));
      if (!winner) continue;
      matched++;
      if (itemId !== null && winner.budgetItemId === itemId) itemMatched++;
      wins.set(winner.id, (wins.get(winner.id) ?? 0) + 1);
    }

    const txs = read.slice(0, counted);
    const truncated = input.truncated || counted < read.length;

    const skipOf = (rule: EvaluatedRule): RuleCountSkip | null => {
      if (rule.method !== 'regex') return null;
      const result = regex.get(rule.pattern);
      if (!result) return 'not_counted';
      return 'skipped' in result ? result.skipped : null;
    };

    const counts: BudgetItemMatchingRuleCounts['rules'] = [];
    let outOfTime = false;
    for (const rule of rules) {
      outOfTime ||= Date.now() >= cpuDeadline;
      const skipped = outOfTime ? 'not_counted' : skipOf(rule);
      if (!skipped) await work(txs.length);
      counts.push({
        uuid: rule.uuid,
        matches: skipped ? null : txs.filter((tx) => ruleTakes(rule, tx, regex) === true).length,
        wins: skipped || !rule.runs ? null : (wins.get(rule.id) ?? 0),
        skipped,
      });
    }

    return {
      window: { start_date: start, end_date: today, days: MATCH_WINDOW_DAYS },
      transactions: txs.length,
      // Fewer than MATCH_COUNT_LIMIT when the time ran out first.
      limit: counted < read.length ? counted : MATCH_COUNT_LIMIT,
      truncated,
      matched,
      item_matched: itemId === null ? null : itemMatched,
      incomplete: running.some((rule) => skipOf(rule) !== null) || (outOfTime && counts.some((count) => count.skipped === 'not_counted')),
      rules: counts,
    };
  }
}
