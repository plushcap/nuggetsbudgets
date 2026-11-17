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

/** The person is in a plan (a plan's person, a milestone, a cash flow's start, end or owner). */
export const personInUse = (uses: number): RetirementError =>
  new RetirementError(
    409,
    'PERSON_IN_USE',
    'This person is in a retirement plan. Take them out of every plan, and out of the milestones and cash flows that name them, first.',
    { uses },
  );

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
