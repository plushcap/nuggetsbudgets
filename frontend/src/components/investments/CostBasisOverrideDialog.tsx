import React, { useState } from 'react';
import { Button, Dialog, Flex, Select, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import type { CostBasisMethod } from '@nuggets/shared';
import FormActions from '../FormActions';
import { FormField } from '../FormSection';
import { useRemoveCostBasisOverrideMutation, useSetCostBasisMethodMutation } from '../../hooks/queries/investments';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { ACCOUNT_DEFAULT, MethodRadioCards } from './MethodRadioCards';
import { methodLabel } from './costBasisText';

type Choice = CostBasisMethod | typeof ACCOUNT_DEFAULT;

/** A security the dialog sets a method for. */
export interface OverrideSecurity {
  uuid: string;
  ticker: string;
  /** Its own method in the account, or null (it follows the account's). */
  method: CostBasisMethod | null;
  /** Its own dividend reinvestment, kept as it is when the method changes; null without a row of its own. */
  dripEnabled: boolean | null;
}

interface CostBasisOverrideDialogProps {
  onClose: () => void;
  accountUuid: string;
  accountName: string;
  /** The account's own method: "Use the account's default (FIFO)". */
  accountMethod: CostBasisMethod;
  /** The account's dividend reinvestment: a security given a row of its own keeps it. */
  accountDrip: boolean;
  /** The security whose method changes; with `choices` and none given, the dialog asks which. */
  security?: OverrideSecurity | undefined;
  /** Adding an override: the account's securities that follow its method. */
  choices?: readonly { uuid: string; ticker: string; name: string }[] | undefined;
}

/**
 * A security's own cost-basis method in an account: "Use the account's default" and the five
 * methods, saved with POST /investments/cost-basis-method (or DELETE, back to the default). The
 * one dialog for it: the position page's account groups and Edit account → Investments open it.
 * Mount it when it opens, so it starts from the security's method each time.
 */
const CostBasisOverrideDialog: React.FC<CostBasisOverrideDialogProps> = ({ onClose, accountUuid, accountName, accountMethod, accountDrip, security, choices = [] }) => {
  const focus = useReturnFocus();
  const setMethod = useSetCostBasisMethodMutation();
  const remove = useRemoveCostBasisOverrideMutation();
  const [picked, setPicked] = useState<string>(security?.uuid ?? '');
  const [choice, setChoice] = useState<Choice>(security?.method ?? (security ? ACCOUNT_DEFAULT : accountMethod));
  const ticker = security?.ticker ?? choices.find((c) => c.uuid === picked)?.ticker ?? 'the security';
  const saving = setMethod.isPending || remove.isPending;

  const save = async () => {
    const securityUuid = security?.uuid ?? picked;
    if (!securityUuid) {
      toast.error('Choose a security');
      return;
    }
    try {
      if (choice === ACCOUNT_DEFAULT) {
        if (security?.method) await remove.mutateAsync({ account: accountUuid, security: securityUuid });
        toast.success(`${ticker} sells by the account’s method in ${accountName}`);
      } else {
        await setMethod.mutateAsync({ account_uuid: accountUuid, security_uuid: securityUuid, method: choice, drip_enabled: security?.dripEnabled ?? accountDrip });
        toast.success(`${ticker} sells by ${methodLabel(choice)} in ${accountName}`);
      }
      onClose();
    } catch (error) {
      logger.error({ err: error, accountUuid }, 'Failed to save a cost-basis override');
      toast.error(apiErrorMessage(error, 'Failed to save the cost-basis method'));
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="480px" {...focus.contentProps}>
        <Dialog.Title>{security ? `Cost-basis method for ${security.ticker} in ${accountName}` : `Add an override in ${accountName}`}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Which lots a sale of {ticker} uses in this account. Other securities keep the account’s method.
        </Dialog.Description>
        <Flex direction="column" gap="4">
          {!security && (
            <FormField label="Security" htmlFor="override-security">
              <Select.Root size="3" value={picked} onValueChange={setPicked}>
                <Select.Trigger id="override-security" placeholder="Choose a security" />
                <Select.Content>
                  {choices.map((c) => (
                    <Select.Item key={c.uuid} value={c.uuid}>
                      {c.ticker} · {c.name}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </FormField>
          )}
          <MethodRadioCards<Choice>
            label={`Cost-basis method for ${ticker}`}
            value={choice}
            onValueChange={setChoice}
            first={security ? { value: ACCOUNT_DEFAULT, label: `Use the account’s default: ${methodLabel(accountMethod)}`, hint: 'No override.' } : undefined}
            disabled={saving}
          />
          <Text as="p" size="1" color="gray">
            Applies to future sales only. Sales already recorded keep the lots they used.
          </Text>
          <FormActions>
            <Dialog.Close>
              <Button type="button" size="3" variant="soft" color="gray">
                Cancel
              </Button>
            </Dialog.Close>
            <Button type="button" size="3" onClick={() => void save()} loading={saving}>
              Save override
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default CostBasisOverrideDialog;
