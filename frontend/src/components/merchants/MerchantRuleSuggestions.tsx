import React, { useMemo, useState } from 'react';
import { Box, Button, Flex, Separator, Text } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { Lightbulb } from 'lucide-react';
import type { MerchantRuleMatchCount } from '@nuggets/shared';
import { counted } from '@nuggets/shared';
import { countMerchantRuleMatches, type Merchant } from '../../services/api';
import { useCreateMerchantRuleMutation, useMerchantRuleSuggestionsQuery } from '../../hooks/queries';
import { useApplyRuleMatches, useConfirmedTake } from '../../hooks/useApplyRuleMatches';
import { useConfirmation } from '../../hooks/useConfirmation';
import type { MerchantRuleFormData } from '../../types/forms';
import { errorMessage } from '../../utils/errors';
import { readStoredJson, writeStoredJson } from '../../utils/storage';
import ConfirmationDialog from '../ConfirmationDialog';
import EmptyState from '../EmptyState';
import SectionCard from '../SectionCard';
import { SMALL_TEXT } from '../templateStyles';
import RuleMatchCountDetails from './RuleMatchCountDetails';
import { takeableCount } from './ruleTakeText';
import { describeMerchantRule } from './merchantRuleTest';

/** Session storage: the suggestions dismissed for a merchant, for this tab only. */
const dismissedKey = (merchantUuid: string) => `merchantRuleSuggestions.dismissed.${merchantUuid}`;
const suggestionId = (s: Pick<MerchantRuleMatchCount, 'method' | 'matching_text'>) => `${s.method}\u0000${s.matching_text}`;

interface MerchantRuleSuggestionsProps {
  merchant: Merchant;
  /** Opens the add-rule dialog with a suggestion's method and text, to change it before saving. */
  onEdit: (values: MerchantRuleFormData) => void;
}

/**
 * The merchant rules page's "Suggested rules": rules that would give the merchant imported
 * transactions that have no merchant, or are under merchants the import created and nobody
 * touched, from bank text that resembles its name or its rules, each with what the server
 * counted it would match. One that would also match other merchants' transactions says so, and
 * comes last; adding it asks first. A rule is added through the rule routes, then the person may
 * give the merchant its matches now: only those still without a merchant, or, when some are under
 * auto-created merchants, those too, merging away each merchant left with none (one request,
 * refused when the matches changed since they were counted). Dismissing hides a suggestion for
 * this tab's session.
 */
const MerchantRuleSuggestions: React.FC<MerchantRuleSuggestionsProps> = ({ merchant, onEdit }) => {
  const { data, isLoading, isError } = useMerchantRuleSuggestionsQuery(merchant.uuid);
  const createRule = useCreateMerchantRuleMutation();
  const applyMatches = useApplyRuleMatches();
  const { confirmAsync, dialogProps } = useConfirmation();
  const takeMatches = useConfirmedTake(confirmAsync, { confirmText: 'Move and merge', cancelText: 'Not now' });
  const [dismissed, setDismissed] = useState<readonly string[]>(() => readStoredJson<string[]>('session', dismissedKey(merchant.uuid), []));
  const [busy, setBusy] = useState<string | null>(null);

  const shown = useMemo(() => (data?.suggestions ?? []).filter((s) => !dismissed.includes(suggestionId(s))), [data, dismissed]);

  const dismiss = (suggestion: MerchantRuleMatchCount) => {
    const next = [...dismissed, suggestionId(suggestion)];
    setDismissed(next);
    writeStoredJson('session', dismissedKey(merchant.uuid), next);
  };

  const accept = async (suggestion: MerchantRuleMatchCount) => {
    const rule = { method: suggestion.method, text: suggestion.matching_text };
    const described = describeMerchantRule(suggestion);
    // Counted again: the suggestion may be older than another member's changes.
    let now;
    try {
      now = await countMerchantRuleMatches({ ...rule, merchantUuid: merchant.uuid });
    } catch (error) {
      toast.error(errorMessage(error, 'Couldn’t check what the rule matches'));
      return;
    }
    if (now.otherMerchantCount > 0) {
      const confirmed = await confirmAsync({
        title: 'Add a rule that matches other merchants’ transactions?',
        message: `${described} also matches ${counted(now.otherMerchantCount, 'imported transaction', 'imported transactions')} assigned to other merchants. They keep their merchant, but future imports like them may be given to ${merchant.name} instead.`,
        variant: 'warning',
        confirmText: 'Add rule anyway',
        cancelText: 'Cancel',
      });
      if (!confirmed) return;
    }

    setBusy(suggestionId(suggestion));
    try {
      try {
        await createRule.mutateAsync({ merchantUuid: merchant.uuid, ruleData: { method: rule.method, matching_text: rule.text } });
      } catch (error) {
        toast.error(errorMessage(error, 'Failed to create rule'));
        return;
      }
      toast.success(`Rule added: ${described}`);

      if (now.autoCreatedCount > 0) {
        // The count the person is shown is the one the server checks the take against.
        try {
          const result = await takeMatches(merchant, rule, now);
          if (result) toast.success(result.message);
        } catch (error) {
          toast.error(errorMessage(error, 'The rule was added, but moving its matches failed'));
        }
        return;
      }

      const count = now.unmatchedCount;
      if (takeableCount(now) === 0) return;
      const apply = await confirmAsync({
        title: 'Apply the rule now?',
        message: `Give ${merchant.name} the ${count > 500 ? 'newest 500 of the ' : ''}${counted(count, 'imported transaction', 'imported transactions')} without a merchant that the rule matches? Transactions that have a merchant keep it.`,
        variant: 'info',
        confirmText: 'Apply now',
        cancelText: 'Not now',
        icon: <Lightbulb size={24} />,
      });
      if (!apply) return;
      try {
        const result = await applyMatches(merchant, rule);
        toast.success(result.message);
      } catch (error) {
        toast.error(errorMessage(error, 'The rule was added, but applying it failed'));
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <SectionCard
      title="Suggested rules"
      level={3}
      headerTone="subtle"
      description={`From imported transactions of the last 12 months that have no merchant, or are under merchants the import created, and whose bank text looks like ${merchant.name}.`}
      footer={
        data && data.scanLimited ? (
          <Text color="gray" className={SMALL_TEXT}>
            Looked at the newest {data.scanned.toLocaleString()} transactions without a merchant or under one the import created.
          </Text>
        ) : undefined
      }
    >
      {isLoading ? (
        <Box p="4">
          <Text color="gray" className={SMALL_TEXT}>
            Looking for suggestions…
          </Text>
        </Box>
      ) : isError ? (
        <Box p="4">
          <Text color="red" className={SMALL_TEXT} role="alert">
            Couldn’t look for suggestions. Try again later.
          </Text>
        </Box>
      ) : shown.length === 0 ? (
        <EmptyState
          bare
          compact
          level={4}
          title="No suggestions"
          description={`No imported transaction without a merchant, or under one the import created, looks like ${merchant.name}.`}
        />
      ) : (
        <Flex direction="column" asChild>
          <ul aria-label="Suggested rules" className="m-0 list-none p-0">
            {shown.map((suggestion, index) => {
              const id = suggestionId(suggestion);
              return (
                <li key={id}>
                  {index > 0 && <Separator size="4" />}
                  <Flex direction="column" gap="2" p="4">
                    <Text weight="medium">{describeMerchantRule(suggestion)}</Text>
                    <RuleMatchCountDetails count={suggestion} merchantName={merchant.name} />
                    <Flex gap="2" wrap="wrap" mt="1">
                      <Button
                        size="2"
                        variant={suggestion.otherMerchantCount > 0 ? 'soft' : 'solid'}
                        onClick={() => void accept(suggestion)}
                        disabled={busy !== null}
                        loading={busy === id}
                        aria-label={`Add rule ${describeMerchantRule(suggestion)}`}
                      >
                        Add rule
                      </Button>
                      <Button
                        size="2"
                        variant="soft"
                        color="gray"
                        onClick={() => onEdit({ method: suggestion.method, matching_text: suggestion.matching_text })}
                        aria-label={`Edit ${describeMerchantRule(suggestion)} first`}
                      >
                        Edit first
                      </Button>
                      <Button
                        size="2"
                        variant="ghost"
                        color="gray"
                        onClick={() => dismiss(suggestion)}
                        aria-label={`Dismiss ${describeMerchantRule(suggestion)}`}
                      >
                        Dismiss
                      </Button>
                    </Flex>
                  </Flex>
                </li>
              );
            })}
          </ul>
        </Flex>
      )}
      <ConfirmationDialog {...dialogProps} />
    </SectionCard>
  );
};

export default MerchantRuleSuggestions;
