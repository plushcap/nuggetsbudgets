import React, { useId, useState } from 'react';
import { type UseFormReturn, Controller } from 'react-hook-form';
import { Box, Button, Flex, Select, Text, TextField, TextArea } from '@radix-ui/themes';
import FormSelectRoot from './FormSelectRoot';
import CurrencyInput from '../CurrencyInput';
import RadixDatePicker from '../RadixDatePicker';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import BudgetItemNamespaceTags from '../BudgetItemNamespaceTags';
import { ledgerMoney } from '../LedgerMoneyFormat';
import FieldError, { fieldErrorProps, fieldErrorDescribedBy } from './FieldError';
import { optionalAmountInput } from './optionalAmount';
import FilePickerButton from './FilePickerButton';
import { IMAGE_UPLOAD_TYPES, imageUploadProblem } from '../../utils/imageUploads';
import { requiredMonthlySavings } from '../../utils/envelopeSavings';
import { DateUtils } from '../../utils/dateUtils';
import { BUDGET_ITEM_STATUSES, BUDGET_ITEM_STATUS_LABELS, type BudgetItemStatus } from '@nuggets/shared';

/**
 * Goal form shape + defaults, co-located with the shared fields component.
 *
 * Create and edit share the same fields (the add form was brought up to match
 * edit, which had accreted the full status set). The image file is handled in
 * each page's local state and passed in via props, since the upload timing
 * differs (create uploads after the goal exists; edit can replace an existing
 * image). Goal status covers the full lifecycle on both forms.
 */
export interface GoalFormData {
  name: string;
  description?: string | null | undefined;
  target_amount: number;
  target_date: string;
  estimated_monthly_contribution?: number | null | undefined;
  status: BudgetItemStatus;
}

export const createDefaultGoalForm = (): GoalFormData => ({
  name: '',
  description: '',
  target_amount: 0,
  target_date: '',
  estimated_monthly_contribution: 0,
  status: 'active',
});

interface GoalFormFieldsProps {
  form: UseFormReturn<GoalFormData>;
  imagePreview: string | null;
  /** The picture picked, once it is one the server takes (imageUploadProblem). */
  onImageChange: (file: File) => void;
  onRemoveImage: () => void;
  /**
   * `edit` (the default): the status sits with the other fields. `add`: a new goal starts
   * Active, so its status, and the note about report tags, fold under "More (optional)".
   */
  mode?: 'add' | 'edit';
  /** What the goal has saved so far (the edit page's), for the suggested monthly contribution. */
  saved?: number | null | undefined;
}

/**
 * The add and edit goal forms' fields, as the groups of an entry form (`FormSection`s): the
 * photo first, the name and target, the date and the monthly contribution side by side, then
 * the description. The page supplies the card and the buttons.
 */
const GoalFormFields: React.FC<GoalFormFieldsProps> = ({ form, imagePreview, onImageChange, onRemoveImage, mode = 'edit', saved = null }) => {
  const { register, control, watch, setValue, formState: { errors } } = form;
  const fieldId = useId();
  const id = (name: string) => `${fieldId}-${name}`;
  // Why a picked picture wasn't taken, beside its button: the pages toasted it, and
  // took any image type the server then refused.
  const [imageProblem, setImageProblem] = useState<string | null>(null);
  const pickImage = (file: File) => {
    const problem = imageUploadProblem(file);
    setImageProblem(problem);
    if (!problem) onImageChange(file);
  };

  // What reaches the target by its date, from what is saved so far: offered, never applied by itself.
  const target = watch('target_amount');
  const targetDate = watch('target_date');
  const monthly = watch('estimated_monthly_contribution');
  const suggestion = Number.isFinite(target) ? requiredMonthlySavings(target, saved ?? 0, targetDate) : null;
  // Only when the contribution entered wouldn't get there: a plan already ahead needs no advice.
  const suggested = suggestion && suggestion.amount > 0 && (monthly || 0) < suggestion.amount ? suggestion.amount : null;
  const monthlyError = errors.estimated_monthly_contribution;

  const status = (
    <FormField label="Status" htmlFor={id('status')}>
      <Controller
        control={control}
        name="status"
        render={({ field }) => (
          <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
            <Select.Trigger id={id('status')} />
            <Select.Content>
              {BUDGET_ITEM_STATUSES.map((s) => (
                <Select.Item key={s} value={s}>{BUDGET_ITEM_STATUS_LABELS[s]}</Select.Item>
              ))}
            </Select.Content>
          </FormSelectRoot>
        )}
      />
    </FormField>
  );

  return (
    <>
      <FormSection>
        {/* The photo: what the goal's card shows. */}
        <Flex direction="column" gap="6px" gridColumn="1 / -1">
          <Text as="div" weight="medium" className="note-text">Photo</Text>
          <Flex align="center" gap="3" wrap="wrap">
            <Box
              width="56px"
              height="56px"
              flexShrink="0"
              overflow="hidden"
              className="rounded-[var(--radius-2)] border border-[var(--hairline)] bg-[repeating-linear-gradient(135deg,var(--gray-3)_0_6px,var(--gray-2)_6px_12px)]"
            >
              {imagePreview && <img src={imagePreview} alt="Goal preview" className="size-full object-cover" />}
            </Box>
            <FilePickerButton
              accept={IMAGE_UPLOAD_TYPES.join(',')}
              onFiles={([file]) => file && pickImage(file)}
              aria-describedby={fieldErrorDescribedBy('goal-image', imageProblem, 'goal-image-hint')}
              size="2"
              color="gray"
            >
              {imagePreview ? 'Replace image' : 'Choose image'}
            </FilePickerButton>
            {imagePreview && (
              <Button type="button" size="2" variant="ghost" color="gray" onClick={onRemoveImage} aria-label="Remove image">
                Remove
              </Button>
            )}
          </Flex>
          <Text as="p" id="goal-image-hint" size="1" color="gray">
            PNG, JPG, GIF or WebP up to 5MB
          </Text>
          {/* Said as it appears: the chooser leaves the focus on the button. */}
          <Box aria-live="polite">
            <FieldError fieldId="goal-image" message={imageProblem} />
          </Box>
        </Flex>

        <FormField label="Name" htmlFor={id('name')} required error={errors.name?.message}>
          <TextField.Root
            id={id('name')}
            size="3"
            maxLength={200}
            autoComplete="off"
            placeholder="e.g. Emergency Fund, New Car, Vacation"
            {...fieldErrorProps(id('name'), errors.name)}
            {...register('name')}
          />
        </FormField>

        <FormField label="Target" htmlFor={id('target')} required error={errors.target_amount?.message}>
          <Controller
            control={control}
            name="target_amount"
            render={({ field }) => (
              <CurrencyInput
                id={id('target')}
                // Empty is 0, which the schema refuses; text it can't read is NaN, which the pages'
                // resolver refuses (UNREADABLE_REQUIRED_AMOUNT_MESSAGE): it was 0 too.
                {...optionalAmountInput(field)}
                {...fieldErrorProps(id('target'), errors.target_amount)}
                size="3"
              />
            )}
          />
        </FormField>

        <FormField label="By" htmlFor={id('target-date')} labelId={id('target-date-label')} required error={errors.target_date?.message}>
          <Controller
            control={control}
            name="target_date"
            render={({ field }) => (
              <RadixDatePicker
                id={id('target-date')}
                aria-labelledby={id('target-date-label')}
                aria-describedby={fieldErrorDescribedBy(id('target-date'), errors.target_date)}
                value={field.value}
                onChange={(date) => field.onChange(date)}
                placeholder="Pick a target date"
                size="3"
              />
            )}
          />
        </FormField>

        <FormField
          label="Monthly contribution"
          htmlFor={id('monthly')}
          error={monthlyError?.message}
          hint={
            suggested !== null && targetDate ? (
              <>
                {ledgerMoney(suggested)} a month gets there by {DateUtils.formatForDisplay(targetDate)}.{' '}
                <Button
                  type="button"
                  size="1"
                  variant="ghost"
                  onClick={() => setValue('estimated_monthly_contribution', suggested, { shouldDirty: true, shouldValidate: true })}
                >
                  Use it
                </Button>
              </>
            ) : (
              'Optional: what you plan to put toward it each month.'
            )
          }
        >
          <Controller
            control={control}
            name="estimated_monthly_contribution"
            render={({ field }) => (
              <CurrencyInput
                id={id('monthly')}
                {...optionalAmountInput(field)}
                {...fieldErrorProps(id('monthly'), monthlyError, !monthlyError && fieldHintId(id('monthly')))}
                size="3"
              />
            )}
          />
        </FormField>

        {mode === 'edit' && status}

        <FormField label="Description" htmlFor={id('description')} span="full">
          <TextArea id={id('description')} size="3" rows={3} {...register('description')} />
        </FormField>
      </FormSection>

      {mode === 'add' && (
        <FormSection title="More (optional)" collapsible forceOpen={Boolean(errors.status)}>
          {status}
          {/* A goal is a budget item: its report tags are set once it exists. */}
          <BudgetItemNamespaceTags budgetItemUuid={null} variant="fields" />
        </FormSection>
      )}
    </>
  );
};

export default GoalFormFields;
