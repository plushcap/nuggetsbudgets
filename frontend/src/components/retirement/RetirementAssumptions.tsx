import React, { useEffect, useLayoutEffect } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Button, Flex, Grid, Link as TextLink, Table, Text } from '@radix-ui/themes';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  RETIREMENT_FIGURES,
  RETIREMENT_RETURN_RISK,
  oldestFigureAsOf,
  RETIREMENT_RETURN_SETS,
  RETIREMENT_RETURN_SET_IDS,
  RETIREMENT_SPENDING_CURVES,
  RETIREMENT_TAX_AS_OF,
  RETIREMENT_TAX_MODES,
  RETIREMENT_TAX_NOT_MODELLED,
  RETIREMENT_TAX_SOURCES,
  FEDERAL_FIXED_AMOUNTS,
  FEDERAL_TAX_TABLES,
  formatMoney,
  PAYROLL_TAX,
  RETIREMENT_WITHDRAWAL_ORDERS,
  SIMULATION_PATHS_MAX,
  SIMULATION_PATHS_MIN,
  SIMULATION_SEED_MAX,
  SIMULATION_TARGET_MAX,
  SIMULATION_TARGET_MIN,
  mergeRetirementSettings,
  retirementPlanSettingsPatchSchema,
  type RetirementPlanSettings,
  type RetirementPlanSettingsPatch,
} from '@nuggets/shared';
import FormCard from '../FormCard';
import FormSection, { ToggleField } from '../FormSection';
import FormActions from '../FormActions';
import SectionCard from '../SectionCard';
import Notice from '../Notice';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import { useUpdateRetirementPlanMutation } from '../../hooks/queries/retirement';
import { createRetirementAssumptionsForm, type RetirementAssumptionsFormData } from '../../types/forms';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { readStoredJson, writeStored } from '../../utils/storage';
import { AmountField, SelectField, TextNumberField, amountValue, choicesOf, numberText } from './formParts';
import { SPENDING_CURVE_LABELS, TAX_MODE_LABELS, WITHDRAWAL_ORDER_LABELS, mediumDate, percentText, returnSetLabel } from './retirementText';
import type { RetirementTabProps } from './types';

const rate = (label: string) => numberText(label, 0, 100, { decimals: 3 });
const signed = (label: string, min: number, max: number) => numberText(label, min, max, { decimals: 3 });
const wholeAge = (label: string) => numberText(label, 50, 120, { decimals: 0 });

const assumptionsSchema = z
  .object({
    inflation_percent: signed('Inflation', -5, 20),
    healthcare_extra_inflation_percent: signed('Healthcare', -10, 20),
    education_extra_inflation_percent: signed('Education', -10, 20),
    return_set: z.enum(RETIREMENT_RETURN_SET_IDS),
    custom_returns: z.object({ stock_percent: signed('Stock', -50, 50), bond_percent: signed('Bonds', -50, 50), cash_percent: signed('Cash', -50, 50) }),
    withdrawal_order: z.enum(RETIREMENT_WITHDRAWAL_ORDERS),
    tax_mode: z.enum(RETIREMENT_TAX_MODES),
    state_tax_percent: numberText('State tax', 0, 20, { decimals: 3 }),
    taxable_gains_share_percent: numberText('Gains share', 0, 100, { decimals: 3 }),
    effective_tax_percent: z.object({
      traditional: rate('Traditional'),
      taxable: rate('Taxable'),
      roth: rate('Roth'),
      hsa: rate('HSA'),
      '529': rate('529'),
      cash: rate('Cash'),
      pension: rate('Pension'),
      salary: rate('Salary'),
      social_security: rate('Social Security'),
    }),
    social_security_enabled: z.boolean(),
    ss_cut: z.object({ enabled: z.boolean(), from_year: numberText('From year', 2000, 2200, { decimals: 0 }), percent: rate('Cut') }),
    spending_curve: z.enum(RETIREMENT_SPENDING_CURVES),
    phases: z.object({
      slow_go_age: wholeAge('Slow-go age'),
      slow_go_percent: signed('Slow-go change', -100, 100),
      no_go_age: wholeAge('No-go age'),
      no_go_percent: signed('No-go change', -100, 100),
    }),
    min_ending_balance: amountValue('Ending balance', { optional: true }),
    simulation: z.object({
      paths: numberText('Paths', SIMULATION_PATHS_MIN, SIMULATION_PATHS_MAX, { decimals: 0 }),
      seed: numberText('Seed', 1, SIMULATION_SEED_MAX, { decimals: 0 }),
      target_success_percent: numberText('Confidence', SIMULATION_TARGET_MIN, SIMULATION_TARGET_MAX, { decimals: 2 }),
    }),
    survivor_spending_percent: numberText('Survivor spending', 0, 100, { decimals: 3 }),
  })
  .refine((v) => Number(v.phases.slow_go_age) < Number(v.phases.no_go_age), { message: 'The slow-go age comes before the no-go age', path: ['phases', 'no_go_age'] });

/** The form's values as a whole settings document. */
function settingsOf(form: RetirementAssumptionsFormData): RetirementPlanSettings {
  const n = (text: string) => Number(text);
  const map = <K extends string>(record: Record<K, string>) => Object.fromEntries(Object.entries(record).map(([k, v]) => [k, n(v as string)])) as Record<K, number>;
  return {
    inflation_percent: n(form.inflation_percent),
    healthcare_extra_inflation_percent: n(form.healthcare_extra_inflation_percent),
    education_extra_inflation_percent: n(form.education_extra_inflation_percent),
    return_set: form.return_set,
    custom_returns: map(form.custom_returns),
    withdrawal_order: form.withdrawal_order,
    tax_mode: form.tax_mode,
    state_tax_percent: n(form.state_tax_percent),
    taxable_gains_share_percent: n(form.taxable_gains_share_percent),
    effective_tax_percent: map(form.effective_tax_percent),
    social_security_enabled: form.social_security_enabled,
    ss_cut: { enabled: form.ss_cut.enabled, from_year: n(form.ss_cut.from_year), percent: n(form.ss_cut.percent) },
    spending_curve: form.spending_curve,
    phases: map(form.phases),
    target: { min_ending_balance: (form.min_ending_balance ?? 0).toFixed(2) },
    simulation: map(form.simulation),
    survivor_spending_percent: n(form.survivor_spending_percent),
  };
}

/** What a scenario's settings change from the base's: only the values that differ, one object deep. */
export function settingsPatch(base: RetirementPlanSettings, next: RetirementPlanSettings): RetirementPlanSettingsPatch {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(next) as (keyof RetirementPlanSettings)[]) {
    const a = base[key];
    const b = next[key];
    if (typeof b === 'object' && b !== null) {
      const inner: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(b)) if ((a as Record<string, unknown>)[k] !== v) inner[k] = v;
      if (Object.keys(inner).length > 0) patch[key] = inner;
    } else if (a !== b) patch[key] = b;
  }
  return patch as RetirementPlanSettingsPatch;
}

/** The base plan's effective settings, from its stored document. */
const baseSettingsOf = (stored: Record<string, unknown>): RetirementPlanSettings => {
  const parsed = retirementPlanSettingsPatchSchema.safeParse(stored);
  return mergeRetirementSettings(DEFAULT_RETIREMENT_SETTINGS, parsed.success ? parsed.data : {});
};

const TAX_FIELDS: { key: keyof RetirementAssumptionsFormData['effective_tax_percent']; label: string }[] = [
  { key: 'salary', label: 'Salary' },
  { key: 'social_security', label: 'Social Security' },
  { key: 'traditional', label: 'Traditional withdrawals' },
  { key: 'taxable', label: 'Taxable withdrawals' },
  { key: 'pension', label: 'Pension' },
  { key: 'roth', label: 'Roth' },
  { key: 'hsa', label: 'HSA' },
  { key: '529', label: '529' },
  { key: 'cash', label: 'Cash' },
];

/** How the projection works, in a few sentences (the engine's own notes, retirementEngine.ts). */
export const MethodNotes: React.FC = () => (
  <Flex direction="column" gap="2">
    <Text as="p" size="2">
      The plan steps through each calendar year, from this year (only the months left of it) to the year the last person reaches their planning age. Everything is in today’s dollars: returns are real (after inflation and fund fees), general spending stays level, and healthcare and education grow by their extra inflation.
    </Text>
    <Text as="p" size="2">
      Each year: salaries until retirement, Social Security from the claim age (cut from the trust fund’s year if that’s on), and the other income; then spending (each budget item by its fate, and the cash flows); contributions while the owner works, within the IRS limits and their wages; and taxes. A surplus pays off any account below zero first, then is saved in the first taxable account (else the first cash account; with neither, it is kept as unallocated savings at the cash return, and the Overview says so); a shortfall is withdrawn in the withdrawal order, grossed up for its tax. Then the accounts grow.
    </Text>
    <Text as="p" size="2">
      Taxes, with the federal brackets (the default): each year’s federal income tax on wages (less pre-tax contributions), taxable pensions and other income, traditional withdrawals and the taxable part of Social Security, after the standard deduction (more at 65, and the senior deduction for 2025 to 2028); long-term gains on taxable-account withdrawals stacked on top at 0, 15 and 20%; the 3.8% net investment income tax; payroll tax on wages; and the state rate on federal taxable income. A married couple files jointly while both live, the survivor single (an unmarried couple files two single returns). Required minimum distributions come out of traditional money from 72 (born before 1951), 73 (born 1951–1959) or 75 (born 1960 or later), by the Uniform Lifetime Table, and what isn’t spent is saved after its tax. A part first year is taxed as its share of a whole year at the same pace, but a one-off sum is taxed whole. Payroll tax is on each person’s wages and part-time pay less their HSA contributions; an employer’s Roth match is taxed as income. The withdrawal is solved so that what is left after its tax covers the need. With flat rates instead, each kind of income and withdrawal is taxed at its own rate, and there are no required distributions.
    </Text>
    <Text as="p" size="2">
      The plan holds when no year is short and the ending balance meets the target. The earliest retirement is searched month by month; the spending supported scales optional spending (or, if essential spending alone fails, all of it) until the plan only just holds.
    </Text>
    <Text as="p" size="2">
      Each person dies at the end of the year they reach their planning age (or the age a scenario sets). A married couple’s Social Security has the spousal top-up, up to half the other’s benefit at full retirement age, from the later of the two claims; after a death the survivor keeps the larger of the two benefits (the survivor benefit taken at their own claim, or at the death if they have claimed). From the year after a death, spending drops to the survivor share, pensions go on at their survivor share, part-time work stops, and the accounts pass to the survivor: a spouse rolls traditional money over, while an unmarried partner draws it out evenly over ten years. The plan ends with the last adult.
    </Text>
    <Text as="p" color="gray" className={SMALL_TEXT}>
      Market ups and downs are simulated separately, on the Overview: the same plan over many random market paths (Market ups and downs).
    </Text>
    <Text as="p" color="gray" className={SMALL_TEXT}>
      Healthcare after work is a spending line of its own for each adult (a Marketplace premium before 65, then Medicare; People tab). Traditional money taken before 59½ owes the 10% early-withdrawal tax (not a workplace plan left at 55 or later, nor a 457(b)); Roth withdrawals follow the account’s recorded Roth basis (its page records it): an IRA’s contributions first, then conversions, then earnings; a 401(k)’s pro rata; with no basis recorded, all of it counts as contributions. Not modeled yet: 72(t) payments and Roth ladders, Social Security for an unmarried partner, divorced spouses or children, and claiming strategies such as taking a survivor benefit early and one’s own at 70. {RETIREMENT_TAX_NOT_MODELLED}
    </Text>
  </Flex>
);

/** A statutory figure: US dollars by law, whatever the ledger's currency. */
const dollars = (amount: number): string => formatMoney(amount, { currency: 'USD', locale: 'en-US', wholeUnits: true });

/** The federal brackets and the other tax figures, with their as-of date and sources. */
export const TaxTablesCard: React.FC = () => {
  const f = FEDERAL_FIXED_AMOUNTS;
  const last = FEDERAL_TAX_TABLES[FEDERAL_TAX_TABLES.length - 1];
  return (
    <SectionCard title="Federal taxes" description="The federal tax mode’s figures, nominal, by tax year" padded>
      <Flex direction="column" gap="4">
        {FEDERAL_TAX_TABLES.map((table) => (
          <Flex key={table.year} direction="column" gap="2">
            <Text size="2" weight="medium">
              {table.year}
            </Text>
            <Table.Root size="1" aria-label={`${table.year} federal brackets`}>
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Rate</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="end">Joint, from</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="end">Single, from</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {table.brackets.married.map(([from, rate], i) => (
                  <Table.Row key={rate}>
                    <Table.RowHeaderCell>{rate}%</Table.RowHeaderCell>
                    <Table.Cell justify="end">{dollars(from)}</Table.Cell>
                    <Table.Cell justify="end">{dollars(table.brackets.single[i]?.[0] ?? 0)}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
            <Text color="gray" className={SMALL_TEXT}>
              Standard deduction {dollars(table.standard_deduction.married)} joint, {dollars(table.standard_deduction.single)} single; at 65 or older, {dollars(table.additional_65.married)} more for each spouse, {dollars(table.additional_65.single)} single. Long-term gains 0% to {dollars(table.capital_gains.married.zero_max)} joint ({dollars(table.capital_gains.single.zero_max)} single), 15% to {dollars(table.capital_gains.married.fifteen_max)} ({dollars(table.capital_gains.single.fifteen_max)}), then 20%.{' '}
              <TextLink href={table.source.url} target="_blank" rel="noopener noreferrer">
                {table.source.label}
              </TextLink>
            </Text>
          </Flex>
        ))}
        <Text size="2">
          After {last?.year ?? ''} the brackets, deductions and breakpoints hold in today’s dollars (they rise with inflation). Fixed in law, so worth less each year: the Social Security thresholds ({dollars(f.social_security.single[0])} and {dollars(f.social_security.single[1])} single, {dollars(f.social_security.married[0])} and {dollars(f.social_security.married[1])} joint), the net investment income tax’s {f.niit.rate_percent}% over {dollars(f.niit.threshold.single)} ({dollars(f.niit.threshold.married)} joint), and the senior deduction of {dollars(f.senior_deduction.amount)} for each person 65 or older in {f.senior_deduction.first_year} to {f.senior_deduction.last_year}, less {f.senior_deduction.phase_out_percent}% of income over {dollars(f.senior_deduction.threshold.single)} ({dollars(f.senior_deduction.threshold.married)} joint). Payroll tax: {PAYROLL_TAX.social_security_percent}% to {dollars(PAYROLL_TAX.wage_base)} of wages and {PAYROLL_TAX.medicare_percent}% on all, {f.additional_medicare.rate_percent}% more over {dollars(f.additional_medicare.threshold.single)} ({dollars(f.additional_medicare.threshold.married)} joint).
        </Text>
        <Flex direction="column" gap="3" m="0" p="0" asChild>
          <ul className="list-none" aria-label="Tax sources">
            {RETIREMENT_TAX_SOURCES.map((source) => (
              <li key={source.url}>
                <Flex direction="column" gap="1">
                  <TextLink href={source.url} target="_blank" rel="noopener noreferrer" weight="medium">
                    {source.label}
                  </TextLink>
                  <Text color="gray" className={SMALL_TEXT}>
                    {source.note}
                  </Text>
                </Flex>
              </li>
            ))}
          </ul>
        </Flex>
        <Text color="gray" className={SMALL_TEXT}>
          As of {mediumDate(RETIREMENT_TAX_AS_OF)}. {RETIREMENT_TAX_NOT_MODELLED}
        </Text>
      </Flex>
    </SectionCard>
  );
};

/** Where a plan's unsaved Assumptions edits are kept for the tab's session (session storage): one draft a plan. */
const draftKey = (planUuid: string): string => `retirement.assumptionsDraft.${planUuid}`;

/**
 * Assumptions: the plan's settings, the return sets with their sources, the method and the
 * disclosure. Edits not saved yet are kept as the plan's draft while the page moves to another tab
 * or plan (the tab's form unmounts), and are there again on coming back, until saved or discarded.
 */
const RetirementAssumptions: React.FC<RetirementTabProps> = ({ answer, plan, base, isScenario }) => {
  const update = useUpdateRetirementPlanMutation();
  const effective = answer.model.settings;
  const initial = createRetirementAssumptionsForm(effective);
  const initialJson = JSON.stringify(initial);
  const key = draftKey(plan.uuid);
  const { control, handleSubmit, reset, formState, setValue } = useForm<RetirementAssumptionsFormData>({
    defaultValues: initial,
    resolver: zodResolver(assumptionsSchema) as never,
  });
  // The plan's figures, and over them its draft if it has one (still dirty against the figures).
  useLayoutEffect(() => {
    const draft = readStoredJson<RetirementAssumptionsFormData | null>('session', key, null);
    const figures = JSON.parse(initialJson) as RetirementAssumptionsFormData;
    reset(figures);
    if (draft) reset(draft, { keepDefaultValues: true });
  }, [key, initialJson, reset]);
  // What the form holds is the plan's draft; back at its figures, there is none. (A render between
  // a plan's change and its restore above may write a value the next render puts right.)
  const valuesJson = JSON.stringify(useWatch({ control }));
  useEffect(() => {
    writeStored('session', key, valuesJson === initialJson ? null : valuesJson);
  }, [key, valuesJson, initialJson]);
  const discard = () => {
    writeStored('session', key, null);
    reset(initial);
  };
  const [returnSet, curve, cutEnabled, taxMode, ssEnabled] = useWatch({ control, name: ['return_set', 'spending_curve', 'ss_cut.enabled', 'tax_mode', 'social_security_enabled'] });
  const { errors } = formState;
  const scenarioChanges = isScenario ? Object.keys(plan.settings).length : 0;

  const save = async (values: RetirementAssumptionsFormData) => {
    const next = settingsOf(values);
    const settings = isScenario ? settingsPatch(baseSettingsOf(base.settings), next) : next;
    try {
      // As of the plan read: a save of someone else's since is refused (STALE_WRITE), not overwritten.
      await update.mutateAsync({ uuid: plan.uuid, data: { settings, if_updated_at: plan.updated_at } });
      writeStored('session', key, null);
      toast.success('Assumptions saved');
    } catch (err) {
      logger.error({ err }, 'Failed to save retirement assumptions');
      toast.error(apiErrorMessage(err, 'Couldn’t save the assumptions'));
    }
  };

  const restoreBase = async () => {
    try {
      await update.mutateAsync({ uuid: plan.uuid, data: { settings: {}, if_updated_at: plan.updated_at } });
      toast.success('The base plan’s assumptions again');
    } catch (err) {
      logger.error({ err }, 'Failed to reset scenario assumptions');
      toast.error(apiErrorMessage(err, 'Couldn’t change them'));
    }
  };

  const id = (name: string) => `assumption-${name}`;
  return (
    <Grid columns={{ initial: '1', lg: '3' }} gap="5" align="start">
      <Flex direction="column" gap="4" gridColumn={{ lg: 'span 2' }}>
        {scenarioChanges > 0 && (
          <Notice
            tone="warn"
            title="Changed in this scenario"
            actions={
              <Button size="2" variant="soft" onClick={() => void restoreBase()} loading={update.isPending}>
                Use base
              </Button>
            }
          >
            This scenario changes {scenarioChanges} of the base plan’s assumptions. The rest follow the base plan.
          </Notice>
        )}
        <FormCard onSubmit={handleSubmit(save)} label="Assumptions">
          <FormSection title="Inflation" columns={2}>
            <TextNumberField control={control} name="inflation_percent" id={id('inflation')} label="General inflation" unit="% a year" error={errors.inflation_percent} />
            <TextNumberField control={control} name="healthcare_extra_inflation_percent" id={id('healthcare')} label="Healthcare, above it" unit="% a year" error={errors.healthcare_extra_inflation_percent} />
            <TextNumberField control={control} name="education_extra_inflation_percent" id={id('education')} label="Education, above it" unit="% a year" error={errors.education_extra_inflation_percent} />
          </FormSection>
          <FormSection title="Returns" description="Nominal, before fees; the plan takes off inflation and each account’s fund fees.">
            <SelectField
              control={control}
              name="return_set"
              id={id('return-set')}
              label="Return set"
              choices={RETIREMENT_RETURN_SET_IDS.map((set) => ({ value: set, label: returnSetLabel(set) }))}
              hint={returnSet === 'custom' ? 'Your own figures, below.' : `${returnSetLabel(returnSet)}. ${RETIREMENT_RETURN_SETS[returnSet].source_note}`}
            />
            {returnSet === 'custom' && (
              <Grid columns="3" gap="3">
                <TextNumberField control={control} name="custom_returns.stock_percent" id={id('stock')} label="Stock" unit="%" error={errors.custom_returns?.stock_percent} />
                <TextNumberField control={control} name="custom_returns.bond_percent" id={id('bond')} label="Bonds" unit="%" error={errors.custom_returns?.bond_percent} />
                <TextNumberField control={control} name="custom_returns.cash_percent" id={id('cash')} label="Cash" unit="%" error={errors.custom_returns?.cash_percent} />
              </Grid>
            )}
          </FormSection>
          {/* One column: the order on its own row, then the rates in a grid of their own, so no cell stands empty. */}
          <FormSection
            title="Withdrawals and taxes"
            description={
              taxMode === 'federal'
                ? 'The federal income tax by its brackets each year, with required minimum distributions, and a flat state rate. The brackets are in the Federal taxes card.'
                : 'Flat effective rates: the share of each that goes to tax, not the top bracket. No required distributions.'
            }
            columns={1}
          >
            <SelectField control={control} name="withdrawal_order" id={id('order')} label="Withdrawal order" choices={choicesOf(WITHDRAWAL_ORDER_LABELS)} />
            <SelectField control={control} name="tax_mode" id={id('tax-mode')} label="Taxes" choices={choicesOf(TAX_MODE_LABELS)} />
            {taxMode === 'federal' && (
              <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3">
                <TextNumberField
                  control={control}
                  name="state_tax_percent"
                  id={id('state-tax')}
                  label="State income tax"
                  unit="% of federal taxable income"
                  hint="A flat rate; 0 for a state without an income tax."
                  error={errors.state_tax_percent}
                />
                <TextNumberField
                  control={control}
                  name="taxable_gains_share_percent"
                  id={id('gains-share')}
                  label="Gains in taxable withdrawals"
                  unit="%"
                  hint="The long-term gains share of what is taken from a taxable account. An account with priced holdings uses its own unrealized gain instead."
                  error={errors.taxable_gains_share_percent}
                />
              </Grid>
            )}
            {taxMode === 'flat' && (
            <Grid columns={{ initial: '2', sm: '3' }} gapX="4" gapY="3">
              {TAX_FIELDS.map((field) => (
                <TextNumberField
                  key={field.key}
                  control={control}
                  name={`effective_tax_percent.${field.key}`}
                  id={id(`tax-${field.key}`)}
                  label={field.label}
                  unit="%"
                  error={errors.effective_tax_percent?.[field.key]}
                />
              ))}
            </Grid>
            )}
          </FormSection>
          <FormSection title="Social Security">
            <ToggleField
              label="Pay Social Security"
              hint={
                ssEnabled
                  ? 'The plan pays each person’s benefit by US Social Security rules. A household outside the US system turns this off.'
                  : 'Off: the plan pays no Social Security to anyone, whatever the People tab says. For a household outside the US system.'
              }
              checked={ssEnabled}
              onCheckedChange={(checked) => setValue('social_security_enabled', checked, { shouldDirty: true })}
            />
            {ssEnabled && (
              <ToggleField
                label="Allow for the trust fund running short"
                hint="The trustees project the fund can pay about 78% of benefits from the early 2030s unless the law changes."
                checked={cutEnabled}
                onCheckedChange={(checked) => setValue('ss_cut.enabled', checked, { shouldDirty: true })}
              />
            )}
            {ssEnabled && cutEnabled && (
              <Grid columns="2" gap="3">
                <TextNumberField control={control} name="ss_cut.from_year" id={id('cut-year')} label="From" unit="year" error={errors.ss_cut?.from_year} />
                <TextNumberField control={control} name="ss_cut.percent" id={id('cut-percent')} label="Benefits cut by" unit="%" error={errors.ss_cut?.percent} />
              </Grid>
            )}
          </FormSection>
          <FormSection title="Spending in retirement">
            <SelectField control={control} name="spending_curve" id={id('curve')} label="Spending curve" choices={choicesOf(SPENDING_CURVE_LABELS)} hint="For the budget items marked to follow it." />
            {curve === 'phases' && (
              <Grid columns={{ initial: '2', sm: '4' }} gap="3">
                <TextNumberField control={control} name="phases.slow_go_age" id={id('slow-age')} label="Slow-go from age" error={errors.phases?.slow_go_age} />
                <TextNumberField control={control} name="phases.slow_go_percent" id={id('slow-percent')} label="Spending" unit="%" error={errors.phases?.slow_go_percent} />
                <TextNumberField control={control} name="phases.no_go_age" id={id('no-age')} label="No-go from age" error={errors.phases?.no_go_age} />
                <TextNumberField control={control} name="phases.no_go_percent" id={id('no-percent')} label="Spending" unit="%" error={errors.phases?.no_go_percent} />
              </Grid>
            )}
            <AmountField
              control={control}
              name="min_ending_balance"
              id={id('target')}
              label="Leave at least"
              hint="The plan holds only if this much is left at the end, in today’s dollars: a legacy or a cushion. Empty for nothing."
              error={errors.min_ending_balance}
            />
            <TextNumberField
              control={control}
              name="survivor_spending_percent"
              id={id('survivor-spending')}
              label="After a death, spending is"
              unit="% of before"
              hint="From the year after someone in the plan dies, while someone lives on: the household’s budget items and expense cash flows at this share. 75% is a common rule of thumb."
              error={errors.survivor_spending_percent}
            />
          </FormSection>
          <FormSection
            title="Market simulation"
            description="The Overview’s market ups and downs: how many random market paths, the seed they are drawn from (the same seed gives the same run), and the confidence the spending supported is solved for."
            columns={2}
          >
            <TextNumberField control={control} name="simulation.paths" id={id('paths')} label="Paths" hint={`${SIMULATION_PATHS_MIN} to ${SIMULATION_PATHS_MAX.toLocaleString('en-US')}`} error={errors.simulation?.paths} />
            <TextNumberField control={control} name="simulation.target_success_percent" id={id('confidence')} label="Confidence" unit="% of markets" error={errors.simulation?.target_success_percent} />
            <TextNumberField control={control} name="simulation.seed" id={id('seed')} label="Seed" error={errors.simulation?.seed} />
          </FormSection>
          {formState.isDirty && (
            <Text as="p" color="gray" className={SMALL_TEXT} role="status">
              Unsaved changes kept: they stay here while you look at other tabs or plans, until you save or discard them.
            </Text>
          )}
          <FormActions>
            <Button type="button" size="3" variant="soft" color="gray" onClick={discard} disabled={!formState.isDirty}>
              Discard changes
            </Button>
            <Button type="submit" size="3" loading={formState.isSubmitting}>
              Save assumptions
            </Button>
          </FormActions>
        </FormCard>
      </Flex>
      <PageStack>
        {/* The figures under each set's name, so the name and its source note keep the card's width. */}
        <SectionCard title="Return sets" description="Nominal returns a year, before fees" padded>
          <Flex direction="column" gap="4" m="0" p="0" asChild>
            <ul className="list-none" aria-label="Return sets">
              {Object.entries(RETIREMENT_RETURN_SETS).map(([key, set]) => (
                <li key={key}>
                  <Flex direction="column" gap="1">
                    <TextLink href={set.source_url} target="_blank" rel="noopener noreferrer" weight="medium">
                      {set.label}
                    </TextLink>
                    <Text size="2">
                      Stock {percentText(set.stock_percent)} · Bonds {percentText(set.bond_percent)} · Cash {percentText(set.cash_percent)}
                    </Text>
                    <Text color="gray" className={SMALL_TEXT}>
                      As of {mediumDate(set.as_of)}. {set.source_note}
                    </Text>
                  </Flex>
                </li>
              ))}
            </ul>
          </Flex>
        </SectionCard>
        <SectionCard title="Market risk" description="Used with every return set, by the market simulation" padded>
          <Flex direction="column" gap="3">
            <Text size="2">
              Volatility a year: stock {percentText(RETIREMENT_RETURN_RISK.volatility_percent.stock)} · bonds {percentText(RETIREMENT_RETURN_RISK.volatility_percent.bond)} · cash{' '}
              {percentText(RETIREMENT_RETURN_RISK.volatility_percent.cash)}
            </Text>
            <Text size="2">
              Correlation: stock and bonds {RETIREMENT_RETURN_RISK.correlation.stock_bond} · stock and cash {RETIREMENT_RETURN_RISK.correlation.stock_cash} · bonds and cash{' '}
              {RETIREMENT_RETURN_RISK.correlation.bond_cash}
            </Text>
            <Flex direction="column" gap="3" m="0" p="0" asChild>
              <ul className="list-none" aria-label="Market risk sources">
                {RETIREMENT_RETURN_RISK.sources.map((source) => (
                  <li key={source.url}>
                    <Flex direction="column" gap="1">
                      <TextLink href={source.url} target="_blank" rel="noopener noreferrer" weight="medium">
                        {source.label}
                      </TextLink>
                      <Text color="gray" className={SMALL_TEXT}>
                        {source.note}
                      </Text>
                    </Flex>
                  </li>
                ))}
              </ul>
            </Flex>
            <Text color="gray" className={SMALL_TEXT}>
              As of {mediumDate(RETIREMENT_RETURN_RISK.as_of)}. Returns are drawn lognormal, a year at a time, with each class’s median at the return set’s figure; an account with a mix is kept at its mix each year, so its median grows a little faster than at steady returns. Inflation stays at the rate above.
            </Text>
          </Flex>
        </SectionCard>
        <TaxTablesCard />
        <FiguresCard />
        <SectionCard title="Method" padded>
          <MethodNotes />
        </SectionCard>
      </PageStack>
    </Grid>
  );
};

/**
 * Every figure the planner ships (RETIREMENT_FIGURES): what it is, the day it is as of and its
 * sources, under "Figures as of" the oldest of them. They are updated by hand each year.
 */
export const FiguresCard: React.FC = () => (
  <SectionCard title={`Figures as of ${mediumDate(oldestFigureAsOf())}`} description="The built-in figures the plan uses, each with its date and source, updated each year" padded>
    <Flex direction="column" gap="3" m="0" p="0" asChild>
      <ul className="list-none" aria-label="Built-in figures">
        {RETIREMENT_FIGURES.map((figure) => (
          <li key={figure.id}>
            <Flex direction="column" gap="1">
              <Text size="2" weight="medium">
                {figure.label}
              </Text>
              <Text color="gray" className={SMALL_TEXT}>
                As of {mediumDate(figure.as_of)}.{' '}
                {figure.sources.map((source, i) => (
                  <React.Fragment key={source.url}>
                    {i > 0 && ' · '}
                    <TextLink href={source.url} target="_blank" rel="noopener noreferrer">
                      {source.label}
                    </TextLink>
                  </React.Fragment>
                ))}
              </Text>
            </Flex>
          </li>
        ))}
      </ul>
    </Flex>
  </SectionCard>
);

export default RetirementAssumptions;
