import React, { useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Button, Flex, Link as TextLink, Text } from '@radix-ui/themes';
import {
  SS_CREDITS_NEEDED,
  claimingSummary,
  meaningfullyDifferent,
  planBenefitSummary,
  type ClaimingAnswer,
  type ClaimingStrategy,
  type RetirementModel,
  isAdultRelationship,
} from '@nuggets/shared';
import SectionCard from '../SectionCard';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import { Money } from '../LedgerMoneyFormat';
import { SMALL_TEXT } from '../templateStyles';
import { useCreateRetirementPlanMutation, usePutRetirementPlanPersonMutation } from '../../hooks/queries/retirement';
import { centsToAmount } from '../../utils/currency';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { useRetirementClaiming } from './useRetirementProjection';
import { RetryButton } from './WorkerFailure';

/** The body that applies one person's ages of a strategy. */
const agesBody = (ages: ClaimingStrategy['ages'][number], survivorSearched: boolean) => ({
  ss_claim_age_months: ages.claim_age_months,
  ...(survivorSearched ? { ss_survivor_claim_age_months: ages.survivor_claim_age_months } : {}),
});

interface ClaimingProps {
  model: RetirementModel;
  planUuid: string;
  basePlanUuid: string;
  isScenario: boolean;
  /** The optimizer's answer in place of the worker's (the tests'). */
  answer?: ClaimingAnswer | null;
}

/**
 * The claiming optimizer's suggestions on the People tab (optimizeClaiming, in a Web Worker): the
 * best claim ages with what they add a month for life, the three best and each person's alone.
 * Never applied by itself: Apply saves the ages to this plan, or to a new scenario of the base.
 */
export const ClaimingSuggestions: React.FC<ClaimingProps> = ({ model, planUuid, basePlanUuid, isScenario, answer: given }) => {
  const fromWorker = useRetirementClaiming(given === undefined ? model : undefined);
  const answer = given === undefined ? fromWorker.value : given;
  const put = usePutRetirementPlanPersonMutation();
  const create = useCreateRetirementPlanMutation();
  const [busy, setBusy] = useState(false);
  // The suggestions: the focus goes here once ages are applied, as the Apply button they came from goes.
  const suggestions = useRef<HTMLDivElement>(null);
  if (given === undefined && fromWorker.status === 'failed') {
    return (
      <SectionCard title="When to claim Social Security" padded>
        <Notice tone="danger" title="Couldn’t work out the best claim ages" actions={<RetryButton onRetry={fromWorker.retry} what="the best claim ages" size="2" />}>
          The optimizer stopped before it answered. Retry runs it again.
        </Notice>
      </SectionCard>
    );
  }
  if (answer === null) {
    return (
      <SectionCard title="When to claim Social Security" padded>
        <PageLoader label="Working out the best claim ages…" />
      </SectionCard>
    );
  }
  if (answer.reason !== null || !answer.best || !answer.current) {
    return (
      <SectionCard title="When to claim Social Security" padded>
        <Text as="p" size="2" color="gray">
          {answer.reason === 'social_security_off'
            ? 'Social Security is off in this plan.'
            : 'No one in the plan has a benefit still to claim by 70 (a benefit already being paid is as it is).'}
        </Text>
      </SectionCard>
    );
  }
  const survivorSearched = new Set(answer.people.filter((p) => p.survivor_range).map((p) => p.person_uuid));
  const apply = async (strategy: ClaimingStrategy, target: 'plan' | 'scenario') => {
    setBusy(true);
    try {
      let into = planUuid;
      if (target === 'scenario') {
        const created = await create.mutateAsync({ name: claimingSummary({ ...strategy, gain_monthly_cents: 0 }, answer.people).replace(/: .*$/, '').slice(0, 100), parent_plan_uuid: basePlanUuid });
        into = created.uuid;
      }
      for (const ages of strategy.ages) await put.mutateAsync({ planUuid: into, personUuid: ages.person_uuid, data: agesBody(ages, survivorSearched.has(ages.person_uuid)) });
      toast.success(target === 'scenario' ? 'Saved as a new scenario: choose it above to see it' : 'Claim ages saved');
      suggestions.current?.focus();
    } catch (err) {
      logger.error({ err }, 'Failed to apply claim ages');
      toast.error(apiErrorMessage(err, 'Couldn’t save the claim ages'));
    } finally {
      setBusy(false);
    }
  };
  const best = answer.best;
  const base = answer.current.monthly_spending_cents;
  const already = best.gain_monthly_cents <= 0;
  // The best is the first of the top (a copy of it, from the worker); the others are other choices
  // (meaningfullyDifferent), which the optimizer picked; checked again here for an answer from elsewhere.
  const others = answer.top.filter((s) => meaningfullyDifferent(s, best)).slice(0, 2);
  return (
    <SectionCard
      title="When to claim Social Security"
      description="The claim ages that let the plan spend the most for life at steady returns. A suggestion: nothing changes until you apply it."
      padded
    >
      <Flex ref={suggestions} direction="column" gap="3" role="group" aria-label="Claim age suggestions" tabIndex={-1}>
        {already ? (
          <Notice tone="success" title="The plan’s claim ages are already the best found">
            {claimingSummary(best, answer.people, base)}.
          </Notice>
        ) : (
          <Notice
            tone="info"
            title={claimingSummary(best, answer.people, base)}
            actions={
              <Flex gap="2" wrap="wrap">
                <Button size="2" onClick={() => void apply(best, 'plan')} loading={busy} aria-label="Apply the best claim ages to this plan">
                  Apply to this {isScenario ? 'scenario' : 'plan'}
                </Button>
                {/* A new scenario is of the base plan: from a scenario it would lose this one's other changes, so only here. */}
                {!isScenario && (
                  <Button size="2" variant="soft" onClick={() => void apply(best, 'scenario')} disabled={busy}>
                    Apply in a new scenario
                  </Button>
                )}
              </Flex>
            }
          >
            The plan supports <Money wholeUnits amount={centsToAmount(best.monthly_spending_cents)} /> a month against <Money wholeUnits amount={centsToAmount(answer.current.monthly_spending_cents)} /> with the
            claim ages it has now; the money left at the end changes by <Money wholeUnits amount={centsToAmount(best.gain_ending_cents)} />.
          </Notice>
        )}
        {others.length > 0 && (
          <KeyValueList density="compact">
            {others.map((s) => (
              <KeyValueRow
                key={s.ages.map((a) => `${a.claim_age_months}-${a.survivor_claim_age_months ?? ''}`).join('/')}
                label="Next best"
                value={claimingSummary(s, answer.people, base)}
                note={<><Money wholeUnits amount={centsToAmount(s.monthly_spending_cents)} /> a month supported</>}
              />
            ))}
            {answer.people.length > 1 &&
              answer.each.map((e) => {
                const ages = e.best.ages.find((a) => a.person_uuid === e.person_uuid);
                const name = answer.people.find((p) => p.person_uuid === e.person_uuid)?.name ?? '';
                return ages ? (
                  <KeyValueRow
                    key={`each-${e.person_uuid}`}
                    label={`${name} alone`}
                    value={`${claimingSummary({ ages: [ages], gain_monthly_cents: e.best.gain_monthly_cents }, answer.people, base).replace(/^Claim/, `${name} claims`)}`}
                    note="The others at the plan’s claim ages"
                  />
                ) : null;
              })}
          </KeyValueList>
        )}
        <Text as="p" color="gray" className={SMALL_TEXT}>
          Worked out over {answer.tries} claim-age plans{answer.complete ? '' : ', stopped at its limit: the best found so far'}. It reads the plan’s own death ages and its benefit cut,
          and its taxes; living longer than the plan says favours claiming later.
        </Text>
      </Flex>
    </SectionCard>
  );
};

const FAIRNESS_ACT_URL = 'https://www.ssa.gov/benefits/retirement/social-security-fairness-act.html';

/**
 * What a benefit rests on beyond the plan's figures: insured status (40 credits, from the statement
 * where there is one), work that paid no Social Security tax, and the repeal of the windfall
 * elimination provision and the government pension offset.
 */
export const CoverageNotes: React.FC<{ model: RetirementModel }> = ({ model }) => {
  const adults = model.people.filter((p) => p.in_plan && isAdultRelationship(p.relationship));
  if (adults.length === 0) return null;
  return (
    <SectionCard title="Social Security coverage" description="What the benefits above rest on" padded>
      <KeyValueList density="compact">
        {adults.map((person) => {
          const summary = planBenefitSummary(model, person);
          const credits = summary.computation?.credits ?? null;
          return (
            <KeyValueRow
              key={person.uuid}
              label={`${person.name}’s credits`}
              value={credits === null ? 'Not known' : credits >= SS_CREDITS_NEEDED ? `${credits}, insured` : `${credits} of ${SS_CREDITS_NEEDED}`}
              note={
                credits === null
                  ? `A benefit of their own needs ${SS_CREDITS_NEEDED} credits (about 10 years of work). Their SSA statement says how many they have: add it above.`
                  : credits >= SS_CREDITS_NEEDED
                    ? `${SS_CREDITS_NEEDED} needed: from their statement’s earnings record and the work in this plan.`
                    : `Short of the ${SS_CREDITS_NEEDED} a benefit of their own needs: the plan pays them none of their own (a spouse’s or survivor’s benefit needs no credits).`
              }
            />
          );
        })}
      </KeyValueList>
      <Flex direction="column" gap="2" mt="3">
        <Text as="p" size="2">
          <strong>Work that paid no Social Security tax</strong> (some state and local government jobs, and federal work under the old CSRS) earned no credits and isn’t in the benefit. Its pension is
          separate: enter it on Income &amp; events as a pension.
        </Text>
        <Text as="p" size="2">
          <strong>A government pension no longer reduces the benefit.</strong> The Social Security Fairness Act, signed January 5, 2025, repealed the windfall elimination provision and the government
          pension offset for benefits from January 2024, so the plan doesn’t apply them.{' '}
          <TextLink href={FAIRNESS_ACT_URL} target="_blank" rel="noopener noreferrer">
            SSA: Social Security Fairness Act
          </TextLink>
        </Text>
      </Flex>
    </SectionCard>
  );
};
