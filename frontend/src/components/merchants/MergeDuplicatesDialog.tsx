import React from 'react';
import { Box, Button, Checkbox, Dialog, Flex, Text } from '@radix-ui/themes';
import type { Merchant } from '../../services/api';
import FormActions from '../FormActions';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import Notice from '../Notice';

/** A merchant the dialog offers to merge: its name, and its counts once the full list has loaded. */
export interface DuplicateCandidate extends Pick<Merchant, 'id' | 'uuid' | 'name'> {
  transaction_count?: number | undefined;
  rule_count?: number | undefined;
}

interface MergeDuplicatesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The merchant that is kept. */
  merchant: Pick<Merchant, 'name'>;
  /** How many transactions it has now, counted as the candidates' are; unknown until its summary loads. */
  merchantTransactions: number | undefined;
  /** Said under the counts when they are counted another way than the page counts them. */
  countsNote?: string | undefined;
  /** The merchants that look like it. */
  candidates: readonly DuplicateCandidate[];
  /** The uuids ticked to merge into it. */
  selected: ReadonlySet<string>;
  onToggle: (uuid: string) => void;
  onConfirm: () => void;
  merging: boolean;
}

const plural = (count: number, one: string, many: string): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** What a candidate carries: "5 transactions · 1 rule", or that it is still being counted. */
const carries = (candidate: DuplicateCandidate): string =>
  candidate.transaction_count === undefined
    ? 'Counting its transactions…'
    : [plural(candidate.transaction_count, 'transaction', 'transactions'), candidate.rule_count !== undefined && plural(candidate.rule_count, 'rule', 'rules')]
        .filter(Boolean)
        .join(' · ');

/**
 * Reviews a merchant's possible duplicates: tick the ones that are the same place, see how
 * many transactions each carries and what the kept merchant has before and after, then merge.
 * The ticked merchants are deleted, so the confirm button says so in red.
 */
const MergeDuplicatesDialog: React.FC<MergeDuplicatesDialogProps> = ({
  open,
  onOpenChange,
  merchant,
  merchantTransactions,
  countsNote,
  candidates,
  selected,
  onToggle,
  onConfirm,
  merging,
}) => {
  const chosen = candidates.filter((candidate) => selected.has(candidate.uuid));
  const counted = chosen.every((candidate) => candidate.transaction_count !== undefined) && merchantTransactions !== undefined;
  const moving = chosen.reduce((sum, candidate) => sum + (candidate.transaction_count ?? 0), 0);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="520px">
        <Dialog.Title>Merge duplicates into {merchant.name}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Tick the merchants that are the same place as {merchant.name}. Their transactions, budget items and matching rules move to it.
        </Dialog.Description>

        <Flex direction="column" gap="4">
          <Flex direction="column" role="group" aria-label="Possible duplicates" className="rounded-[var(--radius-3)] border border-[var(--hairline)]">
            {candidates.map((candidate) => {
              const nameId = `duplicate-${candidate.uuid}`;
              return (
                <Flex asChild key={candidate.uuid} align="center" gap="3" px="3" py="10px" className="cursor-pointer row-hover border-b border-[var(--hairline-soft)] last:border-b-0">
                  <label>
                    <Checkbox
                      checked={selected.has(candidate.uuid)}
                      onCheckedChange={() => onToggle(candidate.uuid)}
                      aria-labelledby={nameId}
                      aria-describedby={`${nameId}-carries`}
                    />
                    <Box flexGrow="1" minWidth="0">
                      <Text as="div" id={nameId} size="2" weight="medium" className="truncate">
                        {candidate.name}
                      </Text>
                      <Text as="div" id={`${nameId}-carries`} color="gray" className="note-text">
                        {carries(candidate)}
                      </Text>
                    </Box>
                  </label>
                </Flex>
              );
            })}
          </Flex>

          <KeyValueList density="compact">
            <KeyValueRow
              label={`${merchant.name} now`}
              value={merchantTransactions === undefined ? '—' : plural(merchantTransactions, 'transaction', 'transactions')}
            />
            <KeyValueRow
              total
              label="After the merge"
              value={counted ? plural((merchantTransactions ?? 0) + moving, 'transaction', 'transactions') : '—'}
            />
          </KeyValueList>
          {countsNote && (
            <Text as="p" color="gray" className="note-text">
              {countsNote}
            </Text>
          )}

          {chosen.length > 0 && (
            <Notice tone="warn" title={chosen.length === 1 ? `${chosen[0]?.name ?? 'It'} will be deleted` : `${chosen.length} merchants will be deleted`}>
              Everything filed under {chosen.length === 1 ? 'it' : 'them'} moves to {merchant.name}. This can’t be undone.
            </Notice>
          )}

          <FormActions>
            <Dialog.Close>
              <Button size="3" variant="soft" color="gray">
                Cancel
              </Button>
            </Dialog.Close>
            <Button size="3" color="red" onClick={onConfirm} disabled={chosen.length === 0 || merging} loading={merging}>
              {chosen.length > 1 ? `Merge ${chosen.length} merchants` : 'Merge merchant'}
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default MergeDuplicatesDialog;
