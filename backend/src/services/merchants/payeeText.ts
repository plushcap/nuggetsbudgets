import { MAX_RULE_TEXT_LENGTH } from '@nuggets/shared';

/**
 * A bank's payee text, read for suggesting merchant rules (ruleSuggestions.ts). Pure text
 * work: what is proposed here is only a candidate, and the database counts what it matches with
 * the import's own conditions.
 *
 * A payee is read as words, leaving out what changes from one purchase to the next:
 * - a card processor's prefix ending in `*` (`SQ *`, `TST*`, `SP *`, `PP*`, `PAYPAL *`) and a
 *   leading `POS`, `DEBIT`, `PURCHASE` or `CHECKCARD` (with `PURCHASE` after it);
 * - everything from the next `*` on (an order reference: `AMZN MKTP US*2K3AB1`);
 * - every word with a digit in it: store numbers, card digits, dates, phone numbers;
 * - a two-letter state code (or `US`/`USA`) at the end.
 * Words are runs of letters (any script), digits, `&`, `'` and `-`; anything else (spaces, `#`,
 * `.`, `/`) separates them.
 */

/** A word of a payee, where it is in the text. */
export interface PayeeWord {
  /** The word as the bank wrote it. */
  text: string;
  /** Upper case, without apostrophes or hyphens: what words are compared by. */
  key: string;
  /** Whether it has a digit in it (a store number, a date): left out of the payee's words. */
  numeric: boolean;
  start: number;
  end: number;
}

const PROCESSOR_PREFIX = /^\s*(?:(?:SQ|TST|SP|PP|PAYPAL)\s?\*\s*|(?:POS|DEBIT|PURCHASE|CHECKCARD)(?:\s+PURCHASE)?\s+)/i;
const WORD = /[\p{L}\p{M}\p{N}&'’-]+/gu;
const TRAILING_PLACE = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME',
  'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'PR',
  'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'US', 'USA',
]);

/** Words of a business name that say nothing about which business it is. */
const NAME_FILLER = new Set(['THE', 'AND', 'OF', 'INC', 'LLC', 'LTD', 'CO', 'CORP', 'CORPORATION', 'COMPANY', 'PLC', 'LLP']);

const keyOf = (word: string): string => word.toUpperCase().replace(/['’-]/g, '');

/** The words of `text` from `start` to `end` that have a letter (or `&`) in them; digit-only runs separate them too. */
function wordsIn(text: string, start: number, end: number): PayeeWord[] {
  const words: PayeeWord[] = [];
  for (const match of text.slice(start, end).matchAll(WORD)) {
    const key = keyOf(match[0]);
    const numeric = /\p{N}/u.test(key);
    if (!numeric && !/[\p{L}&]/u.test(key)) continue; // a lone hyphen or apostrophe
    const at = start + (match.index ?? 0);
    words.push({ text: match[0], key, numeric, start: at, end: at + match[0].length });
  }
  return words;
}

/** Every word of the payee after a processor's prefix and before a `*` reference, numbers included. */
function allPayeeWords(raw: string): PayeeWord[] {
  const prefix = PROCESSOR_PREFIX.exec(raw);
  const start = prefix ? prefix[0].length : 0;
  const star = raw.indexOf('*', start);
  return wordsIn(raw, start, star === -1 ? raw.length : star);
}

/** A payee's words, less a processor's prefix, a reference after `*`, words with digits and a trailing state. */
export function payeeWords(raw: string): PayeeWord[] {
  const words = allPayeeWords(raw).filter((word) => !word.numeric);
  const last = words[words.length - 1];
  if (words.length >= 2 && last && TRAILING_PLACE.has(last.key)) words.pop();
  return words;
}

/** A payee as {@link payeeWords} reads it, upper case, one space between words: `HOME DEPOT SPRINGFIELD`. */
export function normalisePayee(raw: string): string {
  return payeeWords(raw)
    .map((word) => word.text.toUpperCase())
    .join(' ');
}

/** What a payee is compared with: the words of a merchant's name and of its rules' texts. */
export interface NameWords {
  keys: ReadonlySet<string>;
  /** The first word of the name that says which business it is: a run of one word must be it. */
  first: string;
  /** The whole name without spaces (`HOMEDEPOT`), for a bank that writes it as one word; '' when short. */
  squashed: string;
}

/** The words of a merchant's name and of its (non-regex) rules' texts that say which business it is. */
export function nameWords(name: string, ruleTexts: readonly string[] = []): NameWords {
  const significant = (text: string) => wordsIn(text, 0, text.length).filter((word) => !word.numeric && !NAME_FILLER.has(word.key));
  const own = significant(name);
  const keys = new Set<string>(own.map((word) => word.key));
  for (const text of ruleTexts) for (const word of significant(text)) keys.add(word.key);
  const squashed = own.map((word) => word.key).join('');
  return { keys, first: own[0]?.key ?? '', squashed: squashed.length >= 5 ? squashed : '' };
}

const VOWEL = /[AEIOUY]/;

/**
 * Whether `short` is a bank's abbreviation of `long`: the same first letter, then only
 * consonants of it, in order (`AMZN` for `AMAZON`, `WLMRT` for `WALMART`), at least three
 * letters and half the word. A word with a vowel after its first letter is a word of its own
 * (`TART` isn't `TARGET`).
 */
function abbreviates(short: string, long: string): boolean {
  if (short.length < 3 || short.length >= long.length || short[0] !== long[0] || short.length * 2 < long.length) return false;
  if (VOWEL.test(short.slice(1))) return false;
  let at = 0;
  for (const letter of long) if (letter === short[at]) at += 1;
  return at === short.length;
}

/** Whether a payee word stands for a word of the name: the same, the name in one word, or an abbreviation of one. */
function resembles(key: string, name: NameWords): boolean {
  if (name.keys.has(key)) return true;
  if (name.squashed !== '' && key === name.squashed) return true;
  for (const word of name.keys) if (abbreviates(key, word)) return true;
  return false;
}

/** Whether one word alone says which business it is: the name's first word (or an abbreviation of it), or the whole name. */
function standsAlone(key: string, name: NameWords): boolean {
  return key === name.first || key === name.squashed || (name.first !== '' && abbreviates(key, name.first));
}

/**
 * The longest run of consecutive payee words that each stand for a word of the name (the
 * first, of two as long), as the bank wrote it (`text`, from its first word's start to its
 * last's end, so it is in the payee as written) and compared (`key`). A word with a digit
 * breaks a run, so a store number is never in the text. Null when no word resembles one, the
 * run is one word that isn't the name's first (`BURGER` alone for "Sample Burger"), it has
 * fewer than three letters, or its text is longer than a rule's may be.
 */
export function resemblingRun(raw: string, name: NameWords): { text: string; key: string } | null {
  const words = allPayeeWords(raw);
  let best: { from: number; to: number } | null = null;
  let from = -1;
  const better = (to: number) => {
    const run = words.slice(from, to);
    if (run.length === 1 && !standsAlone(run[0]?.key ?? '', name)) return false;
    return best === null || to - from > best.to - best.from;
  };
  for (let i = 0; i <= words.length; i += 1) {
    const word = words[i];
    if (word && !word.numeric && resembles(word.key, name)) {
      if (from === -1) from = i;
      continue;
    }
    if (from !== -1 && better(i)) best = { from, to: i };
    from = -1;
  }
  if (!best) return null;
  const run = words.slice(best.from, best.to);
  const first = run[0];
  const last = run[run.length - 1];
  if (!first || !last) return null;
  const key = run.map((word) => word.key).join(' ');
  const text = raw.slice(first.start, last.end);
  if (key.replace(/ /g, '').length < 3 || text.length > MAX_RULE_TEXT_LENGTH) return null;
  return { text, key };
}

/**
 * The method for a rule of `text` that matches each of `payees`: `exact` when every one is the
 * text (ignoring case), `starts_with` when the text is short (under five characters, where
 * "contains" would catch too much) and every one starts with it, else `contains`.
 */
export function proposedMethod(text: string, payees: readonly string[]): 'exact' | 'starts_with' | 'contains' {
  const upper = text.toUpperCase();
  const subjects = payees.map((payee) => payee.trim().toUpperCase());
  if (subjects.length > 0 && subjects.every((subject) => subject === upper)) return 'exact';
  if (upper.length < 5 && subjects.length > 0 && subjects.every((subject) => subject.startsWith(upper))) return 'starts_with';
  return 'contains';
}
