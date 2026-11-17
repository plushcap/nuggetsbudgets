import {
  DISCLOSURE_TEXT,
  FEDERAL_TAX_TABLES,
  MODEL_TAX_TREATMENTS,
  RETIREMENT_RETURN_RISK,
  RETIREMENT_RETURN_SETS,
  RETIREMENT_ROUTE_SIMULATION_MAX_PATHS,
  RETIREMENT_TAX_AS_OF,
  RETIREMENT_TAX_NOT_MODELLED,
  RETIREMENT_TAX_SOURCES,
  SIMULATION_METHOD_TEXT,
  benefitSummary,
  claimFactor,
  earliestRetirement,
  fullRetirementAgeMonths,
  maxSustainableSpending,
  monthlyBenefitCents,
  projectRetirement,
  settingsReturns,
  socialSecurityPlans,
  type ProjectionYear,
  type RetirementModelAnswer,
  type RetirementProjectionAnswer,
  type RetirementProjectionDetail,
  type RetirementProjectionSimulation,
  type RetirementSimulation,
  type RetirementSimulationPercentiles,
  type SimulationPercentiles,
  type SustainableSpending,
  type RetirementProjectionYearDetail,
  type RetirementProjectionYearSummary,
  type TreatmentAmounts,
  type TreatmentCents,
} from '@nuggets/shared';
import { withTenant } from '../../db/withTenant.js';
import { centsToAmount } from '../../utils/money.js';
import { buildRetirementModel } from './RetirementModelService.js';
import { runSimulation } from './simulationRunner.js';

/**
 * A plan's projection worked out on the server (GET /api/retirement/plans/:uuid/projection), for
 * the MCP tools: the plan's model (buildRetirementModel), run through the shared engine the
 * Retirement page runs in the browser (projectRetirement, earliestRetirement,
 * maxSustainableSpending), so the same model gives the same figures. The engine's cents become
 * decimal text in today's dollars. Read only: nothing is written or stored. The model is read in a
 * short transaction of the ledger's; the engine runs after it, with none open, and the market
 * simulation in a worker thread (simulationRunner.ts).
 */

const amounts = (cents: TreatmentCents): TreatmentAmounts =>
  Object.fromEntries(MODEL_TAX_TREATMENTS.map((t) => [t, centsToAmount(cents[t])])) as TreatmentAmounts;

function yearSummary(y: ProjectionYear): RetirementProjectionYearSummary {
  return {
    year: y.year,
    months: y.months,
    ages: y.ages,
    total_balance: centsToAmount(y.total_balance_cents),
    income_total: centsToAmount(y.income.total_cents),
    spending_total: centsToAmount(y.spending.total_cents),
    contributions: centsToAmount(y.contributions_cents),
    withdrawals_total: centsToAmount(y.withdrawals_total_cents),
    taxes: centsToAmount(y.taxes_cents),
    tax_mode: y.tax.mode,
    rmd: centsToAmount(y.tax.rmd_cents),
    marginal_rate_percent: y.tax.marginal_rate_percent,
    surplus: centsToAmount(y.surplus_cents),
    shortfall: centsToAmount(y.shortfall_cents),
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
      salary: centsToAmount(y.income.salary_cents),
      social_security: centsToAmount(y.income.social_security_cents),
      pension_annuity: centsToAmount(y.income.pension_annuity_cents),
      other: centsToAmount(y.income.other_cents),
      total: centsToAmount(y.income.total_cents),
    },
    spending: {
      essential: centsToAmount(y.spending.essential_cents),
      optional: centsToAmount(y.spending.optional_cents),
      total: centsToAmount(y.spending.total_cents),
    },
    withdrawals: amounts(y.withdrawals),
    social_security_by_person: y.social_security_by_person.map((p) => ({
      person_uuid: p.person_uuid,
      own: centsToAmount(p.own_cents),
      spousal: centsToAmount(p.spousal_cents),
      survivor: centsToAmount(p.survivor_cents),
      total: centsToAmount(p.total_cents),
    })),
    tax: {
      mode: y.tax.mode,
      federal_ordinary: centsToAmount(y.tax.federal_ordinary_cents),
      capital_gains: centsToAmount(y.tax.capital_gains_cents),
      niit: centsToAmount(y.tax.niit_cents),
      state: centsToAmount(y.tax.state_cents),
      payroll: centsToAmount(y.tax.payroll_cents),
      total: centsToAmount(y.tax.total_cents),
      taxable_social_security: centsToAmount(y.tax.taxable_social_security_cents),
      rmd: centsToAmount(y.tax.rmd_cents),
      agi: centsToAmount(y.tax.agi_cents),
      taxable_income: centsToAmount(y.tax.taxable_income_cents),
      capital_gains_income: centsToAmount(y.tax.capital_gains_income_cents),
      marginal_rate_percent: y.tax.marginal_rate_percent,
      returns: y.tax.returns,
    },
  };
}

const spendingAnswer = (s: SustainableSpending): RetirementProjectionAnswer['sustainable_spending'] => ({
  scope: s.scope,
  multiplier: s.multiplier,
  monthly_spending: centsToAmount(s.monthly_spending_cents),
  year: s.year,
  achievable: s.achievable,
  capped: s.capped,
});

const percentileAmounts = (p: SimulationPercentiles): RetirementSimulationPercentiles => ({
  p10: centsToAmount(p.p10_cents),
  p25: centsToAmount(p.p25_cents),
  p50: centsToAmount(p.p50_cents),
  p75: centsToAmount(p.p75_cents),
  p90: centsToAmount(p.p90_cents),
});

/** What to simulate: the paths and the seed in place of the plan's (each within the route's limits). */
export interface SimulationRequest {
  paths?: number | undefined;
  seed?: number | undefined;
}

/** The market simulation of a model answer, in a worker thread, in dollars: its paths at most the route's cap. */
export async function simulationAnswer(answer: RetirementModelAnswer, request: SimulationRequest): Promise<RetirementProjectionSimulation> {
  const wanted = request.paths ?? answer.model.settings.simulation.paths;
  const paths = Math.min(wanted, RETIREMENT_ROUTE_SIMULATION_MAX_PATHS);
  const run = await runSimulation(answer.model, { paths, ...(request.seed !== undefined && { seed: request.seed }) });
  return simulationInDollars(answer, run, wanted);
}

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
      ending_balance: centsToAmount(projection.summary.ending_balance_cents),
      total_shortfall: centsToAmount(projection.summary.total_shortfall_cents),
      target_ending_balance: centsToAmount(projection.summary.target_ending_cents),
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
      const benefit = benefitSummary(p, model.start_date);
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
        ss_benefit_at_fra: atFra === null ? null : centsToAmount(atFra),
        ss_benefit_source: benefit.source,
        ss_typed_benefit_at_fra: p.ss_benefit_at_fra_cents === null ? null : centsToAmount(p.ss_benefit_at_fra_cents),
        ss_statement:
          benefit.computation && p.ss_earnings
            ? {
                statement_date: p.ss_earnings.statement_date,
                ssa_full_retirement_estimate: p.ss_earnings.fra_estimate_cents === null ? null : centsToAmount(p.ss_earnings.fra_estimate_cents),
                statement_assumption_benefit: centsToAmount(benefit.calibration?.ours_cents ?? 0),
                credits: benefit.computation.credits,
                insured: benefit.computation.insured,
                aime: centsToAmount(benefit.computation.aime_dollars * 100),
              }
            : null,
        ss_monthly_benefit: centsToAmount(!p.in_plan || atFra === null ? 0 : monthlyBenefitCents(atFra, p.birth_date, claim)),
        death_age_years: ss ? ss.death_age_years : null,
        death_year: ss ? yearOf(ss.death_index) - 1 : null,
        spouse_eligibility: ss?.eligibility ?? null,
        ss_spousal: ss?.spousal
          ? { start_age_months: ss.spousal.start_age_months, start_year: yearOf(ss.spousal.start_index), monthly_benefit: centsToAmount(ss.spousal.monthly_cents) }
          : null,
        ss_survivor: ss?.survivor
          ? {
              start_age_months: ss.survivor.start_age_months,
              start_year: yearOf(ss.survivor.start_index),
              monthly_benefit: centsToAmount(ss.survivor.monthly_cents),
              top_up: centsToAmount(ss.survivor.top_up_cents),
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

/**
 * The plan's projection: its model, read live in a short transaction of the ledger's, then through
 * the engine with no transaction open (the simulation in a worker thread). For a route with no
 * request transaction (tenantNetworkHandler).
 */
export async function retirementProjection(tenantId: number, planUuid: string, detail: RetirementProjectionDetail, simulate: SimulationRequest | null = null): Promise<RetirementProjectionAnswer> {
  const answer = await withTenant(tenantId, () => buildRetirementModel(planUuid));
  const simulation = simulate ? await simulationAnswer(answer, simulate) : null;
  return projectionAnswer(answer, detail, simulation);
}
