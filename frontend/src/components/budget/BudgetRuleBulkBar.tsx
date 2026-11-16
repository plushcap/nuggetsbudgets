import React from 'react';
import { toast } from 'react-hot-toast';
import { Button, Flex, Text } from '@radix-ui/themes';
import type { BudgetItemMatchingRule } from '../../services/api';
import { isSessionExpiredError } from '../../services/api/base';
import { useSetBudgetRulesActiveMutation } from '../../hooks/queries';
import { apiErrorMessage } from '../../utils/errors';
import { SMALL_TEXT } from '../templateStyles';

const rules = (n: number): string => `${n} ${n === 1 ? 'rule' : 'rules'}`;

/** What a pause or a resume did: "3 rules paused", "2 rules resumed (1 was already active)". */
export function bulkResultMessage(isActive: boolean, changed: number, unchanged: number): string {
  const state = isActive ? 'active' : 'paused';
  if (changed === 0) return unchanged === 1 ? `The rule was already ${state}` : `All ${unchanged} rules were already ${state}`;
  const done = `${rules(changed)} ${isActive ? 'resumed' : 'paused'}`;
  if (unchanged === 0) return done;
  return `${done} (${unchanged} ${unchanged === 1 ? 'was' : 'were'} already ${state})`;
}

interface BudgetRuleBulkBarProps {
  /** The selected rules of the page shown. */
  selected: BudgetItemMatchingRule[];
  /** Called once a change has been made, to clear the selection. */
  onDone: () => void;
}

/**
 * What can be done to the selected rules at once: pause them, or resume them, in one
 * request (all or none; a rule already as asked stays as it is). It shows while any row is
 * selected; each action says how many it changed and clears the selection.
 */
const BudgetRuleBulkBar: React.FC<BudgetRuleBulkBarProps> = ({ selected, onDone }) => {
  const setActive = useSetBudgetRulesActiveMutation();
  const activeCount = selected.filter((rule) => rule.is_active).length;
  const pausedCount = selected.length - activeCount;

  const run = async (isActive: boolean) => {
    try {
      const result = await setActive.mutateAsync([selected.map((rule) => rule.uuid), isActive]);
      toast.success(bulkResultMessage(isActive, result.changed, result.unchanged));
      onDone();
    } catch (error) {
      // An expired session has its own message (AuthContext); don't add a second.
      if (isSessionExpiredError(error)) return;
      toast.error(apiErrorMessage(error, isActive ? 'Failed to resume the rules. Nothing was changed.' : 'Failed to pause the rules. Nothing was changed.'));
    }
  };

  return (
    <Flex align="center" gap="2" wrap="wrap" role="group" aria-label="Selected rules">
      <Text weight="medium" className={SMALL_TEXT} aria-live="polite">
        {selected.length} selected
      </Text>
      <Button type="button" size="2" variant="soft" color="gold" disabled={setActive.isPending || activeCount === 0} onClick={() => void run(false)}>
        Pause
      </Button>
      <Button type="button" size="2" variant="soft" color="gray" disabled={setActive.isPending || pausedCount === 0} onClick={() => void run(true)}>
        Resume
      </Button>
      <Button type="button" size="2" variant="ghost" disabled={setActive.isPending} onClick={onDone}>
        Clear selection
      </Button>
    </Flex>
  );
};

export default BudgetRuleBulkBar;
