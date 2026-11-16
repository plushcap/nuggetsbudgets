import React, { useId } from 'react';
import { type UseFormReturn, Controller } from 'react-hook-form';
import { toast } from 'react-hot-toast';
import { Button, Flex, Select, TextField } from '@radix-ui/themes';
import FormSelectRoot from './FormSelectRoot';
import type { Tag } from '../../services/api';
import type { BudgetItemFormData } from '../../types/forms';
import {
  useCategoriesQuery,
  useMerchantsQuery,
  useCreateMerchantMutation,
} from '../../hooks/queries';
import { logger } from '../../utils/logger';
import { calculateNextPaymentDate } from '../../utils/billSchedule';
import { EMPTY_LIST } from '../../utils/emptyList';
import { centsToAmount, perMonthRoundedUp, toCents } from '../../utils/currency';
import RadixDatePicker from '../RadixDatePicker';
import CurrencyInput from '../CurrencyInput';
import RadixMerchantSelector from '../RadixMerchantSelector';
import FormSection, { FormField, ToggleField, fieldHintId } from '../FormSection';
import Notice from '../Notice';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { fieldErrorProps, fieldErrorDescribedBy } from './FieldError';
import { optionalAmountInput } from './optionalAmount';
import { AppearanceFields, AutoTagField, InstructionsField, NotesField, OptionalDate, TagFields, asBudgetItemForm } from './budgetItemFormParts';
import type { StartingBalanceDateControl } from '../budget/DefinitionLock';

/**
 * Bill form shape + defaults, co-located with the shared fields component.
 * Create and edit share the same fields including the tag sections — the add
 * page applies the selected tags after the item is created (it has no uuid
 * until then), the edit page persists them immediately.
 */
export interface BillFormData extends BudgetItemFormData {
  name: string;
  isbill?: boolean;
  recurring_payment?: boolean;
  recurring_payment_amount?: number;
  recurring_payment_frequency?: number;
  recurring_next_payment_date?: string;
  recurring_amount_varies?: boolean;
}

export const createDefaultBillForm = (): BillFormData => ({
  name: '',
  isbill: true,
  recurring_payment: true,
  expense_type: 'Expense',
  priority: 'Essential',
  type: 'Monthly',
  subtype: 'Fixed',
  rollover: false,
  notes: '',
  instructions: '',
  color: '#F59E0B',
  icon: 'Receipt',
  category_id: null,
  merchant_id: null,
});

/** Live, backend-calculated budget figures for the current period (edit only). */
export interface BillCurrentBudgetData {
  calculated_budget: number;
  calculated_actual: number;
  calculated_remaining: number;
  calculated_transfers: number;
}


interface BillFormFieldsProps {
  form: UseFormReturn<BillFormData>;
  loading?: boolean;
  tags: Tag[];
  selectedTags: Tag[];
  onTagsChange: (tags: Tag[]) => void;
  autoTag: Tag | null;
  onAutoTagChange: (tag: Tag | null) => void;
  /** Existing item uuid for the report-namespace selector; null until created. */
  budgetItemUuid?: string | null | undefined;
  /** Live budget figures for the validation calc; null on the add page. */
  currentBudgetData?: BillCurrentBudgetData | null;
  /** Something before the name, in the first group, which then has no heading: the add page's kind switch. */
  leading?: React.ReactNode;
  /**
   * The bill's history fixes its kind (the server's `definition_locked`): whether it saves up
   * (`rollover`). A monthly bill is paid from the month's budget and a less frequent one saves
   * up, so the frequencies that would make it the other kind are disabled, with the reason.
   */
  kindLocked?: { rollover: boolean } | null;
  /** Under the starting balance: where a change of it is filed when its month is closed (the edit page's). */
  startingBalanceNote?: string | null;
  /**
   * How the starting balance date may change (the server's `starting_balance_date`, through
   * startingBalanceDateControl): the days the picker offers, whether it is off, and why.
   */
  startingBalanceDate?: StartingBalanceDateControl | null;
  /** Whether "More" starts open: the edit page opens it, the add page leaves it folded. */
  moreOpen?: boolean;
}

/** The icon and colour a bill has until it is given its own. */
const DEFAULT_ICON = 'Receipt';
const DEFAULT_COLOR = '#F59E0B';

/** How often a bill is due, in months. */
/** Under the frequency of a bill whose history fixes its kind: which frequencies it keeps, and why. */
const kindLockedHint = (rollover: boolean): string =>
  `${rollover
    ? 'This bill saves up between payments, so it can’t become monthly'
    : 'This bill is paid from each month’s budget, so it can’t become less frequent'}: it has transactions or budget history, and past months would show differently. Make a new bill for the new schedule, and archive this one.`;

const FREQUENCIES = [
  [1, 'Monthly'],
  [2, 'Every 2 Months'],
  [3, 'Quarterly (3 Months)'],
  [6, 'Every 6 Months'],
  [12, 'Yearly (12 Months)'],
  [24, 'Every 2 Years'],
] as const;

/**
 * The add and edit bill forms' fields, as the groups of an entry form (`FormSection`s): the
 * bill, its schedule (what makes it a bill), the envelope a bill due less often than monthly
 * saves up in, and the rarely used rest folded under "More". The page supplies the card and the
 * buttons.
 */
const BillFormFields: React.FC<BillFormFieldsProps> = ({
  form,
  loading,
  tags,
  selectedTags,
  onTagsChange,
  autoTag,
  onAutoTagChange,
  budgetItemUuid = null,
  currentBudgetData = null,
  leading,
  kindLocked = null,
  startingBalanceNote = null,
  startingBalanceDate = null,
  moreOpen = false,
}) => {
  const fieldId = useId();
  const id = (name: string) => `${fieldId}-${name}`;
  const { register, control, watch, setValue, formState: { errors } } = form;
  const shared = asBudgetItemForm(form);

  const { data: categories = [] } = useCategoriesQuery();
  const { data: merchants = EMPTY_LIST } = useMerchantsQuery({ lite: true });
  const createMerchantMutation = useCreateMerchantMutation();
  const isCreatingMerchant = createMerchantMutation.isPending;

  // The chosen merchant lives in the form as merchant_id; the picker shows its name.
  const watchedMerchantId = watch('merchant_id');
  const merchantName = (watchedMerchantId && merchants.find(m => m.id === watchedMerchantId)?.name) || '';

  const watchedBillAmount = watch('recurring_payment_amount');
  const watchedDefaultBudget = watch('default_budget_amount');
  const watchedFrequency = watch('recurring_payment_frequency');
  const watchedTarget = watch('rollover_target_amount');
  const watchedStarting = watch('rollover_starting_balance');
  const watchedNextDate = watch('recurring_next_payment_date');
  const showRecurringSection = !!watchedFrequency && watchedFrequency > 1;
  const showEnvelopeWarning = (watchedBillAmount || 0) > 0 && (watchedTarget || 0) > (watchedBillAmount || 0);

  const handleCreateMerchant = async (merchantName: string) => {
    if (!merchantName.trim()) return;
    try {
      const newMerchant = await createMerchantMutation.mutateAsync({ name: merchantName.trim() });

      setValue('merchant_id', newMerchant.id, { shouldDirty: true });

      toast.success(`Merchant "${merchantName}" created successfully!`);
    } catch (error) {
      logger.error({ err: error }, 'Failed to create merchant');
      toast.error('Failed to create merchant');
    }
  };

  // The budget check: what the bill needs put aside each month to be covered when it is due,
  // against the monthly budget entered.
  const billAmount = watchedBillAmount || 0;
  const defaultBudgetAmount = watchedDefaultBudget || 0;
  const frequency = watchedFrequency || 1;
  // The live calculated balance, falling back to the entered starting balance for new bills
  // (no period data yet).
  const currentBalance = currentBudgetData ? Math.max(0, currentBudgetData.calculated_remaining) : (watchedStarting || 0);
  // Months until the next payment date: the frequency when it can't be worked out.
  const nextPaymentDate = calculateNextPaymentDate(watchedNextDate, watchedFrequency);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const monthsUntilPayment = nextPaymentDate
    ? Math.max(1, (nextPaymentDate.getFullYear() - today.getFullYear()) * 12 + (nextPaymentDate.getMonth() - today.getMonth()))
    : frequency;
  // In whole cents, rounded up to the cent: a float's Math.ceil(x * 100) asked for $150.31 of
  // a $150.30 bill.
  const checked = billAmount > 0 && defaultBudgetAmount > 0;
  const requiredBudgetAmount = checked
    ? perMonthRoundedUp(centsToAmount(Math.max(0, toCents(billAmount) - toCents(currentBalance))), monthsUntilPayment)
    : 0;
  const tooLow = checked && defaultBudgetAmount < requiredBudgetAmount;
  const tooHigh = checked && !tooLow && defaultBudgetAmount > requiredBudgetAmount * 1.05;

  const handleAutoFix = () => {
    setValue('default_budget_amount', requiredBudgetAmount);
    if (frequency > 1 && (!watchedTarget || watchedTarget === 0)) {
      setValue('rollover_target_amount', billAmount);
    }
    toast.success('Budget amounts updated with correct values');
  };

  const moreHasError = Boolean(errors.notes || errors.instructions || errors.icon || errors.color);

  return (
    <>
      <FormSection {...(leading ? {} : { title: 'The bill' })}>
        {leading}

        <FormField label="Name" htmlFor={id('name')} required error={errors.name?.message}>
          <TextField.Root
            id={id('name')}
            size="3"
            autoComplete="off"
            placeholder="e.g. Electric Bill, Internet Service"
            {...register('name')}
            {...fieldErrorProps(id('name'), errors.name)}
          />
        </FormField>

        <FormField label="Merchant" htmlFor={id('merchant')} labelId={id('merchant-label')}>
          <RadixMerchantSelector
            aria-labelledby={id('merchant-label')}
            value={merchantName}
            onChange={() => { /* the name follows merchant_id */ }}
            onSelectMerchant={(merchant) => setValue('merchant_id', merchant ? merchant.id : null, { shouldDirty: true })}
            onCreateNew={isCreatingMerchant ? undefined : (name) => void handleCreateMerchant(name)}
            merchants={merchants}
            placeholder="Search for a merchant..."
            size="3"
            clearable
          />
        </FormField>

        <FormField label="Amount" htmlFor={id('amount')} error={errors.recurring_payment_amount?.message}>
          <Controller
            control={control}
            name="recurring_payment_amount"
            render={({ field }) => (
              <CurrencyInput
                id={id('amount')}
                // Mirror bill amount into the envelope target amount.
                {...optionalAmountInput(field, (amount) => setValue('rollover_target_amount', amount))}
                {...fieldErrorProps(id('amount'), errors.recurring_payment_amount)}
                size="3"
              />
            )}
          />
        </FormField>

        <FormField label="Category" htmlFor={id('category')}>
          <Controller
            control={control}
            name="category_id"
            render={({ field }) => (
              <FormSelectRoot
                value={field.value?.toString() || 'null'}
                onValueChange={(value) => field.onChange(value && value !== 'null' ? parseInt(value) : null)}
                size="3"
              >
                <Select.Trigger id={id('category')} />
                <Select.Content>
                  <Select.Item value="null">None</Select.Item>
                  {categories.map((category) => (
                    <Select.Item key={category.id} value={category.id.toString()}>
                      {category.name}
                    </Select.Item>
                  ))}
                </Select.Content>
              </FormSelectRoot>
            )}
          />
        </FormField>

        <Controller
          control={control}
          name="recurring_amount_varies"
          render={({ field }) => (
            <ToggleField
              id={id('varies')}
              label="The amount varies"
              hint="It is then forecast from the last 3 payments."
              checked={field.value === true}
              onCheckedChange={(checked) => field.onChange(checked)}
            />
          )}
        />
      </FormSection>

      <FormSection title="Schedule">
        <FormField label="Frequency" htmlFor={id('frequency')} {...(kindLocked ? { hint: kindLockedHint(kindLocked.rollover) } : {})}>
          <Controller
            control={control}
            name="recurring_payment_frequency"
            render={({ field }) => (
              <FormSelectRoot
                value={(field.value || 1).toString()}
                onValueChange={(value) => field.onChange(parseInt(value))}
                size="3"
              >
                <Select.Trigger id={id('frequency')} {...(kindLocked ? { 'aria-describedby': fieldHintId(id('frequency')) } : {})} />
                <Select.Content>
                  {FREQUENCIES.map(([months, label]) => (
                    <Select.Item key={months} value={String(months)} disabled={kindLocked != null && (months > 1) !== kindLocked.rollover}>{label}</Select.Item>
                  ))}
                </Select.Content>
              </FormSelectRoot>
            )}
          />
        </FormField>

        <FormField label="First due date" htmlFor={id('first-due')} labelId={id('first-due-label')}>
          <Controller
            control={control}
            name="recurring_next_payment_date"
            render={({ field }) => (
              <RadixDatePicker
                id={id('first-due')}
                size="3"
                aria-labelledby={id('first-due-label')}
                value={field.value || ''}
                onChange={(value) => field.onChange(value || undefined)}
                placeholder="Pick a date"
              />
            )}
          />
        </FormField>

        <FormField
          label="Budget each month"
          htmlFor={id('budget')}
          error={errors.default_budget_amount?.message}
          hint="Left empty, it is worked out from the amount and how often it is due."
        >
          <Controller
            control={control}
            name="default_budget_amount"
            render={({ field }) => (
              <CurrencyInput
                id={id('budget')}
                {...optionalAmountInput(field)}
                {...fieldErrorProps(id('budget'), errors.default_budget_amount, !errors.default_budget_amount && fieldHintId(id('budget')))}
                size="3"
              />
            )}
          />
        </FormField>


        {tooLow && (
          <Flex direction="column" align="start" gap="2" gridColumn="1 / -1">
            <Notice tone="danger" title="Monthly budget is too low">
              {`${ledgerMoney(defaultBudgetAmount)} a month won’t cover this bill when it is due. It takes ${ledgerMoney(requiredBudgetAmount)} a month: (${ledgerMoney(billAmount)} − ${ledgerMoney(currentBalance)} current balance) ÷ ${monthsUntilPayment} month${monthsUntilPayment === 1 ? '' : 's'} until payment = ${ledgerMoney(requiredBudgetAmount)}`}
            </Notice>
            <Button type="button" size="2" variant="soft" color="red" onClick={handleAutoFix}>
              Set to {ledgerMoney(requiredBudgetAmount)} a month
            </Button>
          </Flex>
        )}
        {tooHigh && (
          <Flex direction="column" gridColumn="1 / -1">
            <Notice tone="warn" title="Budgeting more than it needs">
              {`${ledgerMoney(defaultBudgetAmount)} a month is ${ledgerMoney(defaultBudgetAmount - requiredBudgetAmount)} more than the ${ledgerMoney(requiredBudgetAmount)} this bill needs (over 5% above it). That money could be used elsewhere.`}
            </Notice>
          </Flex>
        )}
      </FormSection>

      {/* A bill due less often than monthly saves up between payments, as an envelope. */}
      {showRecurringSection && (
        <FormSection title="Envelope (saving up between payments)">
          <FormField
            label="Envelope target amount"
            htmlFor={id('target')}
            error={errors.rollover_target_amount?.message}
            {...(showEnvelopeWarning && !errors.rollover_target_amount ? { hint: 'The target is more than the bill’s amount.' } : {})}
          >
            <Controller
              control={control}
              name="rollover_target_amount"
              render={({ field }) => (
                <CurrencyInput
                  id={id('target')}
                  name="rollover_target_amount"
                  {...optionalAmountInput(field)}
                  {...fieldErrorProps(id('target'), errors.rollover_target_amount, showEnvelopeWarning && !errors.rollover_target_amount && fieldHintId(id('target')))}
                  size="3"
                />
              )}
            />
          </FormField>

          <FormField
            label="Envelope starting balance"
            htmlFor={id('starting')}
            error={errors.rollover_starting_balance?.message}
            {...(startingBalanceNote ? { hint: startingBalanceNote } : {})}
          >
            <Controller
              control={control}
              name="rollover_starting_balance"
              render={({ field }) => (
                <CurrencyInput
                  id={id('starting')}
                  name="rollover_starting_balance"
                  {...optionalAmountInput(field)}
                  {...fieldErrorProps(id('starting'), errors.rollover_starting_balance, startingBalanceNote ? fieldHintId(id('starting')) : undefined)}
                  size="3"
                  allowNegative
                />
              )}
            />
          </FormField>

          <FormField
            label="Starting balance date"
            htmlFor={id('starting-date')}
            labelId={id('starting-date-label')}
            error={errors.rollover_starting_balance_date?.message}
            {...(startingBalanceDate?.hint ? { hint: startingBalanceDate.hint } : {})}
          >
            <Controller
              control={control}
              name="rollover_starting_balance_date"
              render={({ field }) => (
                <OptionalDate
                  id={id('starting-date')}
                  labelId={id('starting-date-label')}
                  value={field.value}
                  onChange={(day) => field.onChange(day || null)}
                  what="starting balance date"
                  describedBy={fieldErrorDescribedBy(
                    id('starting-date'),
                    errors.rollover_starting_balance_date,
                    startingBalanceDate?.hint ? fieldHintId(id('starting-date')) : undefined,
                  )}
                  disabled={startingBalanceDate?.disabled === true}
                  canClear={startingBalanceDate?.canClear !== false}
                  earliest={startingBalanceDate?.earliest ?? null}
                  latest={startingBalanceDate?.latest ?? null}
                />
              )}
            />
          </FormField>
        </FormSection>
      )}

      <FormSection title="More" collapsible defaultOpen={moreOpen} forceOpen={moreHasError}>
        <AppearanceFields form={shared} idPrefix={fieldId} defaultIcon={DEFAULT_ICON} defaultColor={DEFAULT_COLOR} disabled={loading} />
        <AutoTagField idPrefix={fieldId} tags={tags} autoTag={autoTag} onAutoTagChange={onAutoTagChange} what="this bill" span="full" />
        <TagFields idPrefix={fieldId} tags={tags} selectedTags={selectedTags} onTagsChange={onTagsChange} budgetItemUuid={budgetItemUuid} />
        <NotesField form={shared} idPrefix={fieldId} />
        <InstructionsField form={shared} idPrefix={fieldId} />
      </FormSection>
    </>
  );
};

export default BillFormFields;
