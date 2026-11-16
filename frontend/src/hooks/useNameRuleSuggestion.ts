import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { merchantRuleCreateSchema, ruleTextFromMerchantName, type CountedMerchantRuleMethod, type MerchantRuleMatches } from '@nuggets/shared';
import { countMerchantRuleMatches } from '../services/api';
import { merchantRuleMatchesKey, useMerchantRuleMatchesQuery, type UnsavedMerchantRule } from './queries';
import { plural, takeableCount } from '../components/merchants/ruleTakeText';

/** How long the typing rests before the rule is counted. */
export const RULE_COUNT_DEBOUNCE_MS = 400;

/** `value`, once it has stayed the same for `delay` ms. */
function useDebouncedValue<T>(value: T, delay: number, same: (a: T, b: T) => boolean): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (same(value, settled)) return undefined;
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, settled, delay, same]);
  return settled;
}

const sameRule = (a: UnsavedMerchantRule | null, b: UnsavedMerchantRule | null) =>
  a === b || (a !== null && b !== null && a.method === b.method && a.text === b.text);

export interface NameRuleSuggestion {
  method: CountedMerchantRuleMethod;
  setMethod: (method: CountedMerchantRuleMethod) => void;
  /** The rule's text: made from the name as it is typed, until the person changes it. */
  text: string;
  setText: (text: string) => void;
  /** Whether the text is the person's own, not the name's. */
  textEdited: boolean;
  /** Back to the text made from the name. */
  resetText: () => void;
  /**
   * Whether the rule is added with the merchant: the person's choice, else on when it matches
   * something it may take (without a merchant, or under an auto-created merchant) and no other
   * merchant's.
   */
  include: boolean;
  setInclude: (include: boolean) => void;
  /**
   * Whether its matches are given to the new merchant once it is saved (those without a merchant,
   * and those under auto-created merchants, which are then merged away when left with none): the
   * person's choice for this rule, else on only when every match is one it may take (it matches
   * no other merchant's), and never when it matches none.
   */
  applyNow: boolean;
  setApplyNow: (applyNow: boolean) => void;
  /** The count of the rule as it is now; null before one has come back (or with nothing to count). */
  count: MerchantRuleMatches | null;
  /** Whether the count shown is for an earlier text (a new one is on its way), or failed. */
  counting: boolean;
  countFailed: boolean;
  /** Why the rule can't be saved as it is (the rule routes' own check), or null. */
  problem: string | null;
  /** The rule to save with the merchant: null when it isn't to be added. */
  ruleToSave: { method: CountedMerchantRuleMethod; matching_text: string } | null;
  /** Why the merchant can't be saved yet: the rule was ticked but can't be saved as it is. Null when it can. */
  blocked: string | null;
  /**
   * Before saving: when the rule to add hasn't been counted as it is now (typed since, the count
   * on its way), counts it and answers why to stop (it would also match other merchants'
   * transactions, or the box was ticked by a count the rule no longer has); null to go on.
   */
  checkBeforeSave: () => Promise<string | null>;
  /**
   * The count of the rule to save as it is now: the one shown when it is current, else counted
   * again. Saving moves what it names (its `matchesToken`), so a confirmation shows it.
   */
  countForSave: () => Promise<MerchantRuleMatches | null>;
}

/**
 * Add merchant's "suggest a rule from the name": a rule (contains, by default) whose text is the
 * name as a bank would write it (ruleTextFromMerchantName), counted by the server as the name is
 * typed (debounced), with a checkbox to add it and another to give the merchant its matches.
 */
export function useNameRuleSuggestion(name: string): NameRuleSuggestion {
  const queryClient = useQueryClient();
  const [method, setMethodState] = useState<CountedMerchantRuleMethod>('contains');
  const [ownText, setOwnText] = useState<string | null>(null);
  const [includeChoice, setIncludeChoice] = useState<boolean | null>(null);
  // The person's choice to give the rule its matches, for the rule it was made for: a change of
  // rule (its method, its text, or the name it is made from) goes back to the default.
  const [applyChoice, setApplyChoice] = useState<{ rule: string; apply: boolean } | null>(null);

  const text = ownText ?? ruleTextFromMerchantName(name) ?? '';
  const trimmed = text.trim();
  const checked = merchantRuleCreateSchema.safeParse({ method, matching_text: trimmed });
  const problem = trimmed === '' ? null : checked.success ? null : (checked.error.issues[0]?.message ?? 'This rule can’t be saved');
  const valid = trimmed !== '' && checked.success;

  const current = useMemo<UnsavedMerchantRule | null>(() => (valid ? { method, text: trimmed } : null), [valid, method, trimmed]);
  const settled = useDebouncedValue(current, RULE_COUNT_DEBOUNCE_MS, sameRule);
  const query = useMerchantRuleMatchesQuery(settled);
  const count = current === null ? null : (query.data ?? null);
  const fresh = count !== null && !query.isPlaceholderData && sameRule(settled, current) && count.matching_text === trimmed && count.method === method;

  // Unticked by itself, the box follows the latest count of a rule that can be saved: on when it
  // matches something and no other merchant's transactions. While the rule is being changed it
  // keeps what it was (checkBeforeSave counts a rule not counted yet before it is saved); a rule
  // that can't be saved is never added unless the person ticked it (then the save is blocked).
  const [defaultInclude, setDefaultInclude] = useState(false);
  const countedDefault = fresh ? takeableCount(count) > 0 && count.otherMerchantCount === 0 : null;
  // Kept as state during render (React's way to follow a value), not in an effect.
  if (countedDefault !== null && countedDefault !== defaultInclude) setDefaultInclude(countedDefault);
  const include = includeChoice ?? (valid && (countedDefault ?? defaultInclude));
  const ruleKey = `${method}\u0000${trimmed}`;
  const applyDefault = count !== null && takeableCount(count) > 0 && count.otherMerchantCount === 0;
  const applyNow = include && count !== null && takeableCount(count) > 0 && (applyChoice?.rule === ruleKey ? applyChoice.apply : applyDefault);

  const setMethod = (next: CountedMerchantRuleMethod) => setMethodState(next);
  const setText = (next: string | null) => setOwnText(next);

  const checkBeforeSave = async (): Promise<string | null> => {
    if (!include || !valid || fresh || current === null) return null;
    const now = await queryClient.fetchQuery({ queryKey: merchantRuleMatchesKey(current), queryFn: () => countMerchantRuleMatches(current) });
    if (now.otherMerchantCount > 0) {
      return `The rule also matches ${plural(now.otherMerchantCount, 'transaction', 'transactions')} of other merchants. Check it, then save again.`;
    }
    if (includeChoice === null && takeableCount(now) === 0) {
      return 'The rule matches no imported transaction now. Check it, then save again.';
    }
    return null;
  };

  return {
    method,
    setMethod,
    text,
    setText,
    textEdited: ownText !== null,
    resetText: () => setText(null),
    include,
    setInclude: setIncludeChoice,
    applyNow,
    setApplyNow: (apply: boolean) => setApplyChoice({ rule: ruleKey, apply }),
    count,
    counting: current !== null && !fresh && !query.isError,
    countFailed: query.isError,
    problem,
    ruleToSave: include && valid ? { method, matching_text: trimmed } : null,
    blocked: include && !valid ? (problem ?? 'Enter the text to match, or untick “Also add this rule”.') : null,
    checkBeforeSave,
    countForSave: async () => {
      if (current === null) return null;
      if (fresh) return count;
      return queryClient.fetchQuery({ queryKey: merchantRuleMatchesKey(current), queryFn: () => countMerchantRuleMatches(current) });
    },
  };
}
