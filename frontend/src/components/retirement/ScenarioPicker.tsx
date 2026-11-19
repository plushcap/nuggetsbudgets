import React, { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Button, Dialog, DropdownMenu, Flex, Select, Text, TextField } from '@radix-ui/themes';
import { ChevronDown } from 'lucide-react';
import type { RetirementPlan } from '@nuggets/shared';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps } from '../forms/FieldError';
import { FormField } from '../FormSection';
import FormActions from '../FormActions';
import ConfirmationDialog from '../ConfirmationDialog';
import { useConfirmation } from '../../hooks/useConfirmation';
import { useFormReset } from '../../hooks/useFormReset';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import {
  useCreateRetirementPlanMutation,
  useDeleteRetirementPlanMutation,
  useDeleteRetirementScenarioMutation,
  useUpdateRetirementPlanMutation,
} from '../../hooks/queries/retirement';
import { useAuth } from '../../contexts/AuthContext';
import { createDefaultRetirementPlanNameForm, type RetirementPlanNameFormData } from '../../types/forms';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';

const nameSchema = z.object({
  name: z.string().trim().min(1, 'Give it a name').max(100, 'At most 100 characters'),
});

interface NameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  initial: string;
  submitText: string;
  onSubmit: (name: string) => Promise<void>;
  /** The focus back on the control that opened it (useReturnFocus). */
  contentProps: ReturnType<typeof useReturnFocus>['contentProps'];
}

/** A plan's name: a new scenario's, or a rename. */
const NameDialog: React.FC<NameDialogProps> = ({ open, onOpenChange, title, description, initial, submitText, onSubmit, contentProps }) => {
  const { register, handleSubmit, reset, formState } = useForm<RetirementPlanNameFormData>({
    defaultValues: createDefaultRetirementPlanNameForm(initial),
    resolver: zodResolver(nameSchema),
  });
  useFormReset(reset, createDefaultRetirementPlanNameForm(initial), [open, initial]);
  const id = 'retirement-plan-name';
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="440px" {...contentProps}>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {description}
        </Dialog.Description>
        <form onSubmit={handleSubmit(async ({ name }) => onSubmit(name.trim()))} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Name" htmlFor={id} error={formState.errors.name?.message}>
              <TextField.Root id={id} size="3" {...register('name')} {...fieldErrorProps(id, formState.errors.name)} />
            </FormField>
            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" loading={formState.isSubmitting}>
                {submitText}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

interface ScenarioPickerProps {
  base: RetirementPlan;
  scenarios: readonly RetirementPlan[];
  current: RetirementPlan;
  /** Shows another plan (its uuid). */
  onChoose: (uuid: string) => void;
}

/** A duplicate's name: "<name> (copy)", within a plan name's 100 characters. */
const copyName = (name: string): string => `${name.slice(0, 100 - ' (copy)'.length)} (copy)`;

/**
 * The plan shown: the base plan or one of its scenarios, with New scenario, Rename, Duplicate
 * (a scenario) and Delete.
 * A scenario starts empty, so it is the base plan until something in it is changed. Any member
 * deletes a scenario; deleting the base plan, with every scenario, is a ledger admin's (the
 * server's rule too), and its confirmation names what goes.
 */
const ScenarioPicker: React.FC<ScenarioPickerProps> = ({ base, scenarios, current, onChoose }) => {
  const [dialog, setDialog] = useState<'new' | 'rename' | 'duplicate' | null>(null);
  // The menu's button: a dialog opened from its items gives the focus back to it.
  const menuButton = useRef<HTMLButtonElement>(null);
  const focus = useReturnFocus();
  const fromMenu = (next: 'rename' | 'duplicate') => {
    focus.from(menuButton.current);
    setDialog(next);
  };
  // Delete asks in a confirmation of its own, opened once the menu has given the focus back to its
  // button, so the confirmation gives it back there too.
  const afterMenu = useRef<(() => void) | null>(null);
  const menuClosed = (event: Event) => {
    const next = afterMenu.current;
    afterMenu.current = null;
    if (!next) return;
    event.preventDefault();
    menuButton.current?.focus();
    next();
  };
  const create = useCreateRetirementPlanMutation();
  const update = useUpdateRetirementPlanMutation();
  const removePlan = useDeleteRetirementPlanMutation();
  const removeScenario = useDeleteRetirementScenarioMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const { tenantRole, orgRole, isDeploymentAdmin } = useAuth();
  const isBase = current.uuid === base.uuid;
  // As the server's requireTenantAdmin: the ledger's admins, its organization's and the deployment's.
  const mayDelete = !isBase || tenantRole === 'admin' || orgRole === 'admin' || isDeploymentAdmin;
  const deleting = removePlan.isPending || removeScenario.isPending;

  const newScenario = async (name: string) => {
    try {
      const plan = await create.mutateAsync({ name, parent_plan_uuid: base.uuid });
      toast.success(`Scenario “${plan.name}” made`);
      setDialog(null);
      onChoose(plan.uuid);
    } catch (err) {
      logger.error({ err }, 'Failed to create a retirement scenario');
      toast.error(apiErrorMessage(err, 'Couldn’t make the scenario'));
    }
  };

  /** A copy of the scenario shown, as a new scenario of the base, then shown. */
  const duplicate = async (name: string) => {
    try {
      const plan = await create.mutateAsync({ name, parent_plan_uuid: base.uuid, copy_from_plan_uuid: current.uuid });
      toast.success(`Scenario “${plan.name}” made`);
      setDialog(null);
      onChoose(plan.uuid);
    } catch (err) {
      logger.error({ err }, 'Failed to duplicate a retirement scenario');
      toast.error(apiErrorMessage(err, 'Couldn’t duplicate the scenario'));
    }
  };

  const rename = async (name: string) => {
    try {
      await update.mutateAsync({ uuid: current.uuid, data: { name } });
      toast.success('Renamed');
      setDialog(null);
    } catch (err) {
      logger.error({ err }, 'Failed to rename a retirement plan');
      toast.error(apiErrorMessage(err, 'Couldn’t rename it'));
    }
  };

  const deletePlan = async () => {
    const named = scenarios.map((s) => `“${s.name}”`);
    const confirmed = await confirmAsync(
      isBase
        ? {
            title: `Delete the plan “${current.name}”?`,
            message: [
              'This deletes the plan’s assumptions, its people’s salaries, benefits and ages, its account and spending choices, and its income and events.',
              scenarios.length > 0
                ? `${scenarios.length === 1 ? 'Its scenario goes' : `Its ${scenarios.length} scenarios go`} with it: ${named.join(', ')}.`
                : '',
              'It can’t be undone. The household’s people, accounts and budget stay as they are.',
            ]
              .filter(Boolean)
              .join(' '),
            confirmText: 'Delete plan',
          }
        : {
            title: `Delete the scenario “${current.name}”?`,
            message: 'Its changes are deleted. The base plan stays as it is.',
            confirmText: 'Delete scenario',
          },
    );
    if (!confirmed) return;
    // A scenario: the base is shown first, so the page stops reading the scenario before it goes
    // (else its model is fetched once more, a 404); shown again if it couldn't be deleted.
    if (!isBase) onChoose(base.uuid);
    try {
      await (isBase ? removePlan : removeScenario).mutateAsync(current.uuid);
      toast.success(isBase ? 'Plan deleted' : 'Scenario deleted');
    } catch (err) {
      logger.error({ err }, 'Failed to delete a retirement plan');
      toast.error(apiErrorMessage(err, 'Couldn’t delete it'));
      if (!isBase) onChoose(current.uuid);
    }
  };

  return (
    // A long name is cut short with an ellipsis (its whole in the title), never wider than the page.
    <Flex gap="2" align="end" wrap="wrap" minWidth="0px" maxWidth="100%" data-scenario-picker="">
      <Flex direction="column" gap="1" minWidth="0px">
        {/* The trigger is named "Plan shown" itself; this is the same words in sight. */}
        <Text size="1" weight="medium" color="gray" aria-hidden="true">
          Plan shown
        </Text>
      <FormSelectRoot size="3" value={current.uuid} onValueChange={onChoose}>
        <Select.Trigger aria-label="Plan shown" title={isBase ? `Base: ${base.name}` : current.name} className="min-w-0 shrink max-w-[min(100%,15rem)] sm:max-w-[min(100%,24rem)]" />
        <Select.Content>
          <Select.Item value={base.uuid}>Base: {base.name}</Select.Item>
          {scenarios.length > 0 && <Select.Separator />}
          {scenarios.map((plan) => (
            <Select.Item key={plan.uuid} value={plan.uuid}>
              {plan.name}
            </Select.Item>
          ))}
        </Select.Content>
      </FormSelectRoot>
      </Flex>
      <Button size="3" variant="soft" color="gray" onClick={() => setDialog('new')}>
        New scenario
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          <Button ref={menuButton} size="3" variant="soft" color="gray">
            {isBase ? 'Plan' : 'Scenario'}
            <ChevronDown size={15} aria-hidden="true" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" onCloseAutoFocus={menuClosed}>
          <DropdownMenu.Item onSelect={() => fromMenu('rename')}>Rename</DropdownMenu.Item>
          {!isBase && <DropdownMenu.Item onSelect={() => fromMenu('duplicate')}>Duplicate scenario</DropdownMenu.Item>}
          <DropdownMenu.Separator />
          {mayDelete ? (
            <DropdownMenu.Item
              color="red"
              onSelect={() => {
                afterMenu.current = () => void deletePlan();
              }}
            >
              {isBase ? 'Delete plan' : 'Delete scenario'}
            </DropdownMenu.Item>
          ) : (
            <DropdownMenu.Item disabled>Deleting the plan takes a ledger admin</DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Root>

      <NameDialog
        open={dialog === 'new'}
        onOpenChange={(open) => setDialog(open ? 'new' : null)}
        title="New scenario"
        description="A scenario starts as the base plan. Change what you want to try in it (a retirement age, a spending fate, an assumption); the base plan stays as it is."
        initial=""
        submitText="Make scenario"
        onSubmit={newScenario}
        contentProps={focus.contentProps}
      />
      <NameDialog
        open={dialog === 'rename'}
        onOpenChange={(open) => setDialog(open ? 'rename' : null)}
        title={isBase ? 'Rename the plan' : 'Rename the scenario'}
        description="The name shows in the picker and on the Compare view."
        initial={current.name}
        submitText="Rename"
        onSubmit={rename}
        contentProps={focus.contentProps}
      />
      <NameDialog
        open={dialog === 'duplicate'}
        onOpenChange={(open) => setDialog(open ? 'duplicate' : null)}
        title="Duplicate the scenario"
        description="A new scenario of the base plan with this one’s changes, to try something more without changing this one."
        initial={copyName(current.name)}
        submitText="Duplicate"
        onSubmit={duplicate}
        contentProps={focus.contentProps}
      />
      <ConfirmationDialog {...dialogProps} isLoading={deleting} />
    </Flex>
  );
};

export default ScenarioPicker;
