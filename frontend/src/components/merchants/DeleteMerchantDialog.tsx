import React from 'react';
import { Button, Dialog, Flex } from '@radix-ui/themes';
import { counted } from '@nuggets/shared';
import type { Merchant } from '../../services/api';
import FormActions from '../FormActions';
import Notice from '../Notice';
import MerchantPickerField from './MerchantPickerField';

interface DeleteMerchantDialogProps {
  merchant: Merchant;
  /** The merchants it may be replaced with (the ledger's others). */
  merchants: readonly Merchant[];
  replacementMerchant: string | null;
  onReplacementChange: (uuid: string | null) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Asks before deleting a merchant, offering one to move what uses it to. */
const DeleteMerchantDialog: React.FC<DeleteMerchantDialogProps> = ({
  merchant,
  merchants,
  replacementMerchant,
  onReplacementChange,
  onConfirm,
  onCancel,
}) => {
  const used = merchant.transaction_count ?? 0;
  return (
    <Dialog.Root open={true} onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>Delete merchant</Dialog.Title>
        <Dialog.Description size="2" color="gray">
          Delete <strong>{merchant.name}</strong> and its matching rules? This can’t be undone.
        </Dialog.Description>

        <Flex direction="column" gap="4" mt="4">
          {merchants.length > 0 && (
            <>
              {used > 0 && (
                <Notice tone="warn">
                  {merchant.name} has {counted(used, 'transaction', 'transactions')}. Choose the merchant they move to.
                </Notice>
              )}
              <MerchantPickerField
                label="Move what uses it to"
                hint="Its transactions and budget items go to this merchant. Leave it empty for a merchant nothing uses."
                value={replacementMerchant}
                onChange={(picked) => onReplacementChange(picked?.uuid ?? null)}
                merchants={merchants}
                placeholder="No replacement"
                clearable
              />
            </>
          )}

          <FormActions>
            <Dialog.Close>
              <Button variant="soft" color="gray" size="3">
                Cancel
              </Button>
            </Dialog.Close>
            <Button onClick={onConfirm} color="red" size="3">
              Delete merchant
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default DeleteMerchantDialog;
