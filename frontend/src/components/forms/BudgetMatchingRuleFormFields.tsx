import React, { useId } from 'react';
import { type UseFormReturn, Controller } from 'react-hook-form';
import { Flex, TextField, TextArea, Select } from '@radix-ui/themes';
import FormSelectRoot from './FormSelectRoot';
import type { BudgetItem, MerchantLite } from '../../services/api';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';
import RadixMerchantSelector from '../RadixMerchantSelector';
import { useSeededState } from '../../hooks/useSeededState';
import { fieldErrorDescribedBy, fieldErrorProps } from './FieldError';
import FormSection, { FormField, ToggleField, fieldHintId } from '../FormSection';
import CurrencyInput from '../CurrencyInput';
import { nullableAmountInput } from './optionalAmount';
import type { BudgetItemMatchingRuleMethod } from '@nuggets/shared';

/**
 * Budget matching rule form shape + defaults, co-located with the shared
 * fields component. Create and edit share the same fields including the active
 * toggle — the add page sets it on create, the edit page persists it on save.
 */
export interface BudgetMatchingRuleFormData {
  /** null until one is chosen (the API answers null for a rule whose item is gone). */
  budget_item_id: number | null;
  merchant_id?: number | null | undefined;
  method: BudgetItemMatchingRuleMethod;
  matching_text?: string | null | undefined;
  amount_min?: number | null | undefined;
  amount_max?: number | null | undefined;
  priority: number | null;
  is_active: boolean;
  notes?: string | null | undefined;
}

export const createDefaultBudgetMatchingRuleForm = (): BudgetMatchingRuleFormData => ({
  budget_item_id: 0,
  merchant_id: null,
  method: 'contains',
  matching_text: '',
  amount_min: null,
  amount_max: null,
  priority: 100,
  is_active: true,
  notes: '',
});

const methodOptions = [
  { value: 'contains', label: 'Contains', description: 'The transaction’s description contains the text.' },
  { value: 'exact', label: 'Exact match', description: 'The transaction’s description is exactly the text.' },
  { value: 'starts_with', label: 'Starts with', description: 'The transaction’s description starts with the text.' },
  { value: 'ends_with', label: 'Ends with', description: 'The transaction’s description ends with the text.' },
  { value: 'regex', label: 'Regex pattern', description: 'The transaction’s description matches a regular expression.' },
  { value: 'merchant_exact', label: 'Merchant match', description: 'The transaction is from one merchant.' },
];

interface BudgetMatchingRuleFormFieldsProps {
  form: UseFormReturn<BudgetMatchingRuleFormData>;
  budgetItems: BudgetItem[];
  merchants: MerchantLite[];
  /** Lock the budget-item selector (a rule added for one budget item). */
  budgetItemDisabled?: boolean;
  /** Show the "budget item pre-selected" helper text. */
  budgetItemPreselectedNote?: boolean;
}

/**
 * The fields of the add and edit budget-matching-rule form, as `FormSection`s: what the rule
 * matches, the amounts it takes, and its order, notes and whether it runs. The dialog around
 * them supplies the form element and the buttons.
 */
const BudgetMatchingRuleFormFields: React.FC<BudgetMatchingRuleFormFieldsProps> = ({
  form,
  budgetItems,
  merchants,
  budgetItemDisabled = false,
  budgetItemPreselectedNote = false,
}) => {
  const fieldId = useId();
  const { control, register, watch, setValue, formState: { errors } } = form;

  const watchedMethod = watch('method');
  const watchedMerchantId = watch('merchant_id');

  // Merchant search text (UI-only; the chosen merchant_id lives in the form).
  // It shows the chosen merchant's name (the edit case), set again when the
  // merchant or the merchant list changes.
  const [merchantSearch, setMerchantSearch] = useSeededState<string>((current) => {
    const selectedMerchant = watchedMerchantId ? merchants.find(m => m.id === watchedMerchantId) : undefined;
    return selectedMerchant ? selectedMerchant.name : (current ?? '');
  }, [watchedMerchantId, merchants]);
  const selectedMethod = methodOptions.find(m => m.value === watchedMethod);
  const isTextBasedMethod = ['exact', 'contains', 'starts_with', 'ends_with', 'regex'].includes(watchedMethod);
  const isMerchantMethod = watchedMethod === 'merchant_exact';

  const budgetItemField = `${fieldId}-budget-item-field`;
  const merchantField = `${fieldId}-merchant-field`;
  const methodField = `${fieldId}-method`;

  return (
    <Flex direction="column" gap="5">
      <FormSection title="What it matches">
        <FormField
          label="Budget item"
          htmlFor={budgetItemField}
          labelId={`${fieldId}-budget-item`}
          required
          span="full"
          error={errors.budget_item_id?.message as string | undefined}
          hint={budgetItemPreselectedNote ? 'Budget item pre-selected. This rule will be created for the specific budget item.' : undefined}
        >
          <Controller
            control={control}
            name="budget_item_id"
            render={({ field }) => (
              <RadixBudgetItemSelector
                aria-labelledby={`${fieldId}-budget-item`}
                aria-describedby={fieldErrorDescribedBy(budgetItemField, errors.budget_item_id)}
                value={field.value}
                onChange={(value) => field.onChange(value || 0)}
                budgetItems={budgetItems}
                placeholder="Select a budget item..."
                disabled={budgetItemDisabled}
              />
            )}
          />
        </FormField>

        <FormField label="Matching method" htmlFor={methodField} required hint={selectedMethod?.description}>
          <Controller
            control={control}
            name="method"
            render={({ field }) => (
              <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
                <Select.Trigger id={methodField} placeholder="Select matching method..." />
                <Select.Content>
                  {methodOptions.map(option => (
                    <Select.Item key={option.value} value={option.value}>
                      {option.label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </FormSelectRoot>
            )}
          />
        </FormField>

        {/* Matching text (for the methods that read the description) */}
        {isTextBasedMethod && (
          <FormField
            label="Matching text"
            htmlFor="matching_text"
            required
            error={errors.matching_text?.message as string | undefined}
            hint={
              watchedMethod === 'regex'
                ? 'A regular expression, up to 200 characters, with no repeat inside a repeat such as (a+)+'
                : 'Upper and lower case are treated the same.'
            }
          >
            <TextField.Root
              id="matching_text"
              {...register('matching_text')}
              placeholder={watchedMethod === 'regex' ? 'Regular expression pattern' : 'Text to match in transaction descriptions'}
              size="3"
              className="font-mono"
              {...fieldErrorProps('matching_text', errors.matching_text, fieldHintId('matching_text'))}
            />
          </FormField>
        )}

        {/* Merchant (for the merchant method) */}
        {isMerchantMethod && (
          <FormField
            label="Merchant"
            htmlFor={merchantField}
            labelId={`${fieldId}-merchant`}
            required
            // The rule schema (shared) refuses merchant_exact without a merchant, on this field.
            error={errors.merchant_id?.message as string | undefined}
          >
            <RadixMerchantSelector
              aria-labelledby={`${fieldId}-merchant`}
              aria-describedby={fieldErrorDescribedBy(merchantField, errors.merchant_id)}
              value={merchantSearch}
              onChange={setMerchantSearch}
              onSelectMerchant={(merchant) => setValue('merchant_id', merchant ? merchant.id : null, { shouldValidate: !!errors.merchant_id })}
              merchants={merchants}
              required={true}
              placeholder="Start typing merchant name..."
              size="3"
            />
          </FormField>
        )}
      </FormSection>

      <FormSection title="Amount range (optional)" description="Leave both empty to match every amount. With a range, the rule only takes transactions inside it.">
        <FormField label="Minimum amount" htmlFor="amount_min" error={errors.amount_min?.message}>
          <Controller
            control={control}
            name="amount_min"
            render={({ field }) => (
              <CurrencyInput
                id="amount_min"
                ref={field.ref}
                {...nullableAmountInput(field.value, field.onChange)}
                onBlur={field.onBlur}
                hideOwnHint
                size="3"
                {...fieldErrorProps('amount_min', errors.amount_min)}
              />
            )}
          />
        </FormField>
        <FormField label="Maximum amount" htmlFor="amount_max" error={errors.amount_max?.message}>
          <Controller
            control={control}
            name="amount_max"
            render={({ field }) => (
              <CurrencyInput
                id="amount_max"
                ref={field.ref}
                {...nullableAmountInput(field.value, field.onChange)}
                onBlur={field.onBlur}
                hideOwnHint
                size="3"
                {...fieldErrorProps('amount_max', errors.amount_max)}
              />
            )}
          />
        </FormField>
      </FormSection>

      <FormSection title="Order and notes">
        <FormField label="Priority" htmlFor="priority" hint="Lower numbers run first.">
          <Controller
            control={control}
            name="priority"
            render={({ field }) => (
              <TextField.Root
                id="priority"
                inputMode="numeric"
                value={field.value?.toString() || '100'}
                onChange={(e) => field.onChange(parseInt(e.target.value) || 100)}
                size="3"
                {...fieldErrorProps('priority', undefined, fieldHintId('priority'))}
              />
            )}
          />
        </FormField>
        <FormField label="Notes (optional)" htmlFor="notes" span="full">
          <TextArea id="notes" rows={3} {...register('notes')} placeholder="Add any notes about this rule..." size="3" />
        </FormField>
        <Controller
          control={control}
          name="is_active"
          render={({ field }) => (
            <ToggleField
              id="is_active"
              label="Rule is active"
              hint="A paused rule stays in the list but isn’t used for automatic assignment."
              checked={!!field.value}
              onCheckedChange={(checked) => field.onChange(checked === true)}
            />
          )}
        />
      </FormSection>
    </Flex>
  );
};

export default BudgetMatchingRuleFormFields;
