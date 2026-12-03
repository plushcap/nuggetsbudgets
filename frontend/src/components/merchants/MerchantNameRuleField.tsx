import React, { useId } from 'react';
import { Button, Checkbox, Flex, Select, Text, TextField } from '@radix-ui/themes';
import { COUNTED_MERCHANT_RULE_METHODS, type CountedMerchantRuleMethod, counted } from '@nuggets/shared';
import type { NameRuleSuggestion } from '../../hooks/useNameRuleSuggestion';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps } from '../forms/FieldError';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import { SMALL_TEXT } from '../templateStyles';
import RuleMatchCountDetails from './RuleMatchCountDetails';
import { takeableCount } from './ruleTakeText';
import { MERCHANT_RULE_METHOD_CHOICES, MERCHANT_RULE_METHOD_DESCRIPTIONS } from './merchantFields';

/**
 * Add merchant's "Matching rule": a rule suggested from the name as it is typed, its method and
 * text editable, what the server counts it would match (live), a checkbox to add it with the
 * merchant, and one to give the merchant those transactions once it is saved: those without a
 * merchant and those under merchants the import created (merged away when left with none).
 */
const MerchantNameRuleField: React.FC<{ suggestion: NameRuleSuggestion; hasName: boolean }> = ({ suggestion, hasName }) => {
  const baseId = useId();
  const methodId = `${baseId}-method`;
  const textId = `${baseId}-text`;
  const includeId = `${baseId}-include`;
  const applyId = `${baseId}-apply`;
  const { count } = suggestion;
  const error = suggestion.blocked ?? suggestion.problem;
  const canApply = suggestion.include && count !== null && takeableCount(count) > 0;

  return (
    <FormSection
      title="Matching rule"
      description="Imported transactions whose bank text matches the rule are given this merchant. Suggested from the name; nothing changes until you save."
    >
      <Flex asChild align="center" gap="2" gridColumn="1 / -1">
        <Text as="label" htmlFor={includeId} size="2">
          <Checkbox id={includeId} checked={suggestion.include} onCheckedChange={(checked) => suggestion.setInclude(checked === true)} />
          Also add this rule
        </Text>
      </Flex>
      <FormField label="Matching method" htmlFor={methodId} hint={MERCHANT_RULE_METHOD_DESCRIPTIONS[suggestion.method]}>
        <FormSelectRoot value={suggestion.method} onValueChange={(value) => suggestion.setMethod(value as CountedMerchantRuleMethod)} size="3">
          <Select.Trigger id={methodId} {...fieldErrorProps(methodId, undefined, fieldHintId(methodId))} />
          <Select.Content>
            {/* Not regex: what the import would do with one can't be counted here (the rules page has it). */}
            {COUNTED_MERCHANT_RULE_METHODS.map((value) => (
              <Select.Item key={value} value={value}>
                {MERCHANT_RULE_METHOD_CHOICES[value]}
              </Select.Item>
            ))}
          </Select.Content>
        </FormSelectRoot>
      </FormField>
      <FormField
        label="Matching text"
        htmlFor={textId}
        error={error}
        hint={
          suggestion.textEdited ? (
            <Button type="button" variant="ghost" size="1" onClick={suggestion.resetText}>
              Use the name instead
            </Button>
          ) : (
            'Made from the name: change it to what the bank writes.'
          )
        }
      >
        <TextField.Root
          id={textId}
          size="3"
          value={suggestion.text}
          maxLength={200}
          autoComplete="off"
          onChange={(event) => suggestion.setText(event.target.value)}
          {...fieldErrorProps(textId, error ?? undefined, fieldHintId(textId))}
        />
      </FormField>
      <Flex direction="column" gap="2" gridColumn="1 / -1" aria-live="polite">
        {!hasName && suggestion.text.trim() === '' ? (
          <Text color="gray" className={SMALL_TEXT}>
            Type the merchant’s name to see a rule for it.
          </Text>
        ) : suggestion.countFailed ? (
          <Text color="red" className={SMALL_TEXT}>
            Couldn’t count what this rule matches.
          </Text>
        ) : count === null ? (
          suggestion.counting ? (
            <Text color="gray" className={SMALL_TEXT}>
              Counting…
            </Text>
          ) : null
        ) : (
          <>
            <RuleMatchCountDetails count={count} />
            {suggestion.counting && (
              <Text color="gray" className={SMALL_TEXT}>
                Counting again…
              </Text>
            )}
          </>
        )}
      </Flex>
      {canApply && (
        <Flex asChild align="center" gap="2" gridColumn="1 / -1">
          <Text as="label" htmlFor={applyId} size="2">
            <Checkbox id={applyId} checked={suggestion.applyNow} onCheckedChange={(checked) => suggestion.setApplyNow(checked === true)} />
            {count.autoCreatedCount > 0
              ? `Give it the ${counted(takeableCount(count), 'match', 'matches')} without a merchant or under merchants the import created once it is saved`
              : `Give it the ${count.unmatchedCount > 500 ? 'newest 500 of the ' : ''}${counted(count.unmatchedCount, 'match', 'matches')} without a merchant once it is saved`}
          </Text>
        </Flex>
      )}
    </FormSection>
  );
};

export default MerchantNameRuleField;
