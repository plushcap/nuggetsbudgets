import Notice from '../Notice';
import React, { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Badge, Button, Dialog, Flex, Grid, Link as TextLink, Text } from '@radix-ui/themes';
import {
  DEFAULT_MEDICARE_MONTHLY_CENTS,
  RETIREMENT_HEALTHCARE_AS_OF,
  RETIREMENT_HEALTHCARE_SOURCES,
  SS_MAX_CLAIM_AGE_MONTHS,
  SS_MIN_CLAIM_AGE_MONTHS,
  claimFactor,
  defaultPre65MonthlyCents,
  planBenefitAtFraCents,
  fullRetirementAgeMonths,
  monthlyBenefitCents,
  socialSecurityPlans,
  type PersonSocialSecurityPlan,
  type RetirementModelCashFlow,
  type RetirementModelPerson,
  type RetirementPlanSettings,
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
import { websiteHref } from '../../utils/safeUrls';
import HouseholdPeopleCard from './HouseholdPeopleCard';
import SocialSecurityStatementPanel from './SocialSecurityStatementPanel';
import ScenarioChange from './ScenarioChange';
import { bodyToSend } from './scenarioBody';
import { AmountField, SelectField, TextNumberField, amountText, amountValue, numberText, type Choice } from './formParts';
import { RELATIONSHIP_LABELS, ageOn, ageText, mediumDate, percentText } from './retirementText';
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
  death_age_years: numberText('Dies at age', 0, 120, { decimals: 0, optional: true }),
  ss_benefit_in_payment: amountValue('Social Security already received', { optional: true }),
  healthcare_included: z.boolean(),
  healthcare_pre65_monthly: amountValue('Marketplace premium', { optional: true }),
  healthcare_medicare_monthly: amountValue('Medicare', { optional: true }),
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

const centsOrNull = (cents: number | null | undefined): number | null => (cents === null || cents === undefined ? null : centsToAmount(cents));

const formOf = (person: RetirementModelPerson): PlanPersonFormData => {
  if (!person.in_plan) return createDefaultPlanPersonForm();
  const age = person.retirement_age_months;
  const healthcare = person.healthcare ?? null;
  return {
    working: age !== null,
    retirement_age_years: String(Math.floor((age ?? 65 * 12) / 12)),
    retirement_age_months: String((age ?? 0) % 12),
    annual_salary: person.annual_salary_cents ? centsToAmount(person.annual_salary_cents) : null,
    salary_growth_percent: String(person.salary_growth_percent),
    ss_benefit_at_fra: person.ss_benefit_at_fra_cents === null ? null : centsToAmount(person.ss_benefit_at_fra_cents),
    ss_claim_age: person.ss_claim_age_months === null ? FRA : String(person.ss_claim_age_months),
    planning_age_years: String(person.planning_age_years),
    death_age_years: person.death_age_years === null ? '' : String(person.death_age_years),
    ss_benefit_in_payment: centsOrNull(person.ss_benefit_in_payment_cents),
    healthcare_included: healthcare !== null,
    healthcare_pre65_monthly: centsOrNull(healthcare?.pre65_monthly_cents),
    healthcare_medicare_monthly: centsOrNull(healthcare?.medicare_monthly_cents),
  };
};

/** A typed amount the form holds: a number, not an empty or unreadable box. */
const typed = (value: number | null): value is number => value !== null && !Number.isNaN(value);

/** The healthcare defaults' sources, as links, with what each says. */
export const HealthcareSources: React.FC = () => (
  <Flex direction="column" gap="2" m="0" p="0" asChild>
    <ul className="list-none" aria-label="Healthcare sources">
      {RETIREMENT_HEALTHCARE_SOURCES.map((source) => {
        const href = websiteHref(source.url);
        return (
          <li key={source.url}>
            <Text as="p" color="gray" className={SMALL_TEXT}>
              {href ? (
                <TextLink href={href} target="_blank" rel="noopener noreferrer">
                  {source.label}
                </TextLink>
              ) : (
                source.label
              )}
              : {source.note}
            </Text>
          </li>
        );
      })}
    </ul>
  </Flex>
);

/**
 * A person's healthcare after work as the plan buys it: each line a month in today's dollars, their
 * own figure or the default (the Marketplace benchmark at their age today, growing with their age).
 */
export function healthcareLines(person: RetirementModelPerson, today: string): { pre65Cents: number; pre65Default: boolean; medicareCents: number; medicareDefault: boolean } | null {
  const cover = person.healthcare ?? null;
  if (cover === null) return null;
  return {
    pre65Cents: cover.pre65_monthly_cents ?? defaultPre65MonthlyCents(ageOn(person.birth_date, today)),
    pre65Default: cover.pre65_monthly_cents === null,
    medicareCents: cover.medicare_monthly_cents ?? DEFAULT_MEDICARE_MONTHLY_CENTS,
    medicareDefault: cover.medicare_monthly_cents === null,
  };
}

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

const yearOfIndex = (index: number): number => Math.floor(index / 12);

/**
 * A person's Social Security beyond their own benefit: the spousal top-up while both live and the
 * survivor benefit after their spouse's death, as the projection pays them; or why there is none.
 */
export const SocialSecurityRows: React.FC<{
  person: RetirementModelPerson;
  plan: PersonSocialSecurityPlan | undefined;
  people: readonly RetirementModelPerson[];
  startDate: string;
  /** The plan's cash flows: a person with part-time pay works (retirementWork.ts). */
  cashFlows?: readonly RetirementModelCashFlow[];
  /** The plan's settings: a part-time flow's growth, as the engine pays it. */
  settings?: RetirementPlanSettings;
}> = ({
  person,
  plan,
  people,
  startDate,
  cashFlows,
  settings,
}) => {
  if (!plan || plan.eligibility === null) return null;
  const spouse = people.find((p) => p.uuid === plan.spouse_uuid);
  const spouseName = spouse?.name ?? 'their partner';
  if (plan.eligibility === 'partner_not_eligible') {
    return (
      <KeyValueRow
        label="Spousal and survivor benefits"
        value="None"
        note={`Social Security pays them only to a spouse: ${person.relationship === 'partner' ? person.name : spouseName} is a partner. Change the relationship to spouse if you are married.`}
      />
    );
  }
  // Each dies at the end of the year they reach their death age (else their planning age).
  const spouseDeathYear = spouse ? Number(spouse.birth_date.slice(0, 4)) + (spouse.death_age_years ?? spouse.planning_age_years) : null;
  const outlives = spouseDeathYear !== null && spouseDeathYear < yearOfIndex(plan.death_index) - 1;
  // As the plan uses them: from a statement's earnings record, else typed.
  // As the projection reads it: part-time pay on the record, no more years for one who doesn't work.
  const planOf = { people: [...people], start_date: startDate, cash_flows: cashFlows ? [...cashFlows] : [], ...(settings && { settings }) };
  const spouseBenefit = spouse ? planBenefitAtFraCents(planOf, spouse) : null;
  const ownBenefit = planBenefitAtFraCents(planOf, person);
  return (
    <>
      <KeyValueRow
        label="Spousal top-up"
        value={plan.spousal ? <>+<Money amount={centsToAmount(plan.spousal.monthly_cents)} /> a month</> : 'None'}
        note={
          plan.spousal
            ? `From ${ageText(plan.spousal.start_age_months)} (${yearOfIndex(plan.spousal.start_index)}), while both live: half of ${spouseName}’s benefit at full retirement age less their own, reduced if started early.`
            : spouseBenefit === null || spouseBenefit === 0
              ? `${spouseName} has no Social Security benefit entered.`
              : (ownBenefit ?? 0) * 2 >= spouseBenefit
                ? `Their own benefit is at least half of ${spouseName}’s.`
                : 'In this plan one of them dies before both have claimed, so it never starts.'
        }
      />
      <KeyValueRow
        label="Survivor benefit"
        value={plan.survivor ? <><Money amount={centsToAmount(plan.survivor.monthly_cents)} /> a month</> : 'None'}
        note={
          plan.survivor
            ? `After ${spouseName}’s death (the end of ${spouseDeathYear ?? ''}), from ${ageText(plan.survivor.start_age_months)}: the survivor benefit on ${spouseName}’s record, in place of their own (with ${spouseName}’s delayed credits, reduced if taken before their survivor full retirement age).`
            : !outlives
              ? `In this plan they don’t outlive ${spouseName}.`
              : spouseBenefit === null || spouseBenefit === 0
                ? `${spouseName} has no Social Security benefit entered.`
                : plan.claim_index >= plan.death_index
                  ? 'In this plan they die before claiming.'
                  : `Their own benefit is the larger, so it goes on after ${spouseName}’s death.`
        }
      />
    </>
  );
};

interface PlanPersonDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  person: RetirementModelPerson;
  planUuid: string;
  isScenario: boolean;
  /** The model's start: the Social Security figures in effect then. */
  startDate: string;
  /** The plan's cash flows: a person with part-time pay works (retirementWork.ts). */
  cashFlows?: readonly RetirementModelCashFlow[];
  /** The plan's settings: a part-time flow's growth, as the engine pays it. */
  settings?: RetirementPlanSettings;
  /** The household's people, for the milestones part-time pay runs to. */
  people?: readonly RetirementModelPerson[];
  /** The household's today: the default Marketplace premium is their age's. */
  today: string;
}

/** The body the form says. */
const personBody = (values: PlanPersonFormData): RetirementPlanPersonBody => ({
  retirement_age_months: values.working ? Number(values.retirement_age_years) * 12 + Number(values.retirement_age_months) : null,
  // Not working is no salary: the server refuses a salary without a retirement age.
  annual_salary: values.working ? (amountText(values.annual_salary) ?? '0.00') : '0.00',
  salary_growth_percent: values.salary_growth_percent.trim(),
  ss_benefit_at_fra: amountText(values.ss_benefit_at_fra),
  ss_claim_age_months: values.ss_claim_age === FRA ? null : Number(values.ss_claim_age),
  planning_age_years: Number(values.planning_age_years),
  death_age_years: values.death_age_years.trim() === '' ? null : Number(values.death_age_years),
  ss_benefit_in_payment: amountText(values.ss_benefit_in_payment),
  healthcare_included: values.healthcare_included,
  healthcare_pre65_monthly: amountText(values.healthcare_pre65_monthly),
  healthcare_medicare_monthly: amountText(values.healthcare_medicare_monthly),
});

const PlanPersonDialog: React.FC<PlanPersonDialogProps> = ({ open, onOpenChange, person, planUuid, isScenario, startDate, cashFlows, people, settings, today }) => {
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
  const ageYears = useWatch({ control, name: 'retirement_age_years' });
  const ageMonths = useWatch({ control, name: 'retirement_age_months' });
  const salary = useWatch({ control, name: 'annual_salary' });
  const inPayment = useWatch({ control, name: 'ss_benefit_in_payment' });
  const healthcareIncluded = useWatch({ control, name: 'healthcare_included' });
  const receiving = typed(inPayment);
  const ageToday = ageOn(person.birth_date, today);
  const { errors } = formState;
  // With a statement the benefit is worked out from its earnings at the retirement age and salary
  // in the form, as the plan will: the typed figure is kept but not used.
  // Not working is no salary (the form saves it so); the rest as the projection reads it.
  const asForm: RetirementModelPerson = {
    ...person,
    retirement_age_months: working && ageYears.trim() !== '' && !Number.isNaN(Number(ageYears)) ? Number(ageYears) * 12 + Number(ageMonths) : null,
    annual_salary_cents: !working || salary === null || Number.isNaN(salary) ? 0 : Math.round(salary * 100),
  };
  const fromStatement = person.ss_earnings
    ? planBenefitAtFraCents({ people: [...(people ?? [person])].map((p) => (p.uuid === person.uuid ? asForm : p)), start_date: startDate, cash_flows: cashFlows ? [...cashFlows] : [], ...(settings && { settings }) }, asForm)
    : null;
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
              disabled={fromStatement !== null || receiving}
              hint={
                receiving ? (
                  'Not used while a benefit is already being received (below).'
                ) : fromStatement !== null ? (
                  <>
                    In today’s dollars. From {person.name}’s Social Security statement: the plan works it out from the earnings record at this retirement age and salary,{' '}
                    <Money amount={centsToAmount(fromStatement)} /> a month. Remove the statement (People tab) to type a figure instead.
                  </>
                ) : (
                  <>
                    In today’s dollars. Where to find it: your Social Security Statement at{' '}
                    <TextLink href="https://www.ssa.gov/myaccount/" target="_blank" rel="noopener noreferrer">
                      ssa.gov/myaccount
                    </TextLink>
                    , the estimate at full retirement age (it assumes you work until then). Leave it empty for none, or add the statement itself on the
                    People tab and the plan works it out.
                  </>
                )
              }
            />
            {!receiving && (
              <>
                <SelectField control={control} name="ss_claim_age" id={id('claim')} label="Claims Social Security at" choices={claimChoices(person.birth_date)} />
                <ClaimPreview birthDate={person.birth_date} benefitAtFra={fromStatement !== null ? fromStatement / 100 : benefit} claim={claim} />
              </>
            )}
            <AmountField
              control={control}
              name="ss_benefit_in_payment"
              id={id('ss-in-payment')}
              label="Already receiving Social Security, a month, in today’s dollars"
              error={errors.ss_benefit_in_payment}
              hint={
                receiving
                  ? 'Paid as typed from the plan’s start, with no claim-age factor: it replaces the benefit at full retirement age, the claim age and the statement. Empty once it isn’t being paid.'
                  : 'For someone past their claim: the monthly benefit on their latest payment notice. Empty if they haven’t claimed yet.'
              }
            />
            <ToggleField
              label="The plan buys their healthcare after work"
              hint="A Marketplace (ACA) premium from when work ends to 65, then Medicare for life: spending lines the plan adds for them, in today’s dollars, growing at healthcare’s inflation. Off for someone covered another way (a retiree plan already in the budget)."
              checked={healthcareIncluded}
              onCheckedChange={(checked) => setValue('healthcare_included', checked, { shouldDirty: true })}
            />
            {healthcareIncluded && (
              <>
                <Grid columns={{ initial: '1', sm: '2' }} gap="4">
                  <AmountField
                    control={control}
                    name="healthcare_pre65_monthly"
                    id={id('healthcare-pre65')}
                    label="Marketplace premium before 65, a month, in today’s dollars"
                    error={errors.healthcare_pre65_monthly}
                    hint={
                      <>
                        Empty for the default: the national benchmark silver premium for their age each year, <Money amount={centsToAmount(defaultPre65MonthlyCents(ageToday))} /> a month at {ageToday}, with no
                        premium tax credit.
                      </>
                    }
                  />
                  <AmountField
                    control={control}
                    name="healthcare_medicare_monthly"
                    id={id('healthcare-medicare')}
                    label="Medicare from 65, a month, in today’s dollars"
                    error={errors.healthcare_medicare_monthly}
                    hint={
                      <>
                        Empty for the default: Part B, Part D and an average Medigap Plan G premium, <Money amount={centsToAmount(DEFAULT_MEDICARE_MONTHLY_CENTS)} /> a month.
                      </>
                    }
                  />
                </Grid>
                <Text as="p" color="gray" className={SMALL_TEXT}>
                  The defaults, as of {mediumDate(RETIREMENT_HEALTHCARE_AS_OF)}:
                </Text>
                <HealthcareSources />
              </>
            )}
            <TextNumberField
              control={control}
              name="planning_age_years"
              id={id('planning-age')}
              label="Plan to age"
              unit="years"
              hint="How long the money should last. 95 is a common choice; longer is safer."
              error={errors.planning_age_years}
            />
            <TextNumberField
              control={control}
              name="death_age_years"
              id={id('death-age')}
              label="Dies at age"
              unit="years"
              hint={
                isScenario
                  ? 'A what-if: the plan has them die at the end of the year they reach it, and shows the household after. Empty for the planning age.'
                  : 'Empty: the plan to age above. Set it in a scenario to see the household after an early death.'
              }
              error={errors.death_age_years}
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
  // Social Security off for the plan: no one's benefit, spousal or survivor figure is paid.
  const ssOff = answer.model.settings.social_security_enabled === false;
  const ssPlans = new Map(ssOff ? [] : socialSecurityPlans(answer.model).map((ss) => [ss.person_uuid, ss]));

  return (
    <PageStack roomy>
      {ssOff && (
        <Notice tone="info" title="Social Security is off">
          This plan pays no Social Security: the benefits below aren’t used. Turn it on in the Assumptions tab.
        </Notice>
      )}
      {inPlan.length === 0 && (
        <EmptyState title="No one is in the plan" description="Add the people who work and retire: the plan projects their salaries, retirement and Social Security." />
      )}
      <Grid columns={{ initial: '1', md: '2' }} gap="4">
        {inPlan.map((person) => {
          const source = sourceOf(person.uuid);
          const claimMonths = person.ss_claim_age_months ?? fullRetirementAgeMonths(person.birth_date);
          const benefit = planBenefitAtFraCents(answer.model, person);
          const inPaymentCents = person.ss_benefit_in_payment_cents ?? null;
          const healthcare = healthcareLines(person, today);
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
                {inPaymentCents !== null ? (
                  <KeyValueRow
                    label="Already receiving Social Security"
                    value={<><Money amount={centsToAmount(inPaymentCents)} /> a month</>}
                    note="Paid as typed from the plan’s start, in today’s dollars, in place of the benefit at full retirement age and the statement"
                  />
                ) : (
                  <>
                <KeyValueRow
                  label="Social Security at full retirement age"
                  value={benefit === null ? 'None' : <Money amount={centsToAmount(benefit)} />}
                  {...(person.ss_earnings
                    ? {
                        note:
                          person.ss_benefit_at_fra_cents !== null && person.ss_benefit_at_fra_cents !== benefit ? (
                            <>
                              From the statement’s earnings at this retirement age, in place of the <Money amount={centsToAmount(person.ss_benefit_at_fra_cents)} />{' '}
                              typed
                            </>
                          ) : (
                            'From the statement’s earnings at this retirement age'
                          ),
                      }
                    : {})}
                />
                <KeyValueRow
                  label="Claims at"
                  value={`${ageText(claimMonths)} (${percentText(claimFactor(person.birth_date, claimMonths) * 100)})`}
                  {...(benefit !== null ? { note: <>Pays <Money amount={centsToAmount(monthlyBenefitCents(benefit, person.birth_date, claimMonths))} /> a month</> } : {})}
                />
                  </>
                )}
                <SocialSecurityRows person={person} plan={ssPlans.get(person.uuid)} people={people} startDate={answer.model.start_date} cashFlows={answer.model.cash_flows} settings={answer.model.settings} />
                {healthcare === null ? (
                  <KeyValueRow label="Healthcare after work" value="Not in the plan" note="Covered another way: the plan buys them none" />
                ) : (
                  <>
                    <KeyValueRow
                      label="Healthcare before 65"
                      value={<><Money amount={centsToAmount(healthcare.pre65Cents)} /> a month</>}
                      note={healthcare.pre65Default ? `The Marketplace benchmark at ${ageOn(person.birth_date, today)}, rising with age; from when work ends` : 'Their own figure; from when work ends'}
                    />
                    <KeyValueRow
                      label="Medicare from 65"
                      value={<><Money amount={centsToAmount(healthcare.medicareCents)} /> a month</>}
                      note={healthcare.medicareDefault ? 'Part B, Part D and Medigap Plan G, the national figures' : 'Their own figure'}
                    />
                  </>
                )}
                <KeyValueRow label="Plan to age" value={String(person.planning_age_years)} />
                {person.death_age_years !== null && (
                  <KeyValueRow
                    label="Dies at"
                    value={`${person.death_age_years}, at the end of ${Number(person.birth_date.slice(0, 4)) + person.death_age_years}`}
                    note={isScenario ? 'This scenario’s what-if' : 'Instead of the plan-to age'}
                  />
                )}
              </KeyValueList>
              <SocialSecurityStatementPanel person={person} people={people} startDate={answer.model.start_date} today={today} cashFlows={answer.model.cash_flows} settings={answer.model.settings} />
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
      {editing && <PlanPersonDialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)} person={editing} planUuid={plan.uuid} isScenario={isScenario} startDate={answer.model.start_date} cashFlows={answer.model.cash_flows} settings={answer.model.settings} people={people} today={today} />}
    </PageStack>
  );
};

export default RetirementPeople;
