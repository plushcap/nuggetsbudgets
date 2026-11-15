import React, { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { BUDGET_ITEM_TEXT_MATCHING_METHODS, budgetItemMatchingRuleCreateSchema, type BudgetItemMatchingRuleInput } from '@nuggets/shared';
import { Button, Dialog, Flex } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import type { BudgetItem, BudgetItemMatchingRule, MerchantLite } from '../../services/api';
import { useCreateBudgetItemMatchingRuleMutation, useUpdateBudgetItemMatchingRuleMutation } from '../../hooks/queries';
import BudgetMatchingRuleFormFields, {
  type BudgetMatchingRuleFormData,
  createDefaultBudgetMatchingRuleForm,
} from '../forms/BudgetMatchingRuleFormFields';
import { withUnreadableAmounts } from '../forms/optionalAmount';
import FormActions from '../FormActions';
import { errorMessage } from '../../utils/errors';

/** What the rule dialog is doing: adding a rule (perhaps for one budget item), or editing one. */
export type RuleEditorMode =
  | { kind: 'add'; budgetItemId?: number | null; budgetItemUuid?: string | null }
  | { kind: 'edit'; rule: BudgetItemMatchingRule };

/**
 * The body a create or an update sends. A PUT replaces the rule, so every field is sent, a
 * cleared one as none (null). The form keeps a field its method hides, so what a method
 * doesn't read goes by the method:
 * - the matching text only with a method that reads it: a rule changed to merchant matching
 *   kept its old text;
 * - the merchant picked with merchant matching. Another method sends `textRuleMerchant`, the
 *   merchant a text rule had already (MCP can scope one to a merchant, and the matcher then
 *   reads it only for that merchant's transactions), which the form doesn't show: a rule
 *   changed away from merchant matching kept its merchant, and ran on that merchant alone.
 * A bound of 0 is a bound (an empty box is none), and the rule is active as the switch says.
 */
const ruleBody = (formData: BudgetMatchingRuleFormData, textRuleMerchant: number | null): BudgetItemMatchingRuleInput => ({
  budget_item_id: formData.budget_item_id,
  method: formData.method,
  matching_text: BUDGET_ITEM_TEXT_MATCHING_METHODS.includes(formData.method) ? formData.matching_text?.trim() || null : null,
  merchant_id: formData.method === 'merchant_exact' ? (formData.merchant_id ?? null) : textRuleMerchant,
  amount_min: formData.amount_min ?? null,
  amount_max: formData.amount_max ?? null,
  priority: formData.priority || 100,
  is_active: formData.is_active,
  notes: formData.notes?.trim() || null,
});

/** The form's schema, and an amount bound it can't read refused beside it (it was dropped). */
const ruleResolver = withUnreadableAmounts(zodResolver(budgetItemMatchingRuleCreateSchema));

/** The form's starting values: the rule being edited, or a new rule's defaults. */
function startingValues(mode: RuleEditorMode): BudgetMatchingRuleFormData {
  const defaults = createDefaultBudgetMatchingRuleForm();
  if (mode.kind === 'add') {
    return { ...defaults, budget_item_id: mode.budgetItemId ?? defaults.budget_item_id, priority: 100, is_active: true };
  }
  const { rule } = mode;
  return {
    budget_item_id: rule.budget_item_id,
    merchant_id: rule.merchant_id ?? null,
    method: rule.method,
    matching_text: rule.matching_text || null,
    // The API sends a bound as decimal text (NUMERIC); a bound of 0 is kept.
    amount_min: rule.amount_min == null ? null : Number(rule.amount_min),
    amount_max: rule.amount_max == null ? null : Number(rule.amount_max),
    priority: rule.priority,
    is_active: rule.is_active,
    notes: rule.notes || null,
  };
}

interface RuleFormProps {
  mode: RuleEditorMode;
  budgetItems: BudgetItem[];
  merchants: MerchantLite[];
  /** The rule was saved: the page closes the dialog. */
  onSaved: () => void;
  onCancel: () => void;
}

/** The dialog's form. Mounted with the dialog, so it starts from the rule (or the defaults) each time. */
const RuleForm: React.FC<RuleFormProps> = ({ mode, budgetItems, merchants, onSaved, onCancel }) => {
  const createRuleMutation = useCreateBudgetItemMatchingRuleMutation();
  const updateRuleMutation = useUpdateBudgetItemMatchingRuleMutation();
  const saving = createRuleMutation.isPending || updateRuleMutation.isPending;
  const form = useForm<BudgetMatchingRuleFormData>({ defaultValues: startingValues(mode), resolver: ruleResolver as never });
  const { handleSubmit, setValue, getValues } = form;

  const adding = mode.kind === 'add';
  const presetItemUuid = adding ? (mode.budgetItemUuid ?? null) : null;
  const presetItemId = adding ? (mode.budgetItemId ?? null) : null;
  const itemPreselected = presetItemId !== null || presetItemUuid !== null;

  // A budget item named by its uuid (a link's ?budget_item_uuid=) becomes its id once the items load.
  useEffect(() => {
    if (presetItemUuid && presetItemId === null && budgetItems.length > 0) {
      const matchingItem = budgetItems.find((item) => item.uuid === presetItemUuid);
      if (matchingItem) setValue('budget_item_id', matchingItem.id);
    }
  }, [budgetItems, presetItemUuid, presetItemId, setValue]);

  const onSubmit = async () => {
    const formData = getValues();

    // Method-specific requirements (budget item + method enforced by the schema).
    if (BUDGET_ITEM_TEXT_MATCHING_METHODS.includes(formData.method) && !formData.matching_text?.trim()) {
      toast.error('Matching text is required for this method');
      return;
    }
    if (formData.method === 'merchant_exact' && !formData.merchant_id) {
      toast.error('Merchant is required for merchant matching');
      return;
    }

    if (mode.kind === 'add') {
      try {
        await createRuleMutation.mutateAsync([ruleBody(formData, null)]);
        toast.success('Budget matching rule created successfully');
        onSaved();
      } catch (error) {
        toast.error(errorMessage(error, 'Failed to create rule'));
      }
      return;
    }

    try {
      // A text rule keeps the merchant it has (the form shows none for it).
      const saved = mode.rule;
      const textRuleMerchant = saved.method !== 'merchant_exact' ? (saved.merchant_id ?? null) : null;
      await updateRuleMutation.mutateAsync([saved.uuid, ruleBody(formData, textRuleMerchant)]);
      toast.success('Budget matching rule updated successfully');
      onSaved();
    } catch (error) {
      toast.error(errorMessage(error, 'Failed to update rule'));
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(onSubmit)(event)} noValidate>
      <Flex direction="column" gap="5">
        <BudgetMatchingRuleFormFields
          form={form}
          budgetItems={budgetItems}
          merchants={merchants}
          budgetItemDisabled={itemPreselected}
          budgetItemPreselectedNote={itemPreselected}
        />
        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="3" type="submit" disabled={saving} loading={saving}>
            {adding ? 'Create rule' : 'Save changes'}
          </Button>
        </FormActions>
      </Flex>
    </form>
  );
};

interface BudgetRuleDialogProps {
  /** What is being added or edited; null keeps the dialog closed. */
  mode: RuleEditorMode | null;
  budgetItems: BudgetItem[];
  merchants: MerchantLite[];
  /** Closes the dialog: after a save, on Cancel, on Escape or a click outside. */
  onClose: () => void;
}

/** The rules pages' add and edit form, in a dialog over the list. */
const BudgetRuleDialog: React.FC<BudgetRuleDialogProps> = ({ mode, budgetItems, merchants, onClose }) => (
  <Dialog.Root open={mode !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
    <Dialog.Content maxWidth="640px">
      {mode && (
        <>
          <Dialog.Title>{mode.kind === 'add' ? 'Add rule' : 'Edit rule'}</Dialog.Title>
          <Dialog.Description size="2" color="gray" mb="4">
            {mode.kind === 'add'
              ? 'Imported transactions that match are filed under the budget item automatically.'
              : 'Change what this rule matches, or pause it.'}
          </Dialog.Description>
          <RuleForm
            key={mode.kind === 'edit' ? mode.rule.uuid : 'add'}
            mode={mode}
            budgetItems={budgetItems}
            merchants={merchants}
            onSaved={onClose}
            onCancel={onClose}
          />
        </>
      )}
    </Dialog.Content>
  </Dialog.Root>
);

export default BudgetRuleDialog;
