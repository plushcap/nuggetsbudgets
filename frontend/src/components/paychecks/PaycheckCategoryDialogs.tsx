import React from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, Select, Text, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import {
  PAYCHECK_LINE_GROUP_NAMES,
  PAYCHECK_TAX_TREATMENTS,
  isTreatedGroup,
  paycheckBuiltinType,
  type PaycheckCategoryNode,
  type PaycheckLineGroup,
  type PaycheckTaxTreatment,
} from '@nuggets/shared';
import { useCreatePaycheckCategoryMutation, useMergePaycheckCategoryMutation, useUpdatePaycheckCategoryMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import { useSeededState } from '../../hooks/useSeededState';
import { createDefaultPaycheckCategoryForm, type PaycheckCategoryFormData } from '../../types/forms';
import { apiErrorMessage, errorCode, errorResponseData } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { PAYCHECK_GROUPS, TREATMENT_LABELS, categoryChoice, categoryRefBody, treatmentLabel, type PaycheckCategoryChoice } from '../../utils/paychecks';
import FormActions from '../FormActions';
import FormSection, { FormField } from '../FormSection';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps } from '../forms/FieldError';
import PaycheckCategoryPicker from './PaycheckCategoryPicker';

/** The value of "its category's treatment" in a subcategory's treatment select. */
const INHERIT = 'inherit' satisfies PaycheckCategoryFormData['treatment'];

/** What each treatment means, after its name in the select. */
const TREATMENT_MEANING: Readonly<Record<PaycheckTaxTreatment, string>> = {
  pre_tax: 'taken out before income tax',
  after_tax: 'taken out after income tax',
};

/** What the add and edit dialog is for. */
export type CategoryDialogMode =
  | { kind: 'add-type' }
  | { kind: 'add-detail'; parent: PaycheckCategoryNode }
  | { kind: 'edit'; node: PaycheckCategoryNode; parent: PaycheckCategoryNode | undefined };

const categoryFormSchema = z.object({
  name: z.string().trim().min(1, 'The category’s name is required.').max(100, 'A name must be 100 characters or fewer.'),
  line_group: z.enum(PAYCHECK_GROUPS.map((g) => g.group) as [PaycheckLineGroup, ...PaycheckLineGroup[]]),
  treatment: z.union([z.enum(PAYCHECK_TAX_TREATMENTS), z.literal(INHERIT), z.literal('')]),
});

/** The type a detail is under: its parent's node in the tree. */
export const parentOf = (node: PaycheckCategoryNode, nodes: readonly PaycheckCategoryNode[]): PaycheckCategoryNode | undefined =>
  node.parent ? nodes.find((other) => other.level === 'type' && ((node.parent?.key && other.key === node.parent.key) || (node.parent?.uuid && other.uuid === node.parent.uuid))) : undefined;

/** A type's treatment rule as the dialogs read it: fixed for a built-in type that fixes it (a Roth deferral is after-tax). */
const fixedTreatment = (type: PaycheckCategoryNode | undefined): boolean => type?.treatment_fixed === true || (type?.key ? paycheckBuiltinType(type.key)?.treatmentFixed === true : false);

/** A count a refusal's body carries (a DomainError's details are spread into it): CATEGORY_IN_USE's `line_count`, say. */
const refusalCount = (error: unknown, key: string): number => {
  const value = errorResponseData(error)?.[key];
  return typeof value === 'number' ? value : 0;
};

const linesWords = (count: number) => `${count} ${count === 1 ? 'line is' : 'lines are'}`;

/**
 * The message for a refusal of a category write, in the page's words (group, category,
 * subcategory). For the tree's own refusals it never shows the server's text, which names the
 * levels its own way; anything else (a failure, a refusal the page doesn't know) is the server's
 * reason, or `fallback`.
 */
export function categoryRefusalMessage(error: unknown, fallback: string): string {
  switch (errorCode(error)) {
    case 'CATEGORY_IN_USE': {
      if (refusalCount(error, 'detail_count') > 0) return 'It has subcategories now: delete them, or move them under another category, first.';
      const lines = refusalCount(error, 'line_count');
      return lines > 0
        ? `${linesWords(lines)} filed under it now. Merge it into another category of its group instead: its lines move there.`
        : 'Lines or subcategories are under it now: merge it into another category of its group instead.';
    }
    case 'CATEGORY_TREATMENT_FIXED':
      return 'Its category fixes the treatment: a subcategory under it can’t set another.';
    case 'CATEGORY_TREATMENT_REQUIRED':
      return 'A category in this group needs a treatment: pre-tax or after-tax.';
    case 'CATEGORY_GROUP_MISMATCH':
      return 'A category stays in its group: choose one in the same group.';
    case 'CATEGORY_NAME_TAKEN':
      return 'Another category in the same place already has this name.';
    case 'NOT_FOUND':
    case 'INVALID_REFERENCE':
      return 'That category isn’t there any more: it may have been merged or deleted. Reload the page and try again.';
    case 'VALIDATION_ERROR': {
      // The tree's shape (where a category may go), as the server names the levels otherwise.
      const field = errorResponseData(error)?.field;
      if (field === 'parent_uuid' || field === 'parent_type_key' || field === 'line_group') {
        return 'A subcategory goes only under a category of its group, not under another subcategory; a category can’t go under another: merge it instead.';
      }
      if (field === 'category_uuid' || field === 'type_key') return 'Choose another category of its group to merge it into.';
      return apiErrorMessage(error, fallback);
    }
    default:
      return apiErrorMessage(error, fallback);
  }
}

interface PaycheckCategoryDialogProps {
  mode: CategoryDialogMode | null;
  onClose: () => void;
}

/**
 * Add a type of the ledger's own (its group, name and treatment), add a detail under a type, or
 * edit one of the ledger's own: its name and treatment. A type in a deduction group with
 * treatments needs one; a detail inherits its type's unless it sets its own, and can't where the
 * type fixes it. Built-in types aren't edited here: their meaning is what the reports read.
 */
export const PaycheckCategoryDialog: React.FC<PaycheckCategoryDialogProps> = ({ mode, onClose }) => {
  const create = useCreatePaycheckCategoryMutation();
  const update = useUpdatePaycheckCategoryMutation();
  const node = mode?.kind === 'edit' ? mode.node : null;
  const parent = mode?.kind === 'add-detail' ? mode.parent : mode?.kind === 'edit' ? mode.parent : undefined;
  const isDetail = mode?.kind === 'add-detail' || node?.level === 'detail';
  const values = (): PaycheckCategoryFormData => {
    const start = createDefaultPaycheckCategoryForm(parent?.line_group ?? node?.line_group, isDetail ? INHERIT : '');
    return node ? { ...start, name: node.name, treatment: node.tax_treatment ?? start.treatment } : start;
  };
  const form = useForm<PaycheckCategoryFormData>({ defaultValues: values(), resolver: zodResolver(categoryFormSchema) as never });
  const {
    control,
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = form;
  useFormReset(reset, values(), [mode]);
  const group = useWatch({ control, name: 'line_group' });
  const treated = isTreatedGroup(group);
  const fixed = isDetail && fixedTreatment(parent);

  const save = async (data: PaycheckCategoryFormData) => {
    if (!mode) return;
    const name = data.name.trim();
    if (!isDetail && treated && data.treatment !== 'pre_tax' && data.treatment !== 'after_tax') {
      setError('treatment', { message: 'Choose whether it comes off before income tax or after.' });
      return;
    }
    const treatment: PaycheckTaxTreatment | null = !treated || fixed || data.treatment === INHERIT || data.treatment === '' ? null : data.treatment;
    try {
      if (mode.kind === 'edit') {
        await update.mutateAsync({ uuid: mode.node.uuid ?? '', body: { name, ...(treated && !fixed ? { tax_treatment: treatment } : {}) } });
        toast.success(`${name} saved`);
      } else if (mode.kind === 'add-detail') {
        const under = mode.parent.key ? { parent_type_key: mode.parent.key } : { parent_uuid: mode.parent.uuid ?? '' };
        await create.mutateAsync({ name, ...under, ...(treated && !fixed ? { tax_treatment: treatment } : {}) });
        toast.success(`${name} added under ${mode.parent.name}`);
      } else {
        await create.mutateAsync({ name, line_group: data.line_group, ...(treated ? { tax_treatment: treatment } : {}) });
        toast.success(`${name} added`);
      }
      onClose();
    } catch (error) {
      logger.error({ err: error }, 'Failed to save paycheck category');
      if (errorCode(error) === 'CATEGORY_NAME_TAKEN') {
        setError('name', { message: 'Another category here has this name.' });
        return;
      }
      toast.error(categoryRefusalMessage(error, 'Failed to save the category'));
    }
  };

  const title =
    mode?.kind === 'add-type' ? 'Add a paycheck category' : mode?.kind === 'add-detail' ? `Add a subcategory under ${mode.parent.name}` : node ? `Edit ${node.name}` : '';
  const description =
    mode?.kind === 'add-type'
      ? 'A kind of line the built-in categories don’t cover. Its group decides how its lines count: earnings add to gross pay, the deduction groups come off net pay, employer-paid lines count toward neither.'
      : isDetail
        ? `A breakdown of ${parent?.name ?? 'its category'} (an employer’s plan, a state): its lines count as ${parent?.name ?? 'its category'}’s do.`
        : 'Its name and, in a deduction group, whether it comes off before income tax or after.';

  return (
    <Dialog.Root open={mode !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="520px">
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {description}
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
              {mode?.kind === 'add-type' ? (
                <FormField label="Group" htmlFor="paycheck-category-group" required>
                  <Controller
                    control={control}
                    name="line_group"
                    render={({ field }) => (
                      <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                        <Select.Trigger id="paycheck-category-group" />
                        <Select.Content>
                          {PAYCHECK_GROUPS.map((g) => (
                            <Select.Item key={g.group} value={g.group}>
                              {g.name}
                            </Select.Item>
                          ))}
                        </Select.Content>
                      </FormSelectRoot>
                    )}
                  />
                </FormField>
              ) : (
                <FormField label="Group" htmlFor="paycheck-category-group-fixed" hint="A category stays in its group.">
                  <Text id="paycheck-category-group-fixed" size="3">
                    {PAYCHECK_LINE_GROUP_NAMES[group]}
                    {parent ? ` › ${parent.name}` : ''}
                  </Text>
                </FormField>
              )}
              {treated &&
                (fixed ? (
                  <FormField label="Treatment" htmlFor="paycheck-category-treatment-fixed" hint="Its category fixes it: that is what the category means.">
                    <Text id="paycheck-category-treatment-fixed" size="3">
                      {treatmentLabel(parent?.effective_treatment ?? null)}
                    </Text>
                  </FormField>
                ) : (
                  <FormField label="Treatment" htmlFor="paycheck-category-treatment" required={!isDetail} error={errors.treatment?.message}>
                    <Controller
                      control={control}
                      name="treatment"
                      render={({ field }) => (
                        <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                          <Select.Trigger id="paycheck-category-treatment" placeholder="Pre-tax or after-tax" {...fieldErrorProps('paycheck-category-treatment', errors.treatment)} />
                          <Select.Content>
                            {isDetail && <Select.Item value={INHERIT}>Its category’s ({treatmentLabel(parent?.effective_treatment ?? null)})</Select.Item>}
                            {PAYCHECK_TAX_TREATMENTS.map((treatment) => (
                              <Select.Item key={treatment} value={treatment}>
                                {TREATMENT_LABELS[treatment]}: {TREATMENT_MEANING[treatment]}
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
                {mode?.kind === 'edit' ? 'Save changes' : 'Add category'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

interface MoveDetailDialogProps {
  /** The detail to move, and the tree. */
  node: PaycheckCategoryNode | null;
  nodes: readonly PaycheckCategoryNode[];
  onClose: () => void;
}

/** Move a detail under another type of its group (built-in or the ledger's). Its lines stay on it. */
export const MoveDetailDialog: React.FC<MoveDetailDialogProps> = ({ node, nodes, onClose }) => {
  const update = useUpdatePaycheckCategoryMutation();
  const current = node ? parentOf(node, nodes) : undefined;
  const choices = node ? nodes.filter((other) => other.level === 'type' && other.line_group === node.line_group && other !== current) : [];
  const [target, setTarget] = useSeededState<string>(() => '', [node]);
  const chosen = choices.find((choice) => categoryChoice(choice) === target);

  const move = async () => {
    if (!node?.uuid || !chosen) return;
    try {
      await update.mutateAsync({ uuid: node.uuid, body: chosen.key ? { parent_type_key: chosen.key } : { parent_uuid: chosen.uuid ?? '' } });
      toast.success(`${node.name} moved under ${chosen.name}`);
      onClose();
    } catch (error) {
      logger.error({ err: error, uuid: node.uuid }, 'Failed to move paycheck category');
      toast.error(categoryRefusalMessage(error, 'Failed to move the category'));
    }
  };

  return (
    <Dialog.Root open={node !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="440px">
        <Dialog.Title>Move “{node?.name}”</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Choose the category to put it under, in {node ? PAYCHECK_LINE_GROUP_NAMES[node.line_group] : 'its group'}. Its lines stay on it.
        </Dialog.Description>
        <Flex direction="column" gap="4">
          <FormSection columns={1}>
            <FormField label="Under" htmlFor="move-paycheck-category">
              <Select.Root size="3" value={target} onValueChange={setTarget}>
                <Select.Trigger id="move-paycheck-category" placeholder="Choose a category" />
                <Select.Content>
                  {choices.map((choice) => {
                    const value = categoryChoice(choice);
                    return value ? (
                      <Select.Item key={value} value={value}>
                        {choice.name}
                      </Select.Item>
                    ) : null;
                  })}
                </Select.Content>
              </Select.Root>
            </FormField>
          </FormSection>
          <FormActions>
            <Button size="3" variant="soft" color="gray" onClick={onClose}>
              Cancel
            </Button>
            <Button size="3" onClick={() => void move()} loading={update.isPending} disabled={!chosen}>
              Move
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

interface MergeCategoryDialogProps {
  node: PaycheckCategoryNode | null;
  nodes: readonly PaycheckCategoryNode[];
  onClose: () => void;
}

/** Merge one of the ledger's categories into another of its group: its lines and rules move there, and it is deleted. */
export const MergeCategoryDialog: React.FC<MergeCategoryDialogProps> = ({ node, nodes, onClose }) => {
  const merge = useMergePaycheckCategoryMutation();
  const [target, setTarget] = useSeededState<PaycheckCategoryChoice | null>(() => null, [node]);
  // Another category of its group, not itself nor one of its own details.
  const targets = node
    ? nodes.filter((other) => other.line_group === node.line_group && other !== node && !(other.parent?.uuid && other.parent.uuid === node.uuid))
    : [];
  const chosen = targets.find((other) => categoryChoice(other) === target);

  const confirm = async () => {
    if (!node?.uuid || !target || !chosen) return;
    try {
      await merge.mutateAsync({ uuid: node.uuid, body: categoryRefBody(target) });
      toast.success(`${node.name} merged into ${chosen.name}`);
      onClose();
    } catch (error) {
      logger.error({ err: error, uuid: node.uuid }, 'Failed to merge paycheck category');
      toast.error(categoryRefusalMessage(error, 'Failed to merge the category'));
    }
  };

  const lines = node?.line_count ?? 0;
  const moves = lines === 0 ? 'It has no lines filed under it. Its category rules move' : `${lines === 1 ? 'Its line' : `Its ${lines} lines`} and its category rules move`;
  return (
    <Dialog.Root open={node !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>Merge “{node?.name}”</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {moves} to the category you choose, in the same group, and “{node?.name}” is deleted.
        </Dialog.Description>
        <Flex direction="column" gap="4">
          <FormSection columns={1}>
            <FormField label="Into" htmlFor="merge-paycheck-category" labelId="merge-paycheck-category-label">
              <PaycheckCategoryPicker id="merge-paycheck-category" aria-labelledby="merge-paycheck-category-label" nodes={targets} value={target} onChange={setTarget} />
            </FormField>
          </FormSection>
          <FormActions>
            <Button size="3" variant="soft" color="gray" onClick={onClose}>
              Cancel
            </Button>
            <Button size="3" color="red" onClick={() => void confirm()} loading={merge.isPending} disabled={!chosen}>
              Merge and delete
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};
