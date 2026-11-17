import React, { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Badge, Button, Dialog, Flex, Grid, Link as TextLink, Table, Text } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router-dom';
import {
  RETIREMENT_LIMITS,
  EMPLOYER_CONTRIBUTION_TREATMENTS,
  TAX_TREATMENTS,
  type Account,
  type RetirementAccountSettingsBody,
  type RetirementModelAccount,
  type RetirementModelAccountMeta,
  type TaxSplit,
  type TaxTreatment,
} from '@nuggets/shared';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import FormActions from '../FormActions';
import FormSection, { ToggleField } from '../FormSection';
import SettingsCheckField from '../SettingsCheckField';
import Notice from '../Notice';
import { Money } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import { useFormReset } from '../../hooks/useFormReset';
import { useAccountsQuery } from '../../hooks/queries/accounts';
import {
  useDeleteRetirementAccountSettingsMutation,
  usePutRetirementAccountSettingsMutation,
  useUpdateAccountRetirementFactsMutation,
  type AccountRetirementFacts,
} from '../../hooks/queries/retirement';
import { createDefaultRetirementAccountForm, type RetirementAccountFormData } from '../../types/forms';
import { centsToAmount } from '../../utils/currency';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { listed } from '../investments/reportFigures';
import ScenarioChange from './ScenarioChange';
import { bodyToSend } from './scenarioBody';
import { AssetMixEditor, mixForm, mixFormEmpty, mixFormProblem, mixOf } from './AssetMixEditor';
import { TaxSplitEditor, splitForm, splitFormFromFractions, splitFormProblem, splitOf } from './TaxSplitEditor';
import { AmountField, DateField, SelectField, TextNumberField, amountText, amountValue, choicesOf, numberText, personChoices } from './formParts';
import { HOLDINGS_STALE_DAYS, SPLIT_STALE_DAYS, TREATMENT_LABELS, TREATMENT_SHORT, ageOfDay, mediumDate, percentText } from './retirementText';
import type { RetirementTabProps } from './types';

/** Where recording a buy (which makes a tax lot) is. */
export const RECORD_BUY_PATH = '/investments/buy';

/**
 * A taxable account's gains share as the plan's tax reads it: from its open lots (their gain over
 * their value) when it has priced ones, else the plan's default share, with a link to add lots.
 * Nothing for an account with no taxable money.
 */
export const GainsShareNote: React.FC<{ model: RetirementModelAccount | undefined; defaultPercent: number }> = ({ model, defaultPercent }) => {
  if (!model || !(model.tax_treatment === 'taxable' || (model.tax_treatment === 'mixed' && (model.tax_split?.taxable ?? 0) > 0))) return null;
  if (model.gains_fraction !== null) {
    return (
      <Text as="div" color="gray" className={SMALL_TEXT}>
        Gains {percentText(Math.round(model.gains_fraction * 1000) / 10)} of a withdrawal: from its lots
      </Text>
    );
  }
  return (
    <Text as="div" color="gray" className={SMALL_TEXT}>
      Gains {percentText(defaultPercent)} of a withdrawal: the plan’s default (no lots).{' '}
      <TextLink asChild>
        <RouterLink to={RECORD_BUY_PATH}>Add its lots</RouterLink>
      </TextLink>
    </Text>
  );
};

const splitShape = z.record(z.string(), z.string());

const accountSchema = z
  .object({
  tax_treatment: z.enum(['unset', ...TAX_TREATMENTS]),
  owner_person: z.string(),
  tax_split: splitShape,
  tax_split_as_of: z.string(),
  asset_mix: z.object({ stock: z.string(), bond: z.string(), cash: z.string() }),
  asset_mix_as_of: z.string(),
  use_look_through: z.boolean(),
  included: z.boolean(),
  contribution_kind: z.enum(['amount', 'percent']),
  annual_contribution: amountValue('Your contribution', { optional: true }),
  contribution_percent: numberText('Your contribution', 0, 100, { decimals: 2, optional: true }),
  annual_employer_contribution: amountValue('Employer contribution', { optional: true }),
  employer_match_percent: numberText('Match', 0, 200, { decimals: 2, optional: true }),
  employer_match_limit_percent: numberText('Up to', 0, 100, { decimals: 2, optional: true }),
  contribution_same_as_balance: z.boolean(),
  contribution_split: splitShape,
  employer_contribution_treatment: z.enum(EMPLOYER_CONTRIBUTION_TREATMENTS),
  expected_return_percent: numberText('Expected return', -50, 50, { decimals: 3, optional: true }),
  contributions_as_of: z.string(),
  })
  .refine((v) => v.contribution_kind === 'amount' || v.contribution_percent.trim() !== '', { message: 'Give the percent of salary, or choose an amount a year', path: ['contribution_percent'] })
  // A match is both figures or neither: "50% of contributions up to 6% of salary".
  .refine((v) => (v.employer_match_percent.trim() === '') === (v.employer_match_limit_percent.trim() === ''), {
    message: 'Give both: the match’s percent and the salary percent it goes up to (or neither)',
    path: ['employer_match_limit_percent'],
  });

/** Whether a mixed account's split, or an account's mix, is old enough to ask for a newer statement (or has no date). */
export function splitIsStale(asOf: string | null | undefined, today: string): boolean {
  return !asOf || ageOfDay(asOf, today).days >= SPLIT_STALE_DAYS;
}

/** A statement date's hint: how old it is, and a prompt for a newer one past six months. */
const statementAgeHint = (asOf: string, today: string, what: string): string =>
  `${ageOfDay(asOf, today).text}.${splitIsStale(asOf, today) ? ` Over six months: update ${what} from a recent statement.` : ''}`;

const formOf = (meta: RetirementModelAccountMeta, account: Account | undefined, model: RetirementModelAccount | undefined, ownerUuid: string | null): RetirementAccountFormData => {
  const form = createDefaultRetirementAccountForm();
  const row = meta.settings;
  const percentText = (value: number | string | null | undefined) => (value === null || value === undefined ? '' : String(Number(value)));
  return {
    ...form,
    tax_treatment: meta.tax_treatment ?? 'unset',
    owner_person: ownerUuid ?? 'none',
    tax_split: splitForm(account?.tax_split),
    tax_split_as_of: account?.tax_split_as_of ?? '',
    asset_mix: mixForm(meta.asset_mix),
    asset_mix_as_of: meta.asset_mix_as_of ?? '',
    use_look_through: meta.use_look_through,
    // The plan's choice (its row's, else the default); one left out by the limit of accounts says so beside it.
    included: row ? row.included : meta.left_out_for_limit || (model?.included ?? meta.suggested_tax_treatment !== 'none'),
    contribution_kind: row?.contribution_percent !== null && row?.contribution_percent !== undefined ? 'percent' : 'amount',
    annual_contribution: row && Number(row.annual_contribution) > 0 ? Number(row.annual_contribution) : null,
    contribution_percent: percentText(row?.contribution_percent),
    annual_employer_contribution: row && Number(row.annual_employer_contribution) > 0 ? Number(row.annual_employer_contribution) : null,
    employer_match_percent: percentText(row?.employer_match_percent),
    employer_match_limit_percent: percentText(row?.employer_match_limit_percent),
    contribution_same_as_balance: !row?.contribution_split,
    contribution_split: row?.contribution_split ? splitForm(row.contribution_split as TaxSplit) : splitFormFromFractions(model?.tax_split),
    employer_contribution_treatment: row?.employer_contribution_treatment ?? 'traditional',
    expected_return_percent: percentText(row?.expected_return_percent),
    contributions_as_of: row?.contributions_as_of ?? '',
  };
};

/** The plan's settings body the form says (a contribution split only for a mixed account). */
export const settingsBody = (values: RetirementAccountFormData, isMixed: boolean): RetirementAccountSettingsBody => {
  const percent = values.contribution_kind === 'percent';
  const match = values.employer_match_percent.trim();
  const limit = values.employer_match_limit_percent.trim();
  const matched = match !== '' && limit !== '';
  return {
  included: values.included,
  // One or the other: a percent of salary sends no amount, an amount no percent.
  annual_contribution: percent ? '0.00' : (amountText(values.annual_contribution) ?? '0.00'),
  contribution_percent: percent ? values.contribution_percent.trim() || null : null,
  annual_employer_contribution: amountText(values.annual_employer_contribution) ?? '0.00',
  employer_match_percent: matched ? match : null,
  employer_match_limit_percent: matched ? limit : null,
  employer_contribution_treatment: values.employer_contribution_treatment,
  expected_return_percent: values.expected_return_percent.trim() || null,
  contributions_as_of: values.contributions_as_of === '' ? null : values.contributions_as_of,
  ...(isMixed ? { contribution_split: values.contribution_same_as_balance ? null : splitOf(values.contribution_split) } : {}),
  };
};

/** The plan-side fields, to tell whether they changed. */
const PLAN_FIELDS = [
  'included',
  'contribution_kind',
  'annual_contribution',
  'contribution_percent',
  'annual_employer_contribution',
  'employer_match_percent',
  'employer_match_limit_percent',
  'contribution_same_as_balance',
  'contribution_split',
  'employer_contribution_treatment',
  'expected_return_percent',
  'contributions_as_of',
] as const;
const TAX_FACT_FIELDS = ['tax_treatment', 'owner_person', 'tax_split', 'tax_split_as_of'] as const;
const MIX_FACT_FIELDS = ['asset_mix', 'asset_mix_as_of', 'use_look_through'] as const;
const changed = (a: RetirementAccountFormData, b: RetirementAccountFormData, keys: readonly (keyof RetirementAccountFormData)[]) =>
  keys.some((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));

interface AccountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meta: RetirementModelAccountMeta;
  account: Account | undefined;
  model: RetirementModelAccount | undefined;
  planUuid: string;
  isScenario: boolean;
  people: RetirementTabProps['answer']['model']['people'];
  personId: (uuid: string) => number | null;
  today: string;
}

const AccountDialog: React.FC<AccountDialogProps> = ({ open, onOpenChange, meta, account, model, planUuid, isScenario, people, personId, today }) => {
  const facts = useUpdateAccountRetirementFactsMutation();
  const put = usePutRetirementAccountSettingsMutation();
  const initial = formOf(meta, account, model, meta.owner_person_uuid);
  const { control, handleSubmit, reset, formState, setValue, setError, clearErrors } = useForm<RetirementAccountFormData>({
    defaultValues: initial,
    resolver: zodResolver(accountSchema) as never,
  });
  useFormReset(reset, initial, [open, meta.account_uuid]);
  const [treatment, included, sameAsBalance, asOf, mixAsOf, useLookThrough, contributionKind, ownerUuid] = useWatch({
    control,
    name: ['tax_treatment', 'included', 'contribution_same_as_balance', 'tax_split_as_of', 'asset_mix_as_of', 'use_look_through', 'contribution_kind', 'owner_person'],
  });
  // The salary a percent is of: the owner's, else the first in-plan person's (as the engine reads it).
  const salaryPerson = people.find((p) => p.uuid === ownerUuid) ?? people.find((p) => p.in_plan);
  const hasHoldings = meta.has_holdings;
  const { errors } = formState;
  const effective: TaxTreatment = treatment === 'unset' ? meta.suggested_tax_treatment : treatment;
  const mixed = effective === 'mixed';
  const takesEmployerTreatment = mixed || effective === 'traditional' || effective === 'roth';
  const id = (name: string) => `retirement-account-${name}`;
  const splitError = (errors.tax_split as { message?: string } | undefined)?.message;
  const contributionError = (errors.contribution_split as { message?: string } | undefined)?.message;
  const mixError = (errors.asset_mix as { message?: string } | undefined)?.message;

  const mixedOf = (values: RetirementAccountFormData) => (values.tax_treatment === 'unset' ? meta.suggested_tax_treatment : values.tax_treatment) === 'mixed';

  const onSubmit = async (values: RetirementAccountFormData) => {
    clearErrors();
    const isMixed = mixedOf(values);
    if (isMixed) {
      const problem = splitFormProblem(values.tax_split);
      if (problem) return setError('tax_split', { message: problem });
      if (!values.tax_split_as_of) return setError('tax_split_as_of', { message: 'Give the statement’s date, so the plan can ask for a newer one.' });
      if (!values.contribution_same_as_balance) {
        const contribution = splitFormProblem(values.contribution_split);
        if (contribution) return setError('contribution_split', { message: contribution });
      }
    }
    const noMix = mixFormEmpty(values.asset_mix);
    const mixProblem = mixFormProblem(values.asset_mix);
    if (mixProblem) return setError('asset_mix', { message: mixProblem });
    if (!noMix && !values.asset_mix_as_of) return setError('asset_mix_as_of', { message: 'Give the statement’s date, so the plan can ask for a newer one.' });

    let savedAny = false;
    try {
      const taxChanged = changed(values, initial, TAX_FACT_FIELDS);
      const mixChanged = changed(values, initial, MIX_FACT_FIELDS);
      if (taxChanged || mixChanged) {
        const body: AccountRetirementFacts = {
          ...(taxChanged
            ? {
                tax_treatment: values.tax_treatment === 'unset' ? null : values.tax_treatment,
                owner_person_id: values.owner_person === 'none' ? null : personId(values.owner_person),
                // Mixed needs its split; any other treatment clears it.
                tax_split: isMixed ? splitOf(values.tax_split) : null,
                tax_split_as_of: isMixed ? values.tax_split_as_of : null,
              }
            : {}),
          ...(mixChanged
            ? {
                // An emptied mix clears it, with its date.
                asset_mix: noMix ? null : mixOf(values.asset_mix),
                asset_mix_as_of: noMix ? null : values.asset_mix_as_of,
                use_look_through: values.use_look_through,
              }
            : {}),
        };
        await facts.mutateAsync({ uuid: meta.account_uuid, facts: body });
        savedAny = true;
      }
      // A split stored from when the account was mixed is the server's to drop (it does on any write).
      if (changed(values, initial, PLAN_FIELDS)) {
        const opened = settingsBody(initial, mixedOf(initial));
        // A scenario stores only what changed here; the rest keeps following the base plan (nothing changed: nothing sent).
        const data = bodyToSend(settingsBody(values, isMixed), opened, isScenario);
        // Including it is sent only when it changed: the server checks an include against the limit of accounts.
        if (values.included === initial.included) delete data.included;
        // The contributions' date only when changed here: unsent, the server sets it to today as they change.
        if (data.contributions_as_of === opened.contributions_as_of) delete data.contributions_as_of;
        if (Object.keys(data).length > 0) {
          await put.mutateAsync({ planUuid, accountUuid: meta.account_uuid, data });
          savedAny = true;
        }
      }
      // Nothing changed: nothing was saved, so nothing is said.
      if (savedAny) toast.success(`${meta.name} saved`);
      onOpenChange(false);
    } catch (err) {
      logger.error({ err }, 'Failed to save a retirement account');
      toast.error(apiErrorMessage(err, 'Couldn’t save the account'));
    }
  };

  /** One left out by the limit of accounts, left out on purpose: stored, so the limit's warning goes once it is under it. */
  const leaveOut = async () => {
    try {
      await put.mutateAsync({ planUuid, accountUuid: meta.account_uuid, data: { included: false } });
      toast.success(`${meta.name} left out of the plan`);
      onOpenChange(false);
    } catch (err) {
      logger.error({ err }, 'Failed to leave a retirement account out');
      toast.error(apiErrorMessage(err, 'Couldn’t leave it out'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="720px">
        <Dialog.Title>{meta.name}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Balance: {meta.balance_cents === null ? 'Unavailable' : <Money amount={centsToAmount(meta.balance_cents)} />}
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="5">
            <FormSection title="The account" description="Facts about the account itself: every plan and scenario reads them.">
              <SelectField
                control={control}
                name="tax_treatment"
                id={id('treatment')}
                label="How withdrawals are taxed"
                hint={treatment === 'unset' ? `Not set: the plan uses the suggestion, ${TREATMENT_LABELS[meta.suggested_tax_treatment]}.` : 'Mixed is a workplace plan with several sources (pre-tax, Roth, after-tax) in one balance.'}
                choices={[{ value: 'unset', label: `Suggested: ${TREATMENT_LABELS[meta.suggested_tax_treatment]}` }, ...choicesOf(TREATMENT_LABELS)]}
              />
              <SelectField control={control} name="owner_person" id={id('owner')} label="Owner" choices={personChoices(people, { none: true })} hint="Contributions stop when the owner retires." />
            </FormSection>
            {mixed && (
              <FormSection title="The balance by source" description="From the plan’s statement: the share of the balance in each source. The plan treats each part by its own taxes.">
                <TaxSplitEditor control={control} name="tax_split" idPrefix={id('split')} label="the balance" error={splitError} />
                <DateField
                  control={control}
                  name="tax_split_as_of"
                  id={id('split-as-of')}
                  label="Statement date"
                  latest={today}
                  error={errors.tax_split_as_of}
                  hint={asOf ? statementAgeHint(asOf, today, 'it') : 'The date of the statement the shares come from.'}
                />
              </FormSection>
            )}
            <FormSection
              title="The mix"
              description="From the account’s statement: its share in stock, bonds and cash. A fact of the account, so it is the same in every plan and scenario; a scenario that tries another return sets the expected return below."
            >
              <AssetMixEditor control={control} name="asset_mix" idPrefix={id('mix')} error={mixError} />
              <DateField
                control={control}
                name="asset_mix_as_of"
                id={id('mix-as-of')}
                label="Statement date"
                latest={today}
                error={errors.asset_mix_as_of}
                hint={mixAsOf ? statementAgeHint(mixAsOf, today, 'the mix') : 'The date of the statement the mix comes from.'}
              />
              <SettingsCheckField
                id={id('look-through')}
                label="Use the look-through data"
                checked={useLookThrough}
                disabled={!hasHoldings && !useLookThrough}
                onCheckedChange={(checked) => setValue('use_look_through', checked, { shouldDirty: true })}
                hint={
                  !hasHoldings
                    ? `The account has no priced holdings to look through, so the plan uses the mix above${useLookThrough ? ' (or the default) even with this on' : ''}.`
                    : useLookThrough
                      ? `On: the plan reads the mix from the funds held (their compositions), from holdings${meta.prices_as_of ? `, prices as of ${mediumDate(meta.prices_as_of)}` : ''}, not the figures above.`
                      : 'Off: the plan uses the mix above. On, it reads the mix from the funds held (their compositions) instead.'
                }
              >
                <Text as="p" size="1" color="gray">
                  {hasHoldings ? 'The fee comes from the funds held either way.' : `Without a mix, the plan assumes ${effective === 'cash' ? 'all cash' : '60% stock and 40% bonds'}.`}
                </Text>
              </SettingsCheckField>
            </FormSection>
            <FormSection title={isScenario ? 'In this scenario' : 'In this plan'}>
              <ToggleField
                label="Included in the plan"
                {...(meta.left_out_for_limit && {
                  hint: `Included, but left out by the limit: the plan includes at most ${RETIREMENT_LIMITS.plan_accounts} accounts, those it chose first, then the largest balances. Leave out another to make room for this one, or leave this one out.`,
                })}
                checked={included}
                onCheckedChange={(checked) => setValue('included', checked, { shouldDirty: true })}
              />
              {meta.left_out_for_limit && (
                <Flex>
                  <Button type="button" size="2" variant="soft" color="gray" loading={put.isPending} onClick={() => void leaveOut()}>
                    Leave out of the plan
                  </Button>
                </Flex>
              )}
              {included && (
                <>
                  <Grid columns={{ initial: '1', sm: '2' }} gap="4">
                    <SelectField
                      control={control}
                      name="contribution_kind"
                      id={id('contribution-kind')}
                      label="Your contributions"
                      choices={[
                        { value: 'amount', label: 'An amount a year' },
                        { value: 'percent', label: 'A percent of salary' },
                      ]}
                    />
                    {contributionKind === 'percent' ? (
                      <TextNumberField
                        control={control}
                        name="contribution_percent"
                        id={id('contribution-percent')}
                        label="Your contributions, of salary"
                        unit="%"
                        hint={`Of ${salaryPerson ? `${salaryPerson.name}’s` : 'the owner’s'} salary each year, so it grows with the salary; within the IRS limits and their wages.`}
                        error={errors.contribution_percent}
                      />
                    ) : (
                      <AmountField
                        control={control}
                        name="annual_contribution"
                        id={id('contribution')}
                        label="Your contributions, a year, in today’s dollars"
                        hint="Kept level in today’s dollars while the owner works; within the IRS limits and their wages."
                        error={errors.annual_contribution}
                      />
                    )}
                  </Grid>
                  <DateField
                    control={control}
                    name="contributions_as_of"
                    id={id('contributions-as-of')}
                    label="Contributions as of"
                    hint="Set to today when they change. The plan asks you to check them after a year: pay and the IRS limits change each year."
                    latest={today}
                  />
                  <AmountField
                    control={control}
                    name="annual_employer_contribution"
                    id={id('employer')}
                    label="Employer contributions, a fixed amount a year, in today’s dollars"
                    hint="A contribution that doesn’t depend on yours (a profit share, say). A match goes below."
                    error={errors.annual_employer_contribution}
                  />
                  <Grid columns={{ initial: '1', sm: '2' }} gap="4">
                    <TextNumberField
                      control={control}
                      name="employer_match_percent"
                      id={id('match')}
                      label="Employer match, of your contributions"
                      unit="%"
                      hint="50 in “50% of contributions up to 6% of salary”. Empty for no match."
                      error={errors.employer_match_percent}
                    />
                    <TextNumberField
                      control={control}
                      name="employer_match_limit_percent"
                      id={id('match-limit')}
                      label="On contributions up to"
                      unit="% of salary"
                      hint="6 in “50% up to 6%”. On top of the fixed amount; it grows with the salary."
                      error={errors.employer_match_limit_percent}
                    />
                  </Grid>
                  {takesEmployerTreatment && (
                    <SelectField
                      control={control}
                      name="employer_contribution_treatment"
                      id={id('employer-treatment')}
                      label="The employer’s money goes in as"
                      choices={[
                        { value: 'traditional', label: 'Pre-tax (traditional), the usual' },
                        { value: 'roth', label: 'Roth' },
                      ]}
                    />
                  )}
                  {mixed && (
                    <>
                      <ToggleField
                        label="Your contributions are split as the balance is"
                        hint="Off to give your own split: say, all new money to Roth."
                        checked={sameAsBalance}
                        onCheckedChange={(checked) => setValue('contribution_same_as_balance', checked, { shouldDirty: true })}
                      />
                      {!sameAsBalance && <TaxSplitEditor control={control} name="contribution_split" idPrefix={id('contribution-split')} label="your contributions" error={contributionError} />}
                    </>
                  )}
                  <TextNumberField
                    control={control}
                    name="expected_return_percent"
                    id={id('return')}
                    label="Expected return (optional)"
                    unit="% a year"
                    hint={`Before inflation. Empty uses the plan’s return set for the account’s mix${isScenario ? ': the way for this scenario to try another return' : ''}.`}
                    error={errors.expected_return_percent}
                  />
                </>
              )}
            </FormSection>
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

const mixText = (model: RetirementModelAccount | undefined): string =>
  model ? `${percentText(model.allocation.stock * 100)} stock, ${percentText(model.allocation.bond * 100)} bonds, ${percentText(model.allocation.cash * 100)} cash` : '—';

/**
 * Where an account's mix comes from, in words, and what's stale about it: "from holdings, prices
 * as of Oct 2, 2026", stale when its prices are over a month old (a fund's composition is published
 * far less often, so it isn't held to that); "from a statement of Sep 30, 2026", stale past six
 * months (or with no date); "assumed", when the account has none.
 */
export function allocationSourceText(
  meta: Pick<RetirementModelAccountMeta, 'allocation_source' | 'prices_as_of' | 'allocation_as_of' | 'look_through_unavailable'>,
  today: string,
): { text: string; stale: string | null } {
  const unavailable = meta.look_through_unavailable ? ' (no priced holdings to look through)' : '';
  if (meta.allocation_source === 'look_through') {
    const asOf = meta.prices_as_of;
    return {
      text: `from holdings${asOf ? `, prices as of ${mediumDate(asOf)}` : ''}`,
      stale: asOf !== null && ageOfDay(asOf, today).days > HOLDINGS_STALE_DAYS ? 'Over a month old: turn off the look-through to use the account’s mix.' : null,
    };
  }
  if (meta.allocation_source === 'account') {
    const asOf = meta.allocation_as_of;
    return {
      text: `${asOf ? `from a statement of ${mediumDate(asOf)}` : 'the account’s'}${unavailable}`,
      stale: !asOf ? 'No statement date: read it off a recent statement.' : splitIsStale(asOf, today) ? 'Over six months: update it from a recent statement.' : null,
    };
  }
  return { text: `assumed${unavailable}`, stale: null };
}

/** The buttons of a notice about several accounts' mixes: one, "Set the mix"; several, one per account by its name. */
const MixButtons: React.FC<{ accounts: RetirementModelAccountMeta[]; verb: 'Set' | 'Update'; onEdit: (uuid: string) => void }> = ({ accounts, verb, onEdit }) => (
  <Flex gap="2" wrap="wrap">
    {accounts.map((meta) => (
      <Button key={meta.account_uuid} size="2" variant="soft" onClick={() => onEdit(meta.account_uuid)} aria-label={`${verb} the mix of ${meta.name}`}>
        {accounts.length === 1 ? `${verb} the mix` : meta.name}
      </Button>
    ))}
  </Flex>
);

/** A mixed account's split in words: "Traditional 70%, Roth 30%". */
const splitText = (split: TaxSplit | null | undefined): string =>
  split
    ? Object.entries(split)
        .filter(([, v]) => v !== undefined && v > 0)
        .map(([t, v]) => `${TREATMENT_SHORT[t as TaxTreatment]} ${percentText(v as number)}`)
        .join(', ')
    : '';

/** Accounts: each asset account's treatment, owner and the plan's settings for it. */
const RetirementAccounts: React.FC<RetirementTabProps> = ({ answer, plan, isScenario, today }) => {
  const { data: accounts = EMPTY_LIST } = useAccountsQuery(true, { closed: true });
  const facts = useUpdateAccountRetirementFactsMutation();
  const remove = useDeleteRetirementAccountSettingsMutation();
  const [editing, setEditing] = useState<string | null>(null);
  const accountOf = useMemo(() => new Map(accounts.map((a) => [a.uuid, a])), [accounts]);
  const modelOf = useMemo(() => new Map(answer.model.accounts.map((a) => [a.uuid, a])), [answer.model.accounts]);
  const people = answer.model.people;
  const nameOf = (uuid: string | null) => (uuid ? (people.find((p) => p.uuid === uuid)?.name ?? '—') : '—');
  const personId = (uuid: string) => answer.people.find((p) => p.person_uuid === uuid)?.person_id ?? null;

  const confirmSuggestion = async (meta: RetirementModelAccountMeta) => {
    try {
      await facts.mutateAsync({ uuid: meta.account_uuid, facts: { tax_treatment: meta.suggested_tax_treatment, tax_split: null } });
      toast.success(`${meta.name}: ${TREATMENT_LABELS[meta.suggested_tax_treatment]}`);
    } catch (err) {
      logger.error({ err }, 'Failed to confirm a tax treatment');
      toast.error(apiErrorMessage(err, 'Couldn’t save it'));
    }
  };

  const restoreBase = async (meta: RetirementModelAccountMeta) => {
    try {
      await remove.mutateAsync({ planUuid: plan.uuid, accountUuid: meta.account_uuid });
      toast.success(`${meta.name}: the base plan’s settings again`);
    } catch (err) {
      logger.error({ err }, 'Failed to remove a scenario account row');
      toast.error(apiErrorMessage(err, 'Couldn’t change it'));
    }
  };

  // Asked only once the account's own row has come (its split's date is on it).
  const stale = answer.accounts.filter((meta) => {
    const account = accountOf.get(meta.account_uuid);
    return meta.tax_treatment === 'mixed' && account !== undefined && splitIsStale(account.tax_split_as_of, today);
  });
  // A mix the plan uses that is old, and an included account the plan has no mix for (the model's warning).
  const staleMixes = answer.accounts.filter((meta) => meta.in_model && modelOf.get(meta.account_uuid)?.included && meta.allocation_source === 'account' && splitIsStale(meta.allocation_as_of, today));
  const missingMixes = new Set(answer.warnings.filter((w) => w.code === 'ASSET_MIX_MISSING').map((w) => w.account_uuid));
  const missing = answer.accounts.filter((meta) => missingMixes.has(meta.account_uuid));
  const editingMeta = answer.accounts.find((meta) => meta.account_uuid === editing);

  return (
    <PageStack roomy>
      {stale.map((meta) => {
        const asOf = accountOf.get(meta.account_uuid)?.tax_split_as_of;
        return (
          <Notice
            key={meta.account_uuid}
            tone="warn"
            title={`Update the split of ${meta.name}`}
            actions={
              <Button size="2" variant="soft" onClick={() => setEditing(meta.account_uuid)}>
                Update the split
              </Button>
            }
          >
            {asOf
              ? `Its shares by source are from a statement of ${mediumDate(asOf)} (${ageOfDay(asOf, today).text}). Contributions and growth move them: read them off a recent statement.`
              : 'Its shares by source have no statement date. Read them off a recent statement.'}
          </Notice>
        );
      })}
      {missing.length > 0 && (
        <Notice
          tone="warn"
          title={`Set the mix of ${listed(missing.map((meta) => meta.name))} from a statement`}
          actions={<MixButtons accounts={missing} verb="Set" onEdit={setEditing} />}
        >
          {missing.length === 1
            ? 'It has no mix of its own'
            : 'They have no mix of their own'}
          {missing.some((meta) => meta.look_through_unavailable) ? ' (nor priced holdings to look through)' : ''}, so the plan assumes 60% stock and 40% bonds. Read the stock, bonds and cash off a recent statement.
        </Notice>
      )}
      {staleMixes.length > 0 && (
        <Notice
          tone="warn"
          title={`Update the mix of ${listed(staleMixes.map((meta) => meta.name))}`}
          actions={<MixButtons accounts={staleMixes} verb="Update" onEdit={setEditing} />}
        >
          {staleMixes
            .map((meta) =>
              meta.allocation_as_of
                ? `${meta.name}: a statement of ${mediumDate(meta.allocation_as_of)} (${ageOfDay(meta.allocation_as_of, today).text})`
                : `${meta.name}: no statement date`,
            )
            .join('; ')}
          . Markets and rebalancing move a mix: read it off a recent statement.
        </Notice>
      )}
      <TableCard
        title="Accounts"
        note="Asset accounts; liabilities aren’t in a plan yet"
        minWidth="960px"
        {...(answer.accounts.length === 0 ? { empty: <EmptyState bare compact level="none" title="No accounts" description="Add the household’s accounts on the Accounts page." /> } : {})}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Account</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Balance</MoneyHeaderCell>
            <Table.ColumnHeaderCell>Taxed as</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Owner</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>In plan</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Added a year</MoneyHeaderCell>
            <Table.ColumnHeaderCell>Mix</Table.ColumnHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {answer.accounts.map((meta) => {
            const model = modelOf.get(meta.account_uuid);
            const account = accountOf.get(meta.account_uuid);
            const contribution = model ? model.annual_contribution_cents + model.annual_employer_contribution_cents : 0;
            const contributionPercent = model?.contribution_percent ?? null;
            const match = model?.employer_match ?? null;
            const source = allocationSourceText(meta, today);
            return (
              <TableRow key={meta.account_uuid}>
                <Table.RowHeaderCell>
                  <Flex direction="column" gap="1">
                    <Text>{meta.name}</Text>
                    <ScenarioChange
                      source={meta.source}
                      isScenario={isScenario}
                      what={meta.name}
                      kind="accounts"
                      fields={meta.settings?.overridden_fields}
                      onUseBase={() => void restoreBase(meta)}
                      busy={remove.isPending}
                    />
                  </Flex>
                </Table.RowHeaderCell>
                <MoneyCell>{meta.balance_cents === null ? <Text color="gray">Unavailable</Text> : <Money amount={centsToAmount(meta.balance_cents)} />}</MoneyCell>
                <Table.Cell>
                  {meta.tax_treatment ? (
                    <Flex direction="column" gap="1">
                      <Text>{TREATMENT_SHORT[meta.tax_treatment]}</Text>
                      {meta.tax_treatment === 'mixed' && account?.tax_split && (
                        <Text color="gray" className={SMALL_TEXT}>
                          {splitText(account.tax_split)}
                          {account.tax_split_as_of && ` · as of ${mediumDate(account.tax_split_as_of)}`}
                        </Text>
                      )}
                      <GainsShareNote model={model} defaultPercent={answer.model.settings.taxable_gains_share_percent} />
                    </Flex>
                  ) : (
                    <Flex direction="column" gap="1" align="start">
                      <Text color="gray">Suggested: {TREATMENT_SHORT[meta.suggested_tax_treatment]}</Text>
                      <Button size="1" variant="ghost" onClick={() => void confirmSuggestion(meta)} disabled={facts.isPending} aria-label={`Confirm ${TREATMENT_SHORT[meta.suggested_tax_treatment]} for ${meta.name}`}>
                        Confirm
                      </Button>
                    </Flex>
                  )}
                </Table.Cell>
                <Table.Cell>{nameOf(meta.owner_person_uuid)}</Table.Cell>
                <Table.Cell>
                  {meta.in_model && model?.included ? (
                    <Badge color="green" variant="soft">
                      Yes
                    </Badge>
                  ) : (
                    <Badge color="gray" variant="soft">
                      {meta.balance_unavailable ? 'No balance' : meta.left_out_for_limit ? `Left out (limit of ${RETIREMENT_LIMITS.plan_accounts})` : 'No'}
                    </Badge>
                  )}
                </Table.Cell>
                <MoneyCell>
                  {contribution > 0 ? <Money amount={centsToAmount(contribution)} /> : contributionPercent === null && match === null ? '—' : null}
                  {contributionPercent !== null && (
                    <Text as="div" color="gray" className={SMALL_TEXT}>
                      {contributionPercent > 0 ? `${percentText(contributionPercent)} of salary` : 'Nothing of salary'}
                    </Text>
                  )}
                  {match !== null && (
                    <Text as="div" color="gray" className={SMALL_TEXT}>
                      Match {percentText(match.percent)} up to {percentText(match.up_to_percent)}
                    </Text>
                  )}
                  {model?.contributions_as_of && (contribution > 0 || contributionPercent !== null || match !== null) && (
                    <Text as="div" color="gray" className={SMALL_TEXT}>
                      As of {mediumDate(model.contributions_as_of)}
                    </Text>
                  )}
                </MoneyCell>
                <Table.Cell>
                  {mixText(model)}
                  <Text as="div" color="gray" className={SMALL_TEXT}>
                    {source.text}
                  </Text>
                  {source.stale && (
                    <Text as="div" color="amber" className={SMALL_TEXT}>
                      {source.stale}
                    </Text>
                  )}
                </Table.Cell>
                <ActionsCell>
                  <Button size="1" variant="ghost" onClick={() => setEditing(meta.account_uuid)} aria-label={`Edit ${meta.name}`}>
                    Edit
                  </Button>
                </ActionsCell>
              </TableRow>
            );
          })}
        </Table.Body>
      </TableCard>
      {editingMeta && (
        <AccountDialog
          open
          onOpenChange={(open) => !open && setEditing(null)}
          meta={editingMeta}
          account={accountOf.get(editingMeta.account_uuid)}
          model={modelOf.get(editingMeta.account_uuid)}
          planUuid={plan.uuid}
          isScenario={isScenario}
          people={people}
          personId={personId}
          today={today}
        />
      )}
    </PageStack>
  );
};

export default RetirementAccounts;
