/**
 * The text of a merchant matching rule suggested from the merchant's name: what Add merchant
 * offers as "contains …" while the name is typed. The server counts what it would match.
 */

/** Legal forms at the end of a business name, which a bank's text seldom carries. */
const LEGAL_FORMS: ReadonlySet<string> = new Set(['inc', 'llc', 'l.l.c', 'ltd', 'co', 'corp', 'corporation', 'company', 'plc', 'llp']);

/** Whitespace as `\s` reads it (the regular expressions' class): what `trim()` removes. */
const isSpace = (ch: string): boolean => ch.trim() === '';

/**
 * `text` without a legal form at its end (" Inc.", ", LLC", " Co"): the form, an optional dot after
 * it, and the spaces and commas before it; the text unchanged when it has none. A form counts only
 * after a space or comma, so "Co" alone is a name. Scanned from the end, without a regular
 * expression: a pattern anchored at the end backtracks over a long run of spaces and commas.
 */
function withoutLegalForm(text: string): string {
  const end = text.endsWith('.') ? text.length - 1 : text.length;
  let start = end;
  while (start > 0 && !isSpace(text[start - 1] ?? '') && text[start - 1] !== ',') start--;
  if (start === 0 || !LEGAL_FORMS.has(text.slice(start, end).toLowerCase())) return text;
  let cut = start;
  while (cut > 0 && (isSpace(text[cut - 1] ?? '') || text[cut - 1] === ',')) cut--;
  return text.slice(0, cut);
}

/** `text` without the spaces, commas and dots at its end. */
function withoutTrailingPunctuation(text: string): string {
  let end = text.length;
  while (end > 0 && (isSpace(text[end - 1] ?? '') || text[end - 1] === ',' || text[end - 1] === '.')) end--;
  return text.slice(0, end);
}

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
  for (let next = withoutLegalForm(text); next !== text; next = withoutLegalForm(text)) text = next.trim();
  text = withoutTrailingPunctuation(text).slice(0, MAX_RULE_TEXT_LENGTH).trim();
  return text.length >= MIN_SUGGESTED_RULE_TEXT ? text : null;
}
