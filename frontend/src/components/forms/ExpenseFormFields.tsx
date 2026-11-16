import React, { useId } from 'react';
import { type UseFormReturn, Controller } from 'react-hook-form';
import { toast } from 'react-hot-toast';
import { Box, Button, Flex, Select, Text, TextField, TextArea } from '@radix-ui/themes';
import { BUDGET_PRIORITIES, BUDGET_PRIORITY_LABELS } from '@nuggets/shared';
import FormSelectRoot from './FormSelectRoot';
import type { Category, Tag } from '../../services/api';
import type { BudgetItemFormData } from '../../types/forms';
import CurrencyInput from '../CurrencyInput';
import FormSection, { FormField, ToggleField, fieldHintId } from '../FormSection';
import Notice from '../Notice';
import { ledgerMoney } from '../LedgerMoneyFormat';
import MonthlySuggestion from '../MonthlySuggestion';
import { DEFINITION_LOCKED_REASON, type StartingBalanceDateControl } from '../budget/DefinitionLock';
import { useHouseholdToday } from '../../hooks/useHouseholdToday';
import { monthlyToTarget, requiredMonthlySavings } from '../../utils/envelopeSavings';
import { fieldErrorProps, fieldErrorDescribedBy } from './FieldError';
import { optionalAmountInput } from './optionalAmount';
import { AppearanceFields, AutoTagField, InstructionsField, NotesField, OptionalDate, TagFields, asBudgetItemForm } from './budgetItemFormParts';

/**
 * Expense form shape + defaults, co-located with the shared fields component.
 * Create and edit share the same fields including the tag sections — the add
 * page applies the selected tags after the item is created (it has no uuid
 * until then), the edit page persists them immediately.
 */
export interface ExpenseFormData extends BudgetItemFormData {
  expense_type: 'Expense' | 'Income';
  name: string;
}

export const createDefaultExpenseForm = (): ExpenseFormData => ({
  name: '',
  description: '',
  expense_type: 'Expense',
  priority: 'Optional',
  type: 'Monthly',
  subtype: 'Flexible',
  rollover: false,
  isbill: false,
  notes: '',
  instructions: '',
  color: '#EF4444',
  icon: 'CreditCard',
  category_id: null,
});


interface ExpenseFormFieldsProps {
  form: UseFormReturn<ExpenseFormData>;
  categories: Category[];
  loading?: boolean;
  tags: Tag[];
  selectedTags: Tag[];
  onTagsChange: (tags: Tag[]) => void;
  autoTag: Tag | null;
  onAutoTagChange: (tag: Tag | null) => void;
  /** Existing item uuid for the report-namespace selector; null until created. */
  budgetItemUuid?: string | null | undefined;
  /** The envelope's live balance when editing (null for a new item). */
  currentBalance?: number | null;
  /** Something before the name, in the first group, which then has no heading: the add page's kind switch. */
  leading?: React.ReactNode;
  /** The item's history fixes its kind (the server's `definition_locked`): the envelope switch is disabled, with the reason. */
  definitionLocked?: boolean;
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

/** The icon and colour an expense has until it is given its own. */
const DEFAULT_ICON = 'CreditCard';
const DEFAULT_COLOR = '#8B5CF6';

/**
 * The add and edit expense forms' fields, as the groups of an entry form (`FormSection`s): the
 * item, its envelope (what makes it save up month to month), and the rarely used rest folded
 * under "More". The page supplies the card and the buttons.
 */
const ExpenseFormFields: React.FC<ExpenseFormFieldsProps> = ({
  form,
  categories,
  loading,
  tags,
  selectedTags,
  onTagsChange,
  autoTag,
  onAutoTagChange,
  budgetItemUuid = null,
  currentBalance = null,
  leading,
  definitionLocked = false,
  startingBalanceNote = null,
  startingBalanceDate = null,
  moreOpen = false,
}) => {
  const { register, control, watch, setValue, formState: { errors } } = form;
  const fieldId = useId();
  const id = (name: string) => `${fieldId}-${name}`;
  const shared = asBudgetItemForm(form);

  const watchedType = watch('type');
  const watchedDefault = watch('default_budget_amount');
  const watchedTarget = watch('rollover_target_amount');
  const watchedStarting = watch('rollover_starting_balance');
  const watchedTargetDate = watch('rollover_target_date');
  const isEnvelope = watchedType === 'Envelope';

  // An envelope rolls over and a monthly item doesn't; leaving the envelope lets go of its target.
  const setEnvelope = (on: boolean) => {
    setValue('type', on ? 'Envelope' : 'Monthly', { shouldDirty: true });
    setValue('rollover', on, { shouldDirty: true });
    if (!on) {
      setValue('rollover_target_amount', undefined);
      setValue('rollover_target_date', null);
      setValue('rollover_starting_balance', undefined);
      setValue('rollover_starting_balance_date', undefined);
    }
  };

  // What the envelope needs each month to reach its target by its date, when the amount
  // entered falls short of it. Without a target date there is no deadline to check against.
  const monthly = watchedDefault || 0;
  const target = watchedTarget || 0;
  // The envelope's live balance when editing, else the starting balance entered.
  const balance = currentBalance ?? (watchedStarting || 0);
  // Both sums count from the household's today, so the warning and the suggestion agree.
  const { today } = useHouseholdToday();
  const required = isEnvelope && monthly > 0 ? requiredMonthlySavings(target, balance, watchedTargetDate, today) : null;
  const shortfall = required && monthly < required.amount ? required : null;
  // The monthly amount that gets there, shown as soon as there is a target and a date: with no
  // amount entered yet there is nothing to warn about, only what to enter.
  const plan = monthlyToTarget(isEnvelope ? target : null, balance, watchedTargetDate, today);
  const suggests = !shortfall && (plan.state === 'needed' || plan.state === 'past');

  const moreHasError = Boolean(errors.description || errors.notes || errors.instructions || errors.icon || errors.color || errors.subtype);

  return (
    <>
      <FormSection {...(leading ? {} : { title: 'The item' })}>
        {leading}

        <FormField label="Name" htmlFor={id('name')} required error={errors.name?.message}>
          <TextField.Root
            id={id('name')}
            size="3"
            autoComplete="off"
            placeholder="e.g. Groceries, Entertainment, Clothing"
            {...register('name')}
            {...fieldErrorProps(id('name'), errors.name)}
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

        <FormField label="Priority" htmlFor={id('priority')}>
          <Controller
            control={control}
            name="priority"
            render={({ field }) => (
              <FormSelectRoot value={field.value ?? undefined} onValueChange={field.onChange} size="3">
                <Select.Trigger id={id('priority')} />
                <Select.Content>
                  {BUDGET_PRIORITIES.map((priority) => (
                    <Select.Item key={priority} value={priority}>{BUDGET_PRIORITY_LABELS[priority]}</Select.Item>
                  ))}
                </Select.Content>
              </FormSelectRoot>
            )}
          />
        </FormField>

        <FormField label="Monthly amount" htmlFor={id('amount')} error={errors.default_budget_amount?.message}>
          <Controller
            control={control}
            name="default_budget_amount"
            render={({ field }) => (
              <CurrencyInput
                id={id('amount')}
                name="default_budget_amount"
                {...optionalAmountInput(field)}
                {...fieldErrorProps(id('amount'), errors.default_budget_amount)}
                size="3"
              />
            )}
          />
        </FormField>
      </FormSection>

      <FormSection title="Envelope (long-term saving)">
        <ToggleField
          id={id('envelope')}
          label="Save in an envelope"
          hint={definitionLocked
            ? DEFINITION_LOCKED_REASON
            : 'What isn’t spent stays in the envelope and rolls into next month, so it builds up toward something.'}
          checked={isEnvelope}
          onCheckedChange={setEnvelope}
          disabled={definitionLocked}
        />

        {isEnvelope && (
          <>
            <FormField label="Target" htmlFor={id('target')} error={errors.rollover_target_amount?.message}>
              <Controller
                control={control}
                name="rollover_target_amount"
                render={({ field }) => (
                  <CurrencyInput
                    id={id('target')}
                    name="rollover_target_amount"
                    {...optionalAmountInput(field)}
                    {...fieldErrorProps(id('target'), errors.rollover_target_amount)}
                    size="3"
                  />
                )}
              />
            </FormField>

            <FormField
              label="Target date"
              htmlFor={id('target-date')}
              labelId={id('target-date-label')}
              error={errors.rollover_target_date?.message}
              hint="Optional. With a date, the monthly amount is checked against it."
            >
              <Controller
                control={control}
                name="rollover_target_date"
                render={({ field }) => (
                  <OptionalDate
                    id={id('target-date')}
                    labelId={id('target-date-label')}
                    value={field.value}
                    onChange={(day) => field.onChange(day || null)}
                    what="target date"
                    describedBy={fieldErrorDescribedBy(id('target-date'), errors.rollover_target_date, fieldHintId(id('target-date')))}
                  />
                )}
              />
            </FormField>

            <FormField
              label="Starting balance"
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
          </>
        )}

        {suggests && (
          <Box gridColumn="1 / -1">
            <Text as="p" size="2" color="gray">
              <MonthlySuggestion
                plan={plan}
                monthly={monthly}
                onUse={(amount) => setValue('default_budget_amount', amount, { shouldDirty: true, shouldValidate: true })}
              />
            </Text>
          </Box>
        )}

        {shortfall && (
          <Flex direction="column" align="start" gap="2" gridColumn="1 / -1">
            <Notice tone="danger" title="Monthly amount is too low">
              {`${ledgerMoney(monthly)} a month won’t reach your target of ${ledgerMoney(target)} by the target date. It takes ${ledgerMoney(shortfall.amount)} a month: (${ledgerMoney(target)} − ${ledgerMoney(balance)} ${currentBalance != null ? 'current balance' : 'starting balance'}) ÷ ${shortfall.months} month${shortfall.months === 1 ? '' : 's'} until the target date = ${ledgerMoney(shortfall.amount)}`}
            </Notice>
            <Button
              type="button"
              size="2"
              variant="soft"
              color="red"
              onClick={() => {
                setValue('default_budget_amount', shortfall.amount, { shouldDirty: true });
                toast.success('Monthly amount updated');
              }}
            >
              Set to {ledgerMoney(shortfall.amount)} a month
            </Button>
          </Flex>
        )}
      </FormSection>

      <FormSection title="More" collapsible defaultOpen={moreOpen} forceOpen={moreHasError}>
        <AppearanceFields form={shared} idPrefix={fieldId} defaultIcon={DEFAULT_ICON} defaultColor={DEFAULT_COLOR} disabled={loading} />

        <FormField label="Subtype" htmlFor={id('subtype')} hint="The group it sits under on the Budget page.">
          <Controller
            control={control}
            name="subtype"
            render={({ field }) => (
              <FormSelectRoot value={field.value ?? undefined} onValueChange={field.onChange} size="3">
                <Select.Trigger id={id('subtype')} aria-describedby={fieldHintId(id('subtype'))} />
                <Select.Content>
                  <Select.Item value="Fixed">Fixed</Select.Item>
                  <Select.Item value="Flexible">Flexible</Select.Item>
                  <Select.Item value="Paycheck">Paycheck</Select.Item>
                </Select.Content>
              </FormSelectRoot>
            )}
          />
        </FormField>

        <AutoTagField idPrefix={fieldId} tags={tags} autoTag={autoTag} onAutoTagChange={onAutoTagChange} what="this expense" />

        <TagFields idPrefix={fieldId} tags={tags} selectedTags={selectedTags} onTagsChange={onTagsChange} budgetItemUuid={budgetItemUuid} />

        <FormField label="Description" htmlFor={id('description')} span="full">
          <TextArea id={id('description')} size="3" rows={2} {...register('description')} />
        </FormField>

        <NotesField form={shared} idPrefix={fieldId} />
        <InstructionsField form={shared} idPrefix={fieldId} />
      </FormSection>
    </>
  );
};

export default ExpenseFormFields;
