import React from 'react';
import { Flex, Text } from '@radix-ui/themes';
import type { MerchantRuleMatchCount } from '@nuggets/shared';
import { counted } from '@nuggets/shared';
import { MEDIUM_DATE, formatCalendarDate } from '../../utils/dateUtils';
import { Money } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import { SMALL_TEXT } from '../templateStyles';
import { autoCreatedSummary } from './ruleTakeText';

interface RuleMatchCountDetailsProps {
  count: MerchantRuleMatchCount;
  /** The merchant the rule is for; none on Add merchant (the merchant isn't saved yet). */
  merchantName?: string | undefined;
}

/**
 * What a rule not saved yet would match, as the server counted it: how many imported
 * transactions without a merchant, how many the merchant has already, how many are under
 * merchants the import created (named: a rule may take those), a caution naming the other
 * merchants whose transactions it also matches, and a few of the transactions it would give the
 * merchant. The bank's text, and the names the import made from it, are shown as text.
 */
const RuleMatchCountDetails: React.FC<RuleMatchCountDetailsProps> = ({ count, merchantName }) => {
  const others = count.otherMerchants.map((m) => `${m.name} (${m.count.toLocaleString()})`).join(', ');
  const unnamed = count.otherMerchantCount - count.otherMerchants.reduce((sum, m) => sum + m.count, 0);
  return (
    <Flex direction="column" gap="2">
      <Text color="gray" className={SMALL_TEXT}>
        {count.unmatchedCount === 0
          ? 'Matches no imported transaction without a merchant in the last 12 months.'
          : `Matches ${counted(count.unmatchedCount, 'imported transaction', 'imported transactions')} without a merchant in the last 12 months.`}
        {merchantName && count.thisMerchantCount > 0 ? ` ${counted(count.thisMerchantCount, 'is', 'are')} already ${merchantName}’s.` : ''}
      </Text>
      {count.autoCreatedCount > 0 && (
        <Text color="gray" className={SMALL_TEXT}>
          {autoCreatedSummary(count)}
        </Text>
      )}
      {count.otherMerchantCount > 0 && (
        <Notice tone="warn" title={`Also matches ${counted(count.otherMerchantCount, 'transaction', 'transactions')} of other merchants`}>
          {others}
          {unnamed > 0 ? `, and ${counted(unnamed, 'more', 'more')}` : ''}. They keep their merchant, but future imports like them may come here instead.
        </Notice>
      )}
      {count.examples.length > 0 && (
        <Flex direction="column" gap="1" asChild>
          <ul aria-label="Examples" className="m-0 list-none p-0">
            {count.examples.map((example) => (
              <li key={example.id}>
                <Flex gap="3" justify="between" align="baseline">
                  <Text className={`${SMALL_TEXT} truncate`} title={example.bank_text ?? undefined}>
                    {example.bank_text ?? '(no bank text)'}
                  </Text>
                  <Flex gap="3" align="baseline" flexShrink="0">
                    <Text color="gray" className={SMALL_TEXT}>
                      {formatCalendarDate(example.transaction_date, 'en-US', MEDIUM_DATE)}
                    </Text>
                    <Text className={SMALL_TEXT}>
                      <Money amount={example.amount} tone="signed" />
                    </Text>
                  </Flex>
                </Flex>
              </li>
            ))}
          </ul>
        </Flex>
      )}
    </Flex>
  );
};

export default RuleMatchCountDetails;
