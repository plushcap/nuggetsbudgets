import React, { useId, useMemo, useState } from 'react';
import { Box, Button, Select, Text, TextField } from '@radix-ui/themes';
import type { BudgetItemMatchingRule } from '../../services/api';
import CurrencyInput from '../CurrencyInput';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import SectionCard from '../SectionCard';
import SettingsSection from '../SettingsSection';
import { fieldErrorProps } from '../forms/FieldError';
import { SMALL_TEXT } from '../templateStyles';
import { describeRule, testMatchingRules, type RuleSample } from './matchingRuleTest';
import { regexRuleVerdicts, type RegexVerdict } from '../../utils/userRegex';

interface BudgetRuleTestPanelProps {
  /** The panel's heading: "Test these rules" on a budget item's page, "Test all rules" in settings. */
  title: string;
  /** Every matching rule of the ledger: the rule that wins may be another budget item's. */
  rules: readonly BudgetItemMatchingRule[];
  /** The budget items nothing new is filed under (their rules don't run). */
  archivedItemIds: ReadonlySet<number>;
  /** On a budget item's page: the item, so the result says how its own rules fare. */
  focusItem?: { id: number; name: string } | undefined;
}

const NO_MERCHANT = 'none';

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * The rules pages' test panel: a sample description and amount, tried against the rules the
 * page has as an import would try them (matchingRuleTest.ts), and which rule would win. It
 * reads only; nothing is saved or sent.
 */
const BudgetRuleTestPanel: React.FC<BudgetRuleTestPanelProps> = ({ title, rules, archivedItemIds, focusItem }) => {
  const baseId = useId();
  const formId = `${baseId}-form`;
  const descriptionId = `${baseId}-description`;
  const amountId = `${baseId}-amount`;
  const merchantId = `${baseId}-merchant`;
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [merchant, setMerchant] = useState(NO_MERCHANT);
  const [descriptionError, setDescriptionError] = useState<string>();
  // The sample last tested, with what the regex rules' patterns made of it (run off the page's thread).
  const [tested, setTested] = useState<{ sample: RuleSample; regexVerdicts: Map<number, RegexVerdict> } | null>(null);
  const [testing, setTesting] = useState(false);

  // A rule tied to a merchant only runs on that merchant's transactions, so the sample can name one.
  const merchants = useMemo(() => {
    const byId = new Map<number, string>();
    for (const rule of rules) {
      if (rule.merchant_id !== null && rule.merchant_name) byId.set(rule.merchant_id, rule.merchant_name);
    }
    return [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [rules]);

  // From the rules as they are now, so the answer follows an edit made after the test (a regex
  // rule added since counts as not tested until the sample is tried again).
  const result = useMemo(
    () => (tested ? testMatchingRules(rules, tested.sample, archivedItemIds, tested.regexVerdicts) : null),
    [tested, rules, archivedItemIds],
  );

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = description.trim();
    if (!text) {
      setDescriptionError('Enter a description to test.');
      document.getElementById(descriptionId)?.focus();
      return;
    }
    setDescriptionError(undefined);
    const sample = { description: text, amount, merchantId: merchant === NO_MERCHANT ? null : Number(merchant) };
    setTesting(true);
    try {
      setTested({ sample, regexVerdicts: await regexRuleVerdicts(rules, text) });
    } finally {
      setTesting(false);
    }
  };

  const winner = result?.winner ?? null;
  const ownRuleAlsoMatches = !!focusItem && !!result && result.others.some((rule) => rule.budget_item_id === focusItem.id);

  return (
    <>
      <SettingsSection
        title={title}
        actions={
          <Button size="3" type="submit" form={formId} loading={testing}>
            Test
          </Button>
        }
      >
        <form id={formId} onSubmit={(event) => void submit(event)} noValidate>
          <FormSection columns={1}>
            <FormField label="Sample description" htmlFor={descriptionId} error={descriptionError} hint="As the bank writes it on an imported transaction.">
              <TextField.Root
                id={descriptionId}
                size="3"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                {...fieldErrorProps(descriptionId, descriptionError, fieldHintId(descriptionId))}
              />
            </FormField>
            <FormField label="Amount" htmlFor={amountId}>
              <CurrencyInput id={amountId} size="3" value={amount} onChange={(value) => setAmount(value)} />
            </FormField>
            {merchants.length > 0 && (
              <FormField label="Merchant (optional)" htmlFor={merchantId} hint="Rules tied to a merchant only run on its transactions.">
                <Select.Root size="3" value={merchant} onValueChange={setMerchant}>
                  <Select.Trigger id={merchantId} {...fieldErrorProps(merchantId, undefined, fieldHintId(merchantId))} />
                  <Select.Content>
                    <Select.Item value={NO_MERCHANT}>No merchant</Select.Item>
                    {merchants.map((option) => (
                      <Select.Item key={option.id} value={String(option.id)}>
                        {option.name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FormField>
            )}
          </FormSection>
        </form>
      </SettingsSection>

      {result && (
        <SectionCard label="Result" padded>
          <Box role="status">
            <KeyValueList>
              <KeyValueRow label="Rule" value={winner ? describeRule(winner) : 'No rule matches'} />
              {winner && (
                <KeyValueRow
                  label="Files under"
                  value={winner.budget_item_name ?? 'Unknown'}
                  {...(focusItem && winner.budget_item_id === focusItem.id ? { tone: 'green' as const } : {})}
                />
              )}
              {winner && <KeyValueRow label="Priority" value={winner.priority ?? '—'} />}
              {focusItem && winner && winner.budget_item_id !== focusItem.id && (
                <KeyValueRow
                  label={focusItem.name}
                  value={ownRuleAlsoMatches ? 'Its rule matches, but runs later' : 'None of its rules match'}
                  tone="amber"
                />
              )}
              {result.others.length > 0 && <KeyValueRow label="Also match" value={plural(result.others.length, 'more rule', 'more rules')} />}
              {result.needAmount.length > 0 && (
                <KeyValueRow label="Need an amount" value={plural(result.needAmount.length, 'rule with a range', 'rules with a range')} tone="amber" />
              )}
              {result.untested.length > 0 && (
                <KeyValueRow label="Not tested here" value={plural(result.untested.length, 'regex rule', 'regex rules')} />
              )}
            </KeyValueList>
            <Text as="p" color="gray" mt="3" className={SMALL_TEXT}>
              {result.needAmount.length > 0
                ? 'Enter an amount to try the rules that only take a range of amounts.'
                : !winner
                  ? 'With no rule, an import may still choose a budget item from the merchant’s history or a similar name.'
                  : 'The first matching rule wins: a merchant’s rules first, then by priority.'}
            </Text>
          </Box>
        </SectionCard>
      )}
    </>
  );
};

export default BudgetRuleTestPanel;
