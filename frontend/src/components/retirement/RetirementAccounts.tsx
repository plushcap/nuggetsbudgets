import React, { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withTypedDates } from '../forms/typedDates';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Box, Button, Checkbox, Dialog, Flex, Grid, Link as TextLink, Table, Text } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router-dom';
import {
  ACCOUNT_TYPE_LABELS,
  RETIREMENT_LIMITS,
  vocabularyLabel,
  EMPLOYER_CONTRIBUTION_TREATMENTS,
  splitCents,
  splitFractions,
  takesAfterTaxMoney,
  type Account,
  type ModelTaxTreatment,
  type RetirementAccountSettingsBody,
  type RetirementModelAccount,
  type RetirementModelAccountMeta,
  type RetirementPaycheckContributionYear,
  type TaxSplit,
  type TaxTreatment,
} from '@nuggets/shared';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import FormActions from '../FormActions';
import { FORM_GRID, ToggleField } from '../FormSection';
import Notice from '../Notice';
import { Dot } from '../StatusDot';
import { Money } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import { useFormReset } from '../../hooks/useFormReset';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { useAccountsQuery } from '../../hooks/queries/accounts';
import { useDeleteRetirementAccountSettingsMutation, usePutRetirementAccountSettingsMutation, useResetRetirementRowFieldsMutation } from '../../hooks/queries/retirement';
import { createDefaultRetirementAccountForm, type RetirementAccountFormData } from '../../types/forms';
import { centsOf, centsToAmount, toCents } from '../../utils/currency';
import { EMPTY_LIST } from '../../utils/emptyList';
import { logger } from '../../utils/logger';
import ScenarioChange from './ScenarioChange';
import AccountsBulkDialog, { accountsText } from './AccountsBulkDialog';
import { fieldLabel } from './retirementFieldLabel';
import { contributionYearText, deferralsText, workplacePaychecks, type WorkplacePaychecks } from './paycheckHints';
import { retirementErrorText } from './retirementErrors';
import { bodyToSend } from './scenarioBody';
import { TaxSplitEditor, splitForm, splitFormFromFractions, splitFormProblem, splitOf } from './TaxSplitEditor';
import { AmountField, DateField, SelectField, TextNumberField, amountText, amountValue, numberText } from './formParts';
import { HOLDINGS_STALE_DAYS, TREATMENT_LABELS, TREATMENT_SHORT, ageOfDay, percentText, projectedMoney } from './retirementText';
import { splitIsStale } from '../accounts/accountFacts';
import { accountEditPath, accountFactsPath } from '../../utils/accountPaths';
import { holdsInvestments } from '../../utils/accountKinds';
import type { RetirementTabProps } from './types';
import { usePlanRowSelection } from './usePlanRowSelection';
import { mediumDate } from '../../utils/dateUtils';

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
    included: z.boolean(),
    contribution_kind: z.enum(['amount', 'percent']),
    annual_contribution: amountValue('Your contribution', { optional: true }),
    pretax_contribution: amountValue('Pre-tax', { optional: true }),
    roth_contribution: amountValue('Roth', { optional: true }),
    contribution_percent: numberText('Your contribution', 0, 100, { decimals: 2, optional: true }),
    annual_after_tax_contribution: amountValue('After-tax', { optional: true }),
    after_tax_money: z.enum(['converted', 'kept']),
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

/**
 * A mixed account's deferrals (cents) as pre-tax and Roth amounts, by the split they are paid by (its
 * own, else the balance's, in fractions; its other parts left out), as the engine splits them; all
 * pre-tax when the split has neither, so the amounts still add up to the deferrals.
 */
export function deferralAmounts(cents: number, split: Partial<Record<ModelTaxTreatment, number>> | null): { pretax: number; roth: number } {
  if ((split?.traditional ?? 0) + (split?.roth ?? 0) <= 0) return { pretax: cents, roth: 0 };
  const [pretax = 0, roth = 0] = splitCents(cents, [
    ['traditional', split?.traditional ?? 0],
    ['roth', split?.roth ?? 0],
  ]);
  return { pretax, roth };
}

/** 100% in millionths of a percent: a contribution split's parts have up to 6 decimals. */
const WHOLE = 100_000_000;

/**
 * Pre-tax and Roth amounts (cents) as a contribution split in percent (6 decimals, adding up to 100,
 * so deferralAmounts gives the amounts back to the cent for any total to $1,000,000): a part of 0
 * left out; null for none.
 */
export function splitOfDeferrals(pretax: number, roth: number): TaxSplit | null {
  const total = pretax + roth;
  if (total <= 0) return null;
  const rothUnits = Math.round((roth * WHOLE) / total);
  const split: TaxSplit = {};
  if (rothUnits < WHOLE) split.traditional = (WHOLE - rothUnits) / 1_000_000;
  if (rothUnits > 0) split.roth = rothUnits / 1_000_000;
  return split;
}

/** The split a mixed account's contribution is paid by: its row's own (percent), else the balance's (the model's fractions). */
const contributionFractions = (meta: RetirementModelAccountMeta, model: RetirementModelAccount | undefined) =>
  meta.settings?.contribution_split ? splitFractions(meta.settings.contribution_split as TaxSplit) : (model?.tax_split ?? null);

const amountOrNull = (cents: number): number | null => (cents > 0 ? centsToAmount(cents) : null);

const formOf = (meta: RetirementModelAccountMeta, model: RetirementModelAccount | undefined): RetirementAccountFormData => {
  const form = createDefaultRetirementAccountForm();
  const row = meta.settings;
  const percentText = (value: number | string | null | undefined) => (value === null || value === undefined ? '' : String(Number(value)));
  const contributed = centsOf(row?.annual_contribution);
  const deferrals = deferralAmounts(contributed, contributionFractions(meta, model));
  return {
    ...form,
    // The plan's choice (its row's, else the default); one left out by the limit of accounts says so beside it.
    included: row ? row.included : meta.left_out_for_limit || (model?.included ?? meta.suggested_tax_treatment !== 'none'),
    contribution_kind: row?.contribution_percent !== null && row?.contribution_percent !== undefined ? 'percent' : 'amount',
    annual_contribution: amountOrNull(contributed),
    pretax_contribution: amountOrNull(deferrals.pretax),
    roth_contribution: amountOrNull(deferrals.roth),
    contribution_percent: percentText(row?.contribution_percent),
    annual_after_tax_contribution: amountOrNull(centsOf(row?.annual_after_tax_contribution)),
    after_tax_money: row?.after_tax_to_roth === false ? 'kept' : 'converted',
    annual_employer_contribution: amountOrNull(centsOf(row?.annual_employer_contribution)),
    employer_match_percent: percentText(row?.employer_match_percent),
    employer_match_limit_percent: percentText(row?.employer_match_limit_percent),
    contribution_same_as_balance: !row?.contribution_split,
    contribution_split: row?.contribution_split ? splitForm(row.contribution_split as TaxSplit) : splitFormFromFractions(model?.tax_split),
    employer_contribution_treatment: row?.employer_contribution_treatment ?? 'traditional',
    expected_return_percent: percentText(row?.expected_return_percent),
    contributions_as_of: row?.contributions_as_of ?? '',
  };
};

/**
 * The plan's settings body the form says: a contribution split only for a mixed account (in an
 * amount, from its pre-tax and Roth amounts), after-tax money only for an account that takes it.
 */
export const settingsBody = (values: RetirementAccountFormData, isMixed: boolean, takesAfterTax: boolean): RetirementAccountSettingsBody => {
  const percent = values.contribution_kind === 'percent';
  const match = values.employer_match_percent.trim();
  const limit = values.employer_match_limit_percent.trim();
  const matched = match !== '' && limit !== '';
  const pretax = toCents(values.pretax_contribution ?? 0);
  const roth = toCents(values.roth_contribution ?? 0);
  const byAmounts = isMixed && !percent;
  return {
  included: values.included,
  // One or the other: a percent of salary sends no amount, an amount no percent.
  annual_contribution: percent ? '0.00' : (amountText(byAmounts ? centsToAmount(pretax + roth) : values.annual_contribution) ?? '0.00'),
  contribution_percent: percent ? values.contribution_percent.trim() || null : null,
  annual_employer_contribution: amountText(values.annual_employer_contribution) ?? '0.00',
  employer_match_percent: matched ? match : null,
  employer_match_limit_percent: matched ? limit : null,
  employer_contribution_treatment: values.employer_contribution_treatment,
  expected_return_percent: values.expected_return_percent.trim() || null,
  contributions_as_of: values.contributions_as_of === '' ? null : values.contributions_as_of,
  ...(isMixed ? { contribution_split: byAmounts ? splitOfDeferrals(pretax, roth) : values.contribution_same_as_balance ? null : splitOf(values.contribution_split) } : {}),
  ...(takesAfterTax
    ? { annual_after_tax_contribution: amountText(values.annual_after_tax_contribution) ?? '0.00', after_tax_to_roth: values.after_tax_money === 'converted' }
    : {}),
  };
};

const changed = (a: RetirementAccountFormData, b: RetirementAccountFormData, keys: readonly (keyof RetirementAccountFormData)[]) =>
  keys.some((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));

/** Every field but the switch, to tell an "include" alone from an edit. */
const SETTINGS_FIELDS = [
  'contribution_kind',
  'annual_contribution',
  'pretax_contribution',
  'roth_contribution',
  'contribution_percent',
  'annual_after_tax_contribution',
  'after_tax_money',
  'annual_employer_contribution',
  'employer_match_percent',
  'employer_match_limit_percent',
  'contribution_same_as_balance',
  'contribution_split',
  'employer_contribution_treatment',
  'expected_return_percent',
  'contributions_as_of',
] as const;

/** A mixed account's split in words: "Traditional 70%, Roth 30%". */
const splitText = (split: TaxSplit | null | undefined): string =>
  split
    ? Object.entries(split)
        .filter(([, v]) => v !== undefined && v > 0)
        .map(([t, v]) => `${TREATMENT_SHORT[t as TaxTreatment]} ${percentText(v as number)}`)
        .join(', ')
    : '';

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

/** The account's facts in a line, as the account has them: "Mixed, Traditional 92%, Roth 8% · owner Alex · 74% stock, 24% bonds, 2% cash from a statement of Sep 30, 2026". */
function factsText(meta: RetirementModelAccountMeta, account: Account | undefined, model: RetirementModelAccount | undefined, ownerName: string | null, today: string): string {
  const treatment = meta.tax_treatment ? TREATMENT_SHORT[meta.tax_treatment] : `${TREATMENT_SHORT[meta.suggested_tax_treatment]} (suggested)`;
  const split = meta.tax_treatment === 'mixed' && account?.tax_split ? `, ${splitText(account.tax_split)}` : '';
  return [`${treatment}${split}`, ownerName ? `owner ${ownerName}` : 'no owner', `${mixText(model)} ${allocationSourceText(meta, today).text}`].join(' · ');
}

interface AccountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meta: RetirementModelAccountMeta;
  account: Account | undefined;
  model: RetirementModelAccount | undefined;
  planUuid: string;
  planName: string;
  isScenario: boolean;
  people: RetirementTabProps['answer']['model']['people'];
  today: string;
  /** For a workplace plan: what its owner's paychecks say of this year's deferrals and match, and of last year's and this year's money by source. */
  paychecks?: WorkplacePaychecks | null;
}

/**
 * The owner's paychecks in the account's dialog: this year's deferrals against the limit and the
 * match, then last year's and this year's money by source, each with "Use these" (`onUse`, while
 * the figures are on the form) to put it in the plan's amounts.
 */
const PaycheckNotice: React.FC<{ paychecks: WorkplacePaychecks; ownerName: string | null; today: string; onUse: ((year: RetirementPaycheckContributionYear) => void) | null }> = ({
  paychecks,
  ownerName,
  today,
  onUse,
}) => {
  const { deferrals } = paychecks;
  return (
    <Notice tone="neutral" title={`From ${ownerName ? `${ownerName}’s` : 'the owner’s'} paychecks`}>
      {deferrals && (
        <>
          Deferrals in {deferrals.year} so far {deferralsText(deferrals)}
          {deferrals.roth_cents > 0 && `, ${projectedMoney(deferrals.roth_cents)} of it Roth`}; the employer’s match {projectedMoney(deferrals.employer_match_cents)}. Every workplace plan of theirs counts toward the one limit.
        </>
      )}
      {paychecks.contributions_by_year.map((year) => (
        <Flex key={year.year} align="center" justify="between" gap="2" wrap="wrap" mt="2">
          <Text>{contributionYearText(year, today)}</Text>
          {onUse && (
            <Button type="button" size="1" variant="soft" onClick={() => onUse(year)} aria-label={`Use ${year.year}’s paychecks`}>
              Use these
            </Button>
          )}
        </Flex>
      ))}
    </Notice>
  );
};

/**
 * An account in the plan: the plan's figures for it only (included, contributions, the match, the
 * expected return), with the account's own facts read-only in a strip and "Edit on the account →".
 */
const AccountDialog: React.FC<AccountDialogProps> = ({ open, onOpenChange, meta, account, model, planUuid, planName, isScenario, people, today, paychecks = null }) => {
  const put = usePutRetirementAccountSettingsMutation();
  const focus = useReturnFocus();
  const initial = formOf(meta, model);
  const { control, handleSubmit, reset, formState, setValue, setError, clearErrors, trigger } = useForm<RetirementAccountFormData>({
    defaultValues: initial,
    resolver: withTypedDates(zodResolver(accountSchema)) as never,
  });
  useFormReset(reset, initial, [open, meta.account_uuid]);
  const [included, sameAsBalance, contributionKind] = useWatch({ control, name: ['included', 'contribution_same_as_balance', 'contribution_kind'] });
  // The salary a percent is of: the owner's, else the first in-plan person's (as the engine reads it).
  const salaryPerson = people.find((p) => p.uuid === meta.owner_person_uuid) ?? people.find((p) => p.in_plan);
  // The limit's note and its button say what the switch says: only while it is on.
  const leftOutByLimit = meta.left_out_for_limit && included;
  const { errors } = formState;
  const effective: TaxTreatment = meta.tax_treatment ?? meta.suggested_tax_treatment;
  const mixed = effective === 'mixed';
  const takesEmployerTreatment = mixed || effective === 'traditional' || effective === 'roth';
  // A workplace plan's after-tax money: the pre-tax and Roth amounts are its deferrals.
  const takesAfterTax = takesAfterTaxMoney({ tax_treatment: effective, subtype: meta.subtype });
  const byAmounts = mixed && contributionKind === 'amount';
  // A split with parts besides pre-tax and Roth (after-tax, say), which the two amounts leave out when saved.
  const otherParts = byAmounts ? (Object.keys(contributionFractions(meta, model) ?? {}) as ModelTaxTreatment[]).filter((t) => t !== 'traditional' && t !== 'roth') : [];
  const ownerName = meta.owner_person_uuid ? (people.find((p) => p.uuid === meta.owner_person_uuid)?.name ?? null) : null;
  const id = (name: string) => `retirement-account-${name}`;
  const contributionError = (errors.contribution_split as { message?: string } | undefined)?.message;

  /** Saves the plan's figures; `leaving` says a left-out account is being left out on purpose (its toast says so). */
  const save = async (values: RetirementAccountFormData, leaving: boolean) => {
    clearErrors();
    if (mixed && values.contribution_kind === 'percent' && !values.contribution_same_as_balance) {
      const problem = splitFormProblem(values.contribution_split, 'contribution');
      if (problem) return setError('contribution_split', { message: problem });
    }
    try {
      if (changed(values, initial, ['included', ...SETTINGS_FIELDS])) {
        const opened = settingsBody(initial, mixed, takesAfterTax);
        const body = settingsBody(values, mixed, takesAfterTax);
        // A mixed account's deferrals by amount: the split the dialog opened with is the row's own
        // (null: like the balance). Left as they were, they keep it, rather than one worked out from
        // the amounts, which would drop its other parts and stop following the balance; changed,
        // their split is sent (a scenario's too) whenever it differs from it.
        if (mixed && initial.contribution_kind === 'amount') {
          const own = (meta.settings?.contribution_split as TaxSplit | null | undefined) ?? null;
          opened.contribution_split = own;
          if (values.contribution_kind === 'amount' && !changed(values, initial, ['pretax_contribution', 'roth_contribution'])) body.contribution_split = own;
        }
        // Only the switch changed: only the switch is sent, the rest of the row left as it is.
        // A scenario stores only what changed here; the rest keeps following the base plan.
        const data: RetirementAccountSettingsBody = !changed(values, initial, SETTINGS_FIELDS) ? { included: body.included } : bodyToSend(body, opened, isScenario);
        // Including it is sent only when it changed: the server checks an include against the limit of accounts.
        if (values.included === initial.included) delete data.included;
        // The contributions' date only when changed here: unsent, the server sets it to today as they change.
        if (data.contributions_as_of === opened.contributions_as_of) delete data.contributions_as_of;
        if (Object.keys(data).length > 0) {
          await put.mutateAsync({ planUuid, accountUuid: meta.account_uuid, data });
          toast.success(leaving ? `${meta.name} ${changed(values, initial, SETTINGS_FIELDS) ? 'saved and left out of the plan' : 'left out of the plan'}` : `${meta.name} saved`);
        }
      }
      onOpenChange(false);
    } catch (err) {
      logger.error({ err }, 'Failed to save a retirement account');
      toast.error(retirementErrorText(err, 'Couldn’t save the account').message);
    }
  };

  /**
   * One left out by the limit of accounts, left out on purpose: stored, so the limit's warning goes
   * once it is under it. The switch goes off and the form is saved, its other edits with it.
   */
  const leaveOut = () => {
    setValue('included', false, { shouldDirty: true });
    void handleSubmit((values) => save(values, true))();
  };

  /** A year of the owner's paychecks put in the plan's amounts: its deferrals (pre-tax and Roth apart in a mixed account) and its after-tax money. */
  const useYear = (year: RetirementPaycheckContributionYear) => {
    const set = { shouldDirty: true } as const;
    setValue('contribution_kind', 'amount', set);
    if (mixed) {
      setValue('pretax_contribution', amountOrNull(year.pretax_cents), set);
      setValue('roth_contribution', amountOrNull(year.roth_cents), set);
    } else {
      setValue('annual_contribution', amountOrNull(year.pretax_cents + year.roth_cents), set);
    }
    if (takesAfterTax) setValue('annual_after_tax_contribution', amountOrNull(year.after_tax_cents), set);
    void trigger();
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="640px" {...focus.contentProps}>
        <Dialog.Title>
          {meta.name} in {planName}
        </Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          What goes in each year, for this {isScenario ? 'scenario' : 'plan'} only. Today’s dollars.
        </Dialog.Description>
        <form onSubmit={handleSubmit((values) => save(values, false))} noValidate>
          <Flex direction="column" gap="4">
            <Box p="3" className="rounded-[var(--radius-2)] border border-[var(--hairline)] bg-[var(--gray-a2)]">
              <Text as="p" size="2">
                <Text color="gray">On the account: </Text>
                {factsText(meta, account, model, ownerName, today)}
              </Text>
              {/* Edit account has its Taxes & retirement and Investments tabs for an account that holds investments. */}
              {account && !holdsInvestments(account) ? (
                <TextLink asChild size="2" weight="medium">
                  <RouterLink to={accountEditPath(meta.account_uuid)}>Edit on the account →</RouterLink>
                </TextLink>
              ) : (
                <Flex gap="4" wrap="wrap">
                  <TextLink asChild size="2" weight="medium">
                    <RouterLink to={accountFactsPath(meta.account_uuid)}>Edit on the account →</RouterLink>
                  </TextLink>
                  <TextLink asChild size="2">
                    <RouterLink to={accountEditPath(meta.account_uuid, 'investments')}>Its mix and look-through →</RouterLink>
                  </TextLink>
                </Flex>
              )}
            </Box>
            {paychecks && <PaycheckNotice paychecks={paychecks} ownerName={ownerName} today={today} onUse={included ? useYear : null} />}
            <ToggleField
              label={isScenario ? 'In this scenario' : 'In this plan'}
              {...(leftOutByLimit && {
                hint: `Included, but left out by the limit: the plan includes at most ${RETIREMENT_LIMITS.plan_accounts} accounts, those it chose first, then the largest balances. Leave out another to make room for this one, or leave this one out.`,
              })}
              checked={included}
              onCheckedChange={(checked) => setValue('included', checked, { shouldDirty: true })}
            />
            {leftOutByLimit && (
              <Flex>
                <Button type="button" size="2" variant="soft" color="gray" loading={formState.isSubmitting} onClick={leaveOut}>
                  Leave out of the plan
                </Button>
              </Flex>
            )}
            {included && (
              <>
                <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
                  <SelectField
                    control={control}
                    name="contribution_kind"
                    id={id('contribution-kind')}
                    label="You add"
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
                      label={takesAfterTax ? 'Your deferrals' : 'Your contributions'}
                      unit="% of salary"
                      hint={`Of ${salaryPerson ? `${salaryPerson.name}’s` : 'the owner’s'} salary, within the IRS limits`}
                      error={errors.contribution_percent}
                    />
                  ) : byAmounts ? (
                    <>
                      <AmountField
                        control={control}
                        name="pretax_contribution"
                        id={id('pretax')}
                        label="Pre-tax deferrals"
                        unit="/ year"
                        hint="With the Roth ones, within the deferral limit"
                        error={errors.pretax_contribution}
                      />
                      <AmountField control={control} name="roth_contribution" id={id('roth')} label="Roth deferrals" unit="/ year" hint="Level while the owner works" error={errors.roth_contribution} />
                    </>
                  ) : (
                    <AmountField
                      control={control}
                      name="annual_contribution"
                      id={id('contribution')}
                      label={takesAfterTax ? (effective === 'roth' ? 'Roth deferrals' : 'Pre-tax deferrals') : 'Your contributions'}
                      unit="/ year"
                      hint={takesAfterTax ? 'Level while the owner works, within the deferral limit' : 'Level while the owner works, within the IRS limits'}
                      error={errors.annual_contribution}
                    />
                  )}
                  {takesAfterTax && (
                    <>
                      <AmountField
                        control={control}
                        name="annual_after_tax_contribution"
                        id={id('after-tax')}
                        label="After-tax contributions"
                        unit="/ year"
                        hint="Not deferrals: held, with the employer’s money, to the plan’s yearly limit"
                        error={errors.annual_after_tax_contribution}
                      />
                      <SelectField
                        control={control}
                        name="after_tax_money"
                        id={id('after-tax-money')}
                        label="After-tax money is"
                        hint="Converted in the plan or rolled to a Roth IRA: a mega backdoor Roth"
                        choices={[
                          { value: 'converted', label: 'Converted to Roth' },
                          { value: 'kept', label: 'Left after-tax' },
                        ]}
                      />
                    </>
                  )}
                  <DateField
                    control={control}
                    name="contributions_as_of"
                    id={id('contributions-as-of')}
                    error={errors.contributions_as_of}
                    label="Contributions as of"
                    hint="The plan asks you to check them after a year."
                    latest={today}
                  />
                  <AmountField
                    control={control}
                    name="annual_employer_contribution"
                    id={id('employer')}
                    label="Employer contributions"
                    unit="/ year"
                    hint="A fixed amount, besides the match"
                    error={errors.annual_employer_contribution}
                  />
                  <TextNumberField
                    control={control}
                    name="employer_match_percent"
                    id={id('match')}
                    label="Employer match"
                    unit="% of yours"
                    hint="Up to the share of salary beside it. Empty for none."
                    error={errors.employer_match_percent}
                  />
                  <TextNumberField
                    control={control}
                    name="employer_match_limit_percent"
                    id={id('match-limit')}
                    label="Match up to"
                    unit="% of salary"
                    hint="It grows with the salary."
                    error={errors.employer_match_limit_percent}
                  />
                  {takesEmployerTreatment && (
                    <SelectField
                      control={control}
                      name="employer_contribution_treatment"
                      id={id('employer-treatment')}
                      label="Employer money is"
                      choices={[
                        { value: 'traditional', label: 'Traditional (pre-tax)' },
                        { value: 'roth', label: 'Roth' },
                      ]}
                    />
                  )}
                  <TextNumberField
                    control={control}
                    name="expected_return_percent"
                    id={id('return')}
                    label="Expected return"
                    unit="% / year"
                    placeholder="From the mix"
                    hint={`Before inflation. Empty: the plan’s returns for its mix${isScenario ? '; a scenario’s way to try another' : ''}.`}
                    error={errors.expected_return_percent}
                  />
                </Grid>
                {otherParts.length > 0 && (
                  <Text as="p" size="2" color="gray">
                    Its contributions are split to {otherParts.map((t) => TREATMENT_SHORT[t]).join(' and ')} too: saving pre-tax and Roth amounts here puts all of them in those two.
                  </Text>
                )}
                {mixed && contributionKind === 'percent' && (
                  <>
                    <ToggleField
                      label="Your contributions are split like the balance"
                      hint="Off to give your own split: say, all new money to Roth."
                      checked={sameAsBalance}
                      onCheckedChange={(checked) => setValue('contribution_same_as_balance', checked, { shouldDirty: true })}
                    />
                    {!sameAsBalance && <TaxSplitEditor control={control} name="contribution_split" idPrefix={id('contribution-split')} label="your contributions" error={contributionError} />}
                  </>
                )}
              </>
            )}
            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" loading={formState.isSubmitting}>
                Save for this {isScenario ? 'scenario' : 'plan'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/**
 * Accounts: one table of every account. What an account is (how it's taxed, its owner, its split
 * and mix) is the account's, read-only here with a link to edit it there; what goes in each year,
 * and whether it is in this plan, is the plan's, edited in a dialog (or several at once).
 */
const RetirementAccounts: React.FC<RetirementTabProps> = ({ answer, plan, isScenario, today }) => {
  const { data: accounts = EMPTY_LIST } = useAccountsQuery(true, { closed: true });
  const remove = useDeleteRetirementAccountSettingsMutation();
  const resetFields = useResetRetirementRowFieldsMutation();
  const [editing, setEditing] = useState<string | null>(null);
  const [busyField, setBusyField] = useState<{ account: string; field: string } | null>(null);
  const accountOf = useMemo(() => new Map(accounts.map((a) => [a.uuid, a])), [accounts]);
  const modelOf = useMemo(() => new Map(answer.model.accounts.map((a) => [a.uuid, a])), [answer.model.accounts]);
  const people = answer.model.people;
  const nameOf = (uuid: string | null) => (uuid ? (people.find((p) => p.uuid === uuid)?.name ?? '—') : 'Joint');

  const restoreBase = async (meta: RetirementModelAccountMeta) => {
    try {
      await remove.mutateAsync({ planUuid: plan.uuid, accountUuid: meta.account_uuid });
      toast.success(`${meta.name}: the base plan’s settings again`);
    } catch (err) {
      logger.error({ err }, 'Failed to remove a scenario account row');
      toast.error(retirementErrorText(err, 'Couldn’t change it').message);
    }
  };

  /** One group of a scenario's change of an account back to the base's (the group's lead names it); its other changes stay. */
  const takeBaseField = async (meta: RetirementModelAccountMeta, field: string) => {
    setBusyField({ account: meta.account_uuid, field });
    try {
      await resetFields.mutateAsync({ planUuid: plan.uuid, kind: 'accounts', rowUuid: meta.account_uuid, fields: [field] });
      toast.success(`${meta.name}: ${fieldLabel(field)} back to the base plan’s`);
    } catch (err) {
      logger.error({ err }, 'Failed to reset a scenario account field');
      toast.error(retirementErrorText(err, 'Couldn’t change it').message);
    } finally {
      setBusyField(null);
    }
  };

  const {
    selected,
    selectedRows: selectedAccounts,
    dialogOpen: bulkOpen,
    setDialogOpen: setBulkOpen,
    clear: clearSelection,
    toggle,
    checkedOf,
  } = usePlanRowSelection(plan.uuid, answer.accounts, (meta) => meta.account_uuid);
  const nameId = (uuid: string) => `retirement-account-name-${uuid}`;
  const allUuids = answer.accounts.map((meta) => meta.account_uuid);
  const allChecked = checkedOf(allUuids);

  // What the plan starts from: the balances of the accounts it includes and keeps.
  const inPlan = answer.accounts.filter((meta) => meta.in_model && modelOf.get(meta.account_uuid)?.included && meta.balance_cents !== null);
  const inPlanCents = inPlan.reduce((sum, meta) => sum + (meta.balance_cents ?? 0), 0);
  const editingMeta = answer.accounts.find((meta) => meta.account_uuid === editing);

  return (
    <PageStack roomy>
      <Notice variant="bar" tone="info" title="What an account is belongs to the account">
        How it’s taxed, its owner, its tax split and its mix are set on Edit account → Taxes &amp; retirement, for every plan at once. Here: whether it’s in this {isScenario ? 'scenario' : 'plan'}, and what goes in each year.
      </Notice>
      <TableCard
        title={`Accounts in ${plan.name}`}
        description="Balances today. Contributions a year, in today’s dollars."
        minWidth="1040px"
        actions={
          <Button size="2" variant="outline" color="gray" disabled={selectedAccounts.length === 0} onClick={() => setBulkOpen(true)}>
            Edit selected
          </Button>
        }
        {...(answer.accounts.length === 0 ? { empty: <EmptyState bare compact level="none" title="No accounts" description="Add the household’s accounts on the Accounts page." /> } : {})}
        {...(selectedAccounts.length > 0
          ? {
              toolbar: (
                <Flex align="center" gap="2" wrap="wrap" px="4" py="2" role="group" aria-label="Selected accounts">
                  <Text weight="medium" className={SMALL_TEXT} aria-live="polite">
                    {selectedAccounts.length} selected
                  </Text>
                  <Button type="button" size="2" variant="soft" onClick={() => setBulkOpen(true)}>
                    Change settings…
                  </Button>
                  <Button type="button" size="2" variant="ghost" onClick={clearSelection}>
                    Clear selection
                  </Button>
                </Flex>
              ),
            }
          : {})}
        {...(answer.accounts.length > 0
          ? {
              footer: (
                <Flex align="center" gap="3" wrap="wrap" px="4" py="3">
                  <Text size="2" color="gray">
                    {inPlan.length} of {accountsText(answer.accounts.length)} in the plan · <Money amount={centsToAmount(inPlanCents)} />
                  </Text>
                </Flex>
              ),
            }
          : {})}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell width="1%">
              <Flex align="center">
                <Checkbox aria-label="Select every account" checked={allChecked} onCheckedChange={() => toggle(allUuids)} />
              </Flex>
            </Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Account</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Taxed as</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Owner</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Balance</MoneyHeaderCell>
            <MoneyHeaderCell>You add / year</MoneyHeaderCell>
            <MoneyHeaderCell>Employer / year</MoneyHeaderCell>
            <Table.ColumnHeaderCell>In this plan</Table.ColumnHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {answer.accounts.map((meta) => {
            const model = modelOf.get(meta.account_uuid);
            const account = accountOf.get(meta.account_uuid);
            const contributionPercent = model?.contribution_percent ?? null;
            const match = model?.employer_match ?? null;
            const source = allocationSourceText(meta, today);
            const included = meta.in_model && model?.included === true;
            const paid = workplacePaychecks(answer, meta)?.deferrals ?? null;
            const afterTaxCents = model?.annual_after_tax_contribution_cents ?? 0;
            return (
              <TableRow key={meta.account_uuid} {...(included ? {} : { className: 'opacity-70' })}>
                <Table.Cell>
                  <Flex align="center">
                    {/* Named by the account itself (under "Select every account"), so the row still reads as the account first. */}
                    <Checkbox aria-labelledby={nameId(meta.account_uuid)} checked={selected.has(meta.account_uuid)} onCheckedChange={() => toggle([meta.account_uuid])} />
                  </Flex>
                </Table.Cell>
                <Table.RowHeaderCell>
                  <Flex direction="column" gap="1">
                    <TextLink asChild weight="bold" underline="always" highContrast color="gray">
                      <RouterLink to={`/accounts/${meta.account_uuid}`} id={nameId(meta.account_uuid)}>
                        {meta.name}
                      </RouterLink>
                    </TextLink>
                    <Text color="gray" className={SMALL_TEXT}>
                      {vocabularyLabel(ACCOUNT_TYPE_LABELS, account?.account_type ?? meta.account_type)}
                    </Text>
                    {source.stale && (
                      <Text color="amber" className={SMALL_TEXT}>
                        {source.stale}
                      </Text>
                    )}
                    <ScenarioChange
                      source={meta.source}
                      isScenario={isScenario}
                      what={meta.name}
                      kind="accounts"
                      fields={meta.settings?.overridden_fields}
                      onUseBase={() => void restoreBase(meta)}
                      onUseBaseField={(field) => void takeBaseField(meta, field)}
                      busyField={busyField?.account === meta.account_uuid ? busyField.field : null}
                      busy={remove.isPending}
                    />
                  </Flex>
                </Table.RowHeaderCell>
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
                    <Text color="gray" title={TREATMENT_LABELS[meta.suggested_tax_treatment]}>
                      {TREATMENT_SHORT[meta.suggested_tax_treatment]} (suggested)
                    </Text>
                  )}
                </Table.Cell>
                <Table.Cell>{nameOf(meta.owner_person_uuid)}</Table.Cell>
                <MoneyCell>{meta.balance_cents === null ? <Text color="gray">Unavailable</Text> : <Money amount={centsToAmount(meta.balance_cents)} />}</MoneyCell>
                <MoneyCell>
                  {model && model.annual_contribution_cents > 0 ? <Money amount={centsToAmount(model.annual_contribution_cents)} wholeUnits /> : contributionPercent === null ? '—' : null}
                  {contributionPercent !== null && (
                    <Text as="div" color="gray" className={SMALL_TEXT}>
                      {contributionPercent > 0 ? `${percentText(contributionPercent)} of salary` : 'Nothing of salary'}
                    </Text>
                  )}
                  {afterTaxCents > 0 && (
                    <Text as="div" color="gray" className={SMALL_TEXT}>
                      and {projectedMoney(afterTaxCents)} after tax
                    </Text>
                  )}
                  {paid && (
                    <Text as="div" color="gray" className={SMALL_TEXT}>
                      From paychecks, {paid.year}: {projectedMoney(paid.total_cents)} of {projectedMoney(paid.limit_cents)}
                      {paid.after_tax_cents > 0 && `, ${projectedMoney(paid.after_tax_cents)} after tax`}
                    </Text>
                  )}
                </MoneyCell>
                <MoneyCell>
                  {model && model.annual_employer_contribution_cents > 0 ? <Money amount={centsToAmount(model.annual_employer_contribution_cents)} wholeUnits /> : match === null ? '—' : null}
                  {match !== null && (
                    <Text as="div" color="gray" className={SMALL_TEXT}>
                      Match {percentText(match.percent)} up to {percentText(match.up_to_percent)}
                    </Text>
                  )}
                  {paid && (
                    <Text as="div" color="gray" className={SMALL_TEXT}>
                      From paychecks, {paid.year}: {projectedMoney(paid.employer_match_cents)} match
                    </Text>
                  )}
                </MoneyCell>
                <Table.Cell>
                  <Flex align="center" gap="2">
                    <Dot tone={included ? 'green' : 'gray'} size="2" />
                    <Text size="2" className="whitespace-nowrap">{included ? 'In the plan' : meta.balance_unavailable ? 'No balance' : meta.left_out_for_limit ? `Left out (limit of ${RETIREMENT_LIMITS.plan_accounts})` : 'Not in the plan'}</Text>
                  </Flex>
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
          planName={plan.name}
          isScenario={isScenario}
          people={people}
          today={today}
          paychecks={workplacePaychecks(answer, editingMeta)}
        />
      )}
      {bulkOpen && selectedAccounts.length > 0 && (
        <AccountsBulkDialog open onOpenChange={setBulkOpen} accounts={selectedAccounts} allAccounts={answer.accounts} planUuid={plan.uuid} isScenario={isScenario} onDone={clearSelection} />
      )}
    </PageStack>
  );
};

export default RetirementAccounts;
