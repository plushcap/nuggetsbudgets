import React, { useId, useMemo } from 'react';
import { type UseFormReturn, Controller, useWatch } from 'react-hook-form';
import { TextField, TextArea, Select, SegmentedControl } from '@radix-ui/themes';
import { CATEGORY_DESIGNATIONS, CATEGORY_DESIGNATION_LABELS, categoryDesignation, type CategoryDesignation } from '@nuggets/shared';
import type { Category } from '../../services/api';
import FormSelectRoot from './FormSelectRoot';
import RadixIconPicker from '../RadixIconPicker';
import CategoryPicker from '../CategoryPicker';
import { fieldErrorProps } from './FieldError';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import { descendantUuids, type CategoryRow } from '../../utils/categoryTree';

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
  /** The category it is under (its uuid), or {@link TOP_LEVEL} for none. */
  parent: string;
  /** Its side of the money flow, while it is top-level (below the top it shares its top-level category's). */
  designation: CategoryDesignation;
  /** The expense-side category an income-side one's money also goes to (its uuid), or {@link NO_GOES_TO}. */
  goes_to: string;
}

/** The parent field's value for a top-level category (a Select item can't be ''). */
export const TOP_LEVEL = 'top';
/** The "Money goes to" field's value for none. */
export const NO_GOES_TO = 'none';

export const createDefaultCategoryForm = (parentUuid: string | null = null): CategoryFormData => ({
  name: '',
  description: '',
  notes: '',
  icon: 'Tag',
  parent: parentUuid ?? TOP_LEVEL,
  designation: categoryDesignation.enum.expense,
  goes_to: NO_GOES_TO,
});

/** What each designation means, under its picker. */
export const DESIGNATION_HINTS: Record<CategoryDesignation, string> = {
  expense: 'Money out: the money flow draws it on the right. Every category under it is Expense too.',
  income: 'Money in: the money flow draws it on the left. Every category under it is Income too.',
  other: 'Left out of the money flow (transfers between accounts, say). Every category under it is Other too.',
};

/**
 * Whether `target` may take the money of the category `selfUuid` names (undefined: a new one):
 * an expense-side category outside its own branch (the branch changes side with it, so one
 * below it would be cleared by the server once saved).
 */
export function goesToChoice(target: Pick<Category, 'uuid' | 'side'>, selfUuid: string | undefined, categories: readonly Pick<Category, 'uuid' | 'parent_uuid' | 'id' | 'name'>[]): boolean {
  if (target.side !== categoryDesignation.enum.expense) return false;
  if (selfUuid === undefined) return true;
  return target.uuid !== selfUuid && !descendantUuids({ uuid: selfUuid }, categories as Category[]).has(target.uuid);
}

/** The side a category will be on with the form's values: its own designation at the top level, else its parent's side. */
export function formSide(values: Pick<CategoryFormData, 'parent' | 'designation'>, categories: readonly Pick<Category, 'uuid' | 'side'>[]): CategoryDesignation {
  if (values.parent === TOP_LEVEL) return values.designation;
  return categories.find((c) => c.uuid === values.parent)?.side ?? values.designation;
}

interface CategoryFormFieldsProps {
  form: UseFormReturn<CategoryFormData>;
  /** The categories it may go under (categoryParentChoices), with their paths. */
  parents: readonly CategoryRow<Category>[];
  /** Every category of the ledger: for its parent's side, and the expense-side ones its money may go to. */
  categories: readonly Category[];
  /** The category being edited (it isn't offered as where its money goes); undefined for a new one. */
  selfUuid?: string | undefined;
}

/**
 * The shared field block for the add and edit category forms. The parent owns
 * `useForm` (with the shared `categoryCreateSchema` resolver), the submit
 * mutation, and the dialog around it; this renders the inputs, where it sits (the top level or
 * any category it may go under: four levels deep), a top-level category's designation, an
 * income-side category's "Money goes to", and the icon picker.
 */
const CategoryFormFields: React.FC<CategoryFormFieldsProps> = ({ form, parents, categories, selfUuid }) => {
  const fieldId = useId();
  const { register, control, setValue, formState: { errors } } = form;
  const nameId = `${fieldId}-name`;
  const descriptionId = `${fieldId}-description`;
  const parentId = `${fieldId}-parent`;
  const designationId = `${fieldId}-designation`;
  const goesToId = `${fieldId}-goes-to`;
  const iconId = `${fieldId}-icon`;
  const notesId = `${fieldId}-notes`;

  const parent = useWatch({ control, name: 'parent' });
  const designation = useWatch({ control, name: 'designation' });
  const goesTo = useWatch({ control, name: 'goes_to' });
  const side = formSide({ parent, designation }, categories);
  const parentRow = parents.find((row) => row.category.uuid === parent);
  // Where its money may go: an expense-side category outside its own branch (goesToChoice), named
  // by its whole path.
  const mayTake = useMemo(() => {
    const byUuid = new Map(categories.map((c) => [c.uuid, c]));
    return (target: { uuid: string }) => {
      const full = byUuid.get(target.uuid);
      return full !== undefined && goesToChoice(full, selfUuid, categories);
    };
  }, [categories, selfUuid]);
  const goesToCategory = categories.find((c) => c.uuid === goesTo);
  // Only a category with none under it takes a new "goes to" (it counts the category's own money,
  // not theirs); one it has from before stays, and can be cleared.
  const hasCategoriesUnder = selfUuid !== undefined && categories.some((c) => c.parent_uuid === selfUuid);
  const keptGoesTo = hasCategoriesUnder && goesTo !== NO_GOES_TO;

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
        hint={
          parentRow
            ? `Under ${parentRow.path}: it is ${CATEGORY_DESIGNATION_LABELS[parentRow.category.side]}, as everything under its top-level category is.`
            : 'The top level, or a category to put it under. Categories go four levels deep.'
        }
      >
        <Controller
          control={control}
          name="parent"
          render={({ field }) => (
            <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
              <Select.Trigger id={parentId} aria-describedby={fieldHintId(parentId)} />
              <Select.Content>
                <Select.Item value={TOP_LEVEL}>Top level (no parent)</Select.Item>
                {parents.map(({ category, path }) => (
                  <Select.Item key={category.uuid} value={category.uuid}>
                    {path}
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

      {parent === TOP_LEVEL && (
        <FormField label="Designation" htmlFor={designationId} labelId={`${designationId}-label`} hint={DESIGNATION_HINTS[designation]} span="full">
          <Controller
            control={control}
            name="designation"
            render={({ field }) => (
              <SegmentedControl.Root
                id={designationId}
                size="3"
                value={field.value}
                onValueChange={(value) => field.onChange(categoryDesignation.parse(value))}
                aria-labelledby={`${designationId}-label`}
                aria-describedby={fieldHintId(designationId)}
              >
                {CATEGORY_DESIGNATIONS.map((each) => (
                  <SegmentedControl.Item key={each} value={each}>
                    {CATEGORY_DESIGNATION_LABELS[each]}
                  </SegmentedControl.Item>
                ))}
              </SegmentedControl.Root>
            )}
          />
        </FormField>
      )}

      {side === categoryDesignation.enum.income && (!hasCategoriesUnder || keptGoesTo) && (
        <FormField
          label="Money goes to"
          htmlFor={goesToId}
          labelId={`${goesToId}-label`}
          hint={
            keptGoesTo
              ? 'Only this category’s own transactions go there, not the ones under it. A category with others under it takes no new one: set it on the category the money is in.'
              : 'An expense category this income goes to, as interest a savings account earns goes to its saving: the money flow draws this category’s transactions on both sides. None for most income.'
          }
          span="full"
        >
          <CategoryPicker
            id={goesToId}
            aria-labelledby={`${goesToId}-label`}
            aria-describedby={fieldHintId(goesToId)}
            categories={categories}
            only={keptGoesTo ? (target) => target.uuid === goesTo && mayTake(target) : mayTake}
            value={goesToCategory && mayTake(goesToCategory) ? goesToCategory.id : null}
            onChange={(id) => setValue('goes_to', categories.find((c) => c.id === id)?.uuid ?? NO_GOES_TO, { shouldDirty: true })}
            placeholder="Nowhere else"
            noneLabel="Nowhere else"
            emptyMessage="No expense categories yet"
          />
        </FormField>
      )}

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
