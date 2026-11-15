import React, { useId } from 'react';
import { type UseFormReturn, Controller } from 'react-hook-form';
import { TextField, TextArea, Select } from '@radix-ui/themes';
import FormSelectRoot from './FormSelectRoot';
import RadixIconPicker from '../RadixIconPicker';
import { fieldErrorProps } from './FieldError';
import FormSection, { FormField, fieldHintId } from '../FormSection';

/**
 * Category form shape + defaults, co-located with the shared fields component.
 *
 * Create and edit categories use the same fields, so a single type serves both.
 * (Moved out of `types/forms.ts` as part of the shared-<EntityForm> refactor.)
 */
export interface CategoryFormData {
  name: string;
  icon: string;
  /** Text; '' for none, which the page sends as null (categoryBody). */
  description: string;
  /** 'Undefined' for none. */
  priority: string;
  notes: string;
}

export const createDefaultCategoryForm = (): CategoryFormData => ({
  name: '',
  description: '',
  priority: 'Undefined',
  notes: '',
  icon: 'Tag',
});

interface CategoryFormFieldsProps {
  form: UseFormReturn<CategoryFormData>;
}

/**
 * The shared field block for the add and edit category forms. The parent owns
 * `useForm` (with the shared `categoryCreateSchema` resolver), the submit
 * mutation, and the dialog around it; this renders the inputs + the icon picker.
 */
const CategoryFormFields: React.FC<CategoryFormFieldsProps> = ({ form }) => {
  const fieldId = useId();
  const { register, control, formState: { errors } } = form;
  const nameId = `${fieldId}-name`;
  const descriptionId = `${fieldId}-description`;
  const priorityId = `${fieldId}-priority`;
  const iconId = `${fieldId}-icon`;
  const notesId = `${fieldId}-notes`;

  return (
    <FormSection>
      <FormField label="Category name" htmlFor={nameId} required error={errors.name?.message as string | undefined} span="full">
        <TextField.Root
          id={nameId}
          {...fieldErrorProps(nameId, errors.name)}
          {...register('name')}
          placeholder="Enter category name"
          size="3"
          maxLength={255}
        />
      </FormField>

      <FormField label="Description" htmlFor={descriptionId} span="full">
        <TextField.Root
          id={descriptionId}
          {...register('description')}
          placeholder="Brief description of the category"
          size="3"
        />
      </FormField>

      <FormField
        label="Priority"
        htmlFor={priorityId}
        hint="Essential: must-pay expenses (rent, utilities, insurance). Optional: can be reduced or dropped (dining out, entertainment)."
      >
        <Controller
          control={control}
          name="priority"
          render={({ field }) => (
            <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
              <Select.Trigger id={priorityId} placeholder="Select priority" aria-describedby={fieldHintId(priorityId)} />
              <Select.Content>
                <Select.Item value="Undefined">Undefined</Select.Item>
                <Select.Item value="Essential">Essential</Select.Item>
                <Select.Item value="Optional">Optional</Select.Item>
              </Select.Content>
            </FormSelectRoot>
          )}
        />
      </FormField>

      {/* Icon: the shared app-wide picker (search + categories + grid over iconCatalog) */}
      <FormField label="Icon" htmlFor={iconId} labelId={`${iconId}-label`}>
        <Controller
          control={control}
          name="icon"
          render={({ field }) => (
            <RadixIconPicker
              value={field.value || 'Tag'}
              onChange={field.onChange}
              aria-labelledby={`${iconId}-label`}
            />
          )}
        />
      </FormField>

      <FormField label="Notes" htmlFor={notesId} span="full">
        <TextArea
          id={notesId}
          {...register('notes')}
          rows={3}
          size="3"
          placeholder="Additional notes about this category"
          className="resize-none"
        />
      </FormField>
    </FormSection>
  );
};

export default CategoryFormFields;
