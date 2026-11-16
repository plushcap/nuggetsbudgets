import React from 'react';
import { Badge, Button, Flex, Text } from '@radix-ui/themes';
import { overriddenGroupLeads, type RetirementRowOrigin, type ScenarioRowKind } from '@nuggets/shared';
import { SMALL_TEXT } from '../templateStyles';

/** What each group of fields a scenario can change is called, by the group's first field. */
const FIELD_LABELS: Record<ScenarioRowKind, Record<string, string>> = {
  people: {
    retirement_age_months: 'retirement age',
    annual_salary: 'salary',
    salary_growth_percent: 'salary growth',
    ss_benefit_at_fra: 'Social Security benefit',
    ss_claim_age_months: 'claim age',
    planning_age_years: 'planning age',
  },
  accounts: {
    included: 'included',
    annual_contribution: 'contribution',
    annual_employer_contribution: 'employer contribution',
    contribution_split: 'contribution split',
    employer_contribution_treatment: 'employer money',
    expected_return_percent: 'return',
    stock_percent: 'mix',
  },
  spending: { fate: 'fate', amount_basis: 'amount', inflation_class: 'inflation', follows_curve: 'curve' },
  cash_flows: {
    name: 'name',
    direction: 'kind',
    amount: 'amount',
    frequency: 'frequency',
    start_kind: 'start',
    end_kind: 'end',
    inflation_class: 'inflation',
    cola_percent: 'COLA',
    essential: 'essential',
    owner_person_id: 'owner',
    taxable: 'taxable',
  },
};

/** "salary, retirement age": the groups a scenario's row changes, named. */
function changedFieldsText(kind: ScenarioRowKind, fields: readonly string[]): string {
  return overriddenGroupLeads(kind, fields)
    .map((lead) => FIELD_LABELS[kind][lead] ?? lead.replace(/_/g, ' '))
    .join(', ');
}

interface ScenarioChangeProps {
  /** Where the row came from; only a scenario's own row is marked. */
  source: RetirementRowOrigin;
  /** Whether the plan shown is a scenario. */
  isScenario: boolean;
  /** What the row is, for the button's name ("Use base for Sam"). */
  what: string;
  /** The row's kind and the fields it changes, to say which; without them only the badge shows. */
  kind?: ScenarioRowKind;
  fields?: readonly string[] | undefined;
  /** Removes the scenario's row, so the base plan's applies again. */
  onUseBase: () => void;
  busy?: boolean;
}

/** "Changed in this scenario" and what it changed, with "Use base" beside it: on a scenario's own row only. */
const ScenarioChange: React.FC<ScenarioChangeProps> = ({ source, isScenario, what, kind, fields, onUseBase, busy = false }) => {
  if (!isScenario || source !== 'scenario') return null;
  const changed = kind && fields ? changedFieldsText(kind, fields) : '';
  return (
    <Flex align="center" gap="2" wrap="wrap">
      <Badge color="amber" variant="soft">
        Changed in this scenario
      </Badge>
      {changed && (
        <Text color="gray" className={SMALL_TEXT}>
          {changed}
        </Text>
      )}
      <Button size="1" variant="ghost" onClick={onUseBase} disabled={busy} aria-label={`Use base for ${what}`}>
        Use base
      </Button>
    </Flex>
  );
};

export default ScenarioChange;
