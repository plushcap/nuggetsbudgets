import { CONTRIBUTION_LIMITS_AS_OF, CONTRIBUTION_LIMIT_SOURCES, CONTRIBUTION_LIMIT_TABLES } from './retirementContributionLimits.js';
import { RETIREMENT_HEALTHCARE_AS_OF, RETIREMENT_HEALTHCARE_SOURCES } from './retirementHealthcare.js';
import { RETIREMENT_RETURN_SETS } from './retirementSettings.js';
import { RETIREMENT_RETURN_RISK } from './retirementSimulation.js';
import { FEDERAL_TAX_TABLES, PAYROLL_TAX, RETIREMENT_TAX_AS_OF, RETIREMENT_TAX_SOURCES } from './retirementTax.js';
import { SSA_FIGURES_AS_OF, SSA_LATEST_AWI_YEAR } from './socialSecurityEarnings.js';
import { SS_EARNINGS_TEST_AS_OF } from './socialSecurityFamily.js';

/**
 * Every figure the retirement planner ships in its code, with the day it is as of and where it
 * comes from: one registry, which the Assumptions tab shows ("Figures as of …") and a test checks
 * for age (retirementFigures.test.ts fails when one is more than {@link FIGURES_MAX_AGE_MONTHS}
 * months old, naming what to update and where).
 *
 * **The yearly update** (each autumn, as the sources publish; change each entry's `as_of` with its
 * figures):
 * 1. October: SSA's "Cost-of-Living Increase and Other Determinations" notice in the Federal
 *    Register. Add the year's AWI, COLA, contribution and benefit base, quarter of coverage
 *    (socialSecurityEarnings.ts: SSA_AVERAGE_WAGE_INDEX, SSA_COLA_TENTHS, SSA_WAGE_BASE,
 *    SSA_QUARTER_OF_COVERAGE, SSA_LATEST_AWI_YEAR, the LATEST_* years, SSA_FIGURES_AS_OF); the
 *    earnings test's exempt amounts (socialSecurityFamily.ts: SS_EARNINGS_TEST_EXEMPT and its
 *    last year, SS_EARNINGS_TEST_AS_OF); and the next year's wage base for payroll tax
 *    (retirementTax.ts: PAYROLL_TAX.wage_bases). The bend points and the family maximum's follow
 *    from the AWI.
 * 2. October or November: the IRS's Rev. Proc. of the next tax year's inflation adjustments. Add a
 *    table to FEDERAL_TAX_TABLES (retirementTax.ts; later years reuse the last one in real terms)
 *    and set RETIREMENT_TAX_AS_OF, RETIREMENT_TAX_SOURCES and RETIREMENT_RULES_AS_OF
 *    (retirementSettings.ts). Check the fixed amounts (FEDERAL_FIXED_AMOUNTS: the Social Security
 *    thresholds, NIIT, the senior deduction's years) against any new law.
 * 3. November: the IRS's plan limits (401(k), IRA, catch-ups, 415(c)) and, in the spring, the HSA
 *    limits: add a year to CONTRIBUTION_LIMIT_TABLES and set CONTRIBUTION_LIMITS_AS_OF and its
 *    sources (retirementContributionLimits.ts).
 * 4. November: CMS's Medicare Part B premium and Part D base premium, and KFF's Medigap and ACA
 *    benchmark figures (retirementHealthcare.ts; RETIREMENT_HEALTHCARE_AS_OF and its sources).
 * 5. Whenever the forecasters publish (Vanguard quarterly, J.P. Morgan's LTCMA each autumn): the
 *    return sets (RETIREMENT_RETURN_SETS in retirementSettings.ts, each with its own as_of) and the
 *    volatility table (RETIREMENT_RETURN_RISK in retirementSimulation.ts).
 * 6. Each spring or summer: the Social Security Trustees Report. If the year the trust fund runs
 *    out or the share payable after it moves, change the default cut (DEFAULT_RETIREMENT_SETTINGS
 *    .ss_cut in retirementSettings.ts) and its entry here; if the law changes, the cut too.
 * Then run the shared, backend and frontend tests: the reference tests (retirementReference.test.ts)
 * pin the published examples, so a figure entered wrong fails them.
 */

/** How old a shipped figure may be before the test fails, in months. */
export const FIGURES_MAX_AGE_MONTHS = 15;

export interface RetirementFigureSource {
  label: string;
  url: string;
}

export interface RetirementFigure {
  id: string;
  /** What the figures are, as the Assumptions tab names them. */
  label: string;
  /** The day the figures are as of ('YYYY-MM-DD'): the source's publication or the data's date. */
  as_of: string;
  /** Where in the code they live, for the yearly update. */
  where: string;
  /** What to do when they are out of date. */
  update: string;
  sources: readonly RetirementFigureSource[];
}

const sources = (list: readonly { label: string; url: string }[]): RetirementFigureSource[] => list.map(({ label, url }) => ({ label, url }));

const lastTaxYear = FEDERAL_TAX_TABLES[FEDERAL_TAX_TABLES.length - 1]?.year ?? 0;
const lastLimitYear = CONTRIBUTION_LIMIT_TABLES[CONTRIBUTION_LIMIT_TABLES.length - 1]?.year ?? 0;
const SSA_NOTICE: RetirementFigureSource = {
  label: 'SSA, Cost-of-Living Increase and Other Determinations for 2027 (Federal Register 2026-21796)',
  url: 'https://public-inspection.federalregister.gov/2026-21796.pdf',
};

export const RETIREMENT_FIGURES: readonly RetirementFigure[] = [
  {
    id: 'federal_tax',
    label: `Federal income tax: brackets, deductions and capital gains breakpoints through ${lastTaxYear}`,
    as_of: RETIREMENT_TAX_AS_OF,
    where: 'shared/src/retirementTax.ts: FEDERAL_TAX_TABLES, RETIREMENT_TAX_AS_OF, RETIREMENT_TAX_SOURCES',
    update: 'Add the next tax year’s table from the IRS’s Rev. Proc. of inflation adjustments (each October or November).',
    sources: sources(RETIREMENT_TAX_SOURCES),
  },
  {
    id: 'payroll_wage_base',
    label: `Payroll tax: the Social Security wage base through ${PAYROLL_TAX.wage_base_year}`,
    as_of: SSA_FIGURES_AS_OF,
    where: 'shared/src/retirementTax.ts: PAYROLL_TAX.wage_bases',
    update: 'Add the next year’s contribution and benefit base from SSA’s October notice.',
    sources: [SSA_NOTICE, { label: 'SSA: contribution and benefit base', url: 'https://www.ssa.gov/oact/cola/cbb.html' }],
  },
  {
    id: 'ssa_benefit_formula',
    label: `Social Security: the average wage index through ${SSA_LATEST_AWI_YEAR}, COLAs, bend points, wage bases and credits`,
    as_of: SSA_FIGURES_AS_OF,
    where: 'shared/src/socialSecurityEarnings.ts: SSA_AVERAGE_WAGE_INDEX, SSA_COLA_TENTHS, SSA_WAGE_BASE, SSA_QUARTER_OF_COVERAGE, SSA_FIGURES_AS_OF',
    update: 'Add the year’s AWI, COLA, wage base and quarter of coverage from SSA’s October notice; the bend points and the family maximum’s follow.',
    sources: [
      SSA_NOTICE,
      { label: 'SSA: National average wage indexing series', url: 'https://www.ssa.gov/oact/cola/AWIseries.html' },
      { label: 'SSA: Cost-of-living adjustments', url: 'https://www.ssa.gov/oact/cola/colaseries.html' },
    ],
  },
  {
    id: 'ssa_earnings_test',
    label: 'Social Security: the earnings test’s exempt amounts (2026 and 2027)',
    as_of: SS_EARNINGS_TEST_AS_OF,
    where: 'shared/src/socialSecurityFamily.ts: SS_EARNINGS_TEST_EXEMPT, SS_EARNINGS_TEST_AS_OF',
    update: 'Add the next year’s lower and higher exempt amounts from SSA’s October notice.',
    sources: [SSA_NOTICE, { label: 'SSA: Exempt amounts under the earnings test', url: 'https://www.ssa.gov/oact/cola/rtea.html' }],
  },
  {
    id: 'ssa_trust_fund',
    label: 'Social Security: the default benefit cut (22% from 2033)',
    as_of: '2026-06-25',
    where: 'shared/src/retirementSettings.ts: DEFAULT_RETIREMENT_SETTINGS.ss_cut',
    update: 'Read the year’s Trustees Report: when the retirement fund’s depletion year or the share payable after it moves, change the default cut.',
    sources: [
      { label: 'SSA, the 2026 OASDI Trustees Report: highlights', url: 'https://www.ssa.gov/oact/tr/2026/II_A_highlights.html' },
      { label: 'Congressional Research Service, Social Security: Selected Findings of the 2026 Annual Report (IF13256, June 25, 2026)', url: 'https://www.everycrsreport.com/files/2026-06-25_IF13256_e1a3332f1a9ae29c3698a1f2e5a5a1d598ec6c57.html' },
    ],
  },
  {
    id: 'contribution_limits',
    label: `Contribution limits: 401(k), IRA, HSA and catch-ups through ${lastLimitYear}`,
    as_of: CONTRIBUTION_LIMITS_AS_OF,
    where: 'shared/src/retirementContributionLimits.ts: CONTRIBUTION_LIMIT_TABLES, CONTRIBUTION_LIMITS_AS_OF, CONTRIBUTION_LIMIT_SOURCES',
    update: 'Add the next year’s limits from the IRS’s November announcement and the HSA Rev. Proc.',
    sources: sources(CONTRIBUTION_LIMIT_SOURCES),
  },
  {
    id: 'healthcare_premiums',
    label: 'Healthcare premiums: Medicare Part B and D, Medigap, the ACA benchmark',
    as_of: RETIREMENT_HEALTHCARE_AS_OF,
    where: 'shared/src/retirementHealthcare.ts: MEDICARE_PART_B_2026_CENTS and the others, RETIREMENT_HEALTHCARE_AS_OF',
    update: 'Take the next year’s Part B and Part D premiums from CMS and the Medigap and benchmark figures from KFF.',
    sources: sources(RETIREMENT_HEALTHCARE_SOURCES),
  },
  ...Object.entries(RETIREMENT_RETURN_SETS).map(([id, set]) => ({
    id: `return_set_${id}`,
    label: `Returns: ${set.label}`,
    as_of: set.as_of,
    where: `shared/src/retirementSettings.ts: RETIREMENT_RETURN_SETS.${id}`,
    update: 'Take the forecaster’s latest figures (or, for our own set, check it against them) and set its as_of.',
    sources: [{ label: set.label, url: set.source_url }],
  })),
  {
    id: 'return_risk',
    label: 'Returns: the simulation’s volatilities and correlations',
    as_of: RETIREMENT_RETURN_RISK.as_of,
    where: 'shared/src/retirementSimulation.ts: RETIREMENT_RETURN_RISK',
    update: 'Take Vanguard’s latest median volatilities and check the correlations.',
    sources: sources(RETIREMENT_RETURN_RISK.sources),
  },
];

/** The oldest of the registry's dates: what "Figures as of" says. */
export function oldestFigureAsOf(figures: readonly RetirementFigure[] = RETIREMENT_FIGURES): string {
  return figures.reduce((oldest, f) => (f.as_of < oldest ? f.as_of : oldest), figures[0]?.as_of ?? '');
}

/** The figures more than `months` old on `today` ('YYYY-MM-DD'), oldest first. */
export function staleFigures(today: string, months = FIGURES_MAX_AGE_MONTHS, figures: readonly RetirementFigure[] = RETIREMENT_FIGURES): RetirementFigure[] {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const index = y * 12 + (m - 1) - months;
  const cutoff = `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return figures.filter((f) => f.as_of < cutoff).sort((a, b) => a.as_of.localeCompare(b.as_of));
}
