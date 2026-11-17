import type { RetirementRowProblem } from '@nuggets/shared';
import { DomainError } from '../domainErrors.js';
import { missingReferenceError, type TenantReferenceField } from '../tenantReferences.js';

/**
 * A refusal from the retirement planning services (household people, plans and scenarios, a
 * plan's rows, the model): a {@link DomainError} with its code. The route wrapper answers it and
 * rolls the request back.
 */
export class RetirementError extends DomainError {}

export const personNotFound = (): RetirementError => new RetirementError(404, 'NOT_FOUND', 'Household person not found');

export const planNotFound = (): RetirementError => new RetirementError(404, 'NOT_FOUND', 'Retirement plan not found');

export const accountNotFound = (): RetirementError => new RetirementError(404, 'NOT_FOUND', 'Account not found');

export const budgetItemNotFound = (): RetirementError => new RetirementError(404, 'NOT_FOUND', 'Budget item not found');

export const cashFlowNotFound = (): RetirementError => new RetirementError(404, 'NOT_FOUND', 'Cash flow not found');

/** DELETE of a plan's row that isn't there. */
export const planRowNotFound = (what: 'person' | 'account' | 'spending item'): RetirementError =>
  new RetirementError(404, 'NOT_FOUND', `This plan has no settings for that ${what}`);

/** Where a person is used: the plan (or scenario), and what in it names them. */
export interface PersonUse {
  plan_uuid: string;
  plan_name: string;
  is_scenario: boolean;
  /** `plan_person`: one of the plan's people; `spending`: a spending fate's milestone; `cash_flow`: a cash flow's start, end or owner. */
  kind: 'plan_person' | 'spending' | 'cash_flow';
  /** The budget item's or cash flow's name; null for `plan_person`. */
  name: string | null;
}

const useText = (use: PersonUse): string => {
  const plan = `${use.is_scenario ? 'the scenario' : 'the plan'} “${use.plan_name}”`;
  if (use.kind === 'plan_person') return `one of the people of ${plan}`;
  return use.kind === 'spending' ? `the spending fate of “${use.name ?? ''}” in ${plan}` : `the cash flow “${use.name ?? ''}” in ${plan}`;
};

/** The person is in a plan (a plan's person, a milestone, a cash flow's start, end or owner): the answer names where. */
export const personInUse = (uses: PersonUse[]): RetirementError => {
  const named = uses.slice(0, 5).map(useText);
  const more = uses.length > named.length ? `, and ${uses.length - named.length} more` : '';
  return new RetirementError(
    409,
    'PERSON_IN_USE',
    `This person is in a retirement plan: ${named.join('; ')}${more}. Take them out of those first.`,
    { uses: uses.length, used_in: uses },
  );
};

/** A write whose `if_updated_at` isn't the row's: someone saved it since it was read (or it is gone). */
export const staleWrite = (what: string): RetirementError =>
  new RetirementError(409, 'STALE_WRITE', `This ${what} was changed since it was read, so this change wasn’t saved over it. Load it again and make the change once more.`);

/** A plan, a household or a base plan at one of RETIREMENT_LIMITS. */
export const limitReached = (code: 'PLAN_PEOPLE_LIMIT' | 'HOUSEHOLD_PEOPLE_LIMIT' | 'CASH_FLOW_LIMIT' | 'SCENARIO_LIMIT' | 'PLAN_ACCOUNT_LIMIT', message: string, limit: number): RetirementError =>
  new RetirementError(409, code, message, { limit });

/**
 * A write that would push accounts the model keeps out of a plan at the 40-account limit: named,
 * with what to do. `ofFacts`: a change of an account's facts (it would count in every plan), not a
 * plan's row.
 */
export const accountsPushedOut = (
  accounts: readonly { uuid: string; name: string }[],
  plan: { name: string; isScenario: boolean; ofFacts: boolean },
  limit: number,
): RetirementError => {
  const names = accounts.slice(0, 5).map((a) => `“${a.name}”`);
  const more = accounts.length > names.length ? ` and ${accounts.length - names.length} more` : '';
  const list = names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
  const where = `${plan.isScenario ? 'the scenario' : 'the plan'} “${plan.name}”`;
  const what = plan.ofFacts
    ? `With this change to the account, ${where} would include more than its ${limit} accounts and leave out ${list}${more}.`
    : `This change would leave ${list}${more} out of ${where}, which includes at most ${limit} accounts.`;
  return new RetirementError(
    409,
    'PLAN_ACCOUNT_LIMIT',
    `${what} Leave out an account it no longer needs first (on the Accounts tab), then try again.`,
    { limit, pushed_account_uuids: accounts.map((a) => a.uuid), plan_name: plan.name },
  );
};

/** A second 'self' in the household: the plans' "you" is one person. */
export const selfExists = (): RetirementError =>
  new RetirementError(409, 'SELF_EXISTS', 'The household already has someone as Self. Choose another Relationship, or change theirs first.', { field: 'relationship' });

/** A copy of the base plan asked for: a new scenario starts as the base already. */
export const cannotCopyBase = (): RetirementError =>
  new RetirementError(400, 'CANNOT_COPY_BASE', 'copy_from_plan_uuid names the base plan: a new scenario starts as the base plan already, so leave copy_from_plan_uuid out.', { field: 'copy_from_plan_uuid' });

/** A copy of a plan that isn't a scenario of the parent named. */
export const copyNotOfBase = (): RetirementError =>
  new RetirementError(400, 'INVALID_REFERENCE', 'copy_from_plan_uuid must be a scenario of the plan parent_plan_uuid names.', { field: 'copy_from_plan_uuid' });

/** `fields` (one field back to the base's) on a base plan's row: there is no base to go back to. */
export const fieldsOnBase = (): RetirementError =>
  new RetirementError(400, 'NOT_A_SCENARIO', 'fields takes a scenario’s change back to the base plan’s, one field at a time: this is the base plan. Delete the row without fields to go back to the defaults.', { field: 'fields' });

/** `fields` on a scenario's own cash flow, which changes no base flow: it has nothing to go back to. */
export const fieldsOnAddition = (): RetirementError =>
  new RetirementError(400, 'NO_BASE_ROW', 'This cash flow is the scenario’s own, not a change of a base plan’s flow, so its fields have no base value: edit it, or delete it.', { field: 'fields' });

/** A refusal of one row of a bulk change, with the row it is (`account_uuid`, `cash_flow_uuid`). */
export function ofBulkRow(err: unknown, key: 'account_uuid' | 'cash_flow_uuid', uuid: string): unknown {
  if (!(err instanceof RetirementError)) return err;
  return new RetirementError(err.status, err.code, err.message, { ...err.details, [key]: uuid }, { heading: err.heading });
}

/** A plan whose projection would run past RETIREMENT_LIMITS.horizon_years (a birth date stored before birth dates were checked). */
export const planTooLong = (years: number, limit: number): RetirementError =>
  new RetirementError(
    400,
    'PLAN_TOO_LONG',
    `This plan would run ${years} years, more than the ${limit} a plan may. Check the birth dates and planning ages of the plan’s people.`,
    { years, limit },
  );

/** A projection that reaches figures too large to write exactly (a return far above any market's, compounded for decades). */
export const figuresOutOfRange = (): RetirementError =>
  new RetirementError(
    422,
    'PROJECTION_OUT_OF_RANGE',
    'The projection reaches figures too large to work out exactly. Check the plan’s expected returns, amounts and balances for a figure far larger than intended.',
  );

/** The worker thread failed (out of memory, or an error of the engine's): a refusal, the cause logged. */
export const simulationFailed = (): RetirementError =>
  new RetirementError(
    503,
    'SIMULATION_FAILED',
    'The projection couldn’t be worked out just now: it needed more memory than the server gives it, or failed. Try again with fewer paths, or a simpler plan.',
  );

/** The user has a projection running already: one at a time each. */
export const projectionInProgress = (): RetirementError =>
  new RetirementError(429, 'PROJECTION_IN_PROGRESS', 'A projection you asked for is still being worked out. Wait for it to finish, then try again.');

/** The scenario route given the base plan: deleting the base plan is a ledger admin's (DELETE /api/retirement/plans/:uuid). */
export const notAScenarioPlan = (): RetirementError =>
  new RetirementError(400, 'NOT_A_SCENARIO', 'This is the base plan, not a scenario. Deleting the base plan, with its scenarios, takes an admin.');

/** A spending fate for a budget item the Spending tab doesn't list: an income item, or an archived one. */
export const notAnExpenseItem = (): RetirementError =>
  new RetirementError(400, 'INVALID_REFERENCE', 'Only an expense item that isn’t archived has a retirement fate.', { field: 'budget_item_uuid' });

export const basePlanExists = (): RetirementError =>
  new RetirementError(409, 'BASE_PLAN_EXISTS', 'This household already has a base retirement plan. Make a scenario of it instead.');

export const scenarioOfScenario = (): RetirementError =>
  new RetirementError(400, 'SCENARIO_OF_SCENARIO', 'A scenario is made from the base plan, not from another scenario.');

/** A body field naming a row by numeric id that isn't one of this ledger's. */
export const invalidReference = (field: TenantReferenceField): RetirementError => {
  const { error, code, field: named } = missingReferenceError(field);
  return new RetirementError(400, code, error, { field: named });
};

/** A body field naming a row by uuid (or a user) that isn't this ledger's. */
export const invalidReferenceNamed = (field: string, message: string): RetirementError =>
  new RetirementError(400, 'INVALID_REFERENCE', message, { field });

/** A whole row that can't be saved: the database's checks, said for people. */
export const invalidRow = (problem: RetirementRowProblem): RetirementError =>
  new RetirementError(400, 'VALIDATION_ERROR', problem.message, { field: problem.field });

/** One item of a bulk change that can't be saved: the row's problem, and the item it is. */
export const invalidRowOfItem = (problem: RetirementRowProblem, budgetItemUuid: string): RetirementError =>
  new RetirementError(400, 'VALIDATION_ERROR', problem.message, { field: problem.field, budget_item_uuid: budgetItemUuid });

/** A scenario-only field (an override, an exclusion) on the base plan's flow. */
export const notAScenario = (field: string): RetirementError =>
  new RetirementError(400, 'VALIDATION_ERROR', `${field} is only for a scenario's cash flow.`, { field });

/** A base flow of another plan named as the one a scenario's flow overrides. */
export const overrideNotOfBase = (): RetirementError =>
  new RetirementError(400, 'INVALID_REFERENCE', 'overrides_cash_flow_id must be a cash flow of the base plan', { field: 'overrides_cash_flow_id' });

/** The scenario already overrides (or removes) that base flow. */
export const overrideExists = (): RetirementError =>
  new RetirementError(409, 'CASH_FLOW_OVERRIDE_EXISTS', 'This scenario already changes that cash flow. Edit its change, or delete it to use the base flow again.');

/** A new flow (not an override) without the fields it needs. */
export const cashFlowFieldMissing = (field: string): RetirementError =>
  new RetirementError(400, 'VALIDATION_ERROR', `${field} is required`, { field });

/** A plan whose market simulation would take more work than the server gives one, even at the fewest paths (simulationPathsWithinBudget). */
export const simulationTooLarge = (): RetirementError =>
  new RetirementError(
    422,
    'SIMULATION_TOO_LARGE',
    'This plan is too large to simulate on the server: its budget lines differ in too many ways. Ask without the simulation, or run it on the Retirement page.',
  );
