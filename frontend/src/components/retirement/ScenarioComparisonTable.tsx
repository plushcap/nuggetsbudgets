import React from 'react';
import { Badge, Flex, Table, Text } from '@radix-ui/themes';
import type { RetirementConfidence, RetirementModelAnswer, RetirementPlan, RetirementProjection, RetirementSimulation, SustainableSpending } from '@nuggets/shared';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import { Money } from '../LedgerMoneyFormat';
import { SMALL_TEXT } from '../templateStyles';
import { useRetirementModelQuery } from '../../hooks/queries/retirement';
import { centsToAmount } from '../../utils/currency';
import { useRetirementConfidence, useRetirementProjection, useRetirementSimulation, useRetirementSolved, type RetirementSolved, type WorkerAnswer } from './useRetirementProjection';
import { chanceText } from './RetirementSimulation';
import { scenarioChanges, scenarioChangesText } from './scenarioChanges';
import { RetryButton, WORKER_FAILED_TEXT } from './WorkerFailure';
import { monthYear } from './retirementText';

/** The most plans the table works out at once: the base and this many scenarios. Each is a model fetched and four answers worked out. */
export const COMPARE_MAX_SCENARIOS = 5;

/** The answers of the plan shown, already worked out on the Overview: its row uses them rather than ask the workers again. */
export interface ShownPlanAnswers {
  answer: RetirementModelAnswer;
  projection: RetirementProjection;
  solved: WorkerAnswer<RetirementSolved>;
  confidence: WorkerAnswer<RetirementConfidence>;
  run: WorkerAnswer<RetirementSimulation>;
}

/** A spending figure in a cell: a month's, "More than" one at the search's bound, or "None". */
const spendingCell = (spending: SustainableSpending): React.ReactNode =>
  !spending.achievable ? (
    'None'
  ) : (
    <>
      {spending.capped ? 'More than ' : ''}
      <Money amount={centsToAmount(spending.monthly_spending_cents)} wholeUnits />
    </>
  );

/** A cell of a worker's answer: "…" while it works, a retry when it failed, the answer once it came. */
function answerCell<A>(state: WorkerAnswer<A>, what: string, show: (value: A) => React.ReactNode): React.ReactNode {
  if (state.status === 'failed') {
    return (
      <Flex direction="column" gap="1" align="end">
        <Text color="red" className={SMALL_TEXT}>
          {WORKER_FAILED_TEXT}
        </Text>
        <RetryButton onRetry={state.retry} what={what} />
      </Flex>
    );
  }
  return state.value === null ? '…' : show(state.value);
}

/** The earliest retirement the row shows: everyone together where two or more work, else the first working person's. */
function earliestText(confidence: RetirementConfidence, steady: boolean, nameOf: (uuid: string) => string): string {
  const answers = steady ? confidence.steady : confidence;
  if (answers.joint) return `Together: ${answers.joint.date ? monthYear(answers.joint.date) : 'no date by 75'}`;
  const first = answers.earliest[0];
  if (!first) return 'No one working';
  return `${nameOf(first.person_uuid)}: ${first.date ? monthYear(first.date) : 'no date by 75'}`;
}

/** One plan's row: its model fetched, its answers worked out in the page's workers (or the Overview's, for the plan shown). */
const PlanRow: React.FC<{ plan: RetirementPlan; isBase: boolean; shown?: ShownPlanAnswers | undefined }> = ({ plan, isBase, shown }) => {
  const query = useRetirementModelQuery(shown ? undefined : plan.uuid);
  const fetched = !shown && query.data && query.data.plan.uuid === plan.uuid ? query.data : undefined;
  const ownProjection = useRetirementProjection(fetched?.model);
  const ownSolved = useRetirementSolved(fetched?.model);
  const ownConfidence = useRetirementConfidence(fetched?.model);
  const ownRun = useRetirementSimulation(fetched?.model);
  const answer = shown?.answer ?? fetched;
  const projection = shown?.projection ?? ownProjection;
  const solved = shown?.solved ?? ownSolved;
  const confidence = shown?.confidence ?? ownConfidence;
  const run = shown?.run ?? ownRun;
  const name = (
    <Table.RowHeaderCell>
      <Flex align="center" gap="2" wrap="wrap">
        <Text weight="medium">{plan.name}</Text>
        {isBase && (
          <Badge size="1" color="gray" variant="soft">
            Base
          </Badge>
        )}
        {shown && (
          <Badge size="1" variant="soft">
            Shown
          </Badge>
        )}
      </Flex>
    </Table.RowHeaderCell>
  );
  if (!shown && query.isError) {
    return (
      <TableRow>
        {name}
        <Table.Cell colSpan={7}>
          <Flex align="center" gap="2">
            <Text color="red" size="2">
              Couldn’t load this plan.
            </Text>
            <RetryButton onRetry={() => void query.refetch()} what={plan.name} />
          </Flex>
        </Table.Cell>
      </TableRow>
    );
  }
  if (!answer || !projection) {
    return (
      <TableRow>
        {name}
        <Table.Cell colSpan={7}>
          <Text color="gray" size="2">
            Working it out…
          </Text>
        </Table.Cell>
      </TableRow>
    );
  }
  const nameOf = (uuid: string) => answer.model.people.find((p) => p.uuid === uuid)?.name ?? 'Someone';
  const target = answer.model.settings.simulation.target_success_percent;
  return (
    <TableRow>
      {name}
      <Table.Cell>{answerCell(confidence, `${plan.name}’s earliest retirement`, (c) => `${earliestText(c, c.basis !== 'simulation', nameOf)}${c.basis === 'simulation' ? '' : ' (steady returns)'}`)}</Table.Cell>
      <Table.Cell>{answerCell(confidence, `${plan.name}’s earliest retirement`, (c) => earliestText(c, true, nameOf))}</Table.Cell>
      <Table.Cell justify="end">
        {answerCell(confidence, `${plan.name}’s success rate`, (c) => (c.basis === 'simulation' && c.success_rate !== null ? chanceText(c.success_rate) : '—'))}
      </Table.Cell>
      <MoneyCell>{answerCell(run, `${plan.name}’s spending at ${target}% confidence`, (r) => (r.confidence_spending ? spendingCell(r.confidence_spending) : '—'))}</MoneyCell>
      <MoneyCell>{answerCell(solved, `${plan.name}’s spending at steady returns`, (s) => spendingCell(s.sustainable))}</MoneyCell>
      <MoneyCell>
        <Money amount={centsToAmount(projection.summary.ending_balance_cents)} wholeUnits />
      </MoneyCell>
      <Table.Cell>
        <Text size="2" color="gray">
          {isBase ? 'The base plan' : scenarioChangesText(scenarioChanges(answer, plan))}
        </Text>
      </Table.Cell>
    </TableRow>
  );
};

interface ScenarioComparisonTableProps {
  base: RetirementPlan;
  scenarios: readonly RetirementPlan[];
  /** The plan shown on the Overview, whose answers are already worked out. */
  shownUuid: string;
  shown: ShownPlanAnswers;
  target: number;
}

/**
 * The base and its scenarios side by side: the earliest retirement at the target confidence and at
 * steady returns (everyone together, or the first working person), the success rate, the
 * spending each supports, the ending balance and what each scenario changes. Opened on demand:
 * each row fetches its plan's model and runs it in the page's workers, at most the base and
 * {@link COMPARE_MAX_SCENARIOS} scenarios.
 */
const ScenarioComparisonTable: React.FC<ScenarioComparisonTableProps> = ({ base, scenarios, shownUuid, shown, target }) => {
  const listed = scenarios.slice(0, COMPARE_MAX_SCENARIOS);
  const more = scenarios.length - listed.length;
  return (
    <TableCard
      title="All scenarios compared"
      description={more > 0 ? `The base and the first ${COMPARE_MAX_SCENARIOS} scenarios: ${more} more not shown` : 'Today’s dollars'}
      minWidth="1100px"
    >
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Plan</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Earliest at {target}%</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>At steady returns</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell justify="end">Success rate</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Spending a month at {target}%</MoneyHeaderCell>
          <MoneyHeaderCell>At steady returns</MoneyHeaderCell>
          <MoneyHeaderCell>Ending balance</MoneyHeaderCell>
          <Table.ColumnHeaderCell>What it changes</Table.ColumnHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {[base, ...listed].map((plan) => (
          <PlanRow key={plan.uuid} plan={plan} isBase={plan.uuid === base.uuid} shown={plan.uuid === shownUuid ? shown : undefined} />
        ))}
      </Table.Body>
    </TableCard>
  );
};

export default ScenarioComparisonTable;
