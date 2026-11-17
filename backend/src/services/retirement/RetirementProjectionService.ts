import {
  DISCLOSURE_TEXT,
  MODEL_TAX_TREATMENTS,
  RETIREMENT_RETURN_SETS,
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
  type RetirementProjectionYearDetail,
  type RetirementProjectionYearSummary,
  type TreatmentAmounts,
  type TreatmentCents,
} from '@nuggets/shared';
import { centsToAmount } from '../../utils/money.js';
import { buildRetirementModel } from './RetirementModelService.js';

/**
 * A plan's projection worked out on the server (GET /api/retirement/plans/:uuid/projection), for
 * the MCP tools: the plan's model (buildRetirementModel), run through the shared engine the
 * Retirement page runs in the browser (projectRetirement, earliestRetirement,
 * maxSustainableSpending), so the same model gives the same figures. The engine's cents become
 * decimal text in today's dollars. Read only: nothing is written or stored.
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
  };
}

/** The projection's answer for a model answer: exported so a test can run it on a model it holds. */
export function projectionAnswer(answer: RetirementModelAnswer, detail: RetirementProjectionDetail): RetirementProjectionAnswer {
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
    sustainable_spending: {
      scope: sustainable.scope,
      multiplier: sustainable.multiplier,
      monthly_spending: centsToAmount(sustainable.monthly_spending_cents),
      year: sustainable.year,
      achievable: sustainable.achievable,
      capped: sustainable.capped,
    },
    people: model.people.map((p) => {
      const fra = fullRetirementAgeMonths(p.birth_date);
      const claim = p.ss_claim_age_months ?? fra;
      const ss = ssPlanOf.get(p.uuid);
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
        ss_benefit_at_fra: p.ss_benefit_at_fra_cents === null ? null : centsToAmount(p.ss_benefit_at_fra_cents),
        ss_monthly_benefit: centsToAmount(!p.in_plan || p.ss_benefit_at_fra_cents === null ? 0 : monthlyBenefitCents(p.ss_benefit_at_fra_cents, p.birth_date, claim)),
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
    warnings: answer.warnings,
    disclosure: DISCLOSURE_TEXT,
    assumptions: {
      settings,
      returns: settingsReturns(settings),
      return_set: set
        ? { id: settings.return_set, label: set.label, as_of: set.as_of, source_url: set.source_url, source_note: set.source_note }
        : { id: settings.return_set, label: 'Custom', as_of: null, source_url: null, source_note: null },
    },
  };
}

/** The plan's projection: its model, read live, through the engine. */
export async function retirementProjection(planUuid: string, detail: RetirementProjectionDetail): Promise<RetirementProjectionAnswer> {
  return projectionAnswer(await buildRetirementModel(planUuid), detail);
}
