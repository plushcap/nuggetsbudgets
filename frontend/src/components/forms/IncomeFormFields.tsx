import React, { useId } from 'react';
import { type UseFormReturn, Controller } from 'react-hook-form';
import { TextField, TextArea } from '@radix-ui/themes';
import type { Tag } from '../../services/api';
import type { BudgetItemFormData } from '../../types/forms';
import CurrencyInput from '../CurrencyInput';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import { fieldErrorProps } from './FieldError';
import { optionalAmountInput } from './optionalAmount';
import { AppearanceFields, CategoryField, InstructionsField, NotesField, TagFields, asBudgetItemForm } from './budgetItemFormParts';
import { useCategoriesQuery } from '../../hooks/queries';
import type { Category } from '../../services/api';
import { EMPTY_LIST } from '../../utils/emptyList';

/**
 * Income form shape + defaults, co-located with the shared fields component.
 * Create and edit share the same fields including the tag sections — the add
 * page applies the selected tags after the item is created (it has no uuid
 * until then), the edit page persists them immediately.
 */
export interface IncomeFormData extends BudgetItemFormData {
  expense_type: 'Income';
  name: string;
}

export const createDefaultIncomeForm = (): IncomeFormData => ({
  name: '',
  description: '',
  expense_type: 'Income',
  priority: 'Essential',
  type: 'Monthly',
  subtype: 'Fixed',
  rollover: false,
  isbill: false,
  notes: '',
  instructions: '',
  color: '#10B981',
  icon: 'DollarSign',
  category_id: null,
});

interface IncomeFormFieldsProps {
  form: UseFormReturn<IncomeFormData>;
  loading?: boolean;
  tags: Tag[];
  selectedTags: Tag[];
  onTagsChange: (tags: Tag[]) => void;
  /** Something before the name: the add page's kind switch. */
  leading?: React.ReactNode;
  /** Whether "More" starts open: the edit page opens it, the add page leaves it folded. */
  moreOpen?: boolean;
}

/** The icon and colour an income source has until it is given its own. */
const DEFAULT_ICON = 'DollarSign';
const DEFAULT_COLOR = '#10B981';

/**
 * The add and edit income forms' fields, as the groups of an entry form (`FormSection`s): the
 * source, what it brings in each month, its category (where its money stands in the money
 * flow, for its transactions with none of their own) and the agent's instructions, then the
 * rarely used rest folded under "More". The page supplies the card and the buttons.
 */
const IncomeFormFields: React.FC<IncomeFormFieldsProps> = ({
  form,
  loading,
  tags,
  selectedTags,
  onTagsChange,
  leading,
  moreOpen = false,
}) => {
  const { register, control, formState: { errors } } = form;
  const fieldId = useId();
  const id = (name: string) => `${fieldId}-${name}`;
  const shared = asBudgetItemForm(form);
  const amountError = errors.default_budget_amount;
  const { data: categories = EMPTY_LIST as Category[] } = useCategoriesQuery();

  return (
    <>
      <FormSection {...(leading ? {} : { title: 'The income' })}>
        {leading}

        <FormField label="Name" htmlFor={id('name')} required error={errors.name?.message}>
          <TextField.Root
            id={id('name')}
            size="3"
            autoComplete="off"
            placeholder="e.g. Salary, Freelance, Side Business"
            {...register('name')}
            {...fieldErrorProps(id('name'), errors.name)}
          />
        </FormField>

        <FormField
          label="Monthly amount"
          htmlFor={id('amount')}
          error={amountError?.message}
          {...(amountError ? {} : { hint: 'What you expect from this source each month.' })}
        >
          <Controller
            control={control}
            name="default_budget_amount"
            render={({ field }) => (
              <CurrencyInput
                id={id('amount')}
                {...optionalAmountInput(field)}
                {...fieldErrorProps(id('amount'), amountError, !amountError && fieldHintId(id('amount')))}
                size="3"
              />
            )}
          />
        </FormField>

        <FormField label="Description" htmlFor={id('description')} span="full">
          <TextArea id={id('description')} size="3" rows={2} {...register('description')} />
        </FormField>

        <CategoryField form={shared} idPrefix={fieldId} categories={categories} disabled={loading} />

        <InstructionsField form={shared} idPrefix={fieldId} />
      </FormSection>

      <FormSection title="More" collapsible defaultOpen={moreOpen} forceOpen={Boolean(errors.notes || errors.icon || errors.color)}>
        <AppearanceFields form={shared} idPrefix={fieldId} defaultIcon={DEFAULT_ICON} defaultColor={DEFAULT_COLOR} disabled={loading} />
        <TagFields idPrefix={fieldId} tags={tags} selectedTags={selectedTags} onTagsChange={onTagsChange} />
        <NotesField form={shared} idPrefix={fieldId} />
      </FormSection>
    </>
  );
};

export default IncomeFormFields;
