import React from 'react';
import { Controller, useWatch, type Control, type FieldErrors, type UseFormRegister } from 'react-hook-form';
import { Box, Flex, RadioGroup, Select, Text, TextArea, TextField } from '@radix-ui/themes';
import { TAG_REPORT_FLOW_MEASURES, TAG_REPORT_FLOW_MEASURE_LABELS, type TagReportFlowMeasure } from '@nuggets/shared';
import RadixIconPicker from '../RadixIconPicker';
import RadixColorPicker from '../RadixColorPicker';
import FormSection, { FormField, ToggleField } from '../FormSection';
import FormSelectRoot from './FormSelectRoot';
import { fieldErrorProps } from './FieldError';
import { SMALL_TEXT } from '../templateStyles';
import { oneOf } from '../../utils/vocabularyOptions';
import type { Tag } from '../../services/api/types';
import type { TagFormData } from '../../types/forms';

/** The parent select's "no parent" choice: a Radix Select.Item's value can't be empty. */
export const NO_PARENT = 'none';
/** What the parent selects call "no parent". */
export const NO_PARENT_LABEL = 'None (top level)';

interface TagFormFieldsProps {
  /** Starts the fields' ids ('add-tag', 'edit-tag'). */
  idPrefix: string;
  control: Control<TagFormData>;
  register: UseFormRegister<TagFormData>;
  errors: FieldErrors<TagFormData>;
  /** The parents offered, and whether the top level is. */
  parents: readonly Tag[];
  offerTop: boolean;
  /** Under the fields (the edit dialog's report namespace). */
  children?: React.ReactNode;
}

/**
 * A tag's fields, in the Tags page's New and Edit dialogs (react-hook-form, checked with
 * `tagWriteSchema`): name, parent, icon, colour, description, active.
 */
const TagFormFields: React.FC<TagFormFieldsProps> = ({ idPrefix, control, register, errors, parents, offerTop, children }) => {
  const nameId = `${idPrefix}-name`;
  const parentId = `${idPrefix}-parent`;
  const iconId = `${idPrefix}-icon`;
  const colorId = `${idPrefix}-color`;
  const descriptionId = `${idPrefix}-description`;
  // The icon is previewed in the colour chosen beside it.
  const color = useWatch({ control, name: 'color' });
  return (
    <FormSection>
      <FormField label="Name" htmlFor={nameId} required error={errors.name?.message}>
        <TextField.Root id={nameId} size="3" placeholder="Tag name" {...register('name')} {...fieldErrorProps(nameId, errors.name)} />
      </FormField>

      <FormField label="Parent tag" htmlFor={parentId}>
        <Controller
          control={control}
          name="parent_id"
          render={({ field }) => (
            <FormSelectRoot
              size="3"
              value={field.value ? String(field.value) : NO_PARENT}
              onValueChange={(value) => field.onChange(value === NO_PARENT ? null : parseInt(value, 10))}
            >
              <Select.Trigger id={parentId} />
              <Select.Content>
                {offerTop && <Select.Item value={NO_PARENT}>{NO_PARENT_LABEL}</Select.Item>}
                {parents.map((tag) => (
                  <Select.Item key={tag.id} value={String(tag.id)}>
                    {tag.hierarchy_path}
                  </Select.Item>
                ))}
              </Select.Content>
            </FormSelectRoot>
          )}
        />
      </FormField>

      <FormField label="Icon" htmlFor={iconId} labelId={`${iconId}-label`}>
        <Controller
          control={control}
          name="icon"
          render={({ field }) => (
            <RadixIconPicker value={field.value} onChange={field.onChange} aria-labelledby={`${iconId}-label`} {...(color ? { color } : {})} />
          )}
        />
      </FormField>

      <FormField label="Color" htmlFor={colorId} labelId={`${colorId}-label`}>
        <Controller
          control={control}
          name="color"
          render={({ field }) => <RadixColorPicker value={field.value} onChange={field.onChange} aria-labelledby={`${colorId}-label`} />}
        />
      </FormField>

      <FormField label="Description" htmlFor={descriptionId} span="full">
        <TextArea id={descriptionId} size="3" rows={2} placeholder="Optional" {...register('description')} />
      </FormField>

      <Controller
        control={control}
        name="is_active"
        render={({ field }) => (
          <ToggleField
            id={`${idPrefix}-active`}
            label="Active"
            hint="Offered when tagging transactions and budget items."
            checked={field.value}
            onCheckedChange={field.onChange}
          />
        )}
      />

      {children}
    </FormSection>
  );
};

export default TagFormFields;

/** The tag report's flow measures, recommended first, and what each sums. */
const FLOW_MEASURE_ORDER = ['effective', 'actual', 'allocated'] as const satisfies readonly TagReportFlowMeasure[];
const FLOW_MEASURE_HELP: Record<TagReportFlowMeasure, string> = {
  effective: 'Transactions for income and items that don’t roll over; allocations for envelopes and items that do.',
  actual: 'Always sums transactions. Misses allocation moves between items.',
  allocated: 'Always sums budget allocations. Income items usually show zero.',
};

/**
 * A top-level tag's report namespace, in the Edit dialog: whether Reports → Money flow starts
 * from it, and what its flows sum. The page saves these on their own after the tag's fields.
 */
export const TagReportNamespaceFields: React.FC<{ control: Control<TagFormData> }> = ({ control }) => {
  const isReportRoot = useWatch({ control, name: 'is_report_root' });
  return (
    <>
      <Controller
        control={control}
        name="is_report_root"
        render={({ field }) => (
          <ToggleField
            id="edit-tag-report-root"
            label="Use as report namespace"
            hint="The root of a reporting hierarchy in Money flow. A budget item carries at most one tag per namespace."
            checked={field.value}
            onCheckedChange={field.onChange}
          />
        )}
      />
      {isReportRoot && (
        <FormField label="Flow measure" htmlFor="flow-measure" labelId="flow-measure-label" span="full">
          <Controller
            control={control}
            name="report_flow_measure"
            render={({ field }) => (
              <RadioGroup.Root
                aria-labelledby="flow-measure-label"
                value={field.value}
                onValueChange={(value) => field.onChange(oneOf(TAG_REPORT_FLOW_MEASURES, value) ?? 'effective')}
              >
                <Flex direction="column" gap="2">
                  {FLOW_MEASURE_ORDER.map((measure) => (
                    <Text as="label" key={measure} size="2">
                      {/* A label holds phrasing content only: spans, shown as blocks. */}
                      <Flex as="span" align="start" gap="2">
                        <RadioGroup.Item
                          value={measure}
                          className="mt-[3px]"
                          aria-labelledby={`flow-measure-${measure}-label`}
                          aria-describedby={`flow-measure-${measure}-help`}
                        />
                        <Box as="span" display="block">
                          <Text id={`flow-measure-${measure}-label`} size="2" weight="medium">
                            {measure === 'effective' ? `${TAG_REPORT_FLOW_MEASURE_LABELS[measure]} (recommended)` : TAG_REPORT_FLOW_MEASURE_LABELS[measure]}
                          </Text>
                          <Box as="span" display="block">
                            <Text id={`flow-measure-${measure}-help`} color="gray" className={SMALL_TEXT}>
                              {FLOW_MEASURE_HELP[measure]}
                            </Text>
                          </Box>
                        </Box>
                      </Flex>
                    </Text>
                  ))}
                </Flex>
              </RadioGroup.Root>
            )}
          />
        </FormField>
      )}
    </>
  );
};
