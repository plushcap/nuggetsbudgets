/**
 * Finding the dividends among an investment account's transactions: the one place it is decided.
 *
 * A bank feed rarely says "dividend". Schwab's gives only the fund's name, which it abbreviates
 * and changes, and a reinvested dividend comes as two rows of a day: the money in, and the same
 * amount out for the shares. So a row is a dividend by its text, by its purchase, or by naming a
 * fund held in the account that has paid like this before; one that only might be is asked about.
 * Amounts are whole cents, signed as the ledger has them (money in is above 0).
 */

/** A transaction of the account. Every row passed is of that one account. */
export interface DividendCandidate {
  id: number;
  /** 'YYYY-MM-DD'. */
  date: string;
  cents: number;
  /** What the bank wrote. */
  text: string;
  /** What a person said of it: a dividend or not; null when nobody has. */
  choice: boolean | null;
}

/** A security held in the account, now or before. */
export interface DividendSecurity {
  id: number;
  ticker: string;
  name: string;
  /** Whether it is a fund (an ETF, a mutual fund, a money market fund) rather than one company's stock. */
  isFund: boolean;
}

/** Why a row is a dividend: a person said so, its text does, its purchase shows it, or its fund has paid like it. */
export type DividendReason = 'person' | 'text' | 'purchase' | 'fund';

export interface FoundDividend {
  transactionId: number;
  reason: DividendReason;
  /** The purchase it was reinvested in; null for one paid in cash. */
  purchaseId: number | null;
  /** The security that paid it; null when the text doesn't settle which. */
  securityId: number | null;
}

/** A row that may be a dividend: a person is asked. */
export interface PossibleDividend {
  transactionId: number;
  securityId: number | null;
}

export interface DividendMatches {
  dividends: FoundDividend[];
  possible: PossibleDividend[];
}

/** A cash payment up to this many times the fund's largest settled dividend reads as one more; above, it may be a sale. */
export const DIVIDEND_IN_LINE_TIMES = 3;

/** The words of a fund's name that say what it is, not which: a bank adds and drops them. */
const FILLER = new Set(['ETF', 'ETFS', 'FUND', 'INDEX', 'INDEXFUND', 'SHARES', 'SHARE', 'CLASS', 'THE', 'INC', 'TRUST']);
const FUND_WORDS = /\b(ETFS?|FUND|INDEXFUND)\b/i;
const DIVIDEND_WORD = /\bdividends?\b/i;
/** Text that calls the payment a dividend, whatever else it names: "Qualified dividend", "DIVIDEND RECEIVED". */
const CALLED_DIVIDEND = /^\W*(?:(?:qualified|ordinary|cash|reinvested)\s+)?dividends?\b|\bdividends?\s+(?:received|paid|payment|payout|reinvest\w*|allocation)\b/i;
/** The words such text adds around the payer's name. */
const DIVIDEND_WORDS = /\b(?:qualified|ordinary|cash|reinvest\w*|dividends?|received|paid|payment|payout|on|from)\b/gi;
/** Text that says money moved for another reason: a sale, a transfer, interest. */
const OTHER_WORDS = /\b(sold|sale|sell|redemption|redeemed|transfer(?:red)?|journal(?:ed)?|interest|deposit|withdrawal|fee|acat)\b/i;

/** How a security's name is compared and remembered: capitals, single spaces, no punctuation ("U.S." is "US"), at most 500 letters. */
export function fundNameKey(text: string): string {
  return text
    .toUpperCase()
    .replace(/[.'’]/g, '')
    .replace(/[^A-Z0-9&]+/g, ' ')
    .trim()
    .slice(0, 500)
    .trimEnd();
}

const words = (text: string): string[] => fundNameKey(text).split(' ').filter((word) => word !== '' && !FILLER.has(word));

/** Whether every letter of `short` is in `long`, in order. */
function abbreviates(short: string, long: string): boolean {
  let at = 0;
  for (const letter of long) if (letter === short[at]) at += 1;
  return at === short.length;
}

/**
 * The one held security `text` names, or null when none or several fit. A name fits when it is the
 * security's ticker or name, or shortens the name ("SCHWAB FUNDMNTL US LARGECOM ETF"); an exact one
 * goes before a shortened one. The first word is never shortened, and at least half the name is there.
 */
export function securityNamed(text: string, securities: readonly DividendSecurity[]): number | null {
  const key = fundNameKey(text);
  if (key === '') return null;
  const named = words(text);
  const compact = named.join('');
  const exact = securities.filter((security) => fundNameKey(security.ticker) === key || words(security.name).join('') === compact);
  const fits = exact.length > 0 ? exact : securities.filter((security) => {
    const full = words(security.name);
    const whole = full.join('');
    return named.length > 0 && named[0] === full[0] && compact.length * 2 >= whole.length && abbreviates(compact, whole);
  });
  return fits.length === 1 ? (fits[0]?.id ?? null) : null;
}

/** The security a row's text names, with or without the words that call it a dividend. */
function payerOf(text: string, securities: readonly DividendSecurity[], names: ReadonlyMap<string, number>): number | null {
  const named = names.get(fundNameKey(text)) ?? securityNamed(text, securities);
  return named === null && DIVIDEND_WORD.test(text) ? securityNamed(text.replace(DIVIDEND_WORDS, ' '), securities) : named;
}

/** Whether the text says the payment is a dividend. A fund may have the word in its name ("US Dividend Equity ETF"), and its sales then say it too. */
function saysDividend(text: string, payer: DividendSecurity | undefined): boolean {
  if (CALLED_DIVIDEND.test(text)) return true;
  return DIVIDEND_WORD.test(text) && !(payer ? DIVIDEND_WORD.test(payer.name) : FUND_WORDS.test(text));
}

/**
 * The dividends of one account's rows. `names` are the fund names a person has settled
 * ({@link fundNameKey} to the security), which go before a guess from the text.
 */
export function findDividends(
  rows: readonly DividendCandidate[],
  securities: readonly DividendSecurity[],
  names: ReadonlyMap<string, number> = new Map()
): DividendMatches {
  const inOrder = [...rows].sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1));
  const byId = new Map(securities.map((security) => [security.id, security]));
  // A bank repeats the same few texts for years: each is matched to a security once.
  const payers = new Map<string, number | null>();
  const payerIdOf = (text: string): number | null => {
    let payerId = payers.get(text);
    if (payerId === undefined) {
      payerId = payerOf(text, securities, names);
      payers.set(text, payerId);
    }
    return payerId;
  };

  // Money out by day, amount and name: what a reinvested dividend's purchase is looked up in.
  const matchKey = (row: DividendCandidate): string => `${row.date}|${Math.abs(row.cents)}|${fundNameKey(row.text)}`;
  const purchases = new Map<string, number[]>();
  for (const row of inOrder) {
    if (row.cents >= 0) continue;
    const ids = purchases.get(matchKey(row));
    if (ids) ids.push(row.id);
    else purchases.set(matchKey(row), [row.id]);
  }

  const dividends: FoundDividend[] = [];
  const unsettled: { row: DividendCandidate; securityId: number | null; isFund: boolean }[] = [];
  /** The largest settled dividend of each security, in cents, whenever it was paid. */
  const largest = new Map<number, number>();

  for (const row of inOrder) {
    if (row.cents <= 0 || row.choice === false) continue;
    const securityId = payerIdOf(row.text);
    const payer = securityId === null ? undefined : byId.get(securityId);
    const matching = purchases.get(matchKey(row));
    const isFund = payer ? payer.isFund : FUND_WORDS.test(row.text);

    let reason: DividendReason | null = null;
    if (row.choice) reason = 'person';
    else if (saysDividend(row.text, payer)) reason = 'text';
    else if (OTHER_WORDS.test(row.text)) continue;
    else if (matching !== undefined && matching.length > 0 && (securityId !== null || isFund)) reason = 'purchase';

    if (reason === null) {
      unsettled.push({ row, securityId, isFund });
      continue;
    }
    // Each purchase is one dividend's.
    dividends.push({ transactionId: row.id, reason, purchaseId: matching?.shift() ?? null, securityId });
    if (securityId !== null) largest.set(securityId, Math.max(largest.get(securityId) ?? 0, row.cents));
  }

  // What is left is a dividend when its fund has paid about as much before (or since).
  const possible: PossibleDividend[] = [];
  for (const { row, securityId, isFund } of unsettled) {
    const paid = securityId === null ? undefined : largest.get(securityId);
    if (paid !== undefined && row.cents <= paid * DIVIDEND_IN_LINE_TIMES) {
      dividends.push({ transactionId: row.id, reason: 'fund', purchaseId: null, securityId });
    } else if (isFund || paid !== undefined) {
      possible.push({ transactionId: row.id, securityId });
    }
  }
  return { dividends, possible };
}
