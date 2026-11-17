import { type RetirementModelAnswer, type RetirementProjectionAnswer, type RetirementProjectionDetail, type RetirementProjectionSimulation, type RetirementProjectionYearDetail, type RetirementProjectionYearSummary, type RetirementSimulationPercentiles, type TreatmentAmounts } from './retirementApi.js';
import { earliestRetirement, maxSustainableSpending, projectRetirement } from './retirementEngine.js';
import { centsText } from './retirementLimits.js';
import { retirementModelWarnings } from './retirementWarnings.js';
import { MODEL_TAX_TREATMENTS, type ProjectionYear, type SustainableSpending, type TreatmentCents } from './retirementModel.js';
import { DISCLOSURE_TEXT, RETIREMENT_RETURN_SETS, settingsReturns } from './retirementSettings.js';
import { RETIREMENT_RETURN_RISK, SIMULATION_METHOD_TEXT, simulateRetirement, type RetirementSimulation, type SimulationOptions, type SimulationPercentiles } from './retirementSimulation.js';
import { claimFactor, fullRetirementAgeMonths, monthlyBenefitCents } from './socialSecurity.js';
import { socialSecurityPlans } from './retirementSocialSecurity.js';
import { benefitSummary } from './socialSecurityEarnings.js';
import { hasWages } from './retirementWork.js';
import { FEDERAL_TAX_TABLES, RETIREMENT_TAX_AS_OF, RETIREMENT_TAX_NOT_MODELLED, RETIREMENT_TAX_SOURCES } from './retirementTax.js';

/**
 * The projection route's answer (GET /api/retirement/plans/:uuid/projection), worked out from a
 * plan's model answer: the projection, the earliest retirement, the spending supported and, when
 * asked, the market simulation, run through the engine the Retirement page runs, with the cents
 * as decimal text in today's dollars. Pure, and in shared so the backend's worker thread can run
 * the whole of it off the main thread (backend services/retirement/simulationWorker.ts) importing
 * nothing but this package. A figure that can't be written as exact cents is refused
 * ({@link RetirementFiguresOutOfRange}), never answered malformed.
 */

const amounts = (cents: TreatmentCents): TreatmentAmounts =>
  Object.fromEntries(MODEL_TAX_TREATMENTS.map((t) => [t, centsText(cents[t])])) as TreatmentAmounts;

function yearSummary(y: ProjectionYear): RetirementProjectionYearSummary {
  return {
    year: y.year,
    months: y.months,
    ages: y.ages,
    total_balance: centsText(y.total_balance_cents),
    income_total: centsText(y.income.total_cents),
    spending_total: centsText(y.spending.total_cents),
    contributions: centsText(y.contributions_cents),
    withdrawals_total: centsText(y.withdrawals_total_cents),
    taxes: centsText(y.taxes_cents),
    tax_mode: y.tax.mode,
    rmd: centsText(y.tax.rmd_cents),
    marginal_rate_percent: y.tax.marginal_rate_percent,
    surplus: centsText(y.surplus_cents),
    shortfall: centsText(y.shortfall_cents),
    alive: y.alive,
    filing_status: y.filing_status,
    survivor_household: y.survivor_household,
  };
}

function yearDetail(y: ProjectionYear): RetirementProjectionYearDetail {
  return {
    ...yearSummary(y),
    balances: amounts(y.balances),
    income: {
      salary: centsText(y.income.salary_cents),
      social_security: centsText(y.income.social_security_cents),
      pension_annuity: centsText(y.income.pension_annuity_cents),
      other: centsText(y.income.other_cents),
      total: centsText(y.income.total_cents),
    },
    spending: {
      essential: centsText(y.spending.essential_cents),
      optional: centsText(y.spending.optional_cents),
      total: centsText(y.spending.total_cents),
    },
    withdrawals: amounts(y.withdrawals),
    social_security_by_person: y.social_security_by_person.map((p) => ({
      person_uuid: p.person_uuid,
      own: centsText(p.own_cents),
      spousal: centsText(p.spousal_cents),
      survivor: centsText(p.survivor_cents),
      total: centsText(p.total_cents),
    })),
    tax: {
      mode: y.tax.mode,
      federal_ordinary: centsText(y.tax.federal_ordinary_cents),
      capital_gains: centsText(y.tax.capital_gains_cents),
      niit: centsText(y.tax.niit_cents),
      state: centsText(y.tax.state_cents),
      payroll: centsText(y.tax.payroll_cents),
      total: centsText(y.tax.total_cents),
      taxable_social_security: centsText(y.tax.taxable_social_security_cents),
      rmd: centsText(y.tax.rmd_cents),
      agi: centsText(y.tax.agi_cents),
      taxable_income: centsText(y.tax.taxable_income_cents),
      capital_gains_income: centsText(y.tax.capital_gains_income_cents),
      marginal_rate_percent: y.tax.marginal_rate_percent,
      returns: y.tax.returns,
    },
  };
}

const spendingAnswer = (s: SustainableSpending): RetirementProjectionAnswer['sustainable_spending'] => ({
  scope: s.scope,
  multiplier: s.multiplier,
  monthly_spending: centsText(s.monthly_spending_cents),
  year: s.year,
  achievable: s.achievable,
  capped: s.capped,
});

const percentileAmounts = (p: SimulationPercentiles): RetirementSimulationPercentiles => ({
  p10: centsText(p.p10_cents),
  p25: centsText(p.p25_cents),
  p50: centsText(p.p50_cents),
  p75: centsText(p.p75_cents),
  p90: centsText(p.p90_cents),
});

/** A simulation's run in dollars; `wanted` the paths asked for (more than the run's: capped). */
export function simulationInDollars(answer: RetirementModelAnswer, run: RetirementSimulation, wanted: number): RetirementProjectionSimulation {
  const { model } = answer;
  const nameOf = (uuid: string | null): string | null => model.people.find((p) => p.uuid === uuid)?.name ?? null;
  return {
    paths: run.paths,
    paths_capped: wanted > run.paths,
    seed: run.seed,
    target_success_percent: run.target_success_percent,
    // Solved unless asked not to, which the route never does.
    spending_supported: spendingAnswer(run.confidence_spending ?? { scope: 'all', multiplier: 0, monthly_spending_cents: 0, year: null, achievable: false, capped: false }),
    success_rate: run.success_rate,
    shortfall_chance: run.shortfall_chance,
    bands: run.bands.map((band) => ({ year: band.year, ...percentileAmounts(band) })),
    ending_balance: percentileAmounts(run.ending_balance),
    depletion: { ...run.depletion, name: nameOf(run.depletion.person_uuid), median_name: nameOf(run.depletion.median_person_uuid), p10_name: nameOf(run.depletion.p10_person_uuid) },
    method: SIMULATION_METHOD_TEXT,
    assumptions: {
      real_geometric_percent: run.returns.real_geometric_percent,
      volatility_percent: run.returns.risk.volatility_percent,
      correlation: run.returns.risk.correlation,
      as_of: RETIREMENT_RETURN_RISK.as_of,
      sources: RETIREMENT_RETURN_RISK.sources,
    },
  };
}

/** The projection's answer for a model answer, with its simulation (null without): exported so a test can run it on a model it holds. */
export function projectionAnswer(answer: RetirementModelAnswer, detail: RetirementProjectionDetail, simulation: RetirementProjectionSimulation | null = null): RetirementProjectionAnswer {
  const { model } = answer;
  const projection = projectRetirement(model);
  const earliest = earliestRetirement(model);
  const sustainable = maxSustainableSpending(model);
  const personByUuid = new Map(model.people.map((p) => [p.uuid, p]));
  const ssPlanOf = new Map(socialSecurityPlans(model).map((plan) => [plan.person_uuid, plan]));
  const yearOf = (index: number): number => Math.floor(index / 12);
  const { settings } = model;
  const set = settings.return_set === 'custom' ? null : RETIREMENT_RETURN_SETS[settings.return_set];

  return {
    plan: answer.plan,
    start_date: model.start_date,
    detail,
    summary: {
      success: projection.summary.success,
      depletion_year: projection.summary.depletion_year,
      final_year: projection.years.at(-1)?.year ?? null,
      ending_balance: centsText(projection.summary.ending_balance_cents),
      total_shortfall: centsText(projection.summary.total_shortfall_cents),
      target_ending_balance: centsText(projection.summary.target_ending_cents),
    },
    earliest_retirement: earliest.map((e) => ({
      person_uuid: e.person_uuid,
      name: personByUuid.get(e.person_uuid)?.name ?? '',
      planned_age_months: personByUuid.get(e.person_uuid)?.retirement_age_months ?? null,
      age_months: e.age_months,
      date: e.date,
    })),
    sustainable_spending: spendingAnswer(sustainable),
    people: model.people.map((p) => {
      const fra = fullRetirementAgeMonths(p.birth_date);
      const claim = p.ss_claim_age_months ?? fra;
      const ss = ssPlanOf.get(p.uuid);
      const benefit = benefitSummary(p, model.start_date, hasWages(model, p));
      const atFra = benefit.benefit_at_fra_cents;
      return {
        person_uuid: p.uuid,
        name: p.name,
        relationship: p.relationship,
        birth_date: p.birth_date,
        in_plan: p.in_plan,
        retirement_age_months: p.retirement_age_months,
        planning_age_years: p.planning_age_years,
        full_retirement_age_months: fra,
        ss_claim_age_months: claim,
        ss_claim_factor: claimFactor(p.birth_date, claim),
        ss_benefit_at_fra: atFra === null ? null : centsText(atFra),
        ss_benefit_source: benefit.source,
        ss_typed_benefit_at_fra: p.ss_benefit_at_fra_cents === null ? null : centsText(p.ss_benefit_at_fra_cents),
        ss_statement:
          benefit.computation && p.ss_earnings
            ? {
                statement_date: p.ss_earnings.statement_date,
                ssa_full_retirement_estimate: p.ss_earnings.fra_estimate_cents === null ? null : centsText(p.ss_earnings.fra_estimate_cents),
                statement_assumption_benefit: centsText(benefit.calibration?.ours_cents ?? 0),
                credits: benefit.computation.credits,
                insured: benefit.computation.insured,
                aime: centsText(Math.round(benefit.computation.aime_dollars * 100)),
              }
            : null,
        ss_monthly_benefit: centsText(!p.in_plan || atFra === null ? 0 : monthlyBenefitCents(atFra, p.birth_date, claim)),
        death_age_years: ss ? ss.death_age_years : null,
        death_year: ss ? yearOf(ss.death_index) - 1 : null,
        spouse_eligibility: ss?.eligibility ?? null,
        ss_spousal: ss?.spousal
          ? { start_age_months: ss.spousal.start_age_months, start_year: yearOf(ss.spousal.start_index), monthly_benefit: centsText(ss.spousal.monthly_cents) }
          : null,
        ss_survivor: ss?.survivor
          ? {
              start_age_months: ss.survivor.start_age_months,
              start_year: yearOf(ss.survivor.start_index),
              monthly_benefit: centsText(ss.survivor.monthly_cents),
              top_up: centsText(ss.survivor.top_up_cents),
            }
          : null,
      };
    }),
    years: detail === 'years' ? projection.years.map(yearDetail) : projection.years.map(yearSummary),
    simulation,
    warnings: answer.warnings,
    disclosure: DISCLOSURE_TEXT,
    assumptions: {
      settings,
      returns: settingsReturns(settings),
      return_set: set
        ? { id: settings.return_set, label: set.label, as_of: set.as_of, source_url: set.source_url, source_note: set.source_note }
        : { id: settings.return_set, label: 'Custom', as_of: null, source_url: null, source_note: null },
      tax: {
        mode: settings.tax_mode,
        as_of: RETIREMENT_TAX_AS_OF,
        table_years: FEDERAL_TAX_TABLES.map((t) => t.year),
        sources: [...RETIREMENT_TAX_SOURCES],
        not_modelled: RETIREMENT_TAX_NOT_MODELLED,
      },
    },
  };
}


/** What a projection job runs: the paths and the seed of its simulation (null: no simulation), each within the route's limits. */
export interface ProjectionJob {
  answer: RetirementModelAnswer;
  detail: RetirementProjectionDetail;
  simulation: (SimulationOptions & { wanted: number }) | null;
}

/**
 * The whole projection answer for a job: the model's own warnings (retirementModelWarnings, which
 * the job's answer is built without), the projection, the solvers and, when asked, the simulation
 * (the worker thread runs this).
 */
export function runProjectionJob(job: ProjectionJob): RetirementProjectionAnswer {
  job = { ...job, answer: { ...job.answer, warnings: [...job.answer.warnings, ...retirementModelWarnings(job.answer.model)] } };
  const simulation = job.simulation === null ? null : simulationInDollars(job.answer, simulateRetirement(job.answer.model, job.simulation), job.simulation.wanted);
  return projectionAnswer(job.answer, job.detail, simulation);
}
