import React from 'react';
import { AlertDialog, Button, Flex, Text } from '@radix-ui/themes';
import { useReturnFocus } from '../../hooks/useReturnFocus';

interface TakeOutOfPlanDialogProps {
  /** The person asked about; null while closed. */
  name: string | null;
  /** Out of the plan, their figures kept for when they're added back (PUT in_plan: false). */
  onKeep: () => void;
  /** Out of the plan with their figures (DELETE the plan's row). */
  onDelete: () => void;
  onCancel: () => void;
  busy?: boolean;
}

/**
 * "Take <name> out of the plan?": what goes with them, and the two ways to do it: keep their figures
 * for when they're added back, or delete them. Cancel has the focus when it opens; the focus goes
 * back to the button that asked when it closes.
 */
const TakeOutOfPlanDialog: React.FC<TakeOutOfPlanDialogProps> = ({ name, onKeep, onDelete, onCancel, busy = false }) => {
  const focus = useReturnFocus();
  return (
    <AlertDialog.Root open={name !== null} onOpenChange={(open) => !open && !busy && onCancel()}>
      <AlertDialog.Content maxWidth="480px" {...focus.contentProps}>
        <AlertDialog.Title size="4">Take {name} out of the plan?</AlertDialog.Title>
        <AlertDialog.Description size="2" color="gray">
          The plan stops projecting them: their salary, Social Security benefit, ages (retirement, claim and plan-to) and healthcare figures in this plan stop
          counting.
        </AlertDialog.Description>
        <Flex direction="column" gap="1" mt="3">
          <Text as="p" size="2">
            <Text weight="medium">Keep their figures</Text>: they come back as they are when you add them to the plan again.
          </Text>
          <Text as="p" size="2">
            <Text weight="medium">Delete their figures</Text>: adding them again starts from the defaults. It can’t be undone.
          </Text>
        </Flex>
        <Flex gap="2" mt="5" justify="end" wrap="wrap">
          <AlertDialog.Cancel>
            <Button variant="soft" color="gray" disabled={busy}>
              Cancel
            </Button>
          </AlertDialog.Cancel>
          <Button variant="soft" color="red" onClick={onDelete} disabled={busy}>
            Delete their figures
          </Button>
          <Button onClick={onKeep} disabled={busy} loading={busy}>
            Keep their figures
          </Button>
        </Flex>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
};

export default TakeOutOfPlanDialog;
