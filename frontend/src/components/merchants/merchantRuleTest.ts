import type { MerchantRuleMethod } from '@nuggets/shared';
import { NO_REGEX_VERDICTS, type RegexVerdict } from '../../utils/userRegex';
import type { MerchantRule } from '../../services/api';

/**
 * Trying a bank description against one merchant's rules, in the page: the merchant rules
 * page's "Test rules" panel. It reads the rules the page has and changes nothing.
 *
 * It follows the import's order among the rules that match (the server's MerchantMatcher):
 * an exact rule first, then starts-with, ends-with and contains, the longest text first, and a
 * regex rule only when none of those match (the longest pattern first). Text is compared
 * ignoring case. An import ranks every merchant's rules together, so another merchant's rule
 * can still come first: only this merchant's are tried here.
 *
 * A regex rule isn't run here: the caller runs the patterns off the page's thread
 * (utils/userRegex.ts) and passes each rule's verdict.
 */

/** A rule's method as the rules table and the test result say it. */
export const RULE_METHOD_WORDS: Readonly<Record<MerchantRuleMethod, string>> = {
  exact: 'Exactly',
  contains: 'Contains',
  starts_with: 'Starts with',
  ends_with: 'Ends with',
  regex: 'Regex',
};

/** A rule in a few words: `Starts with “ACME”`. */
export const describeMerchantRule = (rule: Pick<MerchantRule, 'method' | 'matching_text'>): string =>
  `${RULE_METHOD_WORDS[rule.method]} “${rule.matching_text}”`;

const RANK: Readonly<Record<Exclude<MerchantRuleMethod, 'regex'>, number>> = { exact: 1, starts_with: 2, ends_with: 3, contains: 4 };

export interface MerchantRuleTestResult {
  /** The rule of this merchant an import would match the text by, or null when none matches. */
  winner: MerchantRule | null;
  /** How many of its other rules match too. */
  alsoMatching: number;
  /** Regex rules that weren't tried (a pattern the rule form would refuse today, or one that took too long). */
  untested: number;
}

function textMatches(rule: MerchantRule, signal: string): boolean {
  const subject = signal.toLowerCase();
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
    case 'regex':
      return false;
  }
}

/**
 * Which of the merchant's `rules` matches `signal` (a payee, or a description without one).
 * `regexVerdicts`: what each regex rule's pattern made of it, by rule id (`regexRuleVerdicts`).
 */
export function testMerchantRuleText(
  rules: readonly MerchantRule[],
  signal: string,
  regexVerdicts: ReadonlyMap<number, RegexVerdict> = NO_REGEX_VERDICTS,
): MerchantRuleTestResult {
  const text = signal.trim();
  const plain = rules
    .filter((rule): rule is MerchantRule & { method: Exclude<MerchantRuleMethod, 'regex'> } => rule.method !== 'regex')
    .filter((rule) => textMatches(rule, text))
    .sort((a, b) => RANK[a.method] - RANK[b.method] || b.matching_text.length - a.matching_text.length);

  let untested = 0;
  const regex = rules
    .filter((rule) => rule.method === 'regex')
    .sort((a, b) => b.matching_text.length - a.matching_text.length || a.id - b.id)
    .filter((rule) => {
      const verdict = regexVerdicts.get(rule.id) ?? null;
      if (verdict === null) untested += 1;
      return verdict === true;
    });

  const matching = [...plain, ...regex];
  return { winner: matching[0] ?? null, alsoMatching: Math.max(matching.length - 1, 0), untested };
}
