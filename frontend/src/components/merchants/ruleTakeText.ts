import type { MerchantRuleMatchCount } from '@nuggets/shared';

/** `count` and the noun for it: "1 transaction", "1,204 transactions". */
export const plural = (count: number, one: string, many: string): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;

type AutoCreatedMerchant = MerchantRuleMatchCount['autoCreatedMerchants'][number];

/**
 * Whether an auto-created merchant goes when its matches move: every one of its transactions
 * matches and no closed budget period holds one, so it is left with none (the server merges it
 * away only then, as it finds it).
 */
export const mergedAway = (m: AutoCreatedMerchant): boolean => m.count === m.total && m.closedCount === 0;

/** What a rule may take: the matches without a merchant and those under auto-created merchants. */
export const takeableCount = (count: Pick<MerchantRuleMatchCount, 'unmatchedCount' | 'autoCreatedCount'>): number =>
  count.unmatchedCount + count.autoCreatedCount;

const names = (merchants: readonly AutoCreatedMerchant[], show: (m: AutoCreatedMerchant) => string) => merchants.map(show).join(', ');

/**
 * "12 matches are under merchants the import created: HOME DEPOT 4821 (3), HOME DEPOT 0193 (2),
 * and 3 more merchants. They can move here; a merchant left with none is merged away."
 */
export function autoCreatedSummary(count: MerchantRuleMatchCount): string {
  const listed = count.autoCreatedMerchants;
  const more = count.autoCreatedMerchantCount - listed.length;
  const named = names(listed, (m) => `${m.name} (${m.count.toLocaleString()})`);
  const where = count.autoCreatedMerchantCount === 1 ? 'a merchant' : 'merchants';
  const rest = more > 0 ? `, and ${plural(more, 'more merchant', 'more merchants')}` : '';
  return `${plural(count.autoCreatedCount, 'match is', 'matches are')} under ${where} the import created: ${named}${rest}. They can move here; a merchant left with none is merged away.`;
}

/**
 * The confirmation before a take (POST …/take-rule-matches): how many transactions move to
 * `merchantName` and from where, the auto-created merchants merged away and those kept (with
 * the transactions the rule doesn't match, or a closed month's), and what a closed month holds.
 * `changed`: asked again, after the server refused a take because the matches had changed.
 */
export function takeConfirmation(count: MerchantRuleMatchCount, merchantName: string, changed = false): { title: string; message: string } {
  const moving = takeableCount(count) - count.closedCount;
  const listed = count.autoCreatedMerchants;
  const merged = listed.filter(mergedAway);
  const kept = listed.filter((m) => !mergedAway(m));
  const more = count.autoCreatedMerchantCount - listed.length;
  const from = [
    count.unmatchedCount > 0 ? `${plural(count.unmatchedCount, 'has', 'have')} no merchant` : null,
    count.autoCreatedCount > 0
      ? `${plural(count.autoCreatedCount, 'is', 'are')} under ${plural(count.autoCreatedMerchantCount, 'merchant', 'merchants')} the import created`
      : null,
  ].filter((part): part is string => part !== null);
  const sentences = [
    changed ? 'The matches changed after they were counted, so nothing moved yet. As they are now:' : null,
    `Of the imported transactions the rule matches, ${from.join(' and ')}.`,
    count.closedCount > 0
      ? `${plural(count.closedCount, 'is', 'are')} in a closed budget period and ${count.closedCount === 1 ? 'keeps its' : 'keep their'} merchant; the other ${plural(moving, 'moves', 'move')} to ${merchantName}.`
      : `${moving === 1 ? 'It moves' : `All ${moving.toLocaleString()} move`} to ${merchantName}.`,
    merged.length > 0 ? `Merged away into ${merchantName}, as nothing is left under them: ${names(merged, (m) => m.name)}.` : null,
    kept.length > 0
      ? `Kept, with the transactions that stay: ${names(kept, (m) => `${m.name} (${plural(m.total - m.count + m.closedCount, 'stays', 'stay')})`)}.`
      : null,
    more > 0 ? `${plural(more, 'more merchant', 'more merchants')} the import created ${more === 1 ? 'is' : 'are'} merged away too if nothing is left under ${more === 1 ? 'it' : 'them'}.` : null,
    count.otherMerchantCount > 0 ? 'Transactions of other merchants keep their merchant.' : null,
  ].filter((sentence): sentence is string => sentence !== null);
  return {
    title: `Move ${plural(moving, 'transaction', 'transactions')} to ${merchantName}?`,
    message: sentences.join(' '),
  };
}
