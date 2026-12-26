/** Left out of a number before its last four are taken: spaces, dashes and zero-width characters. */
const SEPARATORS = /[\s\u200B-\u200D\u2060\uFEFF-]+/g;

/** The last four characters of `number`, separators left out, counted as characters (never half an emoji). */
const lastFour = (number: string | null | undefined): string => Array.from((number ?? '').replace(SEPARATORS, '')).slice(-4).join('');

/**
 * An account's number as the pages show it: its last four characters behind two dots
 * ("••1009"), enough to tell two accounts of one bank apart without the number in full.
 * Spaces and dashes are left out first ("1234-5678 9012" is "••9012"). null when no number
 * is stored.
 */
export const accountNumberTail = (number: string | null | undefined): string | null => {
  const kept = lastFour(number);
  return kept ? `••${kept}` : null;
};

/**
 * `name` with the account's number after it ("Amex - Platinum ••1009"), or `name` alone when
 * there is no number, or when the name already ends with those four characters on their own
 * ("Amex - Platinum *1009", "Amex (1009)": an account named so before the number was shown).
 * A shorter number is always shown: "Checking 2017" ending in a stored "7" says nothing.
 */
export const withAccountNumber = (name: string, number: string | null | undefined): string => {
  const kept = lastFour(number);
  if (!kept) return name;
  const escaped = kept.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = Array.from(kept).length === 4 && new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}\\)?$`, 'iu').test(name.trimEnd());
  return named ? name : `${name} ••${kept}`;
};
