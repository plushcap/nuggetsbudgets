import React, { useId } from 'react';
import { type UseFormReturn, Controller } from 'react-hook-form';
import { TextField, TextArea, Select } from '@radix-ui/themes';
import type { Category } from '../../services/api';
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
  notes: string;
  /** The top-level category it is under (its uuid), or {@link TOP_LEVEL} for none. */
  parent: string;
}

/** The parent field's value for a top-level category (a Select item can't be ''). */
export const TOP_LEVEL = 'top';

export const createDefaultCategoryForm = (parentUuid: string | null = null): CategoryFormData => ({
  name: '',
  description: '',
  notes: '',
  icon: 'Tag',
  parent: parentUuid ?? TOP_LEVEL,
});

interface CategoryFormFieldsProps {
  form: UseFormReturn<CategoryFormData>;
  /** The top-level categories it may go under (categoryParentChoices): none while it has subcategories. */
  parents: readonly Pick<Category, 'uuid' | 'name'>[];
  /** Why it can only be top-level (it has subcategories), said under the field, which is then off. */
  topLevelOnly?: string | undefined;
}

/**
 * The shared field block for the add and edit category forms. The parent owns
 * `useForm` (with the shared `categoryCreateSchema` resolver), the submit
 * mutation, and the dialog around it; this renders the inputs, the parent (the top level or a
 * top-level category: categories go two levels deep) and the icon picker.
 */
const CategoryFormFields: React.FC<CategoryFormFieldsProps> = ({ form, parents, topLevelOnly }) => {
  const fieldId = useId();
  const { register, control, formState: { errors } } = form;
  const nameId = `${fieldId}-name`;
  const descriptionId = `${fieldId}-description`;
  const parentId = `${fieldId}-parent`;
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
        label="Under"
        htmlFor={parentId}
        hint={topLevelOnly ?? 'The top level, or a top-level category to make it a subcategory of. Categories go two levels deep.'}
      >
        <Controller
          control={control}
          name="parent"
          render={({ field }) => (
            <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3" disabled={topLevelOnly !== undefined}>
              <Select.Trigger id={parentId} aria-describedby={fieldHintId(parentId)} />
              <Select.Content>
                <Select.Item value={TOP_LEVEL}>Top level (no parent)</Select.Item>
                {parents.map((parent) => (
                  <Select.Item key={parent.uuid} value={parent.uuid}>
                    {parent.name}
                  </Select.Item>
                ))}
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
