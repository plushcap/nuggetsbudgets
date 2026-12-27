/**
 * What a transaction in an investment account is: a contribution, a fee, a dividend, an exchange.
 * The built-in kinds are fixed, since the reports read them; a household renames them and adds its
 * own types, each under a kind it counts as (investment_activity_types).
 *
 * Most rows need no one to say: {@link suggestActivity} reads the bank's wording whenever a row is
 * shown, and nothing it finds is stored. Only a person's answers are, and they go first.
 */

export const ACTIVITY_GROUPS = ['money_in', 'money_out', 'earnings', 'costs', 'internal'] as const;
export type ActivityGroup = (typeof ACTIVITY_GROUPS)[number];
export const ACTIVITY_GROUP_LABELS: Readonly<Record<ActivityGroup, string>> = {
  money_in: 'Money in',
  money_out: 'Money out',
  earnings: 'Earnings',
  costs: 'Costs',
  internal: 'Internal moves',
};

/** The built-in kinds, in the order the pickers and reports list them (transaction_activities.kind). */
export const ACTIVITY_KINDS = [
  'contribution',
  'rollover',
  'shares_received',
  'withdrawal',
  'dividend',
  'interest',
  'capital_gain_distribution',
  'realized_gain',
  'fee',
  'advisory_fee',
  'trading_fee',
  'plan_fee',
  'regulatory_fee',
  'tax_withheld',
  'transfer',
  'roth_conversion',
  'exchange',
  'purchase',
  'sale',
  'dividend_reinvestment',
  'return_of_capital',
  'stock_split',
  'merger_spinoff',
  'opening_balance',
  'balance_adjustment',
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

interface KindInfo {
  group: ActivityGroup;
  label: string;
  /** The way its money usually goes: 1 into the account's cash or value, -1 out of it, 0 either. */
  sign: 1 | -1 | 0;
  /** What it means, for the Help page and the info buttons. */
  help: string;
}

export const ACTIVITY_KIND_INFO: Readonly<Record<ActivityKind, KindInfo>> = {
  contribution: { group: 'money_in', label: 'Contribution', sign: 1, help: 'New money put into the account, by you or your employer. One whose source is an employer match is shown as Employer match.' },
  rollover: { group: 'money_in', label: 'Rollover', sign: 1, help: 'Money moved in from another retirement plan.' },
  shares_received: { group: 'money_in', label: 'Shares received', sign: 0, help: 'Shares that came in without being bought here, such as a stock vest. Their value is already in your pay.' },
  withdrawal: { group: 'money_out', label: 'Withdrawal', sign: -1, help: 'Money taken out of the account, a required distribution included.' },
  dividend: { group: 'earnings', label: 'Dividend', sign: 1, help: 'Paid by a stock or fund you hold.' },
  interest: { group: 'earnings', label: 'Interest', sign: 1, help: 'Paid on cash or a bond.' },
  capital_gain_distribution: { group: 'earnings', label: 'Capital gain distribution', sign: 1, help: 'A gain a fund passes on to you. For taxes, the account’s 1099-DIV is what counts.' },
  realized_gain: { group: 'earnings', label: 'Realized gain or loss', sign: 0, help: 'What a sale made or lost against its cost. It comes from the shares sold or an imported file, so it can’t be chosen, and it moves no money.' },
  fee: { group: 'costs', label: 'Fee', sign: -1, help: 'A charge whose kind the bank doesn’t say.' },
  advisory_fee: { group: 'costs', label: 'Advisory fee', sign: -1, help: 'Charged for managing the account.' },
  trading_fee: { group: 'costs', label: 'Trading fee', sign: -1, help: 'A commission on a purchase or sale.' },
  plan_fee: { group: 'costs', label: 'Plan fee', sign: -1, help: 'Charged by a retirement plan for running it.' },
  regulatory_fee: { group: 'costs', label: 'Regulatory fee', sign: -1, help: 'A small charge the broker passes on, such as the SEC fee on a sale.' },
  tax_withheld: { group: 'costs', label: 'Tax withheld', sign: -1, help: 'Tax taken in the account, such as on a stock vest. It never feeds the tax estimate, because your paycheck or tax form already has it.' },
  transfer: { group: 'internal', label: 'Transfer', sign: 0, help: 'Money moved between your own accounts or brokers.' },
  roth_conversion: { group: 'internal', label: 'Roth conversion', sign: 0, help: 'Money moved to Roth inside the same plan.' },
  exchange: { group: 'internal', label: 'Exchange', sign: 0, help: 'One investment swapped for another.' },
  purchase: { group: 'internal', label: 'Purchase', sign: -1, help: 'Cash turned into shares.' },
  sale: { group: 'internal', label: 'Sale', sign: 1, help: 'Shares turned into cash.' },
  dividend_reinvestment: { group: 'internal', label: 'Dividend reinvestment', sign: -1, help: 'Shares bought with a dividend the day it was paid.' },
  return_of_capital: { group: 'internal', label: 'Return of capital', sign: 1, help: 'Part of what you paid for an investment, handed back.' },
  stock_split: { group: 'internal', label: 'Stock split', sign: 0, help: 'More shares at a lower price. No money moves.' },
  merger_spinoff: { group: 'internal', label: 'Merger or spin-off', sign: 0, help: 'Shares changed by what a company did.' },
  opening_balance: { group: 'internal', label: 'Opening balance', sign: 0, help: 'Where the account’s history starts.' },
  balance_adjustment: { group: 'internal', label: 'Balance adjustment', sign: 0, help: 'What Nuggets adds to match the bank’s balance: mostly price changes.' },
};

export const activityGroupOf = (kind: ActivityKind): ActivityGroup => ACTIVITY_KIND_INFO[kind].group;

/** The kinds a person can give a transaction: a realized gain is worked out from the shares sold, never typed. */
export const CHOOSABLE_ACTIVITY_KINDS: readonly ActivityKind[] = ACTIVITY_KINDS.filter((kind) => kind !== 'realized_gain');

const FEE_KINDS: ReadonlySet<ActivityKind> = new Set(['fee', 'advisory_fee', 'trading_fee', 'plan_fee', 'regulatory_fee']);
export const isFeeKind = (kind: ActivityKind | null): boolean => kind !== null && FEE_KINDS.has(kind);

/** Which pot of a retirement account a row belongs to (investment_activity_details.source). */
export const ACTIVITY_SOURCES = [
  'pre_tax',
  'roth',
  'after_tax',
  'roth_in_plan_conversion',
  'employer_match',
  'roth_employer_match',
  'rollover',
  'roth_rollover',
  'profit_sharing',
] as const;
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];
export const ACTIVITY_SOURCE_INFO: Readonly<Record<ActivitySource, { label: string; help: string }>> = {
  pre_tax: { label: 'Pre-tax', help: 'Came out of pay before income tax. Taxed when you take it out.' },
  roth: { label: 'Roth', help: 'Came out of pay after income tax. Tax-free later, under the Roth rules.' },
  after_tax: { label: 'After-tax', help: 'Put in after income tax, past the yearly pre-tax and Roth limit. Its growth is taxed unless it is converted to Roth.' },
  roth_in_plan_conversion: { label: 'Roth in-plan conversion', help: 'Moved to Roth inside the plan, usually from After-tax.' },
  employer_match: { label: 'Employer match', help: 'Put in by your employer to match yours. Taxed when you take it out.' },
  roth_employer_match: { label: 'Roth employer match', help: 'An employer match paid into Roth. It is taxed in the year it is paid.' },
  rollover: { label: 'Rollover', help: 'Moved in from another plan, before tax.' },
  roth_rollover: { label: 'Roth rollover', help: 'Moved in from another plan’s Roth money.' },
  profit_sharing: { label: 'Profit sharing', help: 'Put in by your employer apart from any match.' },
};

const MATCH_SOURCES: ReadonlySet<ActivitySource> = new Set(['employer_match', 'roth_employer_match']);

/** What a row of the kind is called: a household's own name for it, else the built-in one; a contribution from the employer's match is that. */
export function activityName(kind: ActivityKind, named: string | null, sources: readonly (ActivitySource | null)[] = []): string {
  if (named !== null) return named;
  if (kind === 'contribution' && sources.length > 0 && sources.every((source) => source !== null && MATCH_SOURCES.has(source))) return 'Employer match';
  return ACTIVITY_KIND_INFO[kind].label;
}

/** Whether `cents` goes the other way than money of the kind does: a bank feed has some signs wrong. */
export const activitySignUnusual = (kind: ActivityKind | null, cents: number): boolean => {
  const sign = kind === null ? 0 : ACTIVITY_KIND_INFO[kind].sign;
  return sign !== 0 && cents !== 0 && Math.sign(cents) !== sign;
};

/** A transaction as the suggestion reads it. */
export interface ActivityCandidate {
  /** The bank's own words. */
  text: string;
  cents: number;
  /** transactions.type. */
  type: string;
  /** What the dividends found of it (dividends.ts): paid, bought with one, or perhaps one. */
  dividend: 'dividend' | 'reinvestment' | 'possible' | null;
  /** For one side of a linked pair: whether the other side is in an investment account; null for no pair. */
  pairedWithInvestment: boolean | null;
}

/** Each wording's kind, the first that fits. Words a fund's name can have ("Exchange-Traded", "Interest Rate") are left out. */
const WORDINGS: readonly (readonly [RegExp, ActivityKind])[] = [
  [/\bwith(?:holding|held)\b|\bforeign tax\b|\b(?:federal|state|medicare|fica|social security) tax\b|^\W*journaled rsu\b/i, 'tax_withheld'],
  [/\b(?:advisory|advis[eo]r|management|wrap)\s+fees?\b/i, 'advisory_fee'],
  [/\bcommissions?\b|\btrad(?:e|ing)\s+fees?\b/i, 'trading_fee'],
  [/\b(?:sec|taf|finra|regulatory)\b.*\bfees?\b/i, 'regulatory_fee'],
  [/\b(?:plan|record\s*keeping|admin(?:istrative|istration)?)\s+fees?\b/i, 'plan_fee'],
  [/\bfees?\b/i, 'fee'],
  [/\broth\b.*\bconver\w*|\bconver\w*.*\broth\b/i, 'roth_conversion'],
  [/\bcap(?:ital)?\W+gains?\b/i, 'capital_gain_distribution'],
  [/\breturn\s+of\s+(?:capital|principal)\b/i, 'return_of_capital'],
  [/\broll\s*-?\s*over\b/i, 'rollover'],
  [/\bcontributions?\b|\b(?:employer|company)\s+match\b/i, 'contribution'],
  [/\bwithdrawals?\b|\bdistributions?\b|\brmd\b/i, 'withdrawal'],
  [/\breinvest\w*/i, 'dividend_reinvestment'],
  [/\bdividends?\s+(?:received|paid|payment|payout)\b|^\W*dividends?\W*$/i, 'dividend'],
  [/\binterest\b(?!\W+rate)/i, 'interest'],
  [/\b(?:you\s+)?sold\b|\bsell\b|\bsale\b|\bredemption\b|\bredeemed\b/i, 'sale'],
  [/\b(?:you\s+)?bought\b|\bbuy\b|\bpurchased?\b/i, 'purchase'],
  [/\bexchanged?\b(?!\W*traded)/i, 'exchange'],
  [/\bvest(?:ed|ing)?\b|\brsus?\b|\bshares?\s+(?:received|deposited)\b/i, 'shares_received'],
  [/\btransfer(?:s|red|in|out)?\b|\bacat\b|\bjournal(?:ed)?\b/i, 'transfer'],
  [/\bdeposits?\b/i, 'contribution'],
];

/** The kind a row most likely is, or null when nothing says. */
export function suggestActivity({ text, cents, type, dividend, pairedWithInvestment }: ActivityCandidate): ActivityKind | null {
  if (type === 'starting balance') return 'opening_balance';
  if (type === 'balance adjustment') return 'balance_adjustment';
  if (pairedWithInvestment !== null) return pairedWithInvestment ? 'transfer' : cents < 0 ? 'withdrawal' : 'contribution';
  if (dividend === 'dividend') return 'dividend';
  if (dividend === 'reinvestment') return 'dividend_reinvestment';
  const found = WORDINGS.find(([words]) => words.test(text))?.[1] ?? null;
  // Money in called a reinvestment is the dividend it was, or one taken back: a person is asked.
  if ((found === 'dividend_reinvestment' && cents > 0) || (found === 'dividend' && cents < 0)) return null;
  return found;
}

/**
 * What a person's answer is remembered under, for the rows of an account that say the same: the
 * wording in capitals without numbers, which change from row to row ("BUY 1.52 VTI").
 */
export function activityWordingKey(text: string): string {
  return text
    .toUpperCase()
    .replace(/[.'’]/g, '')
    .replace(/[^A-Z0-9&]+/g, ' ')
    .split(' ')
    .filter((word) => /[A-Z]/.test(word))
    .join(' ')
    .slice(0, 500)
    .trimEnd();
}
