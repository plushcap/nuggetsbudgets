import { sql } from 'kysely';
import type { CountedMerchantRuleMethod } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { closedAmong, closedPeriodNamesOfTransactions, periodsOfTransactions } from '../budgetPeriods/closedPeriods.js';
import { lockTransactions } from '../transactions/locks.js';
import { MerchantError, merchantNotFoundBrief } from './MerchantError.js';
import { lockMerchants, markChosenByPerson, merchantIdOf, MerchantService } from './MerchantService.js';
import { ruleMatches, takeable, takeableToken, windowStart } from './ruleSuggestions.js';

const logger = createLogger({ service: 'MerchantRuleTake' });

/** The most transactions one take moves: a rule matching more is refused (422 TOO_MANY_RULE_MATCHES). */
export const TAKE_RULE_MATCHES_LIMIT = 5000;

/** The set counted isn't the set there now: nothing changed. */
export const ruleMatchesChanged = (): MerchantError =>
  new MerchantError(409, {
    error: 'The matches have changed',
    code: 'RULE_MATCHES_CHANGED',
    message: 'The transactions this rule matches changed after they were counted, so nothing was moved. Look at the new count, then try again.',
  });

export const tooManyRuleMatches = (): MerchantError =>
  new MerchantError(422, {
    error: 'Too many matches',
    code: 'TOO_MANY_RULE_MATCHES',
    message: `The rule matches more than ${TAKE_RULE_MATCHES_LIMIT.toLocaleString('en-US')} transactions, more than can be moved at once. Make it narrower, or use Find transactions.`,
  });

export interface TakenRuleMatches {
  merchantName: string;
  movedCount: number;
  fromUnassignedCount: number;
  fromAutoCreatedCount: number;
  skippedClosedCount: number;
  mergedMerchants: Array<{ uuid: string; name: string }>;
  message: string;
}

const plural = (count: number, one: string, many: string) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/**
 * Gives the merchant `merchantUuid` names what its rule `method` / `text` matches and it may
 * take (the count's `unmatchedCount` and `autoCreatedCount`, ruleSuggestions.ts): the imported
 * transactions of the last twelve months that have no merchant or are under a merchant the
 * import created and nobody touched (autoCreatedMerchants.ts). Then each of those merchants
 * left with no transaction at all is merged into it (MerchantService.merge); one that still
 * has others (older, not imported, not matched, or held by a closed period) stays.
 *
 * In the request's transaction, in the order merging takes its rows: the merchants first (the
 * auto-created ones FOR UPDATE, so nobody edits, tags or gives one a rule meanwhile; this one
 * FOR KEY SHARE), then the transactions, in id order, then their periods. Under those locks
 * the set is read again and compared with `matchesToken`, the count's: when it isn't the set the
 * person was shown (a transaction came, went or changed merchant, or a period holding one was
 * closed or reopened; a merchant was edited, or given or lost other transactions), the take is
 * refused with 409 RULE_MATCHES_CHANGED and nothing changes. A transaction a closed budget
 * period holds (its own, a split's, its transfer's) keeps its merchant (`skippedClosedCount`).
 * The merchant taking them is marked a person's (markChosenByPerson). Everything runs
 * under RLS: only this ledger's rows are read, locked or written.
 */
export async function takeRuleMatches(
  merchantUuid: string,
  method: CountedMerchantRuleMethod,
  text: string,
  matchesToken: string
): Promise<TakenRuleMatches> {
  const merchantId = await merchantIdOf(merchantUuid);
  if (!merchantId) throw merchantNotFoundBrief();
  const since = await windowStart();
  const pool = () => ruleMatches(method, text, since).where(takeable(merchantId));

  // The auto-created merchants it takes from, as they are before anything is locked.
  const sources = (
    await pool().select('t.merchant_id').distinct().where('t.merchant_id', 'is not', null).execute()
  ).map((row) => row.merchant_id as number);
  const locked = await lockMerchants([{ id: merchantId, forDelete: false }, ...sources.map((id) => ({ id, forDelete: true }))]);
  if (!locked.has(merchantId)) throw merchantNotFoundBrief();
  // A person chose it for the rule: a merchant the import created is theirs now, and no other
  // rule takes from it or merges it away.
  await markChosenByPerson(merchantId);

  const before = await pool().select('t.id').orderBy('t.id').limit(TAKE_RULE_MATCHES_LIMIT + 1).execute();
  if (before.length > TAKE_RULE_MATCHES_LIMIT) throw tooManyRuleMatches();
  const lockedIds = new Set(before.map((row) => row.id));
  if (lockedIds.size > 0) await lockTransactions((eb) => eb('id', 'in', [...lockedIds]));

  // Under the locks: the set as it is now, every row locked, and every merchant it is under one
  // of those locked (it was auto-created as they were locked).
  const rows = await pool().select(['t.id', 't.merchant_id']).orderBy('t.id').execute();
  if (rows.some((row) => !lockedIds.has(row.id) || (row.merchant_id !== null && !locked.has(row.merchant_id)))) throw ruleMatchesChanged();

  // Every period a change to them touches, locked FOR SHARE (a close or reopen waits for this
  // take, and this take for one under way) before the set is compared with the one counted, so
  // the comparison and the move see the same periods closed: a period closed or reopened while
  // the take waited for it is a changed set. Those a closed one holds keep their merchant, as
  // assertTransactionsOpen would refuse a change to them: their own period, a split's, their
  // transfer's other side's.
  const ids = rows.map((row) => row.id);
  await closedAmong(await periodsOfTransactions(ids));
  if ((await takeableToken(pool())) !== matchesToken) throw ruleMatchesChanged();
  const closed = new Set((await closedPeriodNamesOfTransactions(ids)).keys());
  const open = rows.filter((row) => !closed.has(row.id));
  if (open.length > 0) {
    await getDb()
      .updateTable('transactions')
      .set({ merchant_id: merchantId, updated_at: sql<Date>`CURRENT_TIMESTAMP` })
      .where('id', 'in', open.map((row) => row.id))
      .execute();
  }
  const fromAutoCreatedCount = open.filter((row) => row.merchant_id !== null).length;

  // The auto-created merchants of the set (as they stood under the locks) left with nothing.
  const candidates = [...new Set(rows.flatMap((row) => (row.merchant_id === null ? [] : [row.merchant_id])))];
  const merged: Array<{ id: number; uuid: string; name: string }> = [];
  if (candidates.length > 0) {
    const stillUsed = new Set(
      (
        await getDb().selectFrom('transactions').select('merchant_id').distinct().where('merchant_id', 'in', candidates).execute()
      ).map((row) => row.merchant_id)
    );
    const emptied = candidates.filter((id) => !stillUsed.has(id));
    if (emptied.length > 0) {
      const named = await getDb().selectFrom('merchants').select(['id', 'uuid', 'name']).where('id', 'in', emptied).orderBy('name').orderBy('id').execute();
      const merchants = new MerchantService();
      for (const source of named) {
        await merchants.merge(source.uuid, merchantUuid);
        merged.push(source);
      }
    }
  }

  const { name: merchantName } = await getDb().selectFrom('merchants').select('name').where('id', '=', merchantId).executeTakeFirstOrThrow();
  logger.info(
    { merchantId, moved: open.length, fromAutoCreated: fromAutoCreatedCount, skippedClosed: closed.size, merged: merged.map((m) => m.id) },
    'Gave a merchant its new rule’s matches'
  );

  const parts = [`Gave "${merchantName}" ${plural(open.length, 'transaction', 'transactions')}`];
  if (merged.length > 0) parts.push(`merged away ${merged.map((m) => m.name).join(', ')}`);
  if (closed.size > 0) parts.push(`${plural(closed.size, 'transaction', 'transactions')} in a closed budget period ${closed.size === 1 ? 'was' : 'were'} left as ${closed.size === 1 ? 'it is' : 'they are'}`);
  return {
    merchantName,
    movedCount: open.length,
    fromUnassignedCount: open.length - fromAutoCreatedCount,
    fromAutoCreatedCount,
    skippedClosedCount: closed.size,
    mergedMerchants: merged.map(({ uuid, name }) => ({ uuid, name })),
    message: parts.join('; '),
  };
}
