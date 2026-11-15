import React, { useId, useMemo, useState } from 'react';
import { Box, Button, Text, TextField } from '@radix-ui/themes';
import type { Merchant, MerchantRule } from '../../services/api';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import SectionCard from '../SectionCard';
import SettingsSection from '../SettingsSection';
import { fieldErrorProps } from '../forms/FieldError';
import { SMALL_TEXT } from '../templateStyles';
import { describeMerchantRule, testMerchantRuleText } from './merchantRuleTest';
import { regexRuleVerdicts, type RegexVerdict } from '../../utils/userRegex';

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * The merchant rules page's side panel: a bank description, tried against this merchant's
 * rules in the page (merchantRuleTest.ts), and the rule that would match it. Nothing is saved
 * or sent.
 */
const MerchantRuleSampleTest: React.FC<{ merchant: Merchant; rules: readonly MerchantRule[] }> = ({ merchant, rules }) => {
  const baseId = useId();
  const formId = `${baseId}-form`;
  const sampleId = `${baseId}-sample`;
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  // The text last tested, with what the regex rules' patterns made of it (run off the page's thread).
  const [tested, setTested] = useState<{ sample: string; regexVerdicts: Map<number, RegexVerdict> } | null>(null);
  const [testing, setTesting] = useState(false);

  // From the rules as they are now, so the answer follows a rule added after the test (a regex
  // rule added since counts as not tested until the text is tried again).
  const result = useMemo(() => (tested === null ? null : testMerchantRuleText(rules, tested.sample, tested.regexVerdicts)), [tested, rules]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const typed = text.trim();
    if (!typed) {
      setError('Enter a bank description to test.');
      document.getElementById(sampleId)?.focus();
      return;
    }
    setError(undefined);
    setTesting(true);
    try {
      setTested({ sample: typed, regexVerdicts: await regexRuleVerdicts(rules, typed) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <SettingsSection
        title="Test rules"
        actions={
          <Button size="3" type="submit" form={formId} loading={testing}>
            Test
          </Button>
        }
      >
        <form id={formId} onSubmit={(event) => void submit(event)} noValidate>
          <FormSection columns={1}>
            <FormField label="Bank description" htmlFor={sampleId} error={error} hint="The payee the bank sends, or the description when it sends none.">
              <TextField.Root
                id={sampleId}
                size="3"
                value={text}
                onChange={(event) => setText(event.target.value)}
                {...fieldErrorProps(sampleId, error, fieldHintId(sampleId))}
              />
            </FormField>
          </FormSection>
        </form>
      </SettingsSection>

      {result && (
        <SectionCard label="Result" padded>
          <Box role="status">
            <KeyValueList>
              <KeyValueRow label="Matched by" value={result.winner ? describeMerchantRule(result.winner) : 'No rule here matches'} />
              {result.winner && <KeyValueRow label="Merchant" value={merchant.name} tone="green" />}
              {result.alsoMatching > 0 && <KeyValueRow label="Also match" value={plural(result.alsoMatching, 'more rule', 'more rules')} />}
              {result.untested > 0 && <KeyValueRow label="Not tested here" value={plural(result.untested, 'regex rule', 'regex rules')} />}
            </KeyValueList>
            <Text as="p" color="gray" mt="3" className={SMALL_TEXT}>
              {result.winner
                ? 'Only this merchant’s rules are tried here. An import ranks every merchant’s rules together, so a more exact rule of another merchant comes first.'
                : 'Without a matching rule, an import uses the merchant with that exact name, or adds one.'}
            </Text>
          </Box>
        </SectionCard>
      )}
    </>
  );
};

export default MerchantRuleSampleTest;
