import Notice, { NoticeLink } from '../Notice';
import React, { useEffect, useRef, useState } from 'react';
import { useForm, useWatch, type Control, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withTypedDates } from '../forms/typedDates';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Badge, Box, Button, Dialog, Flex, Grid, Link as TextLink, Text } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router-dom';
import {
  CHILD_COVER_UNTIL_AGE_MAX,
  CHILD_COVER_UNTIL_AGE_MIN,
  CHILD_HEALTHCARE_RELATIONSHIPS,
  DEFAULT_CHILD_COVER_UNTIL_AGE,
  DEFAULT_MEDICARE_MONTHLY_CENTS,
  RETIREMENT_HEALTHCARE_AS_OF,
  RETIREMENT_HEALTHCARE_SOURCES,
  SS_MAX_CLAIM_AGE_MONTHS,
  SS_MIN_CLAIM_AGE_MONTHS,
  SS_SURVIVOR_MIN_AGE_MONTHS,
  RETIREMENT_SALARY_GROWTH_MAX_PERCENT,
  RETIREMENT_SALARY_GROWTH_MIN_PERCENT,
  claimFactor,
  planPersonAgeProblem,
  defaultPre65MonthlyCents,
  planBenefitAtFraCents,
  fullRetirementAgeMonths,
  monthlyBenefitCents,
  takesSocialSecurityStatement,
  type PersonSocialSecurityPlan,
  type RetirementModelCashFlow,
  type RetirementModelPerson,
  type RetirementPaycheckHint,
  type RetirementPlanSettings,
  type RetirementPlanPersonBody,
} from '@nuggets/shared';
import SectionCard from '../SectionCard';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import EmptyState from '../EmptyState';
import FormActions from '../FormActions';
import { FORM_GRID, ToggleField } from '../FormSection';
import { Money } from '../LedgerMoneyFormat';
import { TONE_TEXT } from '../displayTones';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import { useFormReset } from '../../hooks/useFormReset';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import {
  useDeleteRetirementPlanPersonMutation,
  useHouseholdName,
  usePutRetirementPlanPersonMutation,
  useResetRetirementRowFieldsMutation,
} from '../../hooks/queries/retirement';
import { DEFAULT_RETIREMENT_AGE_YEARS, createDefaultPlanPersonForm, type PlanPersonFormData } from '../../types/forms';
import { centsToAmount } from '../../utils/currency';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { websiteHref } from '../../utils/safeUrls';
import ScenarioChange from './ScenarioChange';
import PersonAvatar from './PersonAvatar';
import TakeOutOfPlanDialog from './TakeOutOfPlanDialog';
import { retirementErrorText } from './retirementErrors';
import { fieldLabel } from './retirementFieldLabel';
import { bodyToSend } from './scenarioBody';
import { AmountField, DateField, SelectField, TextNumberField, amountText, amountValue, numberText, type Choice } from './formParts';
import { HOUSEHOLD_PEOPLE_PATH, RELATIONSHIP_LABELS, ageOn, ageText, mediumDate, monthYear, percentText, projectedMoney } from './retirementText';
import { planHolds, workingPeople } from './overviewFigures';
import { paycheckHintOf, salaryBasisLine, salaryFromPaychecks } from './paycheckHints';
import type { RetirementTabProps } from './types';

const FRA = 'fra';

const planPersonFields = z.object({
  working: z.boolean(),
  retirement_age_years: numberText('Retirement age', 0, 120, { decimals: 0 }),
  retirement_age_months: z.string(),
  annual_salary: amountValue('Salary', { optional: true }),
  salary_growth_percent: numberText('Raises above inflation', RETIREMENT_SALARY_GROWTH_MIN_PERCENT, RETIREMENT_SALARY_GROWTH_MAX_PERCENT, { decimals: 3 }),
  ss_benefit_at_fra: amountValue('Benefit at full retirement age', { optional: true }),
  ss_claim_age: z.string(),
  planning_age_years: numberText('Plan to age', 50, 120, { decimals: 0 }),
  death_age_years: numberText('Dies at age', 0, 120, { decimals: 0, optional: true }),
  ss_benefit_in_payment: amountValue('Social Security already received', { optional: true }),
  healthcare_included: z.boolean(),
  healthcare_pre65_monthly: amountValue('Marketplace premium', { optional: true }),
  healthcare_medicare_monthly: amountValue('Medicare', { optional: true }),
  healthcare_cover_until_age: numberText('Covered until', CHILD_COVER_UNTIL_AGE_MIN, CHILD_COVER_UNTIL_AGE_MAX, { decimals: 0, optional: true }),
  ss_survivor_claim_age: z.string(),
  salary_as_of: z.string(),
  ss_benefit_as_of: z.string(),
});

/** The form's retirement age in months; null when not working. */
const retirementMonthsOf = (values: Pick<PlanPersonFormData, 'working' | 'retirement_age_years' | 'retirement_age_months'>): number | null =>
  values.working ? Number(values.retirement_age_years) * 12 + Number(values.retirement_age_months) : null;

/** The form's field a server refusal of a plan person's field is shown on (the rest go in a toast). */
const FORM_FIELD_OF: Readonly<Record<string, keyof PlanPersonFormData>> = {
  retirement_age_months: 'retirement_age_years',
  annual_salary: 'annual_salary',
  salary_growth_percent: 'salary_growth_percent',
  ss_benefit_at_fra: 'ss_benefit_at_fra',
  ss_claim_age_months: 'ss_claim_age',
  planning_age_years: 'planning_age_years',
  death_age_years: 'death_age_years',
  ss_benefit_in_payment: 'ss_benefit_in_payment',
  healthcare_pre65_monthly: 'healthcare_pre65_monthly',
  healthcare_medicare_monthly: 'healthcare_medicare_monthly',
  healthcare_cover_until_age: 'healthcare_cover_until_age',
  ss_survivor_claim_age_months: 'ss_survivor_claim_age',
  salary_as_of: 'salary_as_of',
  ss_benefit_as_of: 'ss_benefit_as_of',
};

/** The form's fields shown only while "Still working" is on. */
const WORK_FIELDS: readonly (keyof PlanPersonFormData)[] = ['retirement_age_years', 'annual_salary', 'salary_growth_percent', 'salary_as_of'];

/**
 * The form's checks, with the server's of the ages (planPersonAgeProblem): a retirement age from
 * their age today to their plan-to age, a plan-to age above their age today. In a scenario only the
 * ages changed here are checked, as the server checks only the ages a write sends (`opened`: the
 * ages the dialog opened with); the base plan's row is sent whole, so all of them.
 */
const planPersonSchema = (birthDate: string, today: string, opened: { retirement_age_months: number | null; planning_age_years: number } | null) =>
  planPersonFields.superRefine((values, context) => {
    const years = values.retirement_age_years.trim();
    const planTo = values.planning_age_years.trim();
    // An unreadable number is its own field's error already.
    if (!/^\d+$/.test(planTo) || (values.working && !/^\d+$/.test(years))) return;
    const ages = { birth_date: birthDate, retirement_age_months: retirementMonthsOf(values), planning_age_years: Number(planTo) };
    const sent = opened
      ? [
          ...(ages.retirement_age_months !== opened.retirement_age_months ? ['retirement_age_months'] : []),
          ...(ages.planning_age_years !== opened.planning_age_years ? ['planning_age_years'] : []),
        ]
      : undefined;
    const problem = planPersonAgeProblem(ages, today, sent);
    if (problem) context.addIssue({ code: 'custom', path: [problem.field === 'retirement_age_months' ? 'retirement_age_years' : 'planning_age_years'], message: problem.message });
  });

const OWN = 'own';

/** The survivor claim ages, a month apart from 60 to 70; and "at their own claim age". */
const survivorChoices = (): Choice[] => {
  const choices: Choice[] = [{ value: OWN, label: 'At their own claim age' }];
  for (let months = SS_SURVIVOR_MIN_AGE_MONTHS; months <= SS_MAX_CLAIM_AGE_MONTHS; months += 1) choices.push({ value: String(months), label: ageText(months) });
  return choices;
};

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
    retirement_age_years: String(Math.floor((age ?? DEFAULT_RETIREMENT_AGE_YEARS * 12) / 12)),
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
    healthcare_cover_until_age: (person.healthcare_cover_until_age ?? null) === null ? '' : String(person.healthcare_cover_until_age),
    ss_survivor_claim_age: (person.ss_survivor_claim_age_months ?? null) === null ? OWN : String(person.ss_survivor_claim_age_months),
    salary_as_of: person.salary_as_of ?? '',
    ss_benefit_as_of: person.ss_benefit_as_of ?? '',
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
      {plan.survivor_claim_age_months !== null && (
        <KeyValueRow label="Survivor benefit taken at" value={ageText(plan.survivor_claim_age_months)} note="Their own choice for the survivor benefit, apart from their own claim" />
      )}
    </>
  );
};

/**
 * The rest of a person's Social Security: the children's benefits on their record and its family
 * maximum, a divorced spouse's benefit, and what the earnings test withholds.
 */
export const FamilyBenefitRows: React.FC<{ plan: PersonSocialSecurityPlan | undefined; people: readonly RetirementModelPerson[] }> = ({ plan, people }) => {
  if (!plan) return null;
  const nameOf = (uuid: string) => people.find((p) => p.uuid === uuid)?.name ?? 'A child';
  const test = plan.earnings_test;
  return (
    <>
      {plan.children.map((c) => (
        <KeyValueRow
          key={`${c.child_uuid}-${c.as}-${c.start_index}`}
          label={`${nameOf(c.child_uuid)}’s child’s benefit`}
          value={<><Money amount={centsToAmount(c.monthly_cents)} /> a month</>}
          note={`On their record, ${yearOfIndex(c.start_index)} to ${yearOfIndex(c.end_index - 1)}: ${c.as === 'worker' ? 'half their benefit at full retirement age while they are paid' : 'three quarters of it after their death'}, to 18 (19 in high school). Household income, not taxed to the parents.`}
        />
      ))}
      {plan.family_maximum_applied && plan.family_maximum_cents !== null && (
        <KeyValueRow
          label="Family maximum"
          value={<><Money amount={centsToAmount(plan.family_maximum_cents)} /> a month</>}
          note="The most their record pays a family: the spouse’s and children’s benefits on it are cut in proportion to fit"
        />
      )}
      {plan.divorced && (
        <KeyValueRow
          label={plan.divorced.kind === 'spousal' ? 'Divorced spouse’s benefit' : 'Surviving divorced spouse’s benefit'}
          value={<><Money amount={centsToAmount(plan.divorced.monthly_cents)} /> a month</>}
          note={`On their former spouse’s record, from ${ageText(plan.divorced.start_age_months)} (${yearOfIndex(plan.divorced.start_index)})${plan.divorced.kind === 'spousal' ? ': on top of their own' : ': the whole benefit, in place of their own when larger'}. It doesn’t count against the former spouse’s family maximum.`}
        />
      )}
      {plan.divorced_ineligible && (
        <KeyValueRow
          label="Divorced spouse’s benefit"
          value="None"
          note={plan.divorced_ineligible === 'married_in_plan' ? 'They are married in the plan: a divorced spouse’s benefit ends with a remarriage.' : 'The marriage lasted under 10 years.'}
        />
      )}
      {test && (
        <KeyValueRow
          label="Earnings test"
          value={<><Money amount={centsToAmount(test.total_cents)} /> withheld</>}
          note={<>About {test.months} months of benefits withheld while they earn before full retirement age ({test.withheld.map((w) => w.year).join(', ')}); from full retirement age the benefit is recomputed: <Money amount={centsToAmount(test.own_monthly_from_fra_cents)} /> a month.</>}
        />
      )}
    </>
  );
};

interface PlanPersonDialogProps {
  /**
   * Which of the person's plan choices the dialog edits: `plan`, their work, raises and ages
   * (People); `social-security`, their benefit, claim ages and a benefit in payment (Social
   * Security); `healthcare`, the cover the plan buys them (Healthcare). The other parts' fields are
   * kept as they are.
   */
  part?: 'plan' | 'social-security' | 'healthcare';
  /** The plan's name, for the title. */
  planName?: string;
  /** Whether they are married in the plan (self and spouse): then they have a survivor claim age. */
  married?: boolean;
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
  /** Draw the form in a card on the page (People's own editing, above the cards) instead of a dialog. */
  inline?: boolean;
  /** With `inline`: the person's whole name, for the card's title. */
  title?: string;
  /** With `inline`: the control the focus goes back to when the form closes (else the one focused when it opened). */
  opener?: HTMLElement | null;
  /** What the person's paychecks say (People's part): their pay a year now, beside the salary, with "Use this" (or why there is none). */
  paycheckHint?: RetirementPaycheckHint | null;
}

/** The body the form says. */
const personBody = (values: PlanPersonFormData): RetirementPlanPersonBody => ({
  retirement_age_months: retirementMonthsOf(values),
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
  healthcare_cover_until_age: values.healthcare_cover_until_age.trim() === '' ? null : Number(values.healthcare_cover_until_age),
  ss_survivor_claim_age_months: values.ss_survivor_claim_age === OWN ? null : Number(values.ss_survivor_claim_age),
  salary_as_of: values.salary_as_of === '' ? null : values.salary_as_of,
  ss_benefit_as_of: values.ss_benefit_as_of === '' ? null : values.ss_benefit_as_of,
});

/** The fields each part edits: a save of one sends only these (the route takes a partial body), so it never writes over a field it doesn't show. */
const PART_FIELDS: Record<'plan' | 'social-security' | 'healthcare', readonly (keyof RetirementPlanPersonBody)[]> = {
  plan: ['retirement_age_months', 'annual_salary', 'salary_growth_percent', 'planning_age_years', 'death_age_years', 'salary_as_of'],
  'social-security': ['ss_benefit_at_fra', 'ss_claim_age_months', 'ss_benefit_in_payment', 'ss_survivor_claim_age_months', 'ss_benefit_as_of'],
  healthcare: ['healthcare_included', 'healthcare_pre65_monthly', 'healthcare_medicare_monthly', 'healthcare_cover_until_age'],
};

/** A body cut to a part's own fields. */
function partBody(body: RetirementPlanPersonBody, part: 'plan' | 'social-security' | 'healthcare'): RetirementPlanPersonBody {
  const keep = new Set<string>(PART_FIELDS[part]);
  return Object.fromEntries(Object.entries(body).filter(([key]) => keep.has(key))) as RetirementPlanPersonBody;
}

/** Whether a form field shows in a part, so a refusal of it can be said on it (else in a toast). */
const shownIn = (part: 'plan' | 'social-security' | 'healthcare', field: keyof PlanPersonFormData): boolean => {
  if (part === 'plan') return true;
  const own = Object.entries(FORM_FIELD_OF).filter(([api]) => (PART_FIELDS[part] as readonly string[]).includes(api)).map(([, form]) => form);
  return own.includes(field);
};

/** The dates a save sends only when changed here: unsent, the server sets them to today as their figures change. */
const AS_OF_FIELDS = ['salary_as_of', 'ss_benefit_as_of'] as const;

/**
 * The cover the plan buys a person, in the healthcare part of the dialog: whether it buys any, and
 * the premiums a month (blank for the national figures). An adult's is a Marketplace premium from
 * when work ends to 65, then Medicare; a child's or dependent's a Marketplace premium once no adult
 * works, to the age set (26 if blank).
 */
const HealthcareFields: React.FC<{
  control: Control<PlanPersonFormData>;
  errors: FieldErrors<PlanPersonFormData>;
  included: boolean;
  child: boolean;
  ageToday: number;
  id: (name: string) => string;
  onIncluded: (checked: boolean) => void;
}> = ({ control, errors, included, child, ageToday, id, onIncluded }) => (
  <>
    <ToggleField
      label={child ? 'The plan buys their cover once no one works' : 'The plan buys their healthcare after work'}
      hint={
        child
          ? 'A Marketplace (ACA) premium from when the last working adult retires to the age below, growing at healthcare’s inflation. Off for someone covered another way.'
          : 'A Marketplace (ACA) premium from when work ends to 65, then Medicare for life, growing at healthcare’s inflation. Off for someone covered another way.'
      }
      checked={included}
      onCheckedChange={onIncluded}
    />
    {included && (
      <>
        <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
          <AmountField
            control={control}
            name="healthcare_pre65_monthly"
            id={id('healthcare-pre65')}
            label={child ? 'Marketplace premium' : 'Marketplace premium before 65'}
            unit="/ month"
            error={errors.healthcare_pre65_monthly}
            hint={
              <>
                Empty: the benchmark silver premium for their age, <Money amount={centsToAmount(defaultPre65MonthlyCents(ageToday))} /> at {ageToday}
              </>
            }
          />
          {child ? (
            <TextNumberField
              control={control}
              name="healthcare_cover_until_age"
              id={id('healthcare-until')}
              label="Covered until"
              unit="age"
              hint={`${DEFAULT_CHILD_COVER_UNTIL_AGE} if blank, the ACA’s limit`}
              error={errors.healthcare_cover_until_age}
            />
          ) : (
            <AmountField
              control={control}
              name="healthcare_medicare_monthly"
              id={id('healthcare-medicare')}
              label="Medicare from 65"
              unit="/ month"
              error={errors.healthcare_medicare_monthly}
              hint={
                <>
                  Empty: Part B, Part D and Medigap Plan G, <Money amount={centsToAmount(DEFAULT_MEDICARE_MONTHLY_CENTS)} />
                </>
              }
            />
          )}
        </Grid>
        <Text as="p" color="gray" className={SMALL_TEXT}>
          The defaults, as of {mediumDate(RETIREMENT_HEALTHCARE_AS_OF)}:
        </Text>
        <HealthcareSources />
      </>
    )}
  </>
);

export const PlanPersonDialog: React.FC<PlanPersonDialogProps> = ({
  part = 'plan',
  planName,
  open,
  onOpenChange,
  person,
  planUuid,
  isScenario,
  startDate,
  cashFlows,
  people,
  settings,
  today,
  married = false,
  inline = false,
  title,
  opener: openedFrom = null,
  paycheckHint = null,
}) => {
  const put = usePutRetirementPlanPersonMutation();
  const focus = useReturnFocus();
  // Inline, as a dialog does: the focus moves into the form when it opens, Escape closes it, and
  // the focus goes back to the control that opened it.
  const card = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!inline) return;
    const active = document.activeElement;
    opener.current = openedFrom ?? (active instanceof HTMLElement && active !== document.body ? active : null);
    card.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    card.current?.querySelector<HTMLElement>('input, button[role="switch"], button[role="combobox"]')?.focus({ preventScroll: true });
    return () => {
      const element = opener.current;
      if (element?.isConnected) element.focus();
    };
    // The opener is read once, when the form opens: a form opened for another person is a new one (keyed by them).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inline]);
  const initial = formOf(person);
  const openedAges = isScenario ? { retirement_age_months: retirementMonthsOf(initial), planning_age_years: Number(initial.planning_age_years) } : null;
  const { control, handleSubmit, reset, formState, setValue, setError } = useForm<PlanPersonFormData>({
    defaultValues: initial,
    // Only the People part edits the ages, so only it checks them: another part's save sends only its own fields.
    resolver: withTypedDates(zodResolver(part === 'plan' ? planPersonSchema(person.birth_date, today, openedAges) : planPersonFields)) as never,
  });
  useFormReset(reset, initial, [open, person.uuid]);
  const working = useWatch({ control, name: 'working' });
  const benefit = useWatch({ control, name: 'ss_benefit_at_fra' });
  const claim = useWatch({ control, name: 'ss_claim_age' });
  const ageYears = useWatch({ control, name: 'retirement_age_years' });
  const ageMonths = useWatch({ control, name: 'retirement_age_months' });
  const salary = useWatch({ control, name: 'annual_salary' });
  const salaryAsOf = useWatch({ control, name: 'salary_as_of' });
  const paycheckSalary = paycheckHint ? salaryFromPaychecks(paycheckHint) : null;
  const inPayment = useWatch({ control, name: 'ss_benefit_in_payment' });
  const healthcareIncluded = useWatch({ control, name: 'healthcare_included' });
  const receiving = typed(inPayment);
  const ageToday = ageOn(person.birth_date, today);
  const child = CHILD_HEALTHCARE_RELATIONSHIPS.has(person.relationship);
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
    const opened = personBody(initial);
    const data = partBody(bodyToSend(personBody(values), opened, isScenario), part);
    for (const field of AS_OF_FIELDS) if (data[field] === opened[field]) delete data[field];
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
      // A refusal of one field the form shows is said on it, in the page's words; the rest in a toast.
      const { field, message } = retirementErrorText(err, 'Couldn’t save it');
      const formField = field === null ? undefined : FORM_FIELD_OF[field];
      if (formField !== undefined && shownIn(part, formField) && (values.working || !WORK_FIELDS.includes(formField))) setError(formField, { message }, { shouldFocus: true });
      else toast.error(message);
    }
  };

  const heading =
    part === 'plan'
      ? `${title ?? person.name} in ${planName ?? 'the plan'}`
      : part === 'healthcare'
        ? `${person.name}’s healthcare in ${planName ?? 'the plan'}`
        : `${person.name}’s Social Security in ${planName ?? 'the plan'}`;
  const form = (
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            {part === 'plan' ? (
              <>
                <ToggleField
                  label="Still working"
                  hint="Off for someone already retired or not working: no salary, no retirement date."
                  checked={working}
                  onCheckedChange={(checked) => setValue('working', checked, { shouldDirty: true })}
                />
                <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
                  {working && (
                    <>
                      <TextNumberField control={control} name="retirement_age_years" id={id('age')} label="Retires at" unit="years" error={errors.retirement_age_years} />
                      <SelectField control={control} name="retirement_age_months" id={id('age-months')} label="And" choices={MONTH_CHOICES} />
                    </>
                  )}
                  <TextNumberField
                    control={control}
                    name="planning_age_years"
                    id={id('planning-age')}
                    label="Plan to age"
                    unit="years"
                    hint="How long the money should last. 95 is a common choice."
                    error={errors.planning_age_years}
                  />
                  <TextNumberField
                    control={control}
                    name="death_age_years"
                    id={id('death-age')}
                    label="Dies at"
                    unit="years"
                    hint={isScenario ? 'A what-if: empty for the planning age.' : 'Empty: the plan to age. Set it in a scenario.'}
                    error={errors.death_age_years}
                  />
                  {working && (
                    <>
                      <AmountField control={control} name="annual_salary" id={id('salary')} label="Salary" unit="/ year" hint="Gross, before deferrals" error={errors.annual_salary} />
                      <DateField
                        control={control}
                        name="salary_as_of"
                        id={id('salary-as-of')}
                        error={errors.salary_as_of}
                        label="Salary as of"
                        hint="The plan asks you to check it after a year."
                        latest={today}
                      />
                      {paycheckHint && (
                        // Beside the salary: a year's pay now from the paychecks, to put in it; or why there is none.
                        <Box gridColumn={{ initial: '1', sm: '1 / -1' }}>
                          <Notice
                            variant="bar"
                            tone="neutral"
                            title={paycheckSalary === null ? 'From paychecks: no year of pay yet' : `From paychecks: ${projectedMoney(paycheckSalary * 100)} a year`}
                            {...(paycheckSalary !== null && {
                              actions: (
                                <Button
                                  type="button"
                                  size="1"
                                  variant="soft"
                                  disabled={salary === paycheckSalary && salaryAsOf === paycheckHint.last_pay_date}
                                  onClick={() => {
                                    setValue('annual_salary', paycheckSalary, { shouldDirty: true, shouldValidate: true });
                                    setValue('salary_as_of', paycheckHint.last_pay_date, { shouldDirty: true, shouldValidate: true });
                                  }}
                                >
                                  Use this
                                </Button>
                              ),
                            })}
                          >
                            {salaryBasisLine(paycheckHint)}
                            {paycheckSalary !== null && ` Use this puts it in the salary, as of the last paycheck (${mediumDate(paycheckHint.last_pay_date)}).`}
                          </Notice>
                        </Box>
                      )}
                      <TextNumberField
                        control={control}
                        name="salary_growth_percent"
                        id={id('growth')}
                        label="Raises above inflation"
                        unit="% / year"
                        error={errors.salary_growth_percent}
                      />
                    </>
                  )}
                </Grid>
              </>
            ) : part === 'healthcare' ? (
              <HealthcareFields control={control} errors={errors} included={healthcareIncluded} child={child} ageToday={ageToday} id={id} onIncluded={(checked) => setValue('healthcare_included', checked, { shouldDirty: true })} />
            ) : (
              <>
                <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
                  {!receiving && <SelectField control={control} name="ss_claim_age" id={id('claim')} label="Claims at" choices={claimChoices(person.birth_date)} />}
                  {married && !receiving && (
                    <SelectField control={control} name="ss_survivor_claim_age" id={id('survivor-claim')} label="Survivor benefit from" choices={survivorChoices()} />
                  )}
                  <AmountField
                    control={control}
                    name="ss_benefit_at_fra"
                    id={id('ss')}
                    label="Social Security at full age"
                    unit="/ month"
                    error={errors.ss_benefit_at_fra}
                    disabled={fromStatement !== null || receiving}
                    hint={receiving ? 'Not used while a benefit is being received.' : fromStatement !== null ? 'From the statement: the plan works it out.' : 'From your Social Security statement; empty for none.'}
                  />
                  {fromStatement === null && (
                    <DateField
                      control={control}
                      name="ss_benefit_as_of"
                      id={id('ss-as-of')}
                      error={errors.ss_benefit_as_of}
                      label="Benefit as of"
                      hint="The statement’s or the notice’s date."
                      latest={today}
                    />
                  )}
                  <AmountField
                    control={control}
                    name="ss_benefit_in_payment"
                    id={id('ss-in-payment')}
                    label="Already receiving"
                    unit="/ month"
                    error={errors.ss_benefit_in_payment}
                    hint={receiving ? 'Paid as typed from the plan’s start, in place of the rest.' : 'Empty if they haven’t claimed yet.'}
                  />
                </Grid>
                {!receiving && <ClaimPreview birthDate={person.birth_date} benefitAtFra={fromStatement !== null ? fromStatement / 100 : benefit} claim={claim} />}
                {fromStatement !== null && (
                  <Text as="p" color="gray" className={SMALL_TEXT}>
                    From {person.name}’s Social Security statement, at this plan’s retirement age and salary: <Money amount={centsToAmount(fromStatement)} /> a month at full retirement age.
                  </Text>
                )}
                {married && (
                  <Text as="p" color="gray" className={SMALL_TEXT}>
                    If their spouse dies first, a survivor benefit can start at 60 (reduced, to 71.5%) before their own and switch to their own later, or their own first and the survivor benefit whole at full retirement age.
                  </Text>
                )}
              </>
            )}
            <FormActions>
              <Button type="button" size="3" variant="soft" color="gray" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" size="3" loading={formState.isSubmitting}>
                Save for this {isScenario ? 'scenario' : 'plan'}
              </Button>
            </FormActions>
          </Flex>
        </form>
  );
  if (inline) {
    return (
      <Box
        ref={card}
        maxWidth="880px"
        width="100%"
        className="scroll-mt-4"
        onKeyDown={(event: React.KeyboardEvent) => {
          // A popup's own Escape (a Select's list, a date picker) is in a portal, outside the card: it closes only the popup.
          if (event.key === 'Escape' && !event.defaultPrevented && card.current?.contains(event.target as Node)) {
            event.preventDefault();
            onOpenChange(false);
          }
        }}
      >
        <SectionCard title={heading} description="Amounts are in today’s dollars; the plan adjusts them for inflation." padded>
          {form}
        </SectionCard>
      </Box>
    );
  }
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="640px" {...focus.contentProps}>
        <Dialog.Title>{heading}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Amounts are in today’s dollars; the plan adjusts them for inflation.
        </Dialog.Description>
        {form}
      </Dialog.Content>
    </Dialog.Root>
  );
};

/** A person's Social Security in a line, for their People card: the claim and its check, or a benefit in payment. */
export function socialSecurityLine(model: RetirementTabProps['answer']['model'], person: RetirementModelPerson): string | React.ReactNode {
  if (model.settings.social_security_enabled === false) return 'Off in this plan';
  const inPayment = person.ss_benefit_in_payment_cents ?? null;
  if (inPayment !== null) return <>Receiving · <Money amount={centsToAmount(inPayment)} /> / month</>;
  const benefit = planBenefitAtFraCents(model, person);
  const claim = person.ss_claim_age_months ?? fullRetirementAgeMonths(person.birth_date);
  if (benefit === null) return `Claims at ${ageText(claim)} · no benefit entered`;
  return (
    <>
      Claims at {ageText(claim)} · <Money amount={centsToAmount(monthlyBenefitCents(benefit, person.birth_date, claim))} /> / month
    </>
  );
}

/**
 * People: each person's choices in this plan (retirement age, salary, raises, planning age), with the earliest age that holds under their planned one; their Social Security in a
 * line that leads to its tab. Names and birth dates are the household's, in Settings.
 */
const RetirementPeople: React.FC<RetirementTabProps> = ({ answer, plan, isScenario, today, run, ways, tabHref }) => {
  const put = usePutRetirementPlanPersonMutation();
  const remove = useDeleteRetirementPlanPersonMutation();
  const resetFields = useResetRetirementRowFieldsMutation();
  const [editing, setEditing] = useState<RetirementModelPerson | null>(null);
  // The Edit button that opened the person's form: the focus goes back to it when the form closes.
  const [editOpener, setEditOpener] = useState<HTMLElement | null>(null);
  // The person "Take out of the plan" asks about.
  const [takingOut, setTakingOut] = useState<RetirementModelPerson | null>(null);
  const [busyField, setBusyField] = useState<string | null>(null);
  const people = answer.model.people;
  const metaOf = (uuid: string) => answer.people.find((p) => p.person_uuid === uuid);
  const sourceOf = (uuid: string) => metaOf(uuid)?.source ?? 'default';
  // Whether the planned ages hold (the market simulation), and the earliest that do (everyone moved together).
  const holds = run.value ? planHolds(run.value).holds : null;
  const earliestOf = (uuid: string) => ways.value?.earliest?.people.find((e) => e.person_uuid === uuid)?.age_months ?? null;
  const working = new Set(workingPeople(answer.model).map((p) => p.uuid));
  const fullName = useHouseholdName();

  /**
   * Into the plan: one whose figures were kept (a row out of the plan) comes back as they were
   * (in_plan: true); one with no row starts from the defaults.
   */
  const addToPlan = async (person: RetirementModelPerson) => {
    try {
      await put.mutateAsync({ planUuid: plan.uuid, personUuid: person.uuid, data: sourceOf(person.uuid) === 'default' ? {} : { in_plan: true } });
      toast.success(`${person.name} added to the plan`);
    } catch (err) {
      logger.error({ err }, 'Failed to add a person to a plan');
      toast.error(retirementErrorText(err, 'Couldn’t add them').message);
    }
  };

  /** Out of the plan (or, in a scenario, of this scenario) with their figures kept, for adding them back. */
  const keepOut = async (person: RetirementModelPerson) => {
    try {
      await put.mutateAsync({ planUuid: plan.uuid, personUuid: person.uuid, data: { in_plan: false } });
      toast.success(isScenario ? `${person.name} taken out of this scenario: Use base puts them back` : `${person.name} taken out of the plan, their figures kept`);
      setTakingOut(null);
    } catch (err) {
      logger.error({ err }, 'Failed to take a person out of a plan');
      toast.error(retirementErrorText(err, 'Couldn’t take them out').message);
    }
  };

  const removeRow = async (person: RetirementModelPerson, useBase: boolean) => {
    try {
      await remove.mutateAsync({ planUuid: plan.uuid, personUuid: person.uuid });
      toast.success(useBase ? `${person.name}: the base plan’s figures again` : `${person.name} taken out of the plan, their figures deleted`);
      setTakingOut(null);
    } catch (err) {
      logger.error({ err }, 'Failed to remove a plan person');
      toast.error(apiErrorMessage(err, 'Couldn’t change it'));
    }
  };

  /** One field of a scenario's row back to the base plan's (with the fields it goes with). */
  const restoreBaseField = async (person: RetirementModelPerson, field: string) => {
    setBusyField(field);
    try {
      await resetFields.mutateAsync({ planUuid: plan.uuid, kind: 'people', rowUuid: person.uuid, fields: [field] });
      toast.success(`${person.name}: the base plan’s ${fieldLabel(field)} again`);
    } catch (err) {
      logger.error({ err }, 'Failed to put a plan person’s field back to the base');
      toast.error(retirementErrorText(err, 'Couldn’t change it').message);
    } finally {
      setBusyField(null);
    }
  };

  /** "Changed in this scenario", with Use base for the row and for each field it changes. */
  const scenarioChange = (person: RetirementModelPerson) => (
    <ScenarioChange
      source={sourceOf(person.uuid)}
      isScenario={isScenario}
      what={person.name}
      kind="people"
      fields={metaOf(person.uuid)?.overridden_fields}
      onUseBase={() => void removeRow(person, true)}
      busy={remove.isPending}
      onUseBaseField={(field) => void restoreBaseField(person, field)}
      busyField={busyField}
    />
  );

  const inPlan = people.filter((p) => p.in_plan);
  const outOfPlan = people.filter((p) => !p.in_plan);
  const ssTab = tabHref('social-security');

  return (
    <PageStack roomy>
      <Notice variant="bar" tone="info" title="Names and birth dates belong to the household" actions={<NoticeLink to={HOUSEHOLD_PEOPLE_PATH}>Household people →</NoticeLink>}>
        They live in Settings → Household people, where Edit account’s Owner reads them too. Here are this {isScenario ? 'scenario’s' : 'plan’s'} choices for each person.
      </Notice>
      {editing && (
        <PlanPersonDialog
          // Another person's Edit opens a new form (theirs, with the focus in it), not the open one reset.
          key={editing.uuid}
          inline
          opener={editOpener}
          title={fullName(editing.uuid, editing.name)}
          planName={plan.name}
          open
          onOpenChange={(open) => !open && setEditing(null)}
          person={editing}
          planUuid={plan.uuid}
          isScenario={isScenario}
          startDate={answer.model.start_date}
          cashFlows={answer.model.cash_flows}
          settings={answer.model.settings}
          people={people}
          today={today}
          paycheckHint={paycheckHintOf(answer, editing.uuid)}
        />
      )}
      {inPlan.length === 0 && (
        <EmptyState title="No one is in the plan" description="Add the people who work and retire: the plan projects their salaries, retirement and Social Security." />
      )}
      <Grid columns={{ initial: '1', md: '2' }} gap="4">
        {inPlan.map((person, index) => {
          const earliest = working.has(person.uuid) ? earliestOf(person.uuid) : null;
          const retiring = person.retirement_age_months;
          return (
            <SectionCard
              key={person.uuid}
              leading={<PersonAvatar name={fullName(person.uuid, person.name)} index={index} />}
              title={fullName(person.uuid, person.name)}
              description={`Born ${monthYear(person.birth_date)} · ${ageOn(person.birth_date, today)}`}
              aside={
                <Flex gap="2" align="center" wrap="wrap">
                  {scenarioChange(person)}
                  <Button
                    size="2"
                    variant="outline"
                    color="gray"
                    onClick={(event) => {
                      setEditOpener(event.currentTarget);
                      setEditing(person);
                    }}
                    aria-label={`Edit ${person.name}’s plan`}
                  >
                    Edit
                  </Button>
                </Flex>
              }
              padded
            >
              <KeyValueList strong>
                {retiring === null ? (
                  // Not working: no salary, raises or salary date to show.
                  <KeyValueRow label="Retires at" value="Not working" valueNote="Already retired, or not working: no salary in the plan" />
                ) : (
                  <>
                    <KeyValueRow
                      label="Retires at"
                      value={ageText(retiring)}
                      {...(earliest !== null
                        ? {
                            valueNote:
                              holds === false ? (
                                <Text className={TONE_TEXT.amber}>Doesn’t hold: the earliest that does is {ageText(earliest)}</Text>
                              ) : (
                                `Earliest that holds: ${ageText(earliest)}`
                              ),
                          }
                        : holds === false
                          ? { valueNote: <Text className={TONE_TEXT.amber}>Doesn’t hold at these ages</Text> }
                          : {})}
                    />
                    <KeyValueRow
                      label="Salary"
                      value={
                        <>
                          <Money amount={centsToAmount(person.annual_salary_cents)} /> / year
                        </>
                      }
                      {...(person.annual_salary_cents > 0 && person.salary_as_of ? { valueNote: `As of ${mediumDate(person.salary_as_of)}` } : {})}
                    />
                    <KeyValueRow label="Raises above inflation" value={`${percentText(person.salary_growth_percent)} / year`} />
                  </>
                )}
                <KeyValueRow label="Plan to age" value={String(person.planning_age_years)} />
                {person.death_age_years !== null && (
                  <KeyValueRow
                    label="Dies at"
                    value={`${person.death_age_years}, at the end of ${Number(person.birth_date.slice(0, 4)) + person.death_age_years}`}
                    valueNote={isScenario ? 'This scenario’s what-if' : 'Instead of the plan-to age'}
                  />
                )}
                {takesSocialSecurityStatement(person.relationship) && (
                  <KeyValueRow
                    label="Social Security"
                    value={socialSecurityLine(answer.model, person)}
                    valueNote={
                      <TextLink asChild size="1" color="gray">
                        <RouterLink to={ssTab}>On the Social Security tab</RouterLink>
                      </TextLink>
                    }
                  />
                )}
              </KeyValueList>
              <Flex mt="3">
                {isScenario ? (
                  // In a scenario nothing is lost: the base plan keeps their figures, and Use base puts them back.
                  <Button size="1" variant="ghost" color="gray" onClick={() => void keepOut(person)} disabled={put.isPending} aria-label={`Take ${person.name} out of this scenario`}>
                    Take out of this scenario
                  </Button>
                ) : (
                  <Button size="1" variant="ghost" color="gray" onClick={() => setTakingOut(person)} aria-label={`Take ${person.name} out of the plan`}>
                    Take out of the plan
                  </Button>
                )}
              </Flex>
            </SectionCard>
          );
        })}
      </Grid>
      {outOfPlan.length > 0 && (
        <SectionCard
          title="Not in the plan"
          description="Children and others count for milestones (a college cost at 18) and a child’s Social Security benefit on a parent’s record, not for salaries of their own."
          padded
        >
          <Flex direction="column" gap="3">
            {outOfPlan.map((person) => (
              <Flex key={person.uuid} justify="between" align="center" gap="3" wrap="wrap">
                <Flex direction="column" gap="1" minWidth="0">
                  <Text>
                    {fullName(person.uuid, person.name)} <Badge color="gray">{RELATIONSHIP_LABELS[person.relationship]}</Badge>
                  </Text>
                  {/* A row out of the plan keeps their figures: adding them back restores them. */}
                  {sourceOf(person.uuid) !== 'default' && (
                    <Text color="gray" className={SMALL_TEXT}>
                      {person.name}’s figures are kept: adding them back to the plan restores them.
                    </Text>
                  )}
                  {scenarioChange(person)}
                </Flex>
                <Button size="1" variant="soft" onClick={() => void addToPlan(person)} disabled={put.isPending} aria-label={`Add ${person.name} to the plan`}>
                  Add to the plan
                </Button>
              </Flex>
            ))}
          </Flex>
        </SectionCard>
      )}
      <Notice variant="bar" tone="info" title="Social Security has its own tab" actions={<NoticeLink to={ssTab}>Social Security →</NoticeLink>}>
        Statements, claim ages and the trust-fund allowance are on Social Security, where they can be tried out quickly.
      </Notice>
      <TakeOutOfPlanDialog
        name={takingOut?.name ?? null}
        onKeep={() => takingOut && void keepOut(takingOut)}
        onDelete={() => takingOut && void removeRow(takingOut, false)}
        onCancel={() => setTakingOut(null)}
        busy={put.isPending || remove.isPending}
      />
    </PageStack>
  );
};

export default RetirementPeople;
