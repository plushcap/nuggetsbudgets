import React, { useCallback } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Button, Flex, Link as TextLink, Text } from '@radix-ui/themes';
import { DISCLOSURE_TEXT, SCOPE_TEXT, type RetirementModelAnswer, isAdultRelationship } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import Notice, { NoticeLink } from '../components/Notice';
import { eyebrowText } from '../components/Eyebrow';
import { SMALL_TEXT } from '../components/templateStyles';
import { ParamTabPanel, ParamTabs, useParamTab, type ParamTab } from '../components/TabNav';
import ScenarioPicker from '../components/retirement/ScenarioPicker';
import RetirementOverview from '../components/retirement/RetirementOverview';
import RetirementPeople from '../components/retirement/RetirementPeople';
import RetirementSocialSecurity from '../components/retirement/RetirementSocialSecurity';
import RetirementHealthcare from '../components/retirement/RetirementHealthcare';
import RetirementSpending from '../components/retirement/RetirementSpending';
import RetirementCashFlows from '../components/retirement/RetirementCashFlows';
import RetirementAccounts from '../components/retirement/RetirementAccounts';
import RetirementWork from '../components/retirement/RetirementWork';
import RetirementAssumptions from '../components/retirement/RetirementAssumptions';
import { HOUSEHOLD_PEOPLE_PATH } from '../components/retirement/retirementText';
import { scenarioChanges, scenarioChangesText, type ScenarioChangeLine } from '../components/retirement/scenarioChanges';
import { ageShort } from '../components/retirement/overviewFigures';
import { useRetirementProjection, useRetirementSimulation, useRetirementWays } from '../components/retirement/useRetirementProjection';
import type { RetirementTab, RetirementTabProps } from '../components/retirement/types';
import {
  useCreateRetirementPlanMutation,
  useHouseholdPeopleQuery,
  useRetirementModelQuery,
  useRetirementPlansQuery,
} from '../hooks/queries/retirement';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage } from '../utils/errors';
import { logger } from '../utils/logger';

/**
 * Planning → Retirement: the household's retirement plan and its scenarios. The plan's model
 * (GET /retirement/plans/:uuid/model) is the engine's input; the projection and the solvers run
 * here in the browser, so a save on any tab (which invalidates the model) shows at once.
 *
 * The plan shown is in the address (`?plan=<uuid>`, the base when it is left out), and so is the
 * tab (`?tab=`).
 */

const TABS: readonly ParamTab<RetirementTab>[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'people', label: 'People' },
  { value: 'social-security', label: 'Social Security' },
  { value: 'healthcare', label: 'Healthcare' },
  { value: 'spending', label: 'Spending' },
  { value: 'events', label: 'Income & events' },
  { value: 'accounts', label: 'Accounts' },
  { value: 'work', label: 'Job & stock' },
  { value: 'assumptions', label: 'Assumptions' },
];

const PLAN_PARAM = 'plan';

const SUBTITLE = 'When the household can retire, and how long the savings last. In today’s dollars.';

/** The page's footer, under every tab: what the planner is and isn't, and the hypothetical legend, once each. */
const RetirementFooter: React.FC = () => (
  <Flex asChild direction="column" gap="2" mt="6">
    <footer aria-label="About these projections">
      <Text as="p" color="gray" className={SMALL_TEXT}>
        {SCOPE_TEXT}
      </Text>
      <Text as="p" color="gray" className={SMALL_TEXT}>
        {DISCLOSURE_TEXT}
      </Text>
    </footer>
  </Flex>
);

/** No base plan yet: the household's people first, then "Start a plan". */
const StartPlan: React.FC = () => {
  const { data, isLoading } = useHouseholdPeopleQuery();
  const people = data?.people ?? EMPTY_LIST;
  const create = useCreateRetirementPlanMutation();
  const adults = people.filter((person) => isAdultRelationship(person.relationship));

  const start = async () => {
    try {
      await create.mutateAsync({ name: 'Our retirement plan' });
      toast.success('Plan started');
    } catch (err) {
      logger.error({ err }, 'Failed to start a retirement plan');
      toast.error(apiErrorMessage(err, 'Couldn’t start the plan'));
    }
  };

  return (
    <PageStack roomy>
      <EmptyState
        title="Start a retirement plan"
        description={
          adults.length === 0
            ? 'First add the household’s people in Settings → Household people: yourself, and a spouse or partner if you plan together. The plan starts with them, the ledger’s accounts and the budget’s spending.'
            : `The plan starts with ${adults.map((p) => p.name).join(' and ')}, the ledger’s accounts and the budget’s spending, and projects them year by year. Change any of it afterwards, or try other choices in a scenario.`
        }
        action={
          <Button size="3" onClick={() => void start()} loading={create.isPending} disabled={isLoading || adults.length === 0}>
            Start a plan
          </Button>
        }
      />
      <Text as="p" size="2" color="gray">
        The household’s people (names, birth dates, who is who) are kept in{' '}
        <TextLink asChild>
          <RouterLink to={HOUSEHOLD_PEOPLE_PATH}>Settings → Household people</RouterLink>
        </TextLink>
        .
      </Text>
    </PageStack>
  );
};

/** A scenario's changed retirement ages with the ages it sets: "Sam: Retirement age 58". */
const withRetirementAges = (lines: ScenarioChangeLine[], answer: RetirementModelAnswer): ScenarioChangeLine[] =>
  lines.map((line) => {
    const person = line.personUuid === undefined ? undefined : answer.model.people.find((p) => p.uuid === line.personUuid);
    const age = person?.retirement_age_months ?? null;
    return age === null ? line : { ...line, changes: line.changes.map((change) => (change === 'Retirement age' ? `Retirement age ${ageShort(age)}` : change)) };
  });

const RetirementPage: React.FC = () => {
  const { today } = useHouseholdToday();
  const [params, setParams] = useSearchParams();
  const [, setTab] = useParamTab(TABS);
  const plansQuery = useRetirementPlansQuery();
  const base = plansQuery.data?.base ?? null;
  const scenarios = plansQuery.data?.scenarios ?? EMPTY_LIST;
  const named = params.get(PLAN_PARAM);
  const plan = (named && scenarios.find((s) => s.uuid === named)) || base;
  const modelQuery = useRetirementModelQuery(plan?.uuid);
  // The query keeps the last plan's model while another loads: only this plan's is used.
  const answer = modelQuery.data && plan && modelQuery.data.plan.uuid === plan.uuid ? modelQuery.data : undefined;
  const projection = useRetirementProjection(answer?.model);
  // Worked out once for the page (the Overview, People and Social Security read them), off its thread.
  const run = useRetirementSimulation(answer?.model);
  const ways = useRetirementWays(answer?.model);

  const tabHref = useCallback(
    (tab: RetirementTab) => {
      const next = new URLSearchParams(params);
      if (tab === 'overview') next.delete('tab');
      else next.set('tab', tab);
      const query = next.toString();
      return `/retirement${query ? `?${query}` : ''}`;
    },
    [params],
  );

  const choosePlan = (uuid: string) => {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (base && uuid === base.uuid) next.delete(PLAN_PARAM);
        else next.set(PLAN_PARAM, uuid);
        return next;
      },
      { replace: true },
    );
  };

  if (plansQuery.isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading the retirement plan…" />
      </PageContainer>
    );
  }
  if (plansQuery.isError && !plansQuery.data) {
    return (
      <LoadError
        title="Couldn’t load the retirement plan"
        message="The server didn’t answer, or failed to. Try again in a moment."
        error={plansQuery.error}
        onRetry={() => void plansQuery.refetch()}
        retrying={plansQuery.isFetching}
      />
    );
  }

  if (!base || !plan) {
    return (
      <PageContainer>
        <PageHeader eyebrow={eyebrowText('Planning')} title="Retirement" subtitle={SUBTITLE} />
        <StartPlan />
      </PageContainer>
    );
  }

  const isScenario = plan.uuid !== base.uuid;
  let body: React.ReactNode;
  if (modelQuery.isError && !answer) {
    body = (
      <Notice tone="danger" title="Couldn’t work out the plan" actions={<Button variant="soft" onClick={() => void modelQuery.refetch()}>Try again</Button>}>
        {apiErrorMessage(modelQuery.error, 'The server didn’t answer, or failed to.')}
      </Notice>
    );
  } else if (!answer || !projection) {
    body = <PageLoader label="Working out the plan…" />;
  } else {
    const tab: RetirementTabProps = { answer, plan, base, scenarios, isScenario, projection, run, ways, today, openTab: setTab, choosePlan, tabHref };
    body = (
      <ParamTabs label="Retirement plan" tabs={TABS}>
        <ParamTabPanel value="overview">
          <RetirementOverview {...tab} />
        </ParamTabPanel>
        <ParamTabPanel value="people">
          <RetirementPeople {...tab} />
        </ParamTabPanel>
        <ParamTabPanel value="social-security">
          <RetirementSocialSecurity {...tab} />
        </ParamTabPanel>
        <ParamTabPanel value="healthcare">
          <RetirementHealthcare {...tab} />
        </ParamTabPanel>
        <ParamTabPanel value="spending">
          <RetirementSpending {...tab} />
        </ParamTabPanel>
        <ParamTabPanel value="events">
          <RetirementCashFlows {...tab} />
        </ParamTabPanel>
        <ParamTabPanel value="accounts">
          <RetirementAccounts {...tab} />
        </ParamTabPanel>
        <ParamTabPanel value="work">
          <RetirementWork {...tab} />
        </ParamTabPanel>
        <ParamTabPanel value="assumptions">
          <RetirementAssumptions {...tab} />
        </ParamTabPanel>
      </ParamTabs>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Planning', 'Retirement')}
        title="Retirement"
        subtitle={SUBTITLE}
        actions={<ScenarioPicker base={base} scenarios={scenarios} current={plan} onChoose={choosePlan} />}
      />
      {isScenario && (
        <Notice variant="line" tone="info" actions={<NoticeLink onClick={() => choosePlan(base.uuid)}>Back to the base plan</NoticeLink>}>
          {/* A long name breaks inside a word rather than widen the page on a phone. */}
          <Text as="span" weight="bold" className="break-words text-[var(--blue-11)]">
            Scenario: {plan.name}
          </Text>
          {' · '}
          {answer ? `${scenarioChangesText(withRetirementAges(scenarioChanges(answer, plan), answer))}. Everything else follows the base plan, ${base.name}.` : 'Its changes from the base plan show once it is worked out.'}
        </Notice>
      )}
      {body}
      <RetirementFooter />
    </PageContainer>
  );
};

export default RetirementPage;
