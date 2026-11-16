/**
 * The text of a merchant matching rule suggested from the merchant's name: what Add merchant
 * offers as "contains …" while the name is typed. The server counts what it would match.
 */

/** A legal form at the end of a business name, which a bank's text seldom carries. */
const LEGAL_SUFFIX = /[\s,]+(?:inc|llc|l\.l\.c|ltd|co|corp|corporation|company|plc|llp)\.?$/i;

/** Shorter than this, a contains rule would match too much to suggest. */
export const MIN_SUGGESTED_RULE_TEXT = 3;

/** The longest rule text suggested or counted (a regex rule's pattern is capped at the same). */
export const MAX_RULE_TEXT_LENGTH = 200;

/**
 * A rule text for a merchant named `name`, or null when what is left is too short to suggest.
 * The name as typed, less what a bank's text seldom has: apostrophes (`Lowe's` is `LOWES` at
 * the bank), a leading "The " and a trailing legal form (", Inc.", " LLC", " Co"). Spaces are
 * collapsed. Case is kept: rules match ignoring it.
 */
export function ruleTextFromMerchantName(name: string): string | null {
  let text = name.replace(/['’`]/g, '').replace(/\s+/g, ' ').trim();
  text = text.replace(/^the\s+/i, '');
  while (LEGAL_SUFFIX.test(text)) text = text.replace(LEGAL_SUFFIX, '').trim();
  text = text.replace(/[\s,.]+$/, '').slice(0, MAX_RULE_TEXT_LENGTH).trim();
  return text.length >= MIN_SUGGESTED_RULE_TEXT ? text : null;
}
