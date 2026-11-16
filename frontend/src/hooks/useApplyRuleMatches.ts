import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CountedMerchantRuleMethod, MerchantRuleMatches, MerchantTakeRuleMatches } from '@nuggets/shared';
import { applyMerchantRules, countMerchantRuleMatches, takeMerchantRuleMatches } from '../services/api';
import { takeConfirmation, takeableCount } from '../components/merchants/ruleTakeText';
import { errorCode } from '../utils/errors';
import { invalidateTransactionData } from './queries';
import type { UseConfirmationOptions } from './useConfirmation';

/** What giving a merchant a new rule's matches did: the server's words, and how many changed. */
export interface AppliedRuleMatches {
  updatedCount: number;
  message: string;
}

/**
 * Gives the merchant the imported transactions without a merchant that its rule (`method`,
 * `text`) matches now: counted again as it runs (not from an earlier count), then applied with
 * `onlyWithoutMerchant`, so a transaction that has a merchant by then keeps it. The newest 500
 * at most, as the count lists them.
 */
export function useApplyRuleMatches(): (merchant: { uuid: string }, rule: { method: CountedMerchantRuleMethod; text: string }) => Promise<AppliedRuleMatches> {
  const queryClient = useQueryClient();
  return useCallback(
    async (merchant, rule) => {
      const fresh = await countMerchantRuleMatches({ ...rule, merchantUuid: merchant.uuid });
      if (fresh.unmatchedIds.length === 0) {
        return { updatedCount: 0, message: 'No imported transaction without a merchant matches it now.' };
      }
      const result = await applyMerchantRules(merchant.uuid, fresh.unmatchedIds, { onlyWithoutMerchant: true });
      // The merchant changed on these transactions (and with it, budget items and tags).
      invalidateTransactionData(queryClient);
      return { updatedCount: result.updatedCount, message: result.message };
    },
    [queryClient],
  );
}

/**
 * Gives the merchant what its rule matches among the imported transactions without a merchant
 * or under auto-created merchants, merging away those it empties, as the count `matchesToken`
 * names them (the server refuses a set that changed since: 409 RULE_MATCHES_CHANGED). One
 * request; the merchants merged away leave the lists, so every merchant query is refreshed too.
 */
export function useTakeRuleMatches(): (
  merchant: { uuid: string },
  rule: { method: CountedMerchantRuleMethod; text: string; matchesToken: string },
) => Promise<MerchantTakeRuleMatches> {
  const queryClient = useQueryClient();
  return useCallback(
    async (merchant, rule) => {
      const result = await takeMerchantRuleMatches(merchant.uuid, rule);
      invalidateTransactionData(queryClient);
      return result;
    },
    [queryClient],
  );
}

/** How many times a take is asked again after the matches changed under it. */
const TAKE_RETRIES = 2;

/**
 * A take behind its confirmation: asks (takeConfirmation, from `count`), then takes as `count`
 * names them. When the server answers that the matches changed since (409
 * RULE_MATCHES_CHANGED), they are counted again and the person asked again, with the new count
 * (twice at most; then the refusal is thrown). Null when the person says no, or nothing would
 * move (the rule matches nothing it may take, or a closed budget period holds all of it). `asked`: the first count was confirmed already (Add
 * merchant asks before it saves).
 */
export function useConfirmedTake(
  confirmAsync: (options?: Partial<UseConfirmationOptions>) => Promise<boolean>,
  buttons: { confirmText: string; cancelText: string },
): (
  merchant: { uuid: string; name: string },
  rule: { method: CountedMerchantRuleMethod; text: string },
  count: MerchantRuleMatches,
  opts?: { asked?: boolean },
) => Promise<MerchantTakeRuleMatches | null> {
  const take = useTakeRuleMatches();
  const { confirmText, cancelText } = buttons;
  return useCallback(
    async (merchant, rule, count, opts = {}) => {
      let current = count;
      let asked = opts.asked === true;
      for (let retry = 0; ; retry += 1) {
        // Nothing that would move: what matches is held by closed budget periods.
        if (takeableCount(current) - current.closedCount <= 0) return null;
        if (!asked && !(await confirmAsync({ ...takeConfirmation(current, merchant.name, retry > 0), variant: 'warning', confirmText, cancelText }))) {
          return null;
        }
        try {
          return await take(merchant, { ...rule, matchesToken: current.matchesToken });
        } catch (error) {
          if (errorCode(error) !== 'RULE_MATCHES_CHANGED' || retry >= TAKE_RETRIES) throw error;
          current = await countMerchantRuleMatches({ ...rule, merchantUuid: merchant.uuid });
          asked = false;
        }
      }
    },
    [take, confirmAsync, confirmText, cancelText],
  );
}
