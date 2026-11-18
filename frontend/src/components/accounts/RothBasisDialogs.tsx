import React, { useId } from 'react';
import { Controller, useFieldArray, useForm, useWatch } from 'react-hook-form';
import { Button, Dialog, Flex, Grid, IconButton, Select, Text, TextField } from '@radix-ui/themes';
import { Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  BASIS_RULE_KINDS,
  BASIS_RULE_SOURCES,
  type BasisMatchMethod,
  type BasisRule,
  type BasisRuleDirection,
  type BasisRuleKind,
  type BasisRuleSource,
  type BasisTaxYearRule,
  type RetirementBasisAnswer,
} from '@nuggets/shared';
import CurrencyInput from '../CurrencyInput';
import RadixDatePicker from '../RadixDatePicker';
import { FormField, ToggleField } from '../FormSection';
import FormActions from '../FormActions';
import { nullableAmountInput } from '../forms/optionalAmount';
import { useFormReset } from '../../hooks/useFormReset';
import { useAccountsQuery, useCreateBasisRule, usePutBasisOpening, useRecordBasisConversion, useUpdateBasisRule } from '../../hooks/queries';
import { apiErrorMessage } from '../../utils/errors';
import { todayLocal } from '../../utils/dateUtils';
import { EMPTY_LIST } from '../../utils/emptyList';
import { BASIS_KIND_LABEL, BASIS_RULE_SOURCE_LABEL, amountText } from './rothBasisWords';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountUuid: string;
}

/** A tax year typed in a box: a whole number, or null for an empty box. */
const yearOf = (text: string): number | null => (/^\d{4}$/.test(text.trim()) ? Number(text.trim()) : null);

// ---------------------------------------------------------------------------- the opening basis

interface OpeningForm {
  asOf: string;
  rothContributions: number | null;
  afterTaxBasis: number | null;
  firstTaxYear: string;
  /** Each conversion: its year, its amount, and the part taxable when converted (null: all of it). */
  conversions: { taxYear: string; amount: number | null; taxable: number | null }[];
}

const openingDefaults = (basis: RetirementBasisAnswer): OpeningForm => {
  const opening = basis.entries.filter((e) => e.opening);
  const contributions = opening.find((e) => e.kind === 'opening' && e.source === 'roth');
  const afterTax = opening.find((e) => e.kind === 'opening' && e.source === 'after_tax');
  return {
    asOf: opening[0]?.entry_date ?? todayLocal(),
    rothContributions: contributions ? Number(contributions.amount) : null,
    afterTaxBasis: afterTax ? Number(afterTax.amount) : null,
    firstTaxYear: basis.layers.first_tax_year_set === null ? '' : String(basis.layers.first_tax_year_set),
    conversions: opening
      .filter((e) => e.kind === 'conversion')
      .map((e) => ({ taxYear: String(e.tax_year), amount: Number(e.amount), taxable: e.taxable_amount === null ? null : Number(e.taxable_amount) })),
  };
};

/**
 * The account's basis before its history in the ledger: its Roth contributions as of a day (from
 * the custodian's statement or the IRS's Form 5498s), each conversion by its tax year, its
 * after-tax basis, and the first Roth contribution's year. Saving replaces the opening basis set before.
 */
export const OpeningBasisDialog: React.FC<DialogProps & { basis: RetirementBasisAnswer }> = ({ open, onOpenChange, accountUuid, basis }) => {
  const ids = useId();
  const put = usePutBasisOpening();
  const { control, handleSubmit, reset, register } = useForm<OpeningForm>({ defaultValues: openingDefaults(basis) });
  useFormReset(reset, openingDefaults(basis), [open]);
  const conversions = useFieldArray({ control, name: 'conversions' });

  const onSubmit = async (form: OpeningForm) => {
    const firstYear = form.firstTaxYear.trim() === '' ? null : yearOf(form.firstTaxYear);
    if (form.firstTaxYear.trim() !== '' && firstYear === null) {
      toast.error('The first Roth year is a year, like 2015.');
      return;
    }
    const rows = form.conversions.filter((c) => c.taxYear.trim() !== '' || c.amount !== null);
    if (rows.some((c) => yearOf(c.taxYear) === null || c.amount === null || Number.isNaN(c.amount))) {
      toast.error('Each conversion takes its tax year and its amount.');
      return;
    }
    try {
      await put.mutateAsync({
        accountUuid,
        body: {
          as_of: form.asOf,
          roth_contributions: amountText(form.rothContributions ?? 0),
          after_tax_basis: amountText(form.afterTaxBasis ?? 0),
          conversions: rows.map((c) => ({
            tax_year: yearOf(c.taxYear) ?? 0,
            amount: amountText(c.amount ?? 0),
            // Kept as stored, or as typed: only the taxable part owes the 10% within five years.
            ...(c.taxable !== null && !Number.isNaN(c.taxable) ? { taxable_amount: amountText(c.taxable) } : {}),
          })),
          first_tax_year: firstYear,
        },
      });
      toast.success('Opening basis saved');
      onOpenChange(false);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not save the opening basis'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>Opening basis</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          What the account held before its history here: the Roth contributions you made (your custodian’s statement or Form 5498s say), each
          conversion by its tax year, and any after-tax money. Saving replaces the opening basis set before.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <Grid columns={{ initial: '1', sm: '2' }} gap="3">
              <FormField label="As of" htmlFor={`${ids}-asof`}>
                <Controller control={control} name="asOf" render={({ field }) => <RadixDatePicker id={`${ids}-asof`} aria-label="As of" value={field.value} onChange={field.onChange} latest={todayLocal()} />} />
              </FormField>
              <FormField label="First Roth contribution’s year" htmlFor={`${ids}-first`} hint="Starts the five-year clock for the earnings.">
                <TextField.Root id={`${ids}-first`} inputMode="numeric" placeholder="2015" {...register('firstTaxYear')} />
              </FormField>
              <FormField label="Roth contributions" htmlFor={`${ids}-roth`}>
                <Controller
                  control={control}
                  name="rothContributions"
                  render={({ field }) => <CurrencyInput id={`${ids}-roth`} {...nullableAmountInput(field.value, field.onChange)} onBlur={field.onBlur} placeholder="0.00" />}
                />
              </FormField>
              <FormField label="After-tax basis" htmlFor={`${ids}-after`} hint="After-tax money in a workplace plan (recorded; not yet in the plan).">
                <Controller
                  control={control}
                  name="afterTaxBasis"
                  render={({ field }) => <CurrencyInput id={`${ids}-after`} {...nullableAmountInput(field.value, field.onChange)} onBlur={field.onBlur} placeholder="0.00" />}
                />
              </FormField>
            </Grid>
            <Flex direction="column" gap="2">
              <Text size="2" weight="medium">
                Conversions
              </Text>
              {conversions.fields.map((row, i) => (
                <Flex key={row.id} gap="2" align="end" wrap="wrap">
                  <FormField label="Tax year" htmlFor={`${ids}-cy-${i}`}>
                    <TextField.Root id={`${ids}-cy-${i}`} inputMode="numeric" placeholder="2021" {...register(`conversions.${i}.taxYear`)} />
                  </FormField>
                  <FormField label="Amount" htmlFor={`${ids}-ca-${i}`}>
                    <Controller
                      control={control}
                      name={`conversions.${i}.amount`}
                      render={({ field }) => <CurrencyInput id={`${ids}-ca-${i}`} {...nullableAmountInput(field.value, field.onChange)} onBlur={field.onBlur} placeholder="0.00" />}
                    />
                  </FormField>
                  <FormField label="Taxable when converted" htmlFor={`${ids}-ct-${i}`}>
                    <Controller
                      control={control}
                      name={`conversions.${i}.taxable`}
                      render={({ field }) => <CurrencyInput id={`${ids}-ct-${i}`} {...nullableAmountInput(field.value, field.onChange)} onBlur={field.onBlur} placeholder="All of it" />}
                    />
                  </FormField>
                  <IconButton type="button" variant="ghost" color="gray" aria-label={`Remove conversion ${i + 1}`} onClick={() => conversions.remove(i)}>
                    <Trash2 size={16} />
                  </IconButton>
                </Flex>
              ))}
              <Flex>
                <Button type="button" variant="soft" color="gray" size="1" onClick={() => conversions.append({ taxYear: '', amount: null, taxable: null })}>
                  <Plus size={14} /> Add a conversion
                </Button>
              </Flex>
            </Flex>
            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" disabled={put.isPending}>
                {put.isPending ? 'Saving…' : 'Save opening basis'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

// ---------------------------------------------------------------------------- a conversion

interface ConversionForm {
  amount: number | null;
  taxYear: string;
  entryDate: string;
  fromSource: 'pre_tax' | 'employer' | 'after_tax';
}

const conversionDefaults = (): ConversionForm => ({ amount: null, taxYear: String(new Date().getFullYear()), entryDate: todayLocal(), fromSource: 'pre_tax' });

/** Pre-tax money converted to Roth inside the account (an in-plan Roth conversion): its two sides, with no transaction. */
export const ConversionDialog: React.FC<DialogProps> = ({ open, onOpenChange, accountUuid }) => {
  const ids = useId();
  const record = useRecordBasisConversion();
  const { control, handleSubmit, reset, register } = useForm<ConversionForm>({ defaultValues: conversionDefaults() });
  useFormReset(reset, conversionDefaults(), [open]);

  const onSubmit = async (form: ConversionForm) => {
    const year = yearOf(form.taxYear);
    if (form.amount === null || Number.isNaN(form.amount) || form.amount <= 0 || year === null) {
      toast.error('A conversion takes an amount above 0 and its tax year.');
      return;
    }
    try {
      await record.mutateAsync({ accountUuid, body: { amount: amountText(form.amount), tax_year: year, entry_date: form.entryDate, from_source: form.fromSource } });
      toast.success('Conversion recorded');
      onOpenChange(false);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not record the conversion'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>Record a conversion</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Money converted to Roth inside this account. Taken out before 59½ within five tax years of the conversion (its year the first), it owes the
          10% additional tax.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <Grid columns={{ initial: '1', sm: '2' }} gap="3">
              <FormField label="Amount" htmlFor={`${ids}-amount`} required>
                <Controller
                  control={control}
                  name="amount"
                  render={({ field }) => <CurrencyInput id={`${ids}-amount`} {...nullableAmountInput(field.value, field.onChange)} onBlur={field.onBlur} placeholder="0.00" />}
                />
              </FormField>
              <FormField label="Tax year" htmlFor={`${ids}-year`} required>
                <TextField.Root id={`${ids}-year`} inputMode="numeric" {...register('taxYear')} />
              </FormField>
              <FormField label="Date" htmlFor={`${ids}-date`}>
                <Controller control={control} name="entryDate" render={({ field }) => <RadixDatePicker id={`${ids}-date`} aria-label="Date" value={field.value} onChange={field.onChange} />} />
              </FormField>
              <FormField label="Converted from" htmlFor={`${ids}-from`}>
                <Controller
                  control={control}
                  name="fromSource"
                  render={({ field }) => (
                    <Select.Root value={field.value} onValueChange={field.onChange}>
                      <Select.Trigger id={`${ids}-from`} />
                      <Select.Content>
                        <Select.Item value="pre_tax">Pre-tax</Select.Item>
                        <Select.Item value="employer">Employer (pre-tax)</Select.Item>
                        <Select.Item value="after_tax">After-tax</Select.Item>
                      </Select.Content>
                    </Select.Root>
                  )}
                />
              </FormField>
            </Grid>
            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" disabled={record.isPending}>
                {record.isPending ? 'Recording…' : 'Record conversion'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

// ---------------------------------------------------------------------------- a rule

interface RuleForm {
  name: string;
  priority: string;
  isActive: boolean;
  direction: BasisRuleDirection;
  counterpartUuid: string;
  matchMethod: BasisMatchMethod | 'none';
  matchText: string;
  resultKind: BasisRuleKind;
  resultSource: BasisRuleSource;
  taxYearRule: BasisTaxYearRule;
}

const NO_COUNTERPART = 'any';

const ruleDefaults = (rule: BasisRule | null): RuleForm => ({
  name: rule?.name ?? '',
  priority: String(rule?.priority ?? 0),
  isActive: rule?.is_active ?? true,
  direction: rule?.direction ?? 'in',
  counterpartUuid: rule?.counterpart_account_uuid ?? NO_COUNTERPART,
  matchMethod: rule?.match_method ?? 'none',
  matchText: rule?.match_text ?? '',
  resultKind: rule?.result_kind ?? 'contribution',
  resultSource: rule?.result_source ?? 'roth',
  taxYearRule: rule?.tax_year_rule ?? 'date_year',
});

/** A rule the bank sync tags the account's new transactions by: what it matches, and what it says they are. */
export const BasisRuleDialog: React.FC<DialogProps & { rule: BasisRule | null }> = ({ open, onOpenChange, accountUuid, rule }) => {
  const ids = useId();
  const create = useCreateBasisRule();
  const update = useUpdateBasisRule();
  const accounts = useAccountsQuery().data ?? EMPTY_LIST;
  const { control, handleSubmit, reset, register } = useForm<RuleForm>({ defaultValues: ruleDefaults(rule) });
  useFormReset(reset, ruleDefaults(rule), [open, rule?.uuid]);
  const matchMethod = useWatch({ control, name: 'matchMethod' });
  const direction = useWatch({ control, name: 'direction' });
  const pending = create.isPending || update.isPending;

  const onSubmit = async (form: RuleForm) => {
    const priority = Number(form.priority);
    const body = {
      name: form.name.trim(),
      priority: Number.isInteger(priority) ? priority : 0,
      is_active: form.isActive,
      direction: form.direction,
      counterpart_account_uuid: form.counterpartUuid === NO_COUNTERPART ? null : form.counterpartUuid,
      match_method: form.matchMethod === 'none' ? null : form.matchMethod,
      match_text: form.matchMethod === 'none' ? null : form.matchText.trim(),
      result_kind: form.direction === 'out' ? ('distribution' as const) : form.resultKind === 'distribution' ? ('contribution' as const) : form.resultKind,
      result_source: form.resultSource,
      tax_year_rule: form.taxYearRule,
    };
    try {
      if (rule) await update.mutateAsync({ uuid: rule.uuid, body });
      else await create.mutateAsync({ accountUuid, body });
      toast.success(rule ? 'Rule saved' : 'Rule added');
      onOpenChange(false);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not save the rule'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>{rule ? 'Edit tax rule' : 'Add a tax rule'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          The bank sync tags each new transaction of this account by the first active rule that matches, lowest priority first. A transaction someone
          tagged is never changed.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <Grid columns={{ initial: '1', sm: '2' }} gap="3">
              <FormField label="Name" htmlFor={`${ids}-name`} required>
                <TextField.Root id={`${ids}-name`} {...register('name')} placeholder="Payroll Roth deferral" />
              </FormField>
              <FormField label="Priority" htmlFor={`${ids}-priority`}>
                <TextField.Root id={`${ids}-priority`} inputMode="numeric" {...register('priority')} />
              </FormField>
              <FormField label="Money" htmlFor={`${ids}-direction`}>
                <Controller
                  control={control}
                  name="direction"
                  render={({ field }) => (
                    <Select.Root value={field.value} onValueChange={field.onChange}>
                      <Select.Trigger id={`${ids}-direction`} />
                      <Select.Content>
                        <Select.Item value="in">Deposits</Select.Item>
                        <Select.Item value="out">Withdrawals</Select.Item>
                      </Select.Content>
                    </Select.Root>
                  )}
                />
              </FormField>
              <FormField label="From or to account" htmlFor={`${ids}-counterpart`}>
                <Controller
                  control={control}
                  name="counterpartUuid"
                  render={({ field }) => (
                    <Select.Root value={field.value} onValueChange={field.onChange}>
                      <Select.Trigger id={`${ids}-counterpart`} />
                      <Select.Content>
                        <Select.Item value={NO_COUNTERPART}>Any</Select.Item>
                        {accounts
                          .filter((a) => a.uuid !== accountUuid)
                          .map((a) => (
                            <Select.Item key={a.uuid} value={a.uuid}>
                              {a.name}
                            </Select.Item>
                          ))}
                      </Select.Content>
                    </Select.Root>
                  )}
                />
              </FormField>
              <FormField label="Description" htmlFor={`${ids}-method`}>
                <Controller
                  control={control}
                  name="matchMethod"
                  render={({ field }) => (
                    <Select.Root value={field.value} onValueChange={field.onChange}>
                      <Select.Trigger id={`${ids}-method`} />
                      <Select.Content>
                        <Select.Item value="none">Any description</Select.Item>
                        <Select.Item value="contains">Contains</Select.Item>
                        <Select.Item value="regex">Matches a regular expression</Select.Item>
                      </Select.Content>
                    </Select.Root>
                  )}
                />
              </FormField>
              {matchMethod !== 'none' && (
                <FormField label="Text" htmlFor={`${ids}-text`} required>
                  <TextField.Root id={`${ids}-text`} {...register('matchText')} placeholder="ROTH" />
                </FormField>
              )}
              {direction === 'in' && (
                <FormField label="Tag as" htmlFor={`${ids}-kind`}>
                  <Controller
                    control={control}
                    name="resultKind"
                    render={({ field }) => (
                      <Select.Root value={field.value === 'distribution' ? 'contribution' : field.value} onValueChange={field.onChange}>
                        <Select.Trigger id={`${ids}-kind`} />
                        <Select.Content>
                          {BASIS_RULE_KINDS.filter((k) => k !== 'distribution').map((k) => (
                            <Select.Item key={k} value={k}>
                              {BASIS_KIND_LABEL[k]}
                            </Select.Item>
                          ))}
                        </Select.Content>
                      </Select.Root>
                    )}
                  />
                </FormField>
              )}
              <FormField label="Source" htmlFor={`${ids}-source`}>
                <Controller
                  control={control}
                  name="resultSource"
                  render={({ field }) => (
                    <Select.Root value={field.value} onValueChange={field.onChange}>
                      <Select.Trigger id={`${ids}-source`} />
                      <Select.Content>
                        {BASIS_RULE_SOURCES.filter((s) => s !== 'plan_split' || direction === 'in').map((s) => (
                          <Select.Item key={s} value={s}>
                            {BASIS_RULE_SOURCE_LABEL[s]}
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </Select.Root>
                  )}
                />
              </FormField>
              <FormField label="Tax year" htmlFor={`${ids}-year`}>
                <Controller
                  control={control}
                  name="taxYearRule"
                  render={({ field }) => (
                    <Select.Root value={field.value} onValueChange={field.onChange}>
                      <Select.Trigger id={`${ids}-year`} />
                      <Select.Content>
                        <Select.Item value="date_year">The transaction’s year</Select.Item>
                        <Select.Item value="ask_if_before_april_15">Its year, asked about January 1 to April 15</Select.Item>
                      </Select.Content>
                    </Select.Root>
                  )}
                />
              </FormField>
            </Grid>
            <Controller
              control={control}
              name="isActive"
              render={({ field }) => <ToggleField label="Active" hint="An inactive rule tags nothing." checked={field.value} onCheckedChange={field.onChange} />}
            />
            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" disabled={pending}>
                {pending ? 'Saving…' : rule ? 'Save rule' : 'Add rule'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

