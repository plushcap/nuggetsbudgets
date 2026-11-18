/**
 * Retirement planning: the household's people, the plan and its scenarios, a plan's rows (people,
 * accounts, spending fates, cash flows) and the engine's input for a plan (its model).
 *
 * The PUT bodies of a plan's rows are partial: the server lays what is sent over the row as it
 * stands. A scenario stores only the fields sent (its row's overridden_fields), the rest following
 * the base, so a scenario's change sends only what it changes. A DELETE of a scenario's row is
 * "use the base's" again.
 */
import {
  queryString,
  retirementAccountFieldsQuery,
  retirementAccountsBulkResponseSchema,
  retirementCashFlowFieldsQuery,
  retirementCashFlowsBulkResponseSchema,
  retirementPersonFieldsQuery,
  retirementSpendingFieldsQuery,
  type RetirementAccountsBulkBody,
  type RetirementAccountsBulkResult,
  type RetirementCashFlowsBulkBody,
  type RetirementCashFlowsBulkResult,
  type ScenarioRowKind,
  householdPeopleListSchema,
  householdPersonSchema,
  retirementAccountSettingsSchema,
  retirementCashFlowListSchema,
  retirementCashFlowSchema,
  retirementPlanPersonSchema,
  retirementPlanSchema,
  retirementPlansAnswerSchema,
  retirementSpendingBulkResetResponseSchema,
  retirementSpendingBulkResponseSchema,
  retirementSpendingItemSchema,
  type HouseholdPerson,
  type HouseholdPersonCreateInput,
  type HouseholdPersonUpdateInput,
  type RetirementAccountSettings,
  type RetirementAccountSettingsBody,
  type RetirementCashFlow,
  type RetirementCashFlowCreateInput,
  type RetirementCashFlowUpdateInput,
  type RetirementModelAnswer,
  type RetirementPlan,
  type RetirementPlanCreateInput,
  type RetirementPlanPerson,
  type RetirementPlanPersonBody,
  type RetirementPlansAnswer,
  type RetirementPlanUpdateInput,
  type RetirementSpendingBulkBody,
  type RetirementSpendingBulkResetResult,
  type RetirementSpendingBulkResult,
  type RetirementSpendingItem,
  type RetirementSpendingItemBody,
  type AccountRetirementFactsInput,
  type SocialSecurityStatementGetAnswer,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPostFormData, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

// Household people.

export const getHouseholdPeople = async (): Promise<{ people: HouseholdPerson[] }> =>
  parseAnswer(householdPeopleListSchema, await apiGet<unknown>('/household-people'), 'household people');

export const createHouseholdPerson = async (data: HouseholdPersonCreateInput): Promise<HouseholdPerson> =>
  parseAnswer(householdPersonSchema, await apiPost<unknown>('/household-people', data), 'household person');

export const updateHouseholdPerson = async (uuid: string, data: HouseholdPersonUpdateInput): Promise<HouseholdPerson> =>
  parseAnswer(householdPersonSchema, await apiPut<unknown>(`/household-people/${uuid}`, data), 'household person');

/** 409 PERSON_IN_USE while a plan, a milestone or a cash flow names them. */
export const deleteHouseholdPerson = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/household-people/${uuid}`);
};

// An adult's SSA Statement.

export const getSocialSecurityStatement = async (personUuid: string): Promise<SocialSecurityStatementGetAnswer> =>
  apiGet<SocialSecurityStatementGetAnswer>(`/household-people/${personUuid}/social-security-statement`);

/** The Statement data XML file itself; 400 SS_STATEMENT_INVALID when it isn't one, 413 when too large. */
export const uploadSocialSecurityStatement = async (personUuid: string, file: File): Promise<SocialSecurityStatementGetAnswer> => {
  const form = new FormData();
  form.append('file', file);
  return apiPostFormData<SocialSecurityStatementGetAnswer>(`/household-people/${personUuid}/social-security-statement`, form);
};

export const deleteSocialSecurityStatement = async (personUuid: string): Promise<void> => {
  await apiDelete<unknown>(`/household-people/${personUuid}/social-security-statement`);
};

// Plans and scenarios.

/** The base plan (null until one is started: none is made by reading) and its scenarios. */
export const getRetirementPlans = async (): Promise<RetirementPlansAnswer> =>
  parseAnswer(retirementPlansAnswerSchema, await apiGet<unknown>('/retirement/plans'), 'retirement plans');

/**
 * The base plan (no parent; 409 BASE_PLAN_EXISTS if there is one), or a scenario of it; with
 * `copy_from_plan_uuid` (another scenario of the base) a duplicate of that scenario.
 */
export const createRetirementPlan = async (data: RetirementPlanCreateInput): Promise<RetirementPlan> =>
  parseAnswer(retirementPlanSchema, await apiPost<unknown>('/retirement/plans', data), 'retirement plan');

export const updateRetirementPlan = async (uuid: string, data: RetirementPlanUpdateInput): Promise<RetirementPlan> =>
  parseAnswer(retirementPlanSchema, await apiPut<unknown>(`/retirement/plans/${uuid}`, data), 'retirement plan');

/** Delete the base plan, with its scenarios: a ledger admin's (403 TENANT_ADMIN_REQUIRED otherwise). */
export const deleteRetirementPlan = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/retirement/plans/${uuid}`);
};

/** Delete a scenario: any member's (the base plan is 400 NOT_A_SCENARIO). */
export const deleteRetirementScenario = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/retirement/scenarios/${uuid}`);
};

/**
 * The engine's input for a plan, the scenario merged, with each row's source and the budget
 * items' baselines. It has no response schema of its own: the shape is `RetirementModelAnswer`,
 * read as the server builds it (integer cents and plain numbers, nothing to coerce).
 */
export const getRetirementModel = async (planUuid: string): Promise<RetirementModelAnswer> =>
  apiGet<RetirementModelAnswer>(`/retirement/plans/${planUuid}/model`);

// A plan's rows.

export const putRetirementPlanPerson = async (planUuid: string, personUuid: string, data: RetirementPlanPersonBody): Promise<RetirementPlanPerson> =>
  parseAnswer(retirementPlanPersonSchema, await apiPut<unknown>(`/retirement/plans/${planUuid}/people/${personUuid}`, data), 'plan person');

/**
 * Removes the plan's row for the person, their figures with it; in a scenario, back to the base
 * plan's row. To take someone out of the plan and keep their figures, PUT `in_plan: false`.
 */
export const deleteRetirementPlanPerson = async (planUuid: string, personUuid: string): Promise<void> => {
  await apiDelete<unknown>(`/retirement/plans/${planUuid}/people/${personUuid}`);
};

/**
 * Some fields of a scenario's row back to the base plan's ("use base" for those only; each takes
 * the fields it goes with): `rowUuid` is the person's, account's or budget item's uuid, or the
 * scenario's cash flow row's. A row that then changes nothing is removed. 400 NOT_A_SCENARIO on a
 * base plan's row, NO_BASE_ROW on a scenario's own cash flow; 409 PLAN_ACCOUNT_LIMIT when an
 * account's inclusion going back would leave out one the plan keeps.
 */
export const resetRetirementRowFields = async (planUuid: string, kind: ScenarioRowKind, rowUuid: string, fields: readonly string[]): Promise<void> => {
  // No field would be no query at all, which the server reads as the whole row: never sent.
  if (fields.length === 0) throw new Error('resetRetirementRowFields needs at least one field');
  const list = fields.join(',');
  switch (kind) {
    case 'people':
      await apiDelete<unknown>(`/retirement/plans/${planUuid}/people/${rowUuid}${queryString(retirementPersonFieldsQuery, { fields: list })}`);
      return;
    case 'accounts':
      await apiDelete<unknown>(`/retirement/plans/${planUuid}/accounts/${rowUuid}${queryString(retirementAccountFieldsQuery, { fields: list })}`);
      return;
    case 'spending':
      await apiDelete<unknown>(`/retirement/plans/${planUuid}/spending/${rowUuid}${queryString(retirementSpendingFieldsQuery, { fields: list })}`);
      return;
    case 'cash_flows':
      await apiDelete<unknown>(`/retirement/plans/${planUuid}/cash-flows/${rowUuid}${queryString(retirementCashFlowFieldsQuery, { fields: list })}`);
      return;
  }
};

export const putRetirementAccountSettings = async (planUuid: string, accountUuid: string, data: RetirementAccountSettingsBody): Promise<RetirementAccountSettings> =>
  parseAnswer(retirementAccountSettingsSchema, await apiPut<unknown>(`/retirement/plans/${planUuid}/accounts/${accountUuid}`, data), 'plan account settings');

/** An account's retirement facts (PUT /accounts/:uuid/retirement): only the fields sent change, the account's others stay as they are. */
export const putAccountRetirementFacts = async (accountUuid: string, facts: AccountRetirementFactsInput): Promise<void> => {
  await apiPut<unknown>(`/accounts/${accountUuid}/retirement`, facts);
};

export const deleteRetirementAccountSettings = async (planUuid: string, accountUuid: string): Promise<void> => {
  await apiDelete<unknown>(`/retirement/plans/${planUuid}/accounts/${accountUuid}`);
};

/**
 * The same settings for several accounts, all or none (each checked as a single PUT; the first
 * refused names its `account_uuid`, 409 PLAN_ACCOUNT_LIMIT at the account limit).
 */
export const putRetirementAccountsSettings = async (planUuid: string, data: RetirementAccountsBulkBody): Promise<RetirementAccountsBulkResult> =>
  parseAnswer(retirementAccountsBulkResponseSchema, await apiPut<unknown>(`/retirement/plans/${planUuid}/accounts`, data), 'plan accounts settings');

export const putRetirementSpendingItem = async (planUuid: string, budgetItemUuid: string, data: RetirementSpendingItemBody): Promise<RetirementSpendingItem> =>
  parseAnswer(retirementSpendingItemSchema, await apiPut<unknown>(`/retirement/plans/${planUuid}/spending/${budgetItemUuid}`, data), 'plan spending item');

export const deleteRetirementSpendingItem = async (planUuid: string, budgetItemUuid: string): Promise<void> => {
  await apiDelete<unknown>(`/retirement/plans/${planUuid}/spending/${budgetItemUuid}`);
};

/** One fate for several items, all or none: in a scenario, only the fields sent are stored. */
export const putRetirementSpendingItems = async (planUuid: string, data: RetirementSpendingBulkBody): Promise<RetirementSpendingBulkResult> =>
  parseAnswer(retirementSpendingBulkResponseSchema, await apiPut<unknown>(`/retirement/plans/${planUuid}/spending`, data), 'plan spending items');

/** Several items' rows removed: the default fate again, or in a scenario the base's. */
export const resetRetirementSpendingItems = async (planUuid: string, budgetItemUuids: string[]): Promise<RetirementSpendingBulkResetResult> =>
  parseAnswer(
    retirementSpendingBulkResetResponseSchema,
    await apiPost<unknown>(`/retirement/plans/${planUuid}/spending/reset`, { budget_item_uuids: budgetItemUuids }),
    'plan spending items reset',
  );

/** The plan's own flows: a scenario's are its changes, removals and additions. */
export const getRetirementCashFlows = async (planUuid: string): Promise<{ cash_flows: RetirementCashFlow[] }> =>
  parseAnswer(retirementCashFlowListSchema, await apiGet<unknown>(`/retirement/plans/${planUuid}/cash-flows`), 'cash flows');

export const createRetirementCashFlow = async (planUuid: string, data: RetirementCashFlowCreateInput): Promise<RetirementCashFlow> =>
  parseAnswer(retirementCashFlowSchema, await apiPost<unknown>(`/retirement/plans/${planUuid}/cash-flows`, data), 'cash flow');

export const updateRetirementCashFlow = async (planUuid: string, flowUuid: string, data: RetirementCashFlowUpdateInput): Promise<RetirementCashFlow> =>
  parseAnswer(retirementCashFlowSchema, await apiPut<unknown>(`/retirement/plans/${planUuid}/cash-flows/${flowUuid}`, data), 'cash flow');

export const deleteRetirementCashFlow = async (planUuid: string, flowUuid: string): Promise<void> => {
  await apiDelete<unknown>(`/retirement/plans/${planUuid}/cash-flows/${flowUuid}`);
};

/**
 * Several flows at once, all or none: `delete` takes them out of the plan (in a scenario, a base
 * flow is left out of it, not deleted), `update` sets their start or end. The first refused names
 * its `cash_flow_uuid`.
 */
export const bulkRetirementCashFlows = async (planUuid: string, data: RetirementCashFlowsBulkBody): Promise<RetirementCashFlowsBulkResult> =>
  parseAnswer(retirementCashFlowsBulkResponseSchema, await apiPost<unknown>(`/retirement/plans/${planUuid}/cash-flows/bulk`, data), 'cash flows changed');
