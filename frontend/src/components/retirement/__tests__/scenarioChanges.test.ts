import { describe, expect, it } from 'vitest';
import type { RetirementModelAnswer, RetirementPlan } from '@nuggets/shared';
import { scenarioChanges, scenarioChangesText } from '../scenarioChanges';

const plan = (settings: Record<string, unknown>): RetirementPlan => ({
  uuid: 's',
  name: 'Retire early',
  parent_plan_uuid: 'b',
  settings,
  notes: null,
  created_at: '2026-10-01T12:00:00.000Z',
  updated_at: '2026-10-01T12:00:00.000Z',
});

/** The rows' metadata the summary reads; the rest of the answer isn't. */
const answer = (over: Partial<RetirementModelAnswer>): RetirementModelAnswer =>
  ({
    model: {
      people: [
        { uuid: 'sam', name: 'Sam' },
        { uuid: 'ava', name: 'Ava' },
      ],
      cash_flows: [
        { uuid: 'f1', name: 'Pension' },
        { uuid: 'f2', name: 'Inheritance' },
      ],
    },
    people: [],
    accounts: [],
    spending: [],
    cash_flows: [],
    removed_cash_flows: [],
    ...over,
  }) as unknown as RetirementModelAnswer;

describe('scenarioChanges', () => {
  it('lists each row a scenario changes with its fields, and the settings it sets', () => {
    const changes = scenarioChanges(
      answer({
        people: [
          { person_uuid: 'sam', person_id: 1, source: 'scenario', overridden_fields: ['retirement_age_months', 'annual_salary'] },
          { person_uuid: 'ava', person_id: 2, source: 'base', overridden_fields: [] },
        ],
        accounts: [
          { account_uuid: 'k', name: '401(k)', source: 'scenario', settings: { included: false, overridden_fields: ['included'] } },
          { account_uuid: 'r', name: 'Roth IRA', source: 'base', settings: null },
        ] as unknown as RetirementModelAnswer['accounts'],
        spending: [{ budget_item_uuid: 't', name: 'Travel', source: 'scenario', row: { overridden_fields: ['fate'] } }] as unknown as RetirementModelAnswer['spending'],
        cash_flows: [
          { uuid: 'f1', source: 'scenario', overrides_cash_flow_uuid: 'base-f1', overridden_fields: ['amount'] },
          { uuid: 'f2', source: 'scenario', overrides_cash_flow_uuid: null, overridden_fields: [] },
        ],
        removed_cash_flows: [{ base_cash_flow_uuid: 'x', exclusion_uuid: 'y' }],
      }),
      plan({ inflation_percent: 3.5, simulation: { seed: 7 } }),
    );
    expect(changes).toEqual([
      { what: 'Sam', changes: ['Retirement age', 'Salary'], personUuid: expect.any(String) },
      { what: '401(k)', changes: ['Left out'] },
      { what: 'Travel', changes: ['Fate in retirement'] },
      { what: 'Pension', changes: ['Amount'] },
      { what: 'Inheritance', changes: ['Added'] },
      { what: 'Income & events', changes: ['1 removed'] },
      { what: 'Settings', changes: ['Inflation percent', 'Seed'] },
    ]);
    expect(scenarioChangesText(changes)).toBe(
      'Sam: Retirement age, Salary · 401(k): Left out · Travel: Fate in retirement · Pension: Amount · Inheritance: Added · Income & events: 1 removed · Settings: Inflation percent, Seed',
    );
  });

  it('says an account the scenario includes, and nothing for a scenario that changes nothing', () => {
    const included = scenarioChanges(
      answer({ accounts: [{ account_uuid: 'k', name: '401(k)', source: 'scenario', settings: { included: true, overridden_fields: ['included', 'annual_contribution'] } }] as unknown as RetirementModelAnswer['accounts'] }),
      plan({}),
    );
    expect(included).toEqual([{ what: '401(k)', changes: ['Included', 'Contributions'] }]);
    expect(scenarioChanges(answer({}), plan({}))).toEqual([]);
    expect(scenarioChangesText([])).toBe('No changes from the base plan yet');
  });
});
