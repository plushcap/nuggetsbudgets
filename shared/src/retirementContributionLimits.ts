/**
 * The IRS's yearly limits on contributions, as the projection caps an account's contributions by
 * them (retirementEngine.ts). Dollars, nominal, by tax year; a projection year reads its own year's
 * table, else the nearest (the last after it, held in real terms, as the tax tables are), brought
 * to the start year's dollars at the plan's inflation. The HSA catch-up is fixed in law, so it
 * shrinks in real terms.
 *
 * - **Workplace plans** (401(k), 403(b), governmental 457, the TSP): a person's own deferrals, over
 *   every such account of theirs, at most `elective_deferral` (26 USC 402(g)), plus the catch-up from
 *   the year they turn 50 (414(v)), the larger one for the years they turn 60 to 63 (SECURE 2.0). An
 *   account's deferrals less their catch-up (the part of the person's deferrals that year past
 *   `elective_deferral`), its employer money and its after-tax money together at most
 *   `annual_additions` (415(c)), and at most the person's wages. After-tax money isn't a deferral:
 *   only 415(c) holds it, and it is cut before the employer's money (the plan stops taking it).
 * - **IRAs**: traditional and Roth together, at most `ira` plus `ira_catch_up` from 50 (219(b)(5)).
 * - **SEP IRAs**: employer money (a self-employed person's own counts as it): the member's and the
 *   employer's together at most the 415(c) limit and 25% of the person's wages (408(j), 404(h));
 *   no deferral limit, no catch-up.
 * - **A traditional or Roth account of no known kind** (no subtype, or one not listed, such as a
 *   "Rollover IRA" named some other way): no IRS limit, only the wages (the plan can't tell which
 *   limit it is under; its owner's limits are theirs to keep to).
 * - **HSAs**: `hsa_family` for a household of more than one person (the plan can't tell the
 *   coverage; a household with others in it most often has family cover), else `hsa_self_only`,
 *   plus $1,000 from the year the owner turns 55 (223(b)(3)).
 *
 * Not modelled: the Roth-only catch-up for higher earners (from 2026), SIMPLE plans' lower limits
 * (a SIMPLE IRA is held to a 401(k)'s),
 * a spousal IRA's contribution from the other spouse's wages, and the separate 457(b) limit.
 */
export interface ContributionLimitTable {
  year: number;
  elective_deferral: number;
  catch_up_50: number;
  catch_up_60_63: number;
  annual_additions: number;
  ira: number;
  ira_catch_up: number;
  hsa_self_only: number;
  hsa_family: number;
}

export const CONTRIBUTION_LIMIT_TABLES: readonly ContributionLimitTable[] = [
  { year: 2026, elective_deferral: 24_500, catch_up_50: 8_000, catch_up_60_63: 11_250, annual_additions: 72_000, ira: 7_500, ira_catch_up: 1_100, hsa_self_only: 4_400, hsa_family: 8_750 },
  { year: 2027, elective_deferral: 25_500, catch_up_50: 8_500, catch_up_60_63: 11_750, annual_additions: 75_000, ira: 7_500, ira_catch_up: 1_100, hsa_self_only: 4_500, hsa_family: 9_000 },
];

/** The HSA catch-up from 55, in dollars: fixed in law (26 USC 223(b)(3)(B)), not indexed. */
export const HSA_CATCH_UP = 1_000;

export const CONTRIBUTION_LIMITS_AS_OF = '2026-11-12';

export const CONTRIBUTION_LIMIT_SOURCES: readonly { label: string; url: string; note: string }[] = [
  {
    label: 'IRS IR-2025-111',
    url: 'https://www.irs.gov/newsroom/401k-limit-increases-to-24500-for-2026-ira-limit-increases-to-7500',
    note: '2026: $24,500 deferrals, $8,000 catch-up ($11,250 at 60 to 63), IRAs $7,500 and $1,100.',
  },
  {
    label: 'IRS: COLA increases for dollar limitations',
    url: 'https://www.irs.gov/retirement-plans/cola-increases-for-dollar-limitations-on-benefits-and-contributions',
    note: '2026: the 415(c) limit, $72,000.',
  },
  {
    label: 'IRS IR-2026-136 and Notice 2026-66',
    url: 'https://www.irs.gov/newsroom/401k-limit-increases-to-25500-for-2027-ira-limit-remains-7500',
    note: '2027: $25,500 deferrals, $8,500 catch-up ($11,750 at 60 to 63), IRAs $7,500 and $1,100, the 415(c) limit $75,000 (Notice 2026-66).',
  },
  { label: 'IRS Rev. Proc. 2025-19', url: 'https://www.irs.gov/pub/irs-drop/rp-25-19.pdf', note: '2026 HSA limits: $4,400 self-only, $8,750 family.' },
  { label: 'IRS Rev. Proc. 2026-24', url: 'https://www.irs.gov/pub/irs-drop/rp-26-24.pdf', note: '2027 HSA limits: $4,500 self-only, $9,000 family.' },
];

const FIRST = CONTRIBUTION_LIMIT_TABLES[0] as ContributionLimitTable;
const LAST = CONTRIBUTION_LIMIT_TABLES[CONTRIBUTION_LIMIT_TABLES.length - 1] as ContributionLimitTable;

/** A year's limits for a person of `age` (their age at the year's end), in cents of the start year's dollars. */
export interface YearContributionLimits {
  /** Workplace deferrals with the catch-up. */
  deferral_cents: number;
  /** The catch-up part of `deferral_cents` (outside the 415(c) limit). */
  catch_up_cents: number;
  annual_additions_cents: number;
  ira_cents: number;
  hsa_cents: number;
}

/** A SEP's share of the person's wages it may take (26 USC 404(h)(1)(C), 408(j)). */
export const SEP_WAGE_SHARE = 0.25;

export function contributionLimitsFor(year: number, startYear: number, inflationPercent: number, age: number, familyHsa: boolean): YearContributionLimits {
  const g = 1 + inflationPercent / 100;
  const table = CONTRIBUTION_LIMIT_TABLES.find((t) => t.year === year) ?? (year < FIRST.year ? FIRST : LAST);
  const indexed = (dollars: number): number => Math.round(dollars * 100 * g ** (startYear - table.year));
  const catchUp = age >= 60 && age <= 63 ? table.catch_up_60_63 : age >= 50 ? table.catch_up_50 : 0;
  const hsaCatchUp = age >= 55 ? Math.round(HSA_CATCH_UP * 100 * g ** (startYear - year)) : 0;
  return {
    deferral_cents: indexed(table.elective_deferral + catchUp),
    catch_up_cents: indexed(catchUp),
    annual_additions_cents: indexed(table.annual_additions),
    ira_cents: indexed(table.ira + (age >= 50 ? table.ira_catch_up : 0)),
    hsa_cents: indexed(familyHsa ? table.hsa_family : table.hsa_self_only) + hsaCatchUp,
  };
}

/**
 * The IRS limit an account is under, by its kind. `inherited`: an inherited (beneficiary) IRA or
 * plan, which takes no contributions at all.
 */
export type ContributionLimitKind = 'workplace' | 'ira' | 'sep' | 'inherited';

/** A subtype as words: lower case, "401(k)" as "401k", "403(b)(7)" as "403b7", punctuation as spaces. */
function subtypeWords(subtype: string): string {
  return subtype
    .toLowerCase()
    .replace(/[()]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * An account kind's limit (accounts.subtype, free text as people type it), the first that matches:
 * 1. inherited or beneficiary (a "BDA" too), not negated ("non-inherited"): `inherited` (no contributions);
 * 2. a SEP (SEP IRA, Roth SEP, SARSEP): `sep`;
 * 3. a SIMPLE IRA: `workplace` (its lower deferral limit isn't modelled: a 401(k)'s is used);
 * 4. any other kind that says IRA (traditional, Roth, rollover; "Rollover IRA 401k" too: the IRA
 *    is the account, the 401(k) where it came from): `ira`;
 * 5. a 401(k) of any kind (solo, individual, SIMPLE, Roth), a 403(b) (403(b)(7) too), a 457(b), the
 *    TSP (the Thrift Savings Plan, Roth TSP too) or a 401(a): `workplace` (a 401(a)'s own money is
 *    held to a deferral's limit, though such plans most often take employer money only);
 * 6. else null: of no known kind (no IRS limit, only the wages).
 */
export function contributionLimitOfSubtype(subtype: string | null | undefined): ContributionLimitKind | null {
  const words = subtypeWords(subtype ?? '');
  // A "non" negates the word it precedes only: "Inherited IRA non-BDA" is still inherited.
  const unnegated = words.replace(/\bnon ?(inherited|inherit|beneficiary|bene|bda)\b/g, ' ');
  const inherited = /\b(inherited|inherit|beneficiary|bene|bda)\b/.test(unnegated);
  if (inherited) return 'inherited';
  if (/\b(sep|sarsep)\b/.test(words)) return 'sep';
  if (/\bsimple ira\b/.test(words)) return 'workplace';
  if (/\bira\b/.test(words)) return 'ira';
  if (/\b(401 ?k|403 ?b\d*|457 ?b?|401 ?a|tsp)\b/.test(words) || /\bthrift savings plan\b/.test(words)) return 'workplace';
  return null;
}

/**
 * What an account's kind (its subtype, as contributionLimitOfSubtype reads it) says of the 10%
 * early-withdrawal tax: a 457(b)'s money never owes it (`exempt`); a workplace plan's (a 401(k),
 * 403(b), 401(a), TSP or 457(b), not an IRA, a SIMPLE IRA included) is free of it after the owner
 * leaves work in or after the year they turn 55 (`rule_of_55`).
 */
export function earlyAccessOfSubtype(subtype: string | null | undefined): { exempt: boolean; rule_of_55: boolean } {
  const words = subtypeWords(subtype ?? '');
  if (contributionLimitOfSubtype(subtype) === 'inherited') return { exempt: false, rule_of_55: false };
  const exempt = /\b457 ?b?\b/.test(words);
  const rule = !/\bira\b/.test(words) && (exempt || /\b(401 ?k|403 ?b\d*|401 ?a|tsp)\b/.test(words) || /\bthrift savings plan\b/.test(words));
  return { exempt, rule_of_55: rule };
}

/**
 * Which IRS limit an account's contributions are under: a mixed account is a workplace plan; a
 * traditional or Roth account the kind its `contribution_limit` says (an IRA's, a SEP's, a
 * workplace plan's, as contributionLimitOfSubtype reads its subtype; absent, a workplace plan's;
 * null, none but the wages: `wages`); an HSA its own; any other kind none. An inherited account
 * takes no contributions, whatever its treatment.
 */
export function contributionLimitKind(account: {
  tax_treatment: string | null;
  contribution_limit?: ContributionLimitKind | null | undefined;
}): ContributionLimitKind | 'hsa' | 'wages' | null {
  if (account.contribution_limit === 'inherited') return 'inherited';
  switch (account.tax_treatment) {
    case 'mixed':
      return 'workplace';
    case 'traditional':
    case 'roth':
      return account.contribution_limit === undefined ? 'workplace' : (account.contribution_limit ?? 'wages');
    case 'hsa':
      return 'hsa';
    default:
      return null;
  }
}

/**
 * Whether an account takes after-tax (not Roth) money from its member: a workplace plan's, as the
 * projection reads it ({@link contributionLimitKind} of its subtype). The plans refuse after-tax
 * money for any other account.
 */
export function takesAfterTaxMoney(account: { tax_treatment: string | null; subtype: string | null | undefined }): boolean {
  return contributionLimitKind({ tax_treatment: account.tax_treatment, contribution_limit: contributionLimitOfSubtype(account.subtype) }) === 'workplace';
}
