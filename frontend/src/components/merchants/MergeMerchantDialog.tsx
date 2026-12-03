import React from 'react';
import { Button, Dialog, Flex, Grid, Table, Text } from '@radix-ui/themes';
import { counted } from '@nuggets/shared';
import type { Merchant } from '../../services/api';
import FormActions from '../FormActions';
import MerchantPickerField from './MerchantPickerField';

interface MergeMerchantDialogProps {
  /** The merchant merged away (deleted), or null while the dialog still asks for it. */
  sourceMerchant: Merchant | null;
  onSourceChange: (merchant: Merchant | null) => void;
  /** The ledger's merchants, with their counts: both sides are chosen from them. */
  merchants: readonly Merchant[];
  /** The uuid of the merchant that is kept. */
  targetMerchant: string | null;
  onTargetChange: (uuid: string | null) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/** A merchant's transactions and rules, as the before and after columns read them. */
const counts = (transactions: number, rules: number, rulesAtMost = false): string =>
  `${counted(transactions, 'transaction', 'transactions')} · ${rulesAtMost ? 'up to ' : ''}${counted(rules, 'rule', 'rules')}`;

/**
 * Asks before merging one merchant into another: which is merged away, which is kept, and
 * what each has now and after. The kept merchant takes the other's transactions, budget items
 * and matching rules (a rule it already has isn't doubled, so its rules are "up to" the sum).
 */
const MergeMerchantDialog: React.FC<MergeMerchantDialogProps> = ({
  sourceMerchant,
  onSourceChange,
  merchants,
  targetMerchant,
  onTargetChange,
  onConfirm,
  onCancel,
}) => {
  const target = merchants.find((merchant) => merchant.uuid === targetMerchant) ?? null;
  // The list's copy of the source has its counts; the one the dialog opened with may be older.
  const source = (sourceMerchant && merchants.find((merchant) => merchant.uuid === sourceMerchant.uuid)) ?? sourceMerchant;
  const sourceRules = source?.rule_count ?? 0;
  const targetRules = target?.rule_count ?? 0;
  return (
    <Dialog.Root open={true} onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Content maxWidth="520px">
        <Dialog.Title>Merge merchants</Dialog.Title>
        <Dialog.Description size="2" color="gray">
          Everything recorded under the first merchant moves to the second, and the first is deleted. This can’t be undone.
        </Dialog.Description>

        <Flex direction="column" gap="4" mt="4">
          <Grid columns="1" gapY="3">
            <MerchantPickerField
              label="Merge"
              value={sourceMerchant?.uuid ?? null}
              onChange={onSourceChange}
              merchants={merchants.filter((merchant) => merchant.uuid !== targetMerchant)}
              placeholder="Choose the duplicate"
            />
            <MerchantPickerField
              label="Into (kept)"
              value={targetMerchant}
              onChange={(picked) => onTargetChange(picked?.uuid ?? null)}
              merchants={merchants.filter((merchant) => merchant.uuid !== sourceMerchant?.uuid)}
              placeholder="Choose the merchant to keep"
            />
          </Grid>

          {source && target ? (
            <Table.Root variant="surface" size="1">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Merchant</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Now</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>After the merge</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                <Table.Row>
                  <Table.RowHeaderCell>{source.name}</Table.RowHeaderCell>
                  <Table.Cell>{counts(source.transaction_count ?? 0, sourceRules)}</Table.Cell>
                  <Table.Cell>
                    <Text color="red">Deleted</Text>
                  </Table.Cell>
                </Table.Row>
                <Table.Row>
                  <Table.RowHeaderCell>{target.name}</Table.RowHeaderCell>
                  <Table.Cell>{counts(target.transaction_count ?? 0, targetRules)}</Table.Cell>
                  <Table.Cell>
                    <Text weight="medium">
                      {counts(
                        (source.transaction_count ?? 0) + (target.transaction_count ?? 0),
                        sourceRules + targetRules,
                        sourceRules > 0 && targetRules > 0,
                      )}
                    </Text>
                  </Table.Cell>
                </Table.Row>
              </Table.Body>
            </Table.Root>
          ) : (
            <Text as="p" size="2" color="gray">
              Choose both merchants to see what each has now and after the merge.
            </Text>
          )}

          <FormActions>
            <Dialog.Close>
              <Button variant="soft" color="gray" size="3">
                Cancel
              </Button>
            </Dialog.Close>
            <Button onClick={onConfirm} disabled={!sourceMerchant || !targetMerchant} size="3">
              Merge merchants
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default MergeMerchantDialog;
