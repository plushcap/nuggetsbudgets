import React, { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Button, Flex, Link as TextLink, Table, Text } from '@radix-ui/themes';
import { DEFAULT_CHILD_COVER_UNTIL_AGE, DEFAULT_MEDICARE_MONTHLY_CENTS, RETIREMENT_HEALTHCARE_AS_OF, defaultPre65MonthlyCents, type RetirementModelPerson, type RetirementPlanSettings } from '@nuggets/shared';
import StatBand, { Stat } from '../StatBand';
import SectionCard from '../SectionCard';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import Notice from '../Notice';
import FormCard from '../FormCard';
import FormSection from '../FormSection';
import FormActions from '../FormActions';
import InfoPopover, { type InfoCalcRow } from '../InfoPopover';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import { useFormReset } from '../../hooks/useFormReset';
import { usePutRetirementPlanPersonMutation, useUpdateRetirementPlanMutation } from '../../hooks/queries/retirement';
import { centsToAmount } from '../../utils/currency';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { HealthcareSources, PlanPersonDialog, healthcareLines } from './RetirementPeople';
import { Labelled } from './OverviewParts';
import { TextNumberField, numberText } from './formParts';
import { storedSettings } from './planChanges';
import { retirementErrorText } from './retirementErrors';
import { RELATIONSHIP_LABELS, ageOn, mediumDate } from './retirementText';
import { coverOf, coverTotals, firstRetiredCover, healthcareAdults, healthcareChildren, medicareYear, monthsText } from './healthcareFigures';
import { paycheckHintOf, premiumsByCategory } from './paycheckHints';
import type { RetirementTabProps } from './types';

/** Whole dollars: "$1,210". */
const dollars = (cents: number): string => ledgerMoney(centsToAmount(cents), { wholeUnits: true });

/** What the plan doesn't model about healthcare, said once on the tab. */
export const HEALTHCARE_NOT_MODELLED =
  'Not modelled: the ACA premium tax credit (the premiums are the full price), out-of-pocket costs (deductibles, copays and coinsurance), and IRMAA, Medicare’s surcharge on higher incomes.';

const inflationSchema = z.object({ healthcare_extra_inflation_percent: numberText('Healthcare inflation', -10, 20, { decimals: 3 }) });
type InflationForm = z.infer<typeof inflationSchema>;

/** Healthcare's inflation above the general rate: one of the plan's settings, saved with them (a scenario's as its change). */
const HealthcareInflationCard: React.FC<{ settings: RetirementPlanSettings } & Pick<RetirementTabProps, 'plan' | 'base' | 'isScenario'>> = ({ settings, plan, base, isScenario }) => {
  const update = useUpdateRetirementPlanMutation();
  const initial: InflationForm = { healthcare_extra_inflation_percent: String(settings.healthcare_extra_inflation_percent) };
  const { control, handleSubmit, reset, formState } = useForm<InflationForm>({ defaultValues: initial, resolver: zodResolver(inflationSchema) });
  useFormReset(reset, initial, [initial.healthcare_extra_inflation_percent]);
  const save = async (values: InflationForm) => {
    const next: RetirementPlanSettings = { ...settings, healthcare_extra_inflation_percent: Number(values.healthcare_extra_inflation_percent) };
    try {
      await update.mutateAsync({ uuid: plan.uuid, data: { settings: storedSettings(next, base, isScenario), if_updated_at: plan.updated_at } });
      toast.success('Healthcare inflation saved');
    } catch (err) {
      logger.error({ err }, 'Failed to save healthcare inflation');
      toast.error(apiErrorMessage(err, 'Couldn’t save it'));
    }
  };
  // A scenario's own rate: said, with Use base (the base plan's rate again).
  const changed = isScenario && 'healthcare_extra_inflation_percent' in plan.settings;
  const restoreBase = async () => {
    const rest = Object.fromEntries(Object.entries(plan.settings).filter(([key]) => key !== 'healthcare_extra_inflation_percent'));
    try {
      await update.mutateAsync({ uuid: plan.uuid, data: { settings: rest, if_updated_at: plan.updated_at } });
      toast.success('The base plan’s healthcare inflation again');
    } catch (err) {
      logger.error({ err }, 'Failed to reset a scenario’s healthcare inflation');
      toast.error(apiErrorMessage(err, 'Couldn’t change it'));
    }
  };
  return (
    <FormCard onSubmit={handleSubmit(save)} label="Healthcare inflation">
      {changed && (
        <Notice
          tone="warn"
          title="Changed in this scenario"
          actions={
            <Button type="button" size="2" variant="soft" onClick={() => void restoreBase()} loading={update.isPending}>
              Use base
            </Button>
          }
        >
          This scenario sets its own healthcare inflation. Use base follows the base plan’s again.
        </Notice>
      )}
      <FormSection heading="title" title="Healthcare inflation" description={`Premiums grow this much faster than prices in general (${settings.inflation_percent}% a year, on Assumptions).`}>
        <TextNumberField
          control={control}
          name="healthcare_extra_inflation_percent"
          id="healthcare-inflation"
          label="Above general inflation"
          unit="% / year"
          error={formState.errors.healthcare_extra_inflation_percent}
        />
      </FormSection>
      <FormActions>
        <Button type="submit" size="3" loading={formState.isSubmitting}>
          Save
        </Button>
      </FormActions>
    </FormCard>
  );
};

/**
 * Healthcare: the cover the plan buys each person, from the projection. The band (cover in the
 * first year of retirement, each adult's years before Medicare, all paid before Medicare, Medicare
 * a year), the adults' cover, the children's and dependents' (to an age, once no one works),
 * healthcare's inflation, the defaults' sources and what isn't modelled.
 */
const RetirementHealthcare: React.FC<RetirementTabProps> = ({ answer, plan, base, isScenario, projection, today, tabHref }) => {
  const put = usePutRetirementPlanPersonMutation();
  const [editing, setEditing] = useState<RetirementModelPerson | null>(null);
  const { model } = answer;
  const nameOf = (uuid: string) => model.people.find((p) => p.uuid === uuid)?.name ?? 'Someone';
  const adults = healthcareAdults(model);
  const children = healthcareChildren(model);
  const totals = coverTotals(projection);
  const first = firstRetiredCover(model, projection);
  const medicare = medicareYear(model, projection);
  const covered = adults.filter((p) => p.healthcare);
  const payers = [...totals.entries()].filter(([, t]) => t.pre65Cents > 0);
  const pre65Total = payers.reduce((sum, [, t]) => sum + t.pre65Cents, 0);
  const doubleCounted = answer.warnings.find((w) => w.code === 'HEALTHCARE_DOUBLE_COUNTED');
  const hsas = model.accounts.filter((a) => a.included && a.tax_treatment === 'hsa');
  const sourceOf = (uuid: string) => answer.people.find((p) => p.person_uuid === uuid)?.source ?? 'default';
  // What the adults pay now in premiums, from their paychecks: a column only when one of them was paid in the last three months.
  const paysNow = adults.some((p) => paycheckHintOf(answer, p.uuid)?.premiums);

  const addToPlan = async (person: RetirementModelPerson) => {
    try {
      await put.mutateAsync({ planUuid: plan.uuid, personUuid: person.uuid, data: sourceOf(person.uuid) === 'default' ? {} : { in_plan: true } });
      toast.success(`${person.name} added to the plan`);
    } catch (err) {
      logger.error({ err }, 'Failed to add a person to a plan');
      toast.error(retirementErrorText(err, 'Couldn’t add them').message);
    }
  };

  const firstRows: InfoCalcRow[] = first
    ? [...first.people.map((p) => ({ label: nameOf(p.person_uuid), value: dollars(p.monthlyCents) })), { label: `A month in ${first.year}`, value: dollars(first.monthlyCents), total: true }]
    : [];
  const yearsRows: InfoCalcRow[] = covered.map((p) => {
    const t = coverOf(totals, p.uuid);
    return { label: t.pre65From === null ? p.name : `${p.name}, ${t.pre65From} to ${t.pre65To ?? t.pre65From}`, value: monthsText(t.pre65Months) };
  });
  const yearsValue = covered.length === 0 ? 'No one covered' : covered.map((p) => monthsText(coverOf(totals, p.uuid).pre65Months)).join(' · ');

  const editButton = (person: RetirementModelPerson) => (
    <Button size="1" variant="ghost" color="gray" onClick={() => setEditing(person)} aria-label={`Edit ${person.name}’s healthcare`}>
      Edit
    </Button>
  );

  return (
    <PageStack roomy>
      <StatBand label="Healthcare at a glance">
        <Stat
          label={
            <Labelled text="First year of retirement">
              {first && (
                <InfoPopover label="About cover in the first year of retirement" title="Cover in the first year of retirement" rows={firstRows} foot="From the plan’s projection, in today’s dollars.">
                  What the plan pays for everyone’s cover a month in the first whole year of the household’s retirement: Marketplace premiums before 65, Medicare after, and the children’s cover.
                </InfoPopover>
              )}
            </Labelled>
          }
          value={first ? `${dollars(first.monthlyCents)} / mo` : 'None'}
          labelTone="gold"
          note={first ? `In ${first.year}, today’s dollars` : 'No years in the plan'}
        />
        <Stat
          label={
            <Labelled text="Years before Medicare">
              {covered.length > 0 && (
                <InfoPopover label="About the years before Medicare" title="Years before Medicare" rows={yearsRows} foot="Retiring later shortens them; change retirement ages on People.">
                  How long each adult the plan covers buys a Marketplace plan: from when their employer cover ends to the month they turn 65.
                </InfoPopover>
              )}
            </Labelled>
          }
          value={yearsValue}
          note={covered.length > 1 ? covered.map((p) => p.name).join(' · ') : (covered[0]?.name ?? 'Turn cover on below')}
        />
        <Stat
          label={
            <Labelled text="Before Medicare, in all">
              {payers.length > 0 && (
                <InfoPopover
                  label="About all paid before Medicare"
                  title="Before Medicare, in all"
                  rows={[...payers.map(([uuid, t]) => ({ label: `${nameOf(uuid)}, ${monthsText(t.pre65Months)}`, value: dollars(t.pre65Cents) })), { label: 'In all', value: dollars(pre65Total), total: true }]}
                  foot="From the plan’s projection, at healthcare’s inflation."
                >
                  Every Marketplace premium the plan pays, the adults’ before 65 and the children’s, added up in today’s dollars.
                </InfoPopover>
              )}
            </Labelled>
          }
          value={dollars(pre65Total)}
          note="Today’s dollars"
        />
        <Stat
          label={
            <Labelled text="Medicare, a year">
              {medicare && (
                <InfoPopover
                  label="About Medicare a year"
                  title="Medicare, a year"
                  rows={[...medicare.people.map((p) => ({ label: nameOf(p.person_uuid), value: dollars(p.cents) })), { label: `In ${medicare.year}`, value: dollars(medicare.cents), total: true }]}
                  foot="Each person’s figure is set below."
                >
                  Medicare for everyone the plan covers, in the first whole year they are all on it: Part B, Part D and a Medigap plan unless their own figure is set.
                </InfoPopover>
              )}
            </Labelled>
          }
          value={medicare ? `${dollars(medicare.cents)} / yr` : 'None'}
          note={medicare ? `From ${medicare.year}` : covered.length === 0 ? 'No one covered' : 'Not within the plan’s years'}
        />
      </StatBand>

      {doubleCounted && (
        <Notice
          tone="warn"
          title="Healthcare may be counted twice"
          actions={
            <Button asChild size="2" variant="soft">
              <RouterLink to={tabHref('spending')}>End it on Spending →</RouterLink>
            </Button>
          }
        >
          {doubleCounted.message}
        </Notice>
      )}
      {hsas.length > 0 && (
        <Text as="p" size="2" color="gray">
          {hsas.map((account, i) => (
            <React.Fragment key={account.uuid}>
              {i > 0 && ', '}
              <TextLink asChild>
                <RouterLink to={`/accounts/${account.uuid}`}>{account.name}</RouterLink>
              </TextLink>
            </React.Fragment>
          ))}{' '}
          {hsas.length === 1 ? 'is an HSA' : 'are HSAs'}: the plan pays medical costs from {hsas.length === 1 ? 'it' : 'them'} first, tax-free, Medicare’s Part B and D premiums among them (not a Marketplace or Medigap premium).
        </Text>
      )}

      <TableCard
        title="Adults"
        description={`Today’s dollars, a month. ${paysNow ? 'Premiums now: what their current jobs take for the paycheck categories that count as a health premium, a payday’s (the middle of the last three that took any) at how often those paydays come. ' : ''}A Marketplace plan from when work ends to 65, then Medicare for life.`}
        minWidth="880px"
        {...(adults.length === 0 ? { empty: <EmptyState bare compact level="none" title="No adults in the plan" description="Add them on People." /> } : {})}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Person</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Covered</Table.ColumnHeaderCell>
            {paysNow && <MoneyHeaderCell>Premiums now</MoneyHeaderCell>}
            <MoneyHeaderCell>Before 65</MoneyHeaderCell>
            <MoneyHeaderCell>Medicare</MoneyHeaderCell>
            <Table.ColumnHeaderCell>Years before Medicare</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Paid before Medicare</MoneyHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {adults.map((person) => {
            const lines = healthcareLines(person, today);
            const t = coverOf(totals, person.uuid);
            const premiums = paycheckHintOf(answer, person.uuid)?.premiums ?? null;
            return (
              <TableRow key={person.uuid} {...(lines ? {} : { className: 'opacity-70' })}>
                <Table.Cell>
                  <Text weight="medium">{person.name}</Text>
                  <Text as="div" color="gray" className={SMALL_TEXT}>
                    {RELATIONSHIP_LABELS[person.relationship]} · {ageOn(person.birth_date, today)}
                  </Text>
                </Table.Cell>
                <Table.Cell>{lines ? 'Yes' : <Badge color="gray">Covered another way</Badge>}</Table.Cell>
                {paysNow && (
                  <MoneyCell>
                    {premiums ? <Money amount={centsToAmount(premiums.monthly_cents)} /> : '—'}
                    {premiums &&
                      premiumsByCategory(premiums).map((part) => (
                        <Text key={part.uuid} as="div" color="gray" weight="regular" className={SMALL_TEXT}>
                          {part.text}
                        </Text>
                      ))}
                    {premiums && (
                      <Text as="div" color="gray" weight="regular" className={SMALL_TEXT}>
                        From paychecks, at their pay now
                      </Text>
                    )}
                  </MoneyCell>
                )}
                <MoneyCell>
                  {lines ? <Money amount={centsToAmount(lines.pre65Cents)} /> : '—'}
                  {lines?.pre65Default && (
                    <Text as="div" color="gray" weight="regular" className={SMALL_TEXT}>
                      National, at {ageOn(person.birth_date, today)}
                    </Text>
                  )}
                </MoneyCell>
                <MoneyCell>
                  {lines ? <Money amount={centsToAmount(lines.medicareCents)} /> : '—'}
                  {lines?.medicareDefault && (
                    <Text as="div" color="gray" weight="regular" className={SMALL_TEXT}>
                      National
                    </Text>
                  )}
                </MoneyCell>
                <Table.Cell>{lines ? monthsText(t.pre65Months) : '—'}</Table.Cell>
                <MoneyCell>{lines ? dollars(t.pre65Cents) : '—'}</MoneyCell>
                <ActionsCell>{editButton(person)}</ActionsCell>
              </TableRow>
            );
          })}
        </Table.Body>
      </TableCard>

      <TableCard
        title="Children and dependents"
        description={`Covered on the employer’s plan while an adult works; then a Marketplace premium to the age set (${DEFAULT_CHILD_COVER_UNTIL_AGE} if blank, the ACA’s limit). Today’s dollars, a month.`}
        minWidth="880px"
        {...(children.length === 0
          ? { empty: <EmptyState bare compact level="none" title="No children or dependents" description="Add them in Settings → Household people, as a child or a dependent, with their birth date." /> }
          : {})}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Person</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Covered</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Until age</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Premium</MoneyHeaderCell>
            <Table.ColumnHeaderCell>Years</Table.ColumnHeaderCell>
            <MoneyHeaderCell>The plan adds</MoneyHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {children.map((person) => {
            const age = ageOn(person.birth_date, today);
            const until = person.healthcare_cover_until_age ?? null;
            // Past the age the plan covers them to (an older dependent): the plan buys them nothing.
            const past = age >= (until ?? DEFAULT_CHILD_COVER_UNTIL_AGE);
            const cover = person.in_plan && !past ? (person.healthcare ?? null) : null;
            const t = coverOf(totals, person.uuid);
            return (
              <TableRow key={person.uuid} {...(cover ? {} : { className: 'opacity-70' })}>
                <Table.Cell>
                  <Text weight="medium">{person.name}</Text>
                  <Text as="div" color="gray" className={SMALL_TEXT}>
                    {RELATIONSHIP_LABELS[person.relationship]} · {age}
                  </Text>
                </Table.Cell>
                <Table.Cell>
                  {!person.in_plan ? (
                    <Badge color="gray">Not in the plan</Badge>
                  ) : past && person.healthcare ? (
                    <Badge color="gray">Past the age</Badge>
                  ) : cover ? (
                    'Yes'
                  ) : (
                    'No'
                  )}
                </Table.Cell>
                <Table.Cell>
                  {until ?? DEFAULT_CHILD_COVER_UNTIL_AGE}
                  {until === null && (
                    <Text as="div" color="gray" className={SMALL_TEXT}>
                      {DEFAULT_CHILD_COVER_UNTIL_AGE} if blank
                    </Text>
                  )}
                </Table.Cell>
                <MoneyCell>
                  {cover ? <Money amount={centsToAmount(cover.pre65_monthly_cents ?? defaultPre65MonthlyCents(age))} /> : '—'}
                  {cover && cover.pre65_monthly_cents === null && (
                    <Text as="div" color="gray" weight="regular" className={SMALL_TEXT}>
                      National, at {age}
                    </Text>
                  )}
                </MoneyCell>
                <Table.Cell>{cover ? monthsText(t.pre65Months) : '—'}</Table.Cell>
                <MoneyCell>{cover ? dollars(t.pre65Cents) : '—'}</MoneyCell>
                <ActionsCell>
                  {person.in_plan ? (
                    editButton(person)
                  ) : (
                    <Button size="1" variant="soft" onClick={() => void addToPlan(person)} disabled={put.isPending} aria-label={`Add ${person.name} to the plan`}>
                      Add to the plan
                    </Button>
                  )}
                </ActionsCell>
              </TableRow>
            );
          })}
        </Table.Body>
      </TableCard>

      <HealthcareInflationCard settings={model.settings} plan={plan} base={base} isScenario={isScenario} />

      <SectionCard title="Where the national figures come from" description={`As of ${mediumDate(RETIREMENT_HEALTHCARE_AS_OF)}. Medicare: Part B, Part D and Medigap Plan G, ${dollars(DEFAULT_MEDICARE_MONTHLY_CENTS)} a month.`} padded>
        <Flex direction="column" gap="3">
          <HealthcareSources />
          <Text as="p" size="2" color="gray">
            {HEALTHCARE_NOT_MODELLED}
          </Text>
        </Flex>
      </SectionCard>

      {editing && (
        <PlanPersonDialog
          part="healthcare"
          planName={plan.name}
          open
          onOpenChange={(open) => !open && setEditing(null)}
          person={editing}
          planUuid={plan.uuid}
          isScenario={isScenario}
          startDate={model.start_date}
          cashFlows={model.cash_flows}
          settings={model.settings}
          people={model.people}
          today={today}
        />
      )}
    </PageStack>
  );
};

export default RetirementHealthcare;
