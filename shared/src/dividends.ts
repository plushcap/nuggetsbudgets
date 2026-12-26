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
  /** The purchases that reinvested a long-term gain or returned capital: no dividend's, and no spending either. */
  otherPurchases: number[];
}

/** A cash payment up to this many times the fund's largest settled dividend reads as one more; above, it may be a sale. */
export const DIVIDEND_IN_LINE_TIMES = 3;
/** The same for one with a purchase beside it, which a year's last payment may well exceed 3 times; above, the purchase may be one taken back. */
export const REINVESTED_IN_LINE_TIMES = 10;

/** The words of a fund's name that say what it is, not which: a bank adds and drops them. */
const FILLER = new Set(['ETF', 'ETFS', 'FUND', 'INDEX', 'INDEXFUND', 'SHARES', 'SHARE', 'CLASS', 'THE', 'INC', 'TRUST']);
const FUND_WORDS = /\b(ETFS?|FUND|INDEXFUND)\b/i;
const DIVIDEND_WORD = /\bdividends?\b/i;
/** Text that calls the payment a dividend, whatever else it names: "Qualified dividend", "DIVIDEND RECEIVED", or that word alone. */
const CALLED_DIVIDEND = /\b(?:qualified|ordinary|cash|reinvested)\s+dividends?\b|\bdividends?\s+(?:received|paid|payments?|payouts?|reinv\w*|allocation)\b|^[^a-z]*dividends?[^a-z]*$/i;
/** The word before or after a name, so not a part of it: "High Dividend Yield" is another fund than "High-Yield". */
const DIVIDEND_AT_AN_END = /^\W*dividends?\b|\bdividends?\W*$/i;
/** The words such text adds around the payer's name. */
const DIVIDEND_WORDS = /\b(?:qualified|ordinary|cash|reinv\w*|dividends?|received|paid|payments?|payouts?|allocation|sweep|of|on|from|revers\w*|cancel\w*|correct\w*|adjust\w*)\b/gi;
/** Text of a row that takes an earlier one back. */
const TAKEN_BACK_WORDS = /\b(?:revers\w*|cancel\w*|correct\w*|adjust\w*)\b/i;
/** Text of money out that bought shares, so isn't a dividend taken back. */
const BOUGHT_WORDS = /\b(?:reinv\w*|bought|buy|purchased?)\b/i;
/** Text of a gain a fund passes on, and of capital it returns. */
const GAIN_WORDS = /\bcap(?:ital)?\W+gains?\b|\b(?:long\W*term|lt)\b.*\bgains?\b/i;
const RETURNED_WORDS = /\breturn\s+of\s+(?:capital|principal)\b/i;
/** The gain's own term, beside the word or at the text's end: anywhere else it is the fund's name ("Short-Term Bond ETF"). */
const SHORT_GAIN = /\b(?:short\W*term|st)\W+(?:cap(?:ital)?\W+)?gains?\b|\bgains?\W+(?:dist\w*\W+)?(?:short\W*term|st)\W*$/i;
const LONG_GAIN = /\b(?:long\W*term|lt)\W+(?:(?:and\W+)?(?:short\W*term|st)\W+)?(?:cap(?:ital)?\W+)?gains?\b|\bgains?\W+(?:dist\w*\W+)?(?:long\W*term|lt)\W*$/i;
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
  const added = CALLED_DIVIDEND.test(text) || DIVIDEND_AT_AN_END.test(text) || TAKEN_BACK_WORDS.test(text);
  return named === null && added ? securityNamed(text.replace(DIVIDEND_WORDS, ' '), securities) : named;
}

/** Whether `text` says more than that it is a dividend, so it can stand for one fund: "DIVIDEND RECEIVED" is every fund's. */
export function namesPayer(text: string): boolean {
  return words(text.replace(DIVIDEND_WORDS, ' ')).some((word) => /[A-Z]/.test(word));
}

/**
 * Whether the text says the payment is a dividend; `maybe` when it has the word but may only name a
 * fund that does ("US Dividend Equity ETF", whose sales say it too), or names another reason as well.
 */
function saysDividend(text: string, payer: DividendSecurity | undefined): boolean | 'maybe' {
  if (!DIVIDEND_WORD.test(text)) return false;
  const other = OTHER_WORDS.test(text);
  if (CALLED_DIVIDEND.test(text)) return other || TAKEN_BACK_WORDS.test(text) ? 'maybe' : true;
  if (other) return false;
  if (TAKEN_BACK_WORDS.test(text)) return 'maybe';
  if (!payer) return 'maybe';
  return DIVIDEND_WORD.test(payer.name) ? false : true;
}

/** Whether a fund's payment isn't an ordinary dividend: a long-term gain (box 2a) or returned capital. A short-term gain is one (box 1a). */
const isNotOrdinary = (text: string): boolean => RETURNED_WORDS.test(text) || (GAIN_WORDS.test(text) && (LONG_GAIN.test(text) || !SHORT_GAIN.test(text)));

/** A row money came in by, with who paid it. */
interface PaidRow {
  row: DividendCandidate;
  securityId: number | null;
  /** The security, or the name when none fits: what its payments are compared under. */
  fund: string;
  isFund: boolean;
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
  const payerOfRow = (row: DividendCandidate): DividendSecurity | undefined => byId.get(payerIdOf(row.text) ?? NaN);
  const { gone, doubtful } = takenBack(inOrder, payerOfRow);

  // Money out by day, amount and name: what a reinvested dividend's purchase is looked up in.
  const matchKey = (row: DividendCandidate): string => `${row.date}|${Math.abs(row.cents)}|${fundNameKey(row.text)}`;
  const purchases = new Map<string, number[]>();
  for (const row of inOrder) {
    if (row.cents >= 0 || gone.has(row.id)) continue;
    const ids = purchases.get(matchKey(row));
    if (ids) ids.push(row.id);
    else purchases.set(matchKey(row), [row.id]);
  }

  const dividends: FoundDividend[] = [];
  const possible: PossibleDividend[] = [];
  /** The largest settled dividend of each fund, in cents, whenever it was paid. */
  const largest = new Map<string, number>();
  const settle = ({ row, securityId, fund }: PaidRow, reason: DividendReason) => {
    // Each purchase is one dividend's.
    dividends.push({ transactionId: row.id, reason, purchaseId: purchases.get(matchKey(row))?.shift() ?? null, securityId });
    largest.set(fund, Math.max(largest.get(fund) ?? 0, row.cents));
  };
  const ask = ({ row, securityId }: PaidRow) => possible.push({ transactionId: row.id, securityId });

  /** The largest payment of each fund a person said yes to though its purchase reads as the bank taking it back. */
  const confirmed = new Map<string, number>();
  const maybeBought: PaidRow[] = [];
  const paired = new Map<string, PaidRow[]>();
  const unsettled: PaidRow[] = [];
  for (const row of inOrder) {
    if (row.cents <= 0 || row.choice === false) continue;
    const securityId = payerIdOf(row.text);
    const payer = payerOfRow(row);
    const paid: PaidRow = { row, securityId, fund: securityId === null ? fundNameKey(row.text) : `#${securityId}`, isFund: payer ? payer.isFund : FUND_WORDS.test(row.text) };
    const says = saysDividend(row.text, payer);
    if (row.choice) {
      settle(paid, 'person');
      // Text that names nobody is every fund's: a yes is about that payment only.
      if (doubtful.has(row.id) && (payer || namesPayer(row.text))) confirmed.set(paid.fund, Math.max(confirmed.get(paid.fund) ?? 0, row.cents));
    }
    else if (gone.has(row.id)) continue;
    else if (isNotOrdinary(row.text)) ask(paid);
    else if (doubtful.has(row.id)) maybeBought.push(paid);
    else if (says === true) settle(paid, 'text');
    else if (OTHER_WORDS.test(row.text) || TAKEN_BACK_WORDS.test(row.text)) {
      if (says === 'maybe') ask(paid);
    } else if (purchases.has(matchKey(row)) && (securityId !== null || paid.isFund || says === 'maybe')) {
      const others = paired.get(paid.fund);
      if (others) others.push(paid);
      else paired.set(paid.fund, [paid]);
    } else unsettled.push({ ...paid, isFund: paid.isFund || says === 'maybe' });
  }

  // One yes about a fund whose purchases are called dividends too settles the others like it.
  for (const paid of maybeBought) {
    if (paid.row.cents <= (confirmed.get(paid.fund) ?? 0) * DIVIDEND_IN_LINE_TIMES) settle(paid, 'fund');
    else ask(paid);
  }

  // A purchase the bank took back looks the same as a reinvested dividend, but for its size. So each
  // is compared with the fund's next largest, and the last one left with the account's other funds:
  // one far above, or with nothing to compare, is asked about.
  const settlePaired = (some: readonly PaidRow[]) => {
    for (const paid of [...some].sort((a, b) => a.row.id - b.row.id)) {
      if (purchases.get(matchKey(paid.row))?.length) settle(paid, 'purchase');
      else unsettled.push(paid);
    }
  };
  const alone: PaidRow[] = [];
  for (const [fund, ofFund] of paired) {
    ofFund.sort((a, b) => b.row.cents - a.row.cents);
    const settled = largest.get(fund) ?? 0;
    const inLine = ofFund.findIndex(({ row }, at) => row.cents <= Math.max(settled, ofFund[at + 1]?.row.cents ?? 0) * REINVESTED_IN_LINE_TIMES);
    const last = ofFund.at(-1);
    if (inLine >= 0) {
      ofFund.slice(0, inLine).forEach(ask);
      settlePaired(ofFund.slice(inLine));
    } else if (last) {
      ofFund.slice(0, -1).forEach(ask);
      alone.push(last);
    }
  }
  const ofAccount = Math.max(0, ...largest.values());
  for (const paid of alone) {
    if (paid.row.cents <= ofAccount * REINVESTED_IN_LINE_TIMES) settlePaired([paid]);
    else ask(paid);
  }

  // What is left is a dividend when its fund has paid about as much before (or since). A company's
  // stock named alone is as likely sold.
  const compared = new Map(largest);
  for (const paid of unsettled) {
    const before = compared.get(paid.fund);
    if (before !== undefined && paid.isFund && paid.row.cents <= before * DIVIDEND_IN_LINE_TIMES) settle(paid, 'fund');
    else if (paid.isFund || before !== undefined) ask(paid);
  }
  const otherPurchases = inOrder.flatMap((row) => {
    if (row.cents <= 0 || row.choice === true || gone.has(row.id) || !isNotOrdinary(row.text)) return [];
    return purchases.get(matchKey(row))?.shift() ?? [];
  });
  return { dividends, possible, otherPurchases };
}

/**
 * The dividends the bank took back, with the rows that did: `gone` count for nothing. Money out
 * called a dividend is one, for the last payment of its amount by the same payer. With no word that
 * says so it may as well be the shares the payment bought: `doubtful`, bought the same day or later. A row
 * that does say so still takes a doubtful payment back.
 */
function takenBack(inOrder: readonly DividendCandidate[], payerOfRow: (row: DividendCandidate) => DividendSecurity | undefined): { gone: Set<number>; doubtful: Set<number> } {
  const gone = new Set<number>();
  const doubtful = new Set<number>();
  /** The payments so far that are called a dividend or name a security, by amount, oldest first. */
  const payments = new Map<number, DividendCandidate[]>();
  // Of one day's rows the payments go first, whatever order the bank sent them in.
  const byDay = [...inOrder].sort((a, b) => (a.date === b.date ? Number(a.cents < 0) - Number(b.cents < 0) || a.id - b.id : a.date < b.date ? -1 : 1));
  for (const row of byDay) {
    const payer = payerOfRow(row);
    const reversal = TAKEN_BACK_WORDS.test(row.text) && (DIVIDEND_WORD.test(row.text) || payer !== undefined);
    if (row.cents > 0) {
      if (reversal || (!payer && saysDividend(row.text, payer) !== true)) continue;
      const same = payments.get(row.cents);
      if (same) same.push(row);
      else payments.set(row.cents, [row]);
      continue;
    }
    if (!reversal && (BOUGHT_WORDS.test(row.text) || saysDividend(row.text, payer) !== true)) continue;
    const same = payments.get(-row.cents) ?? [];
    let at = same.length - 1;
    while (at >= 0 && ((!reversal && doubtful.has(same[at]?.id ?? NaN)) || !(fundNameKey(same[at]?.text ?? '') === fundNameKey(row.text) || (payer ? payerOfRow(same[at] ?? row)?.id === payer.id : reversal && !namesPayer(row.text))))) at -= 1;
    const payment = same[at];
    if (payment && !reversal) {
      doubtful.add(payment.id);
      continue;
    }
    gone.add(row.id);
    if (!payment) continue;
    gone.add(payment.id);
    same.splice(at, 1);
  }
  return { gone, doubtful };
}
