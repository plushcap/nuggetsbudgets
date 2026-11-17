import React, { useState } from 'react';
import { Badge, Button, Flex, Text } from '@radix-ui/themes';
import { CheckCircle2, Circle } from 'lucide-react';
import type { RetirementModelAnswer } from '@nuggets/shared';
import SectionCard from '../SectionCard';
import ProgressBar from '../ProgressBar';
import { readStoredJson, writeStoredJson } from '../../utils/storage';
import type { RetirementTab } from './types';

export type SetupStepKey = 'people' | 'accounts' | 'spending' | 'events' | 'review';

export interface SetupStep {
  key: SetupStepKey;
  label: string;
  /** What the step asks for, in a line. */
  hint: string;
  tab: RetirementTab;
  /** Its button's words. */
  action: string;
  done: boolean;
  /** Not needed for an answer: Income & events (a plan may have none) and the review. */
  optional: boolean;
}

/** What a plan needs before its answer means much: someone in it, an account included and some spending. */
const needs = (answer: RetirementModelAnswer) => ({
  people: answer.model.people.some((p) => p.in_plan),
  accounts: answer.model.accounts.some((a) => a.included),
  spending: answer.model.spending.length > 0,
});

/**
 * The first setup's steps, in order, each done by the plan's model: someone in the plan, an
 * account included, spending in it; then Income & events (done by any, or by "None needed") and
 * a review of the assumptions (done once the three are), both optional.
 */
export function setupSteps(answer: RetirementModelAnswer, noEventsNeeded: boolean): SetupStep[] {
  const has = needs(answer);
  return [
    { key: 'people', label: 'People', hint: 'Who works and retires, their ages, salaries and Social Security.', tab: 'people', action: 'Go to People', done: has.people, optional: false },
    { key: 'accounts', label: 'Accounts', hint: 'Which accounts the savings are in, and what goes into them.', tab: 'accounts', action: 'Go to Accounts', done: has.accounts, optional: false },
    { key: 'spending', label: 'Spending', hint: 'What the household spends, from the budget, and what changes at retirement.', tab: 'spending', action: 'Go to Spending', done: has.spending, optional: false },
    {
      key: 'events',
      label: 'Income & events',
      hint: 'A pension, a home sale, a gift, a big purchase: anything outside the budget.',
      tab: 'events',
      action: 'Go to Income & events',
      done: noEventsNeeded || answer.model.cash_flows.length > 0 || answer.cash_flows.length > 0,
      optional: true,
    },
    { key: 'review', label: 'Review', hint: 'The returns, inflation and taxes the plan assumes.', tab: 'assumptions', action: 'See the assumptions', done: has.people && has.accounts && has.spending, optional: true },
  ];
}

/** Whether the plan still lacks a part its answer needs (and so the guide shows). */
export function needsSetup(answer: RetirementModelAnswer): boolean {
  const has = needs(answer);
  return !has.people || !has.accounts || !has.spending;
}

/** What the guide keeps for a plan in this browser: put away, and "no income or events needed". A convenience only. */
interface GuideMemory {
  dismissed?: boolean;
  noEvents?: boolean;
}
const memoryKey = (planUuid: string) => `retirement.setupGuide.${planUuid}`;

/**
 * The first setup, at the top of the Overview while the plan lacks people, an account or spending:
 * the five steps with how many are done, a bar, and a button to each step's tab. It can be put
 * away for the plan (this browser remembers).
 */
const RetirementSetupGuide: React.FC<{ answer: RetirementModelAnswer; planUuid: string; openTab: (tab: RetirementTab) => void }> = ({ answer, planUuid, openTab }) => {
  const [memory, setMemory] = useState<GuideMemory>(() => readStoredJson<GuideMemory>('local', memoryKey(planUuid), {}));
  const remember = (next: GuideMemory) => {
    setMemory(next);
    writeStoredJson('local', memoryKey(planUuid), next);
  };
  if (memory.dismissed || !needsSetup(answer)) return null;
  const steps = setupSteps(answer, memory.noEvents === true);
  const done = steps.filter((s) => s.done).length;
  return (
    <SectionCard
      title="Set up the plan"
      description="A few steps give the answers something to work from. Each opens its tab; come back here to see the answers."
      aside={
        <Button size="1" variant="ghost" color="gray" onClick={() => remember({ ...memory, dismissed: true })}>
          Hide these steps
        </Button>
      }
      padded
    >
      <Flex direction="column" gap="3">
        <Flex align="center" gap="3">
          <Text size="2" weight="medium" className="whitespace-nowrap">
            {done} of {steps.length} done
          </Text>
          <ProgressBar value={done} max={steps.length} size="3" label="Plan setup" valueText={`${done} of ${steps.length} steps done`} />
        </Flex>
        <Flex asChild direction="column" gap="3">
          <ol aria-label="Setup steps">
            {steps.map((step, at) => (
              <Flex asChild key={step.key} align="start" justify="between" gap="3" wrap="wrap">
                <li>
                  <Flex align="start" gap="2">
                    <Text color={step.done ? 'green' : 'gray'} className="shrink-0 pt-[2px]" aria-hidden="true">
                      {step.done ? <CheckCircle2 size={16} /> : <Circle size={16} />}
                    </Text>
                    <Flex direction="column" gap="1">
                      <Flex align="center" gap="2" wrap="wrap">
                        <Text size="2" weight="medium">
                          {at + 1}. {step.label}
                        </Text>
                        <Badge size="1" color={step.done ? 'green' : step.optional ? 'gray' : 'amber'} variant="soft">
                          {step.done ? 'Done' : step.optional ? 'Optional' : 'To do'}
                        </Badge>
                      </Flex>
                      <Text size="2" color="gray">
                        {step.hint}
                      </Text>
                    </Flex>
                  </Flex>
                  <Flex gap="2" wrap="wrap">
                    {step.key === 'events' && !step.done && (
                      <Button size="1" variant="ghost" color="gray" onClick={() => remember({ ...memory, noEvents: true })}>
                        None needed
                      </Button>
                    )}
                    <Button size="1" variant={step.done ? 'soft' : 'solid'} {...(step.done ? { color: 'gray' as const } : {})} onClick={() => openTab(step.tab)}>
                      {step.action}
                    </Button>
                  </Flex>
                </li>
              </Flex>
            ))}
          </ol>
        </Flex>
      </Flex>
    </SectionCard>
  );
};

export default RetirementSetupGuide;
