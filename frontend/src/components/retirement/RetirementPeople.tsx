import React, { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Badge, Button, Dialog, Flex, Grid, Link as TextLink, Text } from '@radix-ui/themes';
import {
  SS_MAX_CLAIM_AGE_MONTHS,
  SS_MIN_CLAIM_AGE_MONTHS,
  claimFactor,
  fullRetirementAgeMonths,
  monthlyBenefitCents,
  type RetirementModelPerson,
  type RetirementPlanPersonBody,
} from '@nuggets/shared';
import SectionCard from '../SectionCard';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import EmptyState from '../EmptyState';
import FormActions from '../FormActions';
import { ToggleField } from '../FormSection';
import { Money } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import { useFormReset } from '../../hooks/useFormReset';
import { useDeleteRetirementPlanPersonMutation, useHouseholdPeopleQuery, usePutRetirementPlanPersonMutation } from '../../hooks/queries/retirement';
import { createDefaultPlanPersonForm, type PlanPersonFormData } from '../../types/forms';
import { centsToAmount } from '../../utils/currency';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import HouseholdPeopleCard from './HouseholdPeopleCard';
import ScenarioChange from './ScenarioChange';
import { bodyToSend } from './scenarioBody';
import { AmountField, SelectField, TextNumberField, amountText, amountValue, numberText, type Choice } from './formParts';
import { RELATIONSHIP_LABELS, ageOn, ageText, percentText } from './retirementText';
import type { RetirementTabProps } from './types';

const FRA = 'fra';

const planPersonSchema = z.object({
  working: z.boolean(),
  retirement_age_years: numberText('Retirement age', 0, 120, { decimals: 0 }),
  retirement_age_months: z.string(),
  annual_salary: amountValue('Salary', { optional: true }),
  salary_growth_percent: numberText('Salary growth', -50, 50, { decimals: 3 }),
  ss_benefit_at_fra: amountValue('Benefit at full retirement age', { optional: true }),
  ss_claim_age: z.string(),
  planning_age_years: numberText('Planning age', 50, 120, { decimals: 0 }),
});

/** The claim ages, a month apart from 62 to 70, as months; and "at full retirement age". */
const claimChoices = (birthDate: string): Choice[] => {
  const fra = fullRetirementAgeMonths(birthDate);
  const choices: Choice[] = [{ value: FRA, label: `At full retirement age (${ageText(fra)})` }];
  for (let months = SS_MIN_CLAIM_AGE_MONTHS; months <= SS_MAX_CLAIM_AGE_MONTHS; months += 1) {
    choices.push({ value: String(months), label: ageText(months) });
  }
  return choices;
};

const MONTH_CHOICES: Choice[] = Array.from({ length: 12 }, (_, m) => ({ value: String(m), label: m === 0 ? 'No months' : `${m} ${m === 1 ? 'month' : 'months'}` }));

const formOf = (person: RetirementModelPerson): PlanPersonFormData => {
  if (!person.in_plan) return createDefaultPlanPersonForm();
  const age = person.retirement_age_months;
  return {
    working: age !== null,
    retirement_age_years: String(Math.floor((age ?? 65 * 12) / 12)),
    retirement_age_months: String((age ?? 0) % 12),
    annual_salary: person.annual_salary_cents ? centsToAmount(person.annual_salary_cents) : null,
    salary_growth_percent: String(person.salary_growth_percent),
    ss_benefit_at_fra: person.ss_benefit_at_fra_cents === null ? null : centsToAmount(person.ss_benefit_at_fra_cents),
    ss_claim_age: person.ss_claim_age_months === null ? FRA : String(person.ss_claim_age_months),
    planning_age_years: String(person.planning_age_years),
  };
};

/** What a claim at this age pays: the factor and the monthly amount, as SSA works it out. */
export const ClaimPreview: React.FC<{ birthDate: string; benefitAtFra: number | null; claim: string }> = ({ birthDate, benefitAtFra, claim }) => {
  const fra = fullRetirementAgeMonths(birthDate);
  const months = claim === FRA ? fra : Number(claim);
  const factor = claimFactor(birthDate, months);
  const monthly = benefitAtFra === null || Number.isNaN(benefitAtFra) ? null : monthlyBenefitCents(Math.round(benefitAtFra * 100), birthDate, months);
  return (
    <Text as="p" color="gray" className={SMALL_TEXT} aria-live="polite">
      Claiming at {ageText(months)} pays {percentText(factor * 100)} of the full benefit
      {monthly !== null && (
        <>
          : <Money amount={centsToAmount(monthly)} /> a month in today’s dollars
        </>
      )}
      . Full retirement age is {ageText(fra)}.
    </Text>
  );
};

interface PlanPersonDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  person: RetirementModelPerson;
  planUuid: string;
  isScenario: boolean;
}

/** The body the form says. */
const personBody = (values: PlanPersonFormData): RetirementPlanPersonBody => ({
  retirement_age_months: values.working ? Number(values.retirement_age_years) * 12 + Number(values.retirement_age_months) : null,
  annual_salary: amountText(values.annual_salary) ?? '0.00',
  salary_growth_percent: values.salary_growth_percent.trim(),
  ss_benefit_at_fra: amountText(values.ss_benefit_at_fra),
  ss_claim_age_months: values.ss_claim_age === FRA ? null : Number(values.ss_claim_age),
  planning_age_years: Number(values.planning_age_years),
});

const PlanPersonDialog: React.FC<PlanPersonDialogProps> = ({ open, onOpenChange, person, planUuid, isScenario }) => {
  const put = usePutRetirementPlanPersonMutation();
  const initial = formOf(person);
  const { control, handleSubmit, reset, formState, setValue } = useForm<PlanPersonFormData>({
    defaultValues: initial,
    resolver: zodResolver(planPersonSchema) as never,
  });
  useFormReset(reset, initial, [open, person.uuid]);
  const working = useWatch({ control, name: 'working' });
  const benefit = useWatch({ control, name: 'ss_benefit_at_fra' });
  const claim = useWatch({ control, name: 'ss_claim_age' });
  const { errors } = formState;
  const id = (name: string) => `plan-person-${name}`;

  const onSubmit = async (values: PlanPersonFormData) => {
    // A scenario stores only what changed here; the rest keeps following the base plan.
    const data = bodyToSend(personBody(values), personBody(initial), isScenario);
    // Nothing changed in a scenario: nothing to store (an empty row would only mark the person changed).
    if (Object.keys(data).length === 0) {
      onOpenChange(false);
      return;
    }
    try {
      await put.mutateAsync({ planUuid, personUuid: person.uuid, data });
      toast.success(`${person.name}’s plan saved`);
      onOpenChange(false);
    } catch (err) {
      logger.error({ err }, 'Failed to save a plan person');
      toast.error(apiErrorMessage(err, 'Couldn’t save it'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="600px">
        <Dialog.Title>{person.name} in the plan</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Amounts are in today’s dollars; the plan adjusts them for inflation.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <ToggleField
              label="Still working"
              hint="Off for someone already retired or not working: no salary, no retirement date."
              checked={working}
              onCheckedChange={(checked) => setValue('working', checked, { shouldDirty: true })}
            />
            {working && (
              <Grid columns={{ initial: '1', sm: '2' }} gap="4">
                <TextNumberField control={control} name="retirement_age_years" id={id('age')} label="Retires at age" unit="years" error={errors.retirement_age_years} />
                <SelectField control={control} name="retirement_age_months" id={id('age-months')} label="And" choices={MONTH_CHOICES} />
                <AmountField control={control} name="annual_salary" id={id('salary')} label="Salary, a year (gross)" error={errors.annual_salary} />
                <TextNumberField
                  control={control}
                  name="salary_growth_percent"
                  id={id('growth')}
                  label="Raises above inflation"
                  unit="% a year"
                  error={errors.salary_growth_percent}
                />
              </Grid>
            )}
            <AmountField
              control={control}
              name="ss_benefit_at_fra"
              id={id('ss')}
              label="Social Security at full retirement age, a month"
              error={errors.ss_benefit_at_fra}
              hint={
                <>
                  Where to find it: your Social Security Statement at{' '}
                  <TextLink href="https://www.ssa.gov/myaccount/" target="_blank" rel="noopener noreferrer">
                    ssa.gov/myaccount
                  </TextLink>
                  , the estimate at full retirement age. Leave it empty for none.
                </>
              }
            />
            <SelectField control={control} name="ss_claim_age" id={id('claim')} label="Claims Social Security at" choices={claimChoices(person.birth_date)} />
            <ClaimPreview birthDate={person.birth_date} benefitAtFra={benefit} claim={claim} />
            <TextNumberField
              control={control}
              name="planning_age_years"
              id={id('planning-age')}
              label="Plan to age"
              unit="years"
              hint="How long the money should last. 95 is a common choice; longer is safer."
              error={errors.planning_age_years}
            />
            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" loading={formState.isSubmitting}>
                Save
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/** People: the household's people, and each one's figures in the plan. */
const RetirementPeople: React.FC<RetirementTabProps> = ({ answer, plan, isScenario, today }) => {
  const { data, isLoading } = useHouseholdPeopleQuery();
  const household = data?.people ?? EMPTY_LIST;
  const put = usePutRetirementPlanPersonMutation();
  const remove = useDeleteRetirementPlanPersonMutation();
  const [editing, setEditing] = useState<RetirementModelPerson | null>(null);
  const people = answer.model.people;
  const sourceOf = (uuid: string) => answer.people.find((p) => p.person_uuid === uuid)?.source ?? 'default';

  const addToPlan = async (person: RetirementModelPerson) => {
    try {
      await put.mutateAsync({ planUuid: plan.uuid, personUuid: person.uuid, data: {} });
      toast.success(`${person.name} added to the plan`);
    } catch (err) {
      logger.error({ err }, 'Failed to add a person to a plan');
      toast.error(apiErrorMessage(err, 'Couldn’t add them'));
    }
  };

  const removeRow = async (person: RetirementModelPerson, useBase: boolean) => {
    try {
      await remove.mutateAsync({ planUuid: plan.uuid, personUuid: person.uuid });
      toast.success(useBase ? `${person.name}: the base plan’s figures again` : `${person.name} taken out of the plan`);
    } catch (err) {
      logger.error({ err }, 'Failed to remove a plan person');
      toast.error(apiErrorMessage(err, 'Couldn’t change it'));
    }
  };

  const inPlan = people.filter((p) => p.in_plan);
  const outOfPlan = people.filter((p) => !p.in_plan);

  return (
    <PageStack roomy>
      {inPlan.length === 0 && (
        <EmptyState title="No one is in the plan" description="Add the people who work and retire: the plan projects their salaries, retirement and Social Security." />
      )}
      <Grid columns={{ initial: '1', md: '2' }} gap="4">
        {inPlan.map((person) => {
          const source = sourceOf(person.uuid);
          const claimMonths = person.ss_claim_age_months ?? fullRetirementAgeMonths(person.birth_date);
          return (
            <SectionCard
              key={person.uuid}
              title={person.name}
              description={`${RELATIONSHIP_LABELS[person.relationship]}, ${ageOn(person.birth_date, today)}`}
              padded
              aside={
                <Flex gap="2" align="center" wrap="wrap">
                  <ScenarioChange
                    source={source}
                    isScenario={isScenario}
                    what={person.name}
                    kind="people"
                    fields={answer.people.find((p) => p.person_uuid === person.uuid)?.overridden_fields}
                    onUseBase={() => void removeRow(person, true)}
                    busy={remove.isPending}
                  />
                  <Button size="2" variant="soft" onClick={() => setEditing(person)} aria-label={`Edit ${person.name}’s plan`}>
                    Edit
                  </Button>
                </Flex>
              }
            >
              <KeyValueList density="compact">
                <KeyValueRow label="Retires at" value={person.retirement_age_months === null ? 'Not working' : ageText(person.retirement_age_months)} />
                <KeyValueRow label="Salary, a year" value={<Money amount={centsToAmount(person.annual_salary_cents)} />} />
                <KeyValueRow label="Raises above inflation" value={`${percentText(person.salary_growth_percent)} a year`} />
                <KeyValueRow
                  label="Social Security at full retirement age"
                  value={person.ss_benefit_at_fra_cents === null ? 'None' : <Money amount={centsToAmount(person.ss_benefit_at_fra_cents)} />}
                />
                <KeyValueRow
                  label="Claims at"
                  value={`${ageText(claimMonths)} (${percentText(claimFactor(person.birth_date, claimMonths) * 100)})`}
                  {...(person.ss_benefit_at_fra_cents !== null
                    ? { note: <>Pays <Money amount={centsToAmount(monthlyBenefitCents(person.ss_benefit_at_fra_cents, person.birth_date, claimMonths))} /> a month</> }
                    : {})}
                />
                <KeyValueRow label="Plan to age" value={String(person.planning_age_years)} />
              </KeyValueList>
              {!isScenario && (
                <Flex mt="3">
                  <Button size="1" variant="ghost" color="gray" onClick={() => void removeRow(person, false)} aria-label={`Take ${person.name} out of the plan`}>
                    Take out of the plan
                  </Button>
                </Flex>
              )}
            </SectionCard>
          );
        })}
      </Grid>
      {outOfPlan.length > 0 && (
        <SectionCard title="Not in the plan" description="Children and others count for milestones (a college cost at 18), not for salaries or Social Security." padded>
          <Flex direction="column" gap="2">
            {outOfPlan.map((person) => (
              <Flex key={person.uuid} justify="between" align="center" gap="3">
                <Text>
                  {person.name} <Badge color="gray">{RELATIONSHIP_LABELS[person.relationship]}</Badge>
                </Text>
                <Button size="1" variant="soft" onClick={() => void addToPlan(person)} disabled={put.isPending} aria-label={`Add ${person.name} to the plan`}>
                  Add to the plan
                </Button>
              </Flex>
            ))}
          </Flex>
        </SectionCard>
      )}
      <HouseholdPeopleCard people={household} loading={isLoading} />
      {editing && <PlanPersonDialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)} person={editing} planUuid={plan.uuid} isScenario={isScenario} />}
    </PageStack>
  );
};

export default RetirementPeople;
