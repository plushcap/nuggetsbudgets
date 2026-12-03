import React from 'react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { X } from 'lucide-react';
import { Flex, IconButton, SegmentedControl, TextArea } from '@radix-ui/themes';
import { BUDGET_PRIORITIES, BUDGET_PRIORITY_LABELS, budgetPriority } from '@nuggets/shared';
import type { Category, Tag } from '../../services/api';
import type { BudgetItemFormData } from '../../types/forms';
import { FormField, fieldHintId } from '../FormSection';
import RadixIconPicker from '../RadixIconPicker';
import RadixColorPicker from '../RadixColorPicker';
import RadixDatePicker from '../RadixDatePicker';
import TagSelector from '../TagSelector';
import { TAKEN_OFF_STAYS_OFF, tagRuleOrigin } from '../tagRules/tagOrigin';
import CategoryPicker from '../CategoryPicker';
import CurrencyInput from '../CurrencyInput';
import type { StartingBalanceDateControl } from '../budget/DefinitionLock';
import { fieldErrorDescribedBy, fieldErrorProps } from './FieldError';
import { optionalAmountInput } from './optionalAmount';

/**
 * The fields the income, expense and bill forms share, each as a `FormField` for a
 * `FormSection`: the icon and colour, the tags, the notes and the agent's instructions. A tag
 * that follows rules (every transaction filed under the item, say) is a tag rule's, made on the
 * Tag rules page; the edit pages list the item's. The three forms differ in what leads; these are what they fold under "More".
 */

/** A budget item form of any kind, as these shared fields read it. */
export type AnyBudgetItemForm = UseFormReturn<BudgetItemFormData>;

/** An income, expense or bill form, read as the budget item form it extends. */
export const asBudgetItemForm = <T extends BudgetItemFormData>(form: UseFormReturn<T>): AnyBudgetItemForm =>
  form as unknown as AnyBudgetItemForm;

/**
 * The item's category: one searchable list of every category by its path ("Home › Utilities ›
 * Water", four levels deep), or none. Its transactions are in it unless a person or a category
 * rule gives one another.
 */
export const CategoryField: React.FC<{ form: AnyBudgetItemForm; idPrefix: string; categories: readonly Category[]; disabled?: boolean | undefined }> = ({
  form,
  idPrefix,
  categories,
  disabled,
}) => (
  <FormField
    label="Category"
    htmlFor={`${idPrefix}-category`}
    labelId={`${idPrefix}-category-label`}
    hint="A category at any level. Its transactions are in it, unless one is given another by hand or by a category rule."
  >
    <Controller
      control={form.control}
      name="category_id"
      render={({ field }) => (
        <CategoryPicker
          id={`${idPrefix}-category`}
          aria-labelledby={`${idPrefix}-category-label`}
          aria-describedby={fieldHintId(`${idPrefix}-category`)}
          value={typeof field.value === 'number' ? field.value : null}
          onChange={field.onChange}
          categories={categories}
          disabled={disabled}
        />
      )}
    />
  </FormField>
);

/** What Essential and Optional mean, where an item's priority is chosen and shown. */
export const PRIORITY_HINT =
  'Essential: must be paid (rent, utilities, insurance). Optional: can be cut back (dining out, travel). The retirement plan keeps essential spending in a bad market and cuts optional spending first.';

/** Essential or optional: a two-way switch, Essential first. */
export const PriorityField: React.FC<{ form: AnyBudgetItemForm; idPrefix: string }> = ({ form, idPrefix }) => (
  <FormField label="Essential or optional" htmlFor={`${idPrefix}-priority`} labelId={`${idPrefix}-priority-label`} hint={PRIORITY_HINT}>
    <Controller
      control={form.control}
      name="priority"
      render={({ field }) => (
        <SegmentedControl.Root
          id={`${idPrefix}-priority`}
          size="3"
          value={field.value ?? ''}
          onValueChange={(value) => field.onChange(budgetPriority.parse(value))}
          aria-labelledby={`${idPrefix}-priority-label`}
          aria-describedby={fieldHintId(`${idPrefix}-priority`)}
          className="w-full"
        >
          {BUDGET_PRIORITIES.map((priority) => (
            <SegmentedControl.Item key={priority} value={priority}>
              {BUDGET_PRIORITY_LABELS[priority]}
            </SegmentedControl.Item>
          ))}
        </SegmentedControl.Root>
      )}
    />
  </FormField>
);

interface AppearanceFieldsProps {
  form: AnyBudgetItemForm;
  /** The form's id prefix (`useId()`), so two forms on a page don't share ids. */
  idPrefix: string;
  /** What the pickers show for an item that has neither yet: the kind's defaults. */
  defaultIcon: string;
  defaultColor: string;
  disabled?: boolean | undefined;
}

/** The item's icon and its colour, side by side. */
export const AppearanceFields: React.FC<AppearanceFieldsProps> = ({ form, idPrefix, defaultIcon, defaultColor, disabled }) => {
  const { control, watch } = form;
  const color = watch('color');
  return (
    <>
      <FormField label="Icon" htmlFor={`${idPrefix}-icon`} labelId={`${idPrefix}-icon-label`}>
        <Controller
          control={control}
          name="icon"
          render={({ field }) => (
            <RadixIconPicker
              value={field.value || defaultIcon}
              onChange={field.onChange}
              color={color || defaultColor}
              disabled={disabled}
              aria-labelledby={`${idPrefix}-icon-label`}
            />
          )}
        />
      </FormField>
      <FormField label="Color" htmlFor={`${idPrefix}-color`} labelId={`${idPrefix}-color-label`}>
        <Controller
          control={control}
          name="color"
          render={({ field }) => (
            <RadixColorPicker
              value={field.value || defaultColor}
              onChange={field.onChange}
              disabled={disabled}
              aria-labelledby={`${idPrefix}-color-label`}
            />
          )}
        />
      </FormField>
    </>
  );
};

interface TagFieldsProps {
  idPrefix: string;
  tags: Tag[];
  selectedTags: Tag[];
  onTagsChange: (tags: Tag[]) => void;
}

/** The item's own tags: those put on by hand, and those its tag rules give it (marked). */
export const TagFields: React.FC<TagFieldsProps> = ({ idPrefix, tags, selectedTags, onTagsChange }) => (
  <FormField
    label="Tags"
    htmlFor={`${idPrefix}-tags`}
    labelId={`${idPrefix}-tags-label`}
    hint={TAKEN_OFF_STAYS_OFF}
    span="full"
  >
    <TagSelector
      aria-labelledby={`${idPrefix}-tags-label`}
      aria-describedby={fieldHintId(`${idPrefix}-tags`)}
      selectedTags={selectedTags}
      onChange={onTagsChange}
      tags={tags}
      placeholder="None"
      chipOrigin={tagRuleOrigin}
    />
  </FormField>
);

/** The notes people keep about the item. */
export const NotesField: React.FC<{ form: AnyBudgetItemForm; idPrefix: string }> = ({ form, idPrefix }) => (
  <FormField label="Notes" htmlFor={`${idPrefix}-notes`} span="full">
    <TextArea id={`${idPrefix}-notes`} size="3" rows={3} {...form.register('notes')} />
  </FormField>
);

/** What the ledger's agent reads when it files or questions transactions under the item. */
export const InstructionsField: React.FC<{ form: AnyBudgetItemForm; idPrefix: string }> = ({ form, idPrefix }) => (
  <FormField
    label="AI instructions"
    htmlFor={`${idPrefix}-instructions`}
    span="full"
    hint="Read by your Nuggets agent when it files or questions transactions here."
  >
    <TextArea
      id={`${idPrefix}-instructions`}
      size="3"
      rows={3}
      placeholder="Tell the agent how to treat this (optional)"
      {...form.register('instructions')}
      {...fieldErrorProps(`${idPrefix}-instructions`, undefined, fieldHintId(`${idPrefix}-instructions`))}
    />
  </FormField>
);

interface OptionalDateProps {
  /** The picker's id. */
  id: string;
  /** The id of the field's label (`FormField`'s `labelId`). */
  labelId: string;
  /** The day, 'YYYY-MM-DD'; empty or null for none. */
  value: string | null | undefined;
  /** The day picked, or '' once it is cleared. */
  onChange: (day: string) => void;
  /** What the clear button takes away ("target date"). */
  what: string;
  describedBy?: string | undefined;
  /** No date can be picked (the field says why): the picker is off. */
  disabled?: boolean;
  /** Whether the day may be cleared; by default only while the picker is on. */
  canClear?: boolean;
  /** The first and last days the calendar offers ('YYYY-MM-DD'); null for no limit that way. */
  earliest?: string | null;
  latest?: string | null;
}

/** A date that may be left empty: the date picker, with a button that clears a day once one is set. */
export const OptionalDate: React.FC<OptionalDateProps> = ({
  id, labelId, value, onChange, what, describedBy, disabled = false, canClear = !disabled, earliest = null, latest = null,
}) => (
  <Flex align="center" gap="2">
    <Flex direction="column" flexGrow="1" minWidth="0">
      <RadixDatePicker
        id={id}
        size="3"
        value={value || ''}
        onChange={onChange}
        placeholder="No date"
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        disabled={disabled}
        earliest={earliest}
        latest={latest}
      />
    </Flex>
    {value && canClear && (
      <IconButton type="button" size="3" variant="ghost" color="gray" aria-label={`Clear the ${what}`} onClick={() => onChange('')}>
        <X size={16} aria-hidden="true" />
      </IconButton>
    )}
  </Flex>
);

interface StartingBalanceFieldsProps {
  form: AnyBudgetItemForm;
  idPrefix: string;
  /** The amount's label: "Starting balance", or "Envelope starting balance" on a bill. */
  label: string;
  /** Under the starting balance: where a change of it is filed when its month is closed (the edit page's). */
  note: string | null;
  /** How the starting balance date may change: the days the picker offers, whether it is off, and why. */
  date: StartingBalanceDateControl | null;
}

/** An envelope's starting balance and its date, as the expense and bill forms ask for them. */
export const StartingBalanceFields: React.FC<StartingBalanceFieldsProps> = ({ form, idPrefix, label, note, date }) => {
  const id = (name: string) => `${idPrefix}-${name}`;
  const { control, formState: { errors } } = form;
  return (
    <>
      <FormField label={label} htmlFor={id('starting')} error={errors.rollover_starting_balance?.message} {...(note ? { hint: note } : {})}>
        <Controller
          control={control}
          name="rollover_starting_balance"
          render={({ field }) => (
            <CurrencyInput
              id={id('starting')}
              name="rollover_starting_balance"
              {...optionalAmountInput(field)}
              {...fieldErrorProps(id('starting'), errors.rollover_starting_balance, note ? fieldHintId(id('starting')) : undefined)}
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
        {...(date?.hint ? { hint: date.hint } : {})}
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
              describedBy={fieldErrorDescribedBy(id('starting-date'), errors.rollover_starting_balance_date, date?.hint ? fieldHintId(id('starting-date')) : undefined)}
              disabled={date?.disabled === true}
              canClear={date?.canClear !== false}
              earliest={date?.earliest ?? null}
              latest={date?.latest ?? null}
            />
          )}
        />
      </FormField>
    </>
  );
};
