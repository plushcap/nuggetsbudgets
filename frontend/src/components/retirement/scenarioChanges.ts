import { overriddenGroupLeads, type RetirementModelAnswer, type RetirementPlan, type ScenarioRowKind } from '@nuggets/shared';
import { fieldLabel } from './retirementFieldLabel';

/** One thing a scenario changes: a person, an account, a spending item, an income or event, or the settings; and what of it. */
export interface ScenarioChangeLine {
  what: string;
  changes: string[];
  /** A person's line: whose. */
  personUuid?: string;
}

/** The fields' groups a row changes, named: one name a group, in the groups' order. */
const groupsText = (kind: ScenarioRowKind, fields: readonly string[]): string[] => overriddenGroupLeads(kind, fields).map(fieldLabel);

/**
 * The settings a scenario's document sets, each by its last part: a nested one by its own key
 * ("simulation": { "seed" } → "Seed"), so the summary names what changed, not its section.
 */
function settingsChanged(settings: Record<string, unknown>): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const inner = Object.keys(value as Record<string, unknown>);
      if (inner.length === 0) continue;
      keys.push(...inner.map((k) => `${key}.${k}`));
    } else {
      keys.push(key);
    }
  }
  return keys.map(fieldLabel);
}

/**
 * What a scenario changes from its base, from its model's row metadata: each row of its own (a
 * person's, an account's, a spending item's, an income or event's) with the fields it overrides, the
 * base flows it removes, and the settings its document sets. Empty for the base, or a scenario
 * that changes nothing yet.
 */
export function scenarioChanges(answer: RetirementModelAnswer, plan: RetirementPlan): ScenarioChangeLine[] {
  const lines: ScenarioChangeLine[] = [];
  const personName = (uuid: string) => answer.model.people.find((p) => p.uuid === uuid)?.name ?? 'Someone';
  for (const person of answer.people) {
    if (person.source !== 'scenario') continue;
    lines.push({ what: personName(person.person_uuid), changes: groupsText('people', person.overridden_fields), personUuid: person.person_uuid });
  }
  for (const account of answer.accounts) {
    if (account.source !== 'scenario' || !account.settings) continue;
    const fields = account.settings.overridden_fields ?? [];
    const changes = overriddenGroupLeads('accounts', fields).map((lead) =>
      lead === 'included' ? (account.settings?.included ? 'Included' : 'Left out') : fieldLabel(lead),
    );
    lines.push({ what: account.name, changes });
  }
  for (const item of answer.spending) {
    if (item.source !== 'scenario') continue;
    lines.push({ what: item.name, changes: groupsText('spending', item.row?.overridden_fields ?? []) });
  }
  for (const flow of answer.cash_flows) {
    if (flow.source !== 'scenario') continue;
    const name = answer.model.cash_flows.find((f) => f.uuid === flow.uuid)?.name ?? flow.left_out?.flow.name ?? 'An income or event';
    lines.push({ what: name, changes: flow.overrides_cash_flow_uuid === null ? ['Added'] : groupsText('cash_flows', flow.overridden_fields) });
  }
  if (answer.removed_cash_flows.length > 0) lines.push({ what: 'Income & events', changes: [`${answer.removed_cash_flows.length} removed`] });
  const settings = plan.parent_plan_uuid === null ? [] : settingsChanged(plan.settings);
  if (settings.length > 0) lines.push({ what: 'Settings', changes: settings });
  return lines.filter((line) => line.changes.length > 0);
}

/** The changes on one line: "Sam: Retirement age, Salary · 401(k): Included · Settings: Inflation". */
export function scenarioChangesText(lines: readonly ScenarioChangeLine[]): string {
  if (lines.length === 0) return 'No changes from the base plan yet';
  return lines.map((line) => `${line.what}: ${line.changes.join(', ')}`).join(' · ');
}
