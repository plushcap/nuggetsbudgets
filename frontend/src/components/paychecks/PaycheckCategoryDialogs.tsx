import React from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, Select, Text, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import {
  PAYCHECK_COUNTS_AS,
  PAYCHECK_EFFECTS,
  PAYCHECK_TAX_TREATMENTS,
  countsAsFor,
  fixedTreatment,
  treatmentAllowed,
  type PaycheckCategoryCreateBody,
  type PaycheckCategoryNode,
  type PaycheckCategoryTree,
  type PaycheckCategoryUpdateBody,
  type PaycheckCountsAs,
  type PaycheckEffect,
  type PaycheckGroupNode,
  type PaycheckTaxTreatment,
} from '@nuggets/shared';
import { useCreatePaycheckCategoryMutation, useMergePaycheckCategoryMutation, useUpdatePaycheckCategoryMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import { useSeededState } from '../../hooks/useSeededState';
import {
  createDefaultPaycheckCategoryForm,
  createDefaultPaycheckGroupForm,
  type PaycheckCategoryFormData,
  type PaycheckGroupFormData,
} from '../../types/forms';
import { apiErrorMessage, errorCode, errorResponseData } from '../../utils/errors';
import { logger } from '../../utils/logger';
import {
  COUNTS_AS_LABELS,
  countsAsByKind,
  EFFECT_LABELS,
  EFFECT_MEANING,
  TREATMENT_LABELS,
  TREATMENT_MEANING,
  categoriesWords,
  lineItemsWords,
  rulesWords,
  treeCategories,
} from '../../utils/paychecks';
import FormActions from '../FormActions';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps } from '../forms/FieldError';
import PaycheckCategoryPicker from './PaycheckCategoryPicker';

/** The select's value for no counts-as or no treatment (a select item can't be ''). */
const NONE = 'none' satisfies PaycheckCategoryFormData['counts_as'];

/*
 * The dialogs' selects at any width: the trigger takes its field's width and cuts a long value
 * short (a group's name can be 100 characters), the list is never wider than the screen, and an
 * item's text is cut short in it rather than run out of it. An item holds its label only: the
 * trigger shows what the item holds, and the field's hint says what the chosen one means.
 */
const SELECT_TRIGGER = 'w-full min-w-0';
const SELECT_CONTENT = 'max-w-[calc(100vw-32px)]';
// The list's scroll area grows to its widest item, so an item is capped too: the list's width
// less its padding and a scrollbar's room.
const SELECT_ITEM = 'max-w-[calc(100vw-56px)] [&>span:last-child]:truncate';

/** What a group's effect means, as its field's hint says it: "Its line items make up gross pay." */
const effectHint = (effect: PaycheckEffect) => `${EFFECT_LABELS[effect]}: ${EFFECT_MEANING[effect]}.`;

/** A count a refusal's body carries (a DomainError's details are spread into it): CATEGORY_IN_USE's `line_count`, say. */
const refusalCount = (error: unknown, key: string): number => {
  const value = errorResponseData(error)?.[key];
  return typeof value === 'number' ? value : 0;
};

/** "12 line items are", "1 line item is". */
const lineItemsAre = (count: number) => `${lineItemsWords(count)} ${count === 1 ? 'is' : 'are'}`;

/**
 * The message for a refusal of a write to the tree, in the page's words (Group › Category). For
 * the tree's own refusals it says what to do instead; anything else (a failure, a refusal the page
 * doesn't know) is the server's reason, or `fallback`.
 */
export function categoryRefusalMessage(error: unknown, fallback: string): string {
  const field = errorResponseData(error)?.field;
  switch (errorCode(error)) {
    case 'CATEGORY_IN_USE': {
      if (refusalCount(error, 'category_count') > 0) return 'This group has categories now: move, merge or delete them first, or merge the group into another.';
      const lines = refusalCount(error, 'line_count');
      return lines > 0
        ? `${lineItemsAre(lines)} filed under it now. Merge it into another category instead: they move there.`
        : 'Line items are filed under it now: merge it into another category instead.';
    }
    case 'CATEGORY_EFFECT_LOCKED': {
      const lines = refusalCount(error, 'line_count');
      const filed = lines > 0 ? `${lineItemsAre(lines)} filed under it` : 'Line items are filed under it';
      return field === 'group_uuid'
        ? `${filed}, and their saved totals count by its group’s effect on pay: it moves only to a group with the same effect.`
        : `${filed}, and their saved totals count by this effect on pay: it stays as it is.`;
    }
    case 'CATEGORY_EFFECT_MISMATCH':
      return 'Merge only into a group, or a category of a group, with the same effect on pay.';
    case 'CATEGORY_COUNTS_AS_MISMATCH':
      return field === 'effect'
        ? 'One of its categories counts as something that doesn’t fit that effect on pay: change what it counts as first.'
        : 'What it counts as doesn’t fit its group’s effect on pay: pay adds to gross pay, taxes and deductions come off pay, and what the employer pays is in neither.';
    case 'CATEGORY_TREATMENT_NOT_ALLOWED':
      return field === 'effect'
        ? 'One of its categories has a tax treatment, which only a group that comes off pay can have: set it to none first.'
        : 'Only a category whose group comes off pay has a tax treatment.';
    case 'CATEGORY_TREATMENT_FIXED':
      return 'What it counts as fixes its tax treatment: it can’t have another.';
    case 'CATEGORY_NAME_TAKEN':
      return 'Another group, or another category of the group, already has this name.';
    case 'GROUP_NOT_CATEGORY':
      return 'That is a group: choose one of its categories.';
    case 'CATEGORY_NOT_GROUP':
      return 'That is a category: choose a group.';
    case 'NOT_FOUND':
    case 'INVALID_REFERENCE':
      return 'That group or category isn’t there any more: it may have been merged or deleted. Reload the page and try again.';
    default:
      return apiErrorMessage(error, fallback);
  }
}

// ---------------------------------------------------------------------------
// A group
// ---------------------------------------------------------------------------

/** What the group dialog is for. */
export type GroupDialogMode = { kind: 'add' } | { kind: 'edit'; group: PaycheckGroupNode };

const groupFormSchema = z.object({
  name: z.string().trim().min(1, 'The group’s name is required.').max(100, 'A name must be 100 characters or fewer.'),
  effect: z.union([z.enum(PAYCHECK_EFFECTS), z.literal('')]).refine((value) => value !== '', 'Choose how its line items count.'),
});

/**
 * Add a group, or rename one and change its effect on pay. The effect stays while line items are
 * filed under it (their saved totals count by it): the control says so, and the server refuses it
 * (409 CATEGORY_EFFECT_LOCKED) if one was filed meanwhile.
 */
export const GroupDialog: React.FC<{ mode: GroupDialogMode | null; onClose: () => void }> = ({ mode, onClose }) => {
  const create = useCreatePaycheckCategoryMutation();
  const update = useUpdatePaycheckCategoryMutation();
  const group = mode?.kind === 'edit' ? mode.group : null;
  const values = () => createDefaultPaycheckGroupForm(group);
  const {
    control,
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<PaycheckGroupFormData>({ defaultValues: values(), resolver: zodResolver(groupFormSchema) as never });
  useFormReset(reset, values(), [mode]);
  const locked = group !== null && group.line_count > 0;
  const chosenEffect = useWatch({ control, name: 'effect' });
  const effectFieldHint =
    [chosenEffect ? effectHint(chosenEffect) : null, locked ? `${lineItemsAre(group.line_count)} filed under it, and their saved totals count by this effect: it stays as it is.` : null]
      .filter(Boolean)
      .join(' ') || undefined;

  const save = async (data: PaycheckGroupFormData) => {
    if (!mode || data.effect === '') return;
    const name = data.name.trim();
    try {
      if (mode.kind === 'edit') {
        // Only what changed: another admin's change to the rest stays.
        const body = { ...(name !== mode.group.name ? { name } : {}), ...(data.effect !== mode.group.effect ? { effect: data.effect } : {}) };
        if (Object.keys(body).length > 0) {
          await update.mutateAsync({ uuid: mode.group.uuid, body });
          toast.success(`${name} saved`);
        }
      } else {
        await create.mutateAsync({ name, effect: data.effect });
        toast.success(`${name} added`);
      }
      onClose();
    } catch (error) {
      logger.error({ err: error }, 'Failed to save paycheck group');
      const code = errorCode(error);
      if (code === 'CATEGORY_NAME_TAKEN') {
        setError('name', { message: 'Another group has this name.' });
        return;
      }
      if (code === 'CATEGORY_EFFECT_LOCKED' || code === 'CATEGORY_COUNTS_AS_MISMATCH' || code === 'CATEGORY_TREATMENT_NOT_ALLOWED') {
        setError('effect', { message: categoryRefusalMessage(error, 'Its effect on pay can’t change.') });
        return;
      }
      toast.error(categoryRefusalMessage(error, 'Failed to save the group'));
    }
  };

  return (
    <Dialog.Root open={mode !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="520px">
        <Dialog.Title>{group ? `Edit ${group.name}` : 'Add a group'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          A heading of the paystub (Earnings, Taxes, Benefits) that categories go under. Its effect on pay decides how their line items count.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(save)(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormSection columns={1}>
              <FormField label="Name" htmlFor="paycheck-group-name" required error={errors.name?.message}>
                <TextField.Root id="paycheck-group-name" size="3" maxLength={100} autoComplete="off" {...register('name')} {...fieldErrorProps('paycheck-group-name', errors.name)} />
              </FormField>
              <FormField label="Effect on pay" htmlFor="paycheck-group-effect" required error={errors.effect?.message} hint={effectFieldHint}>
                <Controller
                  control={control}
                  name="effect"
                  render={({ field }) => (
                    <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange} disabled={locked}>
                      <Select.Trigger
                        id="paycheck-group-effect"
                        className={SELECT_TRIGGER}
                        placeholder="How its line items count"
                        {...fieldErrorProps('paycheck-group-effect', errors.effect, effectFieldHint ? fieldHintId('paycheck-group-effect') : null)}
                      />
                      <Select.Content className={SELECT_CONTENT}>
                        {PAYCHECK_EFFECTS.map((effect) => (
                          <Select.Item key={effect} value={effect} className={SELECT_ITEM}>
                            {EFFECT_LABELS[effect]}
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>
            </FormSection>
            <FormActions>
              <Button size="3" type="button" variant="soft" color="gray" onClick={onClose}>
                Cancel
              </Button>
              <Button size="3" type="submit" loading={create.isPending || update.isPending}>
                {group ? 'Save changes' : 'Add group'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

// ---------------------------------------------------------------------------
// A category
// ---------------------------------------------------------------------------

/** What the category dialog is for: a new one in a group, or one to edit (rename, move, its treatment and counts-as). */
export type CategoryDialogMode = { kind: 'add'; group: PaycheckGroupNode } | { kind: 'edit'; category: PaycheckCategoryNode };

const categoryFormSchema = z.object({
  name: z.string().trim().min(1, 'The category’s name is required.').max(100, 'A name must be 100 characters or fewer.'),
  group_uuid: z.string().min(1, 'Choose its group.'),
  counts_as: z.union([z.enum(PAYCHECK_COUNTS_AS), z.literal(NONE)]),
  tax_treatment: z.union([z.enum(PAYCHECK_TAX_TREATMENTS), z.literal(NONE)]),
});

/** The counts-as a form holds, if a group with `effect` may have it. */
const fittingCountsAs = (value: PaycheckCategoryFormData['counts_as'], effect: PaycheckEffect | undefined): PaycheckCountsAs | null =>
  value === NONE || effect === undefined || !countsAsFor(effect).includes(value) ? null : value;

/** Each counts-as that fixes the tax treatment, as the dialog says it in place of the choice. */
const FIXED_TREATMENT_TEXT: Readonly<Partial<Record<PaycheckCountsAs, string>>> = {
  federal_income_tax: 'Income tax has no tax treatment.',
  state_income_tax: 'Income tax has no tax treatment.',
  local_income_tax: 'Income tax has no tax treatment.',
  income_tax: 'Income tax has no tax treatment.',
  social_security_tax: 'A payroll tax has no tax treatment.',
  medicare_tax: 'A payroll tax has no tax treatment.',
  state_disability_tax: 'A payroll tax has no tax treatment.',
  payroll_tax: 'A payroll tax has no tax treatment.',
  pretax_retirement_deferral: 'A pre-tax retirement deferral is always pre-tax.',
  roth_retirement_deferral: 'A Roth retirement deferral is always after-tax.',
  after_tax_retirement_deferral: 'An after-tax retirement deferral is always after-tax.',
  retirement_loan_repayment: 'A retirement loan repayment is always after-tax.',
  hsa_contribution: 'An HSA contribution is always pre-tax.',
  health_fsa_contribution: 'An FSA contribution is always pre-tax.',
  dependent_care_fsa_contribution: 'An FSA contribution is always pre-tax.',
  fsa_contribution: 'An FSA contribution is always pre-tax.',
};

/** A fixed treatment in words: "A Roth retirement deferral is always after-tax." */
const fixedTreatmentText = (countsAs: PaycheckCountsAs, treatment: PaycheckTaxTreatment | null): string =>
  FIXED_TREATMENT_TEXT[countsAs] ?? (treatment ? `${TREATMENT_LABELS[treatment]}, fixed by what it counts as.` : 'None, fixed by what it counts as.');

/**
 * The request for a category from the form, fitted to its group's effect: counts-as only one the
 * effect takes; the treatment only under a group that comes off pay, and left to the server where
 * the counts-as fixes it (it sets that one). A new category leaves out what it doesn't have; an
 * edit sends only what differs from the category as the page loaded it, so another admin's change
 * to the rest stays (an empty body: nothing to save).
 */
export function categoryBody(data: PaycheckCategoryFormData, effect: PaycheckEffect, editing: PaycheckCategoryNode | null): PaycheckCategoryCreateBody | PaycheckCategoryUpdateBody {
  const name = data.name.trim();
  const countsAs = fittingCountsAs(data.counts_as, effect);
  const free = fixedTreatment(countsAs) === undefined;
  const treatment = treatmentAllowed(effect) && data.tax_treatment !== NONE ? data.tax_treatment : null;
  if (!editing) {
    return { name, group_uuid: data.group_uuid, ...(countsAs ? { counts_as: countsAs } : {}), ...(free && treatment ? { tax_treatment: treatment } : {}) };
  }
  return {
    ...(name !== editing.name ? { name } : {}),
    ...(data.group_uuid !== editing.group.uuid ? { group_uuid: data.group_uuid } : {}),
    ...(countsAs !== editing.counts_as ? { counts_as: countsAs } : {}),
    ...(free && treatment !== editing.tax_treatment ? { tax_treatment: treatment } : {}),
  };
}

interface CategoryDialogProps {
  mode: CategoryDialogMode | null;
  /** The tree's groups, to choose a category's group from (a move). */
  groups: readonly PaycheckGroupNode[];
  onClose: () => void;
}

/**
 * Add a category to a group, or edit one: its name, its group (another is a move: to a group of
 * another effect only while nothing is filed under it), what it counts as (only what its group's
 * effect takes) and its tax treatment (only under a group that comes off pay; shown as fixed where
 * what it counts as fixes it).
 */
export const CategoryDialog: React.FC<CategoryDialogProps> = ({ mode, groups, onClose }) => {
  const create = useCreatePaycheckCategoryMutation();
  const update = useUpdatePaycheckCategoryMutation();
  const editing = mode?.kind === 'edit' ? mode.category : null;
  const values = () =>
    mode?.kind === 'add'
      ? createDefaultPaycheckCategoryForm(mode.group.uuid)
      : createDefaultPaycheckCategoryForm(editing?.group.uuid ?? '', editing);
  const {
    control,
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    formState: { errors },
  } = useForm<PaycheckCategoryFormData>({ defaultValues: values(), resolver: zodResolver(categoryFormSchema) as never });
  useFormReset(reset, values(), [mode]);
  const groupUuid = useWatch({ control, name: 'group_uuid' });
  const countsAsValue = useWatch({ control, name: 'counts_as' });
  const treatmentValue = useWatch({ control, name: 'tax_treatment' });
  const treatmentHint = treatmentValue === NONE ? undefined : `${TREATMENT_LABELS[treatmentValue]}: ${TREATMENT_MEANING[treatmentValue]}.`;
  const effect = groups.find((group) => group.uuid === groupUuid)?.effect;
  const countsAsChoices = effect ? countsAsFor(effect) : [];
  const countsAs = fittingCountsAs(countsAsValue, effect);
  const fixed = fixedTreatment(countsAs);
  const treated = effect !== undefined && treatmentAllowed(effect);
  // Filed line items count by the group's effect: they move only to a group with the same one.
  const pinnedEffect = editing && editing.line_count > 0 ? editing.group.effect : null;

  const chooseGroup = (uuid: string) => {
    setValue('group_uuid', uuid, { shouldDirty: true });
    const next = groups.find((group) => group.uuid === uuid)?.effect;
    if (fittingCountsAs(countsAsValue, next) === null) setValue('counts_as', NONE);
    if (next === undefined || !treatmentAllowed(next)) setValue('tax_treatment', NONE);
  };
  const chooseCountsAs = (value: PaycheckCategoryFormData['counts_as']) => {
    setValue('counts_as', value, { shouldDirty: true });
    const fixedNow = fixedTreatment(value === NONE ? null : value);
    if (fixedNow !== undefined) setValue('tax_treatment', fixedNow ?? NONE);
  };

  const save = async (data: PaycheckCategoryFormData) => {
    if (!mode || effect === undefined) return;
    const body = categoryBody(data, effect, editing);
    try {
      if (editing) {
        if (Object.keys(body).length > 0) {
          await update.mutateAsync({ uuid: editing.uuid, body });
          toast.success(`${data.name.trim()} saved`);
        }
      } else {
        await create.mutateAsync(body as PaycheckCategoryCreateBody);
        toast.success(`${data.name.trim()} added`);
      }
      onClose();
    } catch (error) {
      logger.error({ err: error }, 'Failed to save paycheck category');
      switch (errorCode(error)) {
        case 'CATEGORY_NAME_TAKEN':
          setError('name', { message: 'Another category of this group has this name.' });
          return;
        case 'CATEGORY_EFFECT_LOCKED':
          setError('group_uuid', { message: categoryRefusalMessage(error, 'It can’t move to that group.') });
          return;
        case 'CATEGORY_COUNTS_AS_MISMATCH':
          setError('counts_as', { message: categoryRefusalMessage(error, 'That doesn’t fit its group.') });
          return;
      }
      toast.error(categoryRefusalMessage(error, 'Failed to save the category'));
    }
  };

  const groupName = groups.find((group) => group.uuid === groupUuid)?.name;
  const groupHint =
    [
      effect ? effectHint(effect) : null,
      !editing
        ? null
        : pinnedEffect
          ? `${lineItemsAre(editing.line_count)} filed under it: it moves only to a group with the same effect on pay.`
          : 'Choose another group to move it there.',
    ]
      .filter(Boolean)
      .join(' ') || undefined;
  return (
    <Dialog.Root open={mode !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>{editing ? `Edit ${editing.name}` : mode?.kind === 'add' ? `Add a category to ${groupName ?? mode.group.name}` : ''}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          A kind of line item, under its group{groupName ? ` (${groupName} › …)` : ''}: the group’s effect on pay decides how its line items count.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(save)(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormSection columns={1}>
              <FormField label="Name" htmlFor="paycheck-category-name" required error={errors.name?.message}>
                <TextField.Root
                  id="paycheck-category-name"
                  size="3"
                  maxLength={100}
                  autoComplete="off"
                  {...register('name')}
                  {...fieldErrorProps('paycheck-category-name', errors.name)}
                />
              </FormField>
              <FormField
                label="Group"
                htmlFor="paycheck-category-group"
                required
                error={errors.group_uuid?.message}
                hint={groupHint}
              >
                <Controller
                  control={control}
                  name="group_uuid"
                  render={({ field }) => (
                    <FormSelectRoot size="3" value={field.value} onValueChange={chooseGroup}>
                      <Select.Trigger
                        id="paycheck-category-group"
                        className={SELECT_TRIGGER}
                        {...fieldErrorProps('paycheck-category-group', errors.group_uuid, groupHint ? fieldHintId('paycheck-category-group') : null)}
                      />
                      <Select.Content className={SELECT_CONTENT}>
                        {groups.map((group) => (
                          <Select.Item key={group.uuid} value={group.uuid} className={SELECT_ITEM} disabled={pinnedEffect !== null && group.effect !== pinnedEffect}>
                            {group.name}
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>
              <FormField
                label="Counts as"
                htmlFor="paycheck-category-counts-as"
                error={errors.counts_as?.message}
                hint="What its line items mean to the features that read paychecks: the retirement plan reads pay for a salary, deferrals against the yearly limit and premiums for healthcare, and a tax's kind is the one a W-2 reports it as. Most other categories count as nothing in particular."
              >
                <Controller
                  control={control}
                  name="counts_as"
                  render={() => (
                    <FormSelectRoot size="3" value={countsAs ?? NONE} onValueChange={(value) => chooseCountsAs(value as PaycheckCategoryFormData['counts_as'])}>
                      <Select.Trigger
                        id="paycheck-category-counts-as"
                        className={SELECT_TRIGGER}
                        {...fieldErrorProps('paycheck-category-counts-as', errors.counts_as, fieldHintId('paycheck-category-counts-as'))}
                      />
                      <Select.Content className={SELECT_CONTENT}>
                        <Select.Item value={NONE} className={SELECT_ITEM}>
                          Nothing in particular
                        </Select.Item>
                        {countsAsByKind(countsAsChoices).map(({ kind, choices }) => (
                          <Select.Group key={kind}>
                            <Select.Label>{kind}</Select.Label>
                            {choices.map((value) => (
                              <Select.Item key={value} value={value} className={SELECT_ITEM}>
                                {COUNTS_AS_LABELS[value]}
                              </Select.Item>
                            ))}
                          </Select.Group>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>
              {treated &&
                (fixed !== undefined && countsAs ? (
                  <FormField label="Tax treatment" htmlFor="paycheck-category-treatment-fixed" hint="Fixed by what it counts as.">
                    <Text id="paycheck-category-treatment-fixed" size="3">
                      {fixedTreatmentText(countsAs, fixed)}
                    </Text>
                  </FormField>
                ) : (
                  <FormField
                    label="Tax treatment"
                    htmlFor="paycheck-category-treatment"
                    error={errors.tax_treatment?.message}
                    hint={treatmentHint}
                  >
                    <Controller
                      control={control}
                      name="tax_treatment"
                      render={({ field }) => (
                        <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                          <Select.Trigger
                            id="paycheck-category-treatment"
                            className={SELECT_TRIGGER}
                            {...fieldErrorProps('paycheck-category-treatment', errors.tax_treatment, treatmentHint ? fieldHintId('paycheck-category-treatment') : null)}
                          />
                          <Select.Content className={SELECT_CONTENT}>
                            <Select.Item value={NONE} className={SELECT_ITEM}>
                              None
                            </Select.Item>
                            {PAYCHECK_TAX_TREATMENTS.map((treatment) => (
                              <Select.Item key={treatment} value={treatment} className={SELECT_ITEM}>
                                {TREATMENT_LABELS[treatment]}
                              </Select.Item>
                            ))}
                          </Select.Content>
                        </FormSelectRoot>
                      )}
                    />
                  </FormField>
                ))}
            </FormSection>
            <FormActions>
              <Button size="3" type="button" variant="soft" color="gray" onClick={onClose}>
                Cancel
              </Button>
              <Button size="3" type="submit" loading={create.isPending || update.isPending}>
                {editing ? 'Save changes' : 'Add category'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

// ---------------------------------------------------------------------------
// Merging
// ---------------------------------------------------------------------------

/** What is merged: a category (into another category), or a group (into another group). */
export type MergeSubject = { kind: 'category'; category: PaycheckCategoryNode } | { kind: 'group'; group: PaycheckGroupNode };

/** "Its 12 line items and its 2 category rules" (what moves), or null with neither. */
function filedWords(lines: number, rules: number): string | null {
  const parts = [lines > 0 ? lineItemsWords(lines) : null, rules > 0 ? rulesWords(rules) : null].filter(Boolean);
  return parts.length > 0 ? `Its ${parts.join(' and its ')}` : null;
}

/**
 * Merge a category into another category of a group with the same effect on pay (its line items
 * and rules move there, and it is deleted), or a group into another group with the same effect
 * (its categories move under it, each into the category of the same name there if it has one,
 * and it is deleted). The dialog says what moves before anything does.
 */
export const MergeDialog: React.FC<{ subject: MergeSubject | null; tree: PaycheckCategoryTree | undefined; onClose: () => void }> = ({ subject, tree, onClose }) => {
  const merge = useMergePaycheckCategoryMutation();
  const [target, setTarget] = useSeededState<string | null>(() => null, [subject]);
  const name = subject?.kind === 'category' ? subject.category.name : (subject?.group.name ?? '');
  const effect = subject?.kind === 'category' ? subject.category.group.effect : subject?.group.effect;
  const categoryTargets = subject?.kind === 'category' ? treeCategories(tree).filter((c) => c.uuid !== subject.category.uuid && c.group.effect === effect) : [];
  const groupTargets = subject?.kind === 'group' ? (tree?.groups ?? []).filter((g) => g.uuid !== subject.group.uuid && g.effect === effect) : [];
  const chosenCategory = categoryTargets.find((c) => c.uuid === target);
  const chosenGroup = groupTargets.find((g) => g.uuid === target);
  const chosenName = chosenCategory?.path ?? chosenGroup?.name;
  const noTargets = subject !== null && categoryTargets.length === 0 && groupTargets.length === 0;

  const confirm = async () => {
    if (!subject || !target || !chosenName) return;
    const uuid = subject.kind === 'category' ? subject.category.uuid : subject.group.uuid;
    try {
      const moved = await merge.mutateAsync({ uuid, body: { into_uuid: target } });
      const what =
        subject.kind === 'group'
          ? `${categoriesWords(moved.categories_moved)} and ${lineItemsWords(moved.line_items_moved)} moved`
          : `${lineItemsWords(moved.line_items_moved)} moved`;
      toast.success(`${name} merged into ${chosenName}: ${what}`);
      onClose();
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to merge paycheck category');
      toast.error(categoryRefusalMessage(error, 'Failed to merge'));
    }
  };

  let moves: string;
  if (subject?.kind === 'group') {
    const count = subject.group.categories.length;
    moves =
      count === 0
        ? `It has no categories: “${name}” is deleted, and the group you choose stays as it is.`
        : `Its ${categoriesWords(count)}${subject.group.line_count > 0 ? `, with their ${lineItemsWords(subject.group.line_count)},` : ''} move under the group you choose, each into its category of the same name if it has one, and “${name}” is deleted.`;
  } else if (subject?.kind === 'category') {
    const filed = filedWords(subject.category.line_count, subject.category.rule_count);
    moves = filed
      ? `${filed} move to the category you choose, and “${name}” is deleted. They count as that category does: its tax treatment, and what it counts as.`
      : `Nothing is filed under it and no rule names it: “${name}” is deleted, and the category you choose stays as it is.`;
  } else {
    moves = '';
  }

  return (
    <Dialog.Root open={subject !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="500px">
        <Dialog.Title>Merge “{name}”</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {moves}
        </Dialog.Description>
        <Flex direction="column" gap="4">
          {noTargets ? (
            <Text as="p" size="2">
              No other {subject?.kind === 'group' ? 'group' : 'category of a group'} has the same effect on pay
              {effect ? ` (${EFFECT_LABELS[effect].toLowerCase()})` : ''}: it merges only into one that does.
            </Text>
          ) : (
            <FormSection columns={1}>
              {subject?.kind === 'category' ? (
                <FormField label="Into" htmlFor="merge-paycheck-category" labelId="merge-paycheck-category-label">
                  <PaycheckCategoryPicker
                    id="merge-paycheck-category"
                    aria-labelledby="merge-paycheck-category-label"
                    categories={categoryTargets}
                    value={target}
                    onChange={(uuid) => setTarget(uuid)}
                  />
                </FormField>
              ) : (
                <FormField label="Into" htmlFor="merge-paycheck-group">
                  <Select.Root size="3" value={target ?? ''} onValueChange={setTarget}>
                    <Select.Trigger id="merge-paycheck-group" className={SELECT_TRIGGER} placeholder="Choose a group" />
                    <Select.Content className={SELECT_CONTENT}>
                      {groupTargets.map((group) => (
                        <Select.Item key={group.uuid} value={group.uuid} className={SELECT_ITEM}>
                          {group.name}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </FormField>
              )}
            </FormSection>
          )}
          <FormActions>
            <Button size="3" variant="soft" color="gray" onClick={onClose}>
              Cancel
            </Button>
            <Button size="3" color="red" onClick={() => void confirm()} loading={merge.isPending} disabled={!chosenName}>
              Merge and delete
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};
