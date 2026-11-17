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
 *   account's member and employer money together, less the catch-up, at most `annual_additions`
 *   (415(c)), and at most the person's wages.
 * - **IRAs**: traditional and Roth together, at most `ira` plus `ira_catch_up` from 50 (219(b)(5)).
 * - **HSAs**: `hsa_family` for a household of more than one person (the plan can't tell the
 *   coverage; a household with others in it most often has family cover), else `hsa_self_only`,
 *   plus $1,000 from the year the owner turns 55 (223(b)(3)).
 *
 * Not modelled: the Roth-only catch-up for higher earners (from 2026), SIMPLE plans' lower limits,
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

/** An account kind's limit (accounts.subtype, as ACCOUNT_SUBTYPES lists them): an IRA's for a traditional or Roth IRA, else a workplace plan's (null: none read). */
export function contributionLimitOfSubtype(subtype: string | null | undefined): 'workplace' | 'ira' | null {
  const kind = (subtype ?? '').trim().toLowerCase();
  if (kind === 'ira' || kind === 'roth ira') return 'ira';
  if (kind === '401k' || kind === 'roth 401k' || kind === '403b' || kind === '457b' || kind === 'sep ira' || kind === 'simple ira') return 'workplace';
  return null;
}
