import { monthIndexOf, previousDay } from './retirementDates.js';
import { fullRetirementAgeMonths } from './socialSecurity.js';
import { salaryForMonths, type JobChange } from './retirementWork.js';

/**
 * Social Security's benefit at full retirement age (the primary insurance amount, PIA) from a
 * person's earnings record, as the statute computes it (42 USC 415(a), (b); 20 CFR 404 subpart C):
 *
 * 1. each year's Social Security earnings, capped at that year's contribution and benefit base, are
 *    indexed to the year the person turns 60 by the national average wage index (AWI): times
 *    AWI(that year) ÷ AWI(the earnings' year), to the cent; earnings from that year on count as
 *    they are;
 * 2. the highest 35 years are summed, and the average indexed monthly earnings (AIME) is the sum ÷
 *    420, rounded down to a dollar;
 * 3. the PIA is 90% of the AIME up to the first bend point, 32% from there to the second, 15% above
 *    it, rounded down to a dime; the bend points are those of the year the person turns 62
 *    (180 and 1,085 dollars times AWI(that year − 2) ÷ AWI(1977), each rounded to a dollar);
 * 4. cost-of-living increases apply from the December of the year they turn 62, each rounded down to
 *    a dime.
 *
 * **Today's dollars.** The plan is in today's dollars, as the SSA Statement's estimates are, so no
 * future wage growth or COLA is assumed. The figures are those in effect on the plan's start, as
 * SSA's Statement uses them ({@link ssaFiguresOn}): the current year's bend points (from the AWI of
 * two years before) for anyone who turns 62 later, no indexing of a year after that AWI's (its
 * factor is 1), and the current year's contribution and benefit base, held flat, for any later year.
 *
 * **Insured status:** a retirement benefit needs 40 credits (quarters of coverage). A year earns one
 * per the year's published amount of earnings, at most four (before 1978, $50 a quarter: an annual
 * record is counted as earnings ÷ 50, at most four). Below 40, the own benefit is 0.
 *
 * The figures: SSA Office of the Chief Actuary, "National average wage indexing series"
 * (https://www.ssa.gov/oact/cola/AWIseries.html), "Contribution and benefit base"
 * (https://www.ssa.gov/oact/cola/cbb.html), "Quarter of coverage"
 * (https://www.ssa.gov/oact/cola/QC.html), "Cost-of-living adjustments"
 * (https://www.ssa.gov/oact/cola/colaseries.html), "Benefit formula bend points"
 * (https://www.ssa.gov/oact/cola/bendpoints.html); the 2025 AWI ($72,800.33), the 2027 base
 * ($192,300), the 2027 quarter of coverage ($1,970), the 2027 bend points ($1,340 and $8,077) and the
 * December 2026 COLA (3.6%) from "Cost-of-Living Increase and Other Determinations for 2027",
 * Federal Register document 2026-21796, October 26, 2026. Updated each October with that notice.
 *
 * Not modelled: the windfall elimination and government pension offsets (repealed in January 2025),
 * the special minimum PIA, the old-start and transitional-guarantee methods for very early births,
 * recomputations for work after claiming, and disability freezes. The earnings test is applied to
 * the plan's benefits, not here (retirementSocialSecurity.ts). The future earnings are the salary to
 * the retirement age and the person's part-time pay (plannedEarnings).
 */

/** The national average wage index by year, in cents (2025's is $72,800.33). */
export const SSA_AVERAGE_WAGE_INDEX: Readonly<Record<number, number>> = {
  1951: 279916, 1952: 297332, 1953: 313944, 1954: 315564, 1955: 330144, 1956: 353236, 1957: 364172, 1958: 367380, 1959: 385580,
  1960: 400712, 1961: 408676, 1962: 429140, 1963: 439664, 1964: 457632, 1965: 465872, 1966: 493836, 1967: 521344, 1968: 557176,
  1969: 589376, 1970: 618624, 1971: 649708, 1972: 713380, 1973: 758016, 1974: 803076, 1975: 863092, 1976: 922648, 1977: 977944,
  1978: 1055603, 1979: 1147946, 1980: 1251346, 1981: 1377310, 1982: 1453134, 1983: 1523924, 1984: 1613507, 1985: 1682251,
  1986: 1732182, 1987: 1842651, 1988: 1933404, 1989: 2009955, 1990: 2102798, 1991: 2181160, 1992: 2293542, 1993: 2313267,
  1994: 2375353, 1995: 2470566, 1996: 2591390, 1997: 2742600, 1998: 2886144, 1999: 3046984, 2000: 3215482, 2001: 3292192,
  2002: 3325209, 2003: 3406495, 2004: 3564855, 2005: 3695294, 2006: 3865141, 2007: 4040548, 2008: 4133497, 2009: 4071161,
  2010: 4167383, 2011: 4297961, 2012: 4432167, 2013: 4488816, 2014: 4648152, 2015: 4809863, 2016: 4864215, 2017: 5032189,
  2018: 5214580, 2019: 5409999, 2020: 5562860, 2021: 6057507, 2022: 6379513, 2023: 6662180, 2024: 6984657, 2025: 7280033,
};

/** The contribution and benefit base (the taxable maximum) by year, in dollars. */
export const SSA_WAGE_BASE: Readonly<Record<number, number>> = {
  1951: 3600, 1952: 3600, 1953: 3600, 1954: 3600, 1955: 4200, 1956: 4200, 1957: 4200, 1958: 4200, 1959: 4800, 1960: 4800,
  1961: 4800, 1962: 4800, 1963: 4800, 1964: 4800, 1965: 4800, 1966: 6600, 1967: 6600, 1968: 7800, 1969: 7800, 1970: 7800,
  1971: 7800, 1972: 9000, 1973: 10800, 1974: 13200, 1975: 14100, 1976: 15300, 1977: 16500, 1978: 17700, 1979: 22900,
  1980: 25900, 1981: 29700, 1982: 32400, 1983: 35700, 1984: 37800, 1985: 39600, 1986: 42000, 1987: 43800, 1988: 45000,
  1989: 48000, 1990: 51300, 1991: 53400, 1992: 55500, 1993: 57600, 1994: 60600, 1995: 61200, 1996: 62700, 1997: 65400,
  1998: 68400, 1999: 72600, 2000: 76200, 2001: 80400, 2002: 84900, 2003: 87000, 2004: 87900, 2005: 90000, 2006: 94200,
  2007: 97500, 2008: 102000, 2009: 106800, 2010: 106800, 2011: 106800, 2012: 110100, 2013: 113700, 2014: 117000,
  2015: 118500, 2016: 118500, 2017: 127200, 2018: 128400, 2019: 132900, 2020: 137700, 2021: 142800, 2022: 147000,
  2023: 160200, 2024: 168600, 2025: 176100, 2026: 184500, 2027: 192300,
};

/** The earnings that earn one credit (a quarter of coverage) by year from 1978, in dollars. */
export const SSA_QUARTER_OF_COVERAGE: Readonly<Record<number, number>> = {
  1978: 250, 1979: 260, 1980: 290, 1981: 310, 1982: 340, 1983: 370, 1984: 390, 1985: 410, 1986: 440, 1987: 460, 1988: 470,
  1989: 500, 1990: 520, 1991: 540, 1992: 570, 1993: 590, 1994: 620, 1995: 630, 1996: 640, 1997: 670, 1998: 700, 1999: 740,
  2000: 780, 2001: 830, 2002: 870, 2003: 890, 2004: 900, 2005: 920, 2006: 970, 2007: 1000, 2008: 1050, 2009: 1090,
  2010: 1120, 2011: 1120, 2012: 1130, 2013: 1160, 2014: 1200, 2015: 1220, 2016: 1260, 2017: 1300, 2018: 1320, 2019: 1360,
  2020: 1410, 2021: 1470, 2022: 1510, 2023: 1640, 2024: 1730, 2025: 1810, 2026: 1890, 2027: 1970,
};

/** The cost-of-living increase effective each December, in tenths of a percent (2026: 3.6%). */
export const SSA_COLA_TENTHS: Readonly<Record<number, number>> = {
  1975: 80, 1976: 64, 1977: 59, 1978: 65, 1979: 99, 1980: 143, 1981: 112, 1982: 74, 1983: 35, 1984: 35, 1985: 31, 1986: 13,
  1987: 42, 1988: 40, 1989: 47, 1990: 54, 1991: 37, 1992: 30, 1993: 26, 1994: 28, 1995: 26, 1996: 29, 1997: 21, 1998: 13,
  1999: 25, 2000: 35, 2001: 26, 2002: 14, 2003: 21, 2004: 27, 2005: 41, 2006: 33, 2007: 23, 2008: 58, 2009: 0, 2010: 0,
  2011: 36, 2012: 17, 2013: 15, 2014: 17, 2015: 0, 2016: 3, 2017: 20, 2018: 28, 2019: 16, 2020: 13, 2021: 59, 2022: 87,
  2023: 32, 2024: 25, 2025: 28, 2026: 36,
};

/** The latest year each table has. */
export const SSA_LATEST_AWI_YEAR = 2025;
const LATEST_WAGE_BASE_YEAR = 2027;
const LATEST_QC_YEAR = 2027;
const LATEST_COLA_YEAR = 2026;
/** The date of the notice the latest figures are from. */
export const SSA_FIGURES_AS_OF = '2026-10-26';

/** Credits a retirement benefit needs (42 USC 414(a)). */
export const SS_CREDITS_NEEDED = 40;
/** The years of the AIME (35 for anyone born after 1928). */
export const SS_COMPUTATION_YEARS = 35;

/**
 * Which published figures a computation uses: the AWI through `awi_year`, the bend points of
 * `bend_point_year` at the latest (AWI(year − 2)), COLAs through `cola_year`; and the base and the
 * credit amount of `bend_point_year` for any later year.
 */
export interface SsaFigures {
  awi_year: number;
  bend_point_year: number;
  cola_year: number;
}

/** Every figure the tables have: the AWI of 2025, the bend points of 2027, the COLA of December 2026. */
export const LATEST_SSA_FIGURES: SsaFigures = { awi_year: SSA_LATEST_AWI_YEAR, bend_point_year: SSA_LATEST_AWI_YEAR + 2, cola_year: LATEST_COLA_YEAR };

/**
 * The figures in effect on `day` ('YYYY-MM-DD'): the year's own benefit formula, as SSA's Statement
 * computes its estimates in today's dollars: the bend points of the day's year (from the AWI of two
 * years before) and the COLAs to the December before it. SSA publishes the next year's in October,
 * and they take effect in January (a Statement from November 2026 still uses 2026's formula). Past
 * the tables, the latest.
 */
export function ssaFiguresOn(day: string): SsaFigures {
  const year = Number(day.slice(0, 4));
  const awiYear = Math.min(SSA_LATEST_AWI_YEAR, year - 2);
  return { awi_year: awiYear, bend_point_year: awiYear + 2, cola_year: Math.min(LATEST_COLA_YEAR, awiYear + 1) };
}

const awiOf = (year: number): number | undefined => SSA_AVERAGE_WAGE_INDEX[year];

/** A year's contribution and benefit base, in dollars: a year after `lastYear` (or the table) has that year's, held flat in today's dollars; 0 before 1951. */
export function ssaWageBase(year: number, lastYear = LATEST_WAGE_BASE_YEAR): number {
  if (year < 1951) return 0;
  return SSA_WAGE_BASE[Math.min(year, lastYear, LATEST_WAGE_BASE_YEAR)] ?? 0;
}

/** A year's earnings for one credit, in dollars: $50 a quarter before 1978; a year after `lastYear` (or the table) has that year's. */
function quarterOfCoverage(year: number, lastYear = LATEST_QC_YEAR): number {
  if (year < 1978) return 50;
  return SSA_QUARTER_OF_COVERAGE[Math.min(year, lastYear, LATEST_QC_YEAR)] ?? 50;
}

/** The bend points for people who turn 62 in `year` (the latest of `figures` after them), in dollars. */
export function ssaBendPoints(year: number, figures: SsaFigures = LATEST_SSA_FIGURES): [number, number] {
  const base = awiOf(Math.min(year, figures.bend_point_year) - 2) ?? awiOf(1977) ?? 1;
  const awi1977 = awiOf(1977) ?? 1;
  return [Math.round((180 * base) / awi1977), Math.round((1085 * base) / awi1977)];
}

/** A year's Social Security earnings, in cents. */
export interface EarningsYear {
  year: number;
  cents: number;
}

/** A year of the computation, as the page shows it. */
export interface PiaYear {
  year: number;
  /** The earnings counted (capped at the year's base), in cents. */
  earnings_cents: number;
  /** Indexed to the indexing year, in cents. */
  indexed_cents: number;
  /** Among the highest 35. */
  counted: boolean;
  credits: number;
}

export interface PiaResult {
  /** The year they turn 62 (SSA: an age is reached the day before the birthday). */
  eligibility_year: number;
  /** The year earnings are indexed to: the year they turn 60, or the latest AWI's when that is later. */
  indexing_year: number;
  aime_dollars: number;
  bend_points: [number, number];
  /** The PIA, with COLAs from their 62nd year to `figures.cola_year`, in cents (to the dime). Before the 40-credit test. */
  pia_cents: number;
  credits: number;
  /** At least 40 credits. */
  insured: boolean;
  /** The benefit at full retirement age the plan uses, in cents: the PIA when insured, else 0. */
  benefit_at_fra_cents: number;
  years: PiaYear[];
}

/** Cents rounded down to a dime. */
const toDimeDown = (cents: number): number => Math.floor(cents / 10) * 10;

/**
 * The PIA from an earnings record (any order; a year given twice is summed). `figures`: which
 * published figures to use (the latest by default).
 */
export function computePia(earnings: readonly EarningsYear[], birthDate: string, figures: SsaFigures = LATEST_SSA_FIGURES): PiaResult {
  const birthYear = Number(previousDay(birthDate).slice(0, 4));
  const eligibilityYear = birthYear + 62;
  const indexingYear = Math.min(birthYear + 60, figures.awi_year);
  const indexingAwi = awiOf(indexingYear) ?? 1;
  const byYear = new Map<number, number>();
  for (const { year, cents } of earnings) {
    if (!Number.isInteger(year) || !Number.isFinite(cents) || cents <= 0) continue;
    byYear.set(year, (byYear.get(year) ?? 0) + Math.round(cents));
  }
  const years: PiaYear[] = [...byYear.entries()]
    .filter(([year]) => year >= 1951)
    .sort(([a], [b]) => a - b)
    .map(([year, raw]) => {
      const capped = Math.min(raw, ssaWageBase(year, figures.bend_point_year) * 100);
      const awi = awiOf(year);
      const indexed = year < indexingYear && awi !== undefined ? Math.round((capped * indexingAwi) / awi) : capped;
      const credits = Math.min(4, Math.floor(capped / (quarterOfCoverage(year, figures.bend_point_year) * 100)));
      return { year, earnings_cents: capped, indexed_cents: indexed, counted: false, credits };
    });
  const highest = [...years].sort((a, b) => b.indexed_cents - a.indexed_cents || a.year - b.year).slice(0, SS_COMPUTATION_YEARS);
  for (const year of highest) year.counted = true;
  const total = highest.reduce((sum, year) => sum + year.indexed_cents, 0);
  const aime = Math.floor(total / (SS_COMPUTATION_YEARS * 12 * 100));
  const [b1, b2] = ssaBendPoints(eligibilityYear, figures);
  // Dollars × percent is cents.
  let pia = toDimeDown(90 * Math.min(aime, b1) + 32 * Math.max(0, Math.min(aime, b2) - b1) + 15 * Math.max(0, aime - b2));
  for (let year = eligibilityYear; year <= figures.cola_year; year += 1) {
    pia = toDimeDown((pia * (1000 + (SSA_COLA_TENTHS[year] ?? 0))) / 1000);
  }
  const credits = years.reduce((sum, year) => sum + year.credits, 0);
  const insured = credits >= SS_CREDITS_NEEDED;
  return {
    eligibility_year: eligibilityYear,
    indexing_year: indexingYear,
    aime_dollars: aime,
    bend_points: [b1, b2],
    pia_cents: pia,
    credits,
    insured,
    benefit_at_fra_cents: insured ? pia : 0,
    years,
  };
}

// ---------------------------------------------------------------------------
// The record a plan reads, and its future years.

/** A person's earnings record from their SSA Statement, as a plan reads it. */
export interface SsEarningsRecord {
  /** The statement's date ('YYYY-MM-DD'). */
  statement_date: string;
  /** The posted Social Security (FICA) earnings by year, in cents; years not yet posted are left out. */
  earnings: EarningsYear[];
  /** The statement's estimate at full retirement age, a month in cents (whole dollars); null when it has none. */
  fra_estimate_cents: number | null;
  /** The years the statement lists as not posted yet (SSA's -1). */
  unposted_years?: number[] | undefined;
}

/** What a projection of future earnings reads of a person. */
export interface EarningsPerson {
  birth_date: string;
  annual_salary_cents: number;
  /** Raises above inflation, in percent a year, from the plan's start (as the engine pays the salary). */
  salary_growth_percent?: number | undefined;
  planning_age_years: number;
  death_age_years: number | null;
  /**
   * Their part-time pay by calendar year, as the plan's part-time flows of theirs run it
   * (partTimeEarnings in retirementWork.ts): credited to the record in those years, whatever the
   * retirement age. Absent: none.
   */
  part_time_earnings?: readonly EarningsYear[] | undefined;
  /** The plan's layoff of them (retirementWork.ts), across which their salary stops and starts. Absent or null: none. */
  job_change?: JobChange | null | undefined;
}

/**
 * The last posted year, or the year before the statement's when nothing is posted. A year SSA hasn't
 * posted yet (left out of `earnings`) after it is a planned year: the salary, not zero.
 */
function lastPostedYear(record: SsEarningsRecord): number {
  if (record.earnings.length === 0) return Number(record.statement_date.slice(0, 4)) - 1;
  return record.earnings.reduce((latest, e) => Math.max(latest, e.year), 0);
}

/** The latest posted year's earnings, in cents (0 with none). */
function latestEarnings(record: SsEarningsRecord): number {
  const last = record.earnings.reduce<EarningsYear | null>((latest, e) => (latest === null || e.year > latest.year ? e : latest), null);
  return last ? last.cents : 0;
}

/**
 * The earnings a plan has the person earn: the posted years, then from the year after the last
 * posted one their salary a year (none when the plan gives them no salary) up to the month they retire (`retirementAgeMonths`; that year counts the months worked), or their
 * death when sooner, and nothing after. The salary grows by the plan's raises above inflation
 * (`salary_growth_percent`) each year from the year of `startDate` (the plan's start), as the
 * engine pays it; still in today's dollars, and capped at the current taxable maximum held flat
 * (in {@link computePia}). Their part-time pay (`part_time_earnings`) is added in the years it runs.
 *
 * Null `retirementAgeMonths` (not working, or already retired): no more years, but one: when the
 * statement lists years after the last posted one as not posted yet, they were presumably still
 * working then, so each such year is the latest posted year's earnings (not a zero).
 */
export function plannedEarnings(record: SsEarningsRecord, person: EarningsPerson, retirementAgeMonths: number | null, startDate?: string): EarningsYear[] {
  const out = record.earnings.map((e) => ({ ...e }));
  // Years filled in as not posted yet (the latest posted year's earnings): already the year's pay.
  const filled = new Set<number>();
  const withPartTime = (): EarningsYear[] => {
    // Part-time pay in the years after the last posted one that its flows run (their own schedule),
    // but a year already filled in.
    const last = lastPostedYear(record);
    for (const pay of person.part_time_earnings ?? []) {
      if (pay.year <= last || pay.cents <= 0 || filled.has(pay.year)) continue;
      const same = out.find((e) => e.year === pay.year);
      if (same) same.cents += pay.cents;
      else out.push({ year: pay.year, cents: pay.cents });
    }
    return out.sort((a, b) => a.year - b.year);
  };
  if (retirementAgeMonths === null) {
    const last = lastPostedYear(record);
    const latest = latestEarnings(record);
    const statementYear = Number(record.statement_date.slice(0, 4));
    for (const year of new Set(record.unposted_years ?? [])) {
      if (year > last && year <= statementYear && latest > 0 && record.earnings.length > 0) {
        out.push({ year, cents: latest });
        filled.add(year);
      }
    }
    return withPartTime();
  }
  const birthIndex = monthIndexOf(person.birth_date);
  const deathIndex = (Number(person.birth_date.slice(0, 4)) + (person.death_age_years ?? person.planning_age_years) + 1) * 12;
  const stopIndex = Math.min(birthIndex + retirementAgeMonths, deathIndex);
  // A salary to the retirement age; with none, no more years but their part-time pay's (a person
  // the plan pays no wages earns none).
  const annual = person.annual_salary_cents;
  if (annual <= 0) return withPartTime();
  // Raises on the salary, from the plan's start year (none before it).
  const startYear = startDate ? Number(startDate.slice(0, 4)) : Number.POSITIVE_INFINITY;
  const stopYear = Math.floor(stopIndex / 12);
  for (let year = lastPostedYear(record) + 1; year <= stopYear; year += 1) {
    const cents = Math.round(salaryForMonths(person, person.job_change, year, year * 12, Math.min((year + 1) * 12, stopIndex), startYear));
    if (cents > 0) out.push({ year, cents });
  }
  return withPartTime();
}

/**
 * The statement's own assumption: the latest posted year's earnings go on every year until the
 * person reaches full retirement age (the year before the one they reach it in counts whole; the
 * year they reach it, its months before). Used to check our computation against SSA's estimate.
 */
export function statementAssumptionEarnings(record: SsEarningsRecord, birthDate: string): EarningsYear[] {
  return plannedEarnings(record, { birth_date: birthDate, annual_salary_cents: latestEarnings(record), planning_age_years: 120, death_age_years: null }, fullRetirementAgeMonths(birthDate));
}

/** Our computation of the statement's own estimate, beside SSA's: `ours_cents` the PIA rounded down to a dollar, as a Statement shows it. */
export interface StatementCalibration {
  ours_cents: number;
  ssa_cents: number | null;
  /** (ours − SSA's) ÷ SSA's, in percent; null without an SSA figure (or a zero one). */
  difference_percent: number | null;
  /** More than {@link CALIBRATION_TOLERANCE_PERCENT} apart. */
  differs: boolean;
}

/** How far our computation of the statement may be from SSA's before the page says so. */
export const CALIBRATION_TOLERANCE_PERCENT = 2;

export function statementCalibration(record: SsEarningsRecord, birthDate: string): StatementCalibration {
  const result = computePia(statementAssumptionEarnings(record, birthDate), birthDate, ssaFiguresOn(record.statement_date));
  const ours = Math.floor(result.benefit_at_fra_cents / 100) * 100;
  const ssa = record.fra_estimate_cents;
  const difference = ssa === null || ssa === 0 ? null : ((ours - ssa) / ssa) * 100;
  return { ours_cents: ours, ssa_cents: ssa, difference_percent: difference, differs: difference !== null && Math.abs(difference) > CALIBRATION_TOLERANCE_PERCENT };
}

/**
 * The benefit a plan uses for a person with a statement, at `retirementAgeMonths`: the PIA of their
 * planned earnings (0 without 40 credits), by the figures in effect on the plan's start (`startDate`).
 */
export function earningsBenefit(record: SsEarningsRecord, person: EarningsPerson, retirementAgeMonths: number | null, startDate: string): PiaResult {
  return computePia(plannedEarnings(record, person, retirementAgeMonths, startDate), person.birth_date, ssaFiguresOn(startDate));
}

/** A person as the benefit's source reads them (a model person). */
export interface BenefitPerson extends EarningsPerson {
  uuid: string;
  retirement_age_months: number | null;
  ss_benefit_at_fra_cents: number | null;
  ss_earnings?: SsEarningsRecord | null | undefined;
}

/** A retirement age to try in place of one person's plan age (the engine's `retirement_override`). */
export interface RetirementAgeOverride {
  person_uuid: string;
  age_months: number;
}

/**
 * The benefit at full retirement age a plan uses for a person, in cents: computed from their
 * statement's earnings record at the retirement age under test (`override`, else their plan's) when
 * they have one, else the figure typed (null: none). `wages` false: a person who doesn't work in the
 * plan (no salary, no part-time pay of their own: retirementWork.ts), whose record gains no more
 * years, whatever their retirement age.
 */
export function benefitAtFraCents(person: BenefitPerson, startDate: string, override?: RetirementAgeOverride | null, wages = true): number | null {
  if (!person.ss_earnings) return person.ss_benefit_at_fra_cents;
  const age = !wages ? null : override && override.person_uuid === person.uuid ? override.age_months : person.retirement_age_months;
  return earningsBenefit(person.ss_earnings, person, age, startDate).benefit_at_fra_cents;
}

/** Where a person's benefit at full retirement age comes from in a plan, and its figures. */
export interface BenefitSummary {
  /** `statement`: computed from their SSA Statement's earnings record; `typed`: the figure entered; `none`. */
  source: 'statement' | 'typed' | 'none';
  /** The benefit at full retirement age the plan uses, in cents (null: none). */
  benefit_at_fra_cents: number | null;
  /** With a statement: the computation at their planned retirement age. */
  computation: PiaResult | null;
  /** With a statement: our computation of the statement's own estimate, beside SSA's. */
  calibration: StatementCalibration | null;
}

/** `wages` as benefitAtFraCents takes it. */
export function benefitSummary(person: BenefitPerson, startDate: string, wages = true): BenefitSummary {
  if (person.ss_earnings) {
    const computation = earningsBenefit(person.ss_earnings, person, wages ? person.retirement_age_months : null, startDate);
    return {
      source: 'statement',
      benefit_at_fra_cents: computation.benefit_at_fra_cents,
      computation,
      calibration: statementCalibration(person.ss_earnings, person.birth_date),
    };
  }
  const typed = person.ss_benefit_at_fra_cents;
  return { source: typed === null ? 'none' : 'typed', benefit_at_fra_cents: typed, computation: null, calibration: null };
}
