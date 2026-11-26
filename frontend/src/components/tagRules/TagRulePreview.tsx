import React from 'react';
import { Box, Flex, Text } from '@radix-ui/themes';
import { tagRuleAppliesTo, type TagRuleAppliesTo } from '@nuggets/shared';
import SectionCard from '../SectionCard';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import { Money } from '../LedgerMoneyFormat';
import { formatCalendarDate } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import type { TagRuleTestResult } from '../../services/api/tagRules';

interface TagRulePreviewProps {
  appliesTo: TagRuleAppliesTo;
  /** The last answer of POST /tag-rules/test (kept while the next loads); undefined before one. */
  result: TagRuleTestResult | undefined;
  /** Whether an answer for the conditions as they are now is on its way. */
  loading: boolean;
  error: unknown;
  /** Why the conditions can't be tested as they are (unfinished, or wrong); null when they can. */
  blocked: string | null;
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * The editor's side panel: what the conditions match now, asked of the server as they change
 * (debounced): how many transactions (and for a budget items rule, budget items), the latest
 * transactions among them, and the budget items. Until the conditions can be tested it says why.
 */
const TagRulePreview: React.FC<TagRulePreviewProps> = ({ appliesTo, result, loading, error, blocked }) => {
  const status = blocked
    ? null
    : loading
      ? 'Checking…'
      : error
        ? apiErrorMessage(error, 'Could not check what the conditions match')
        : null;

  return (
    <>
      <SectionCard label="What it matches now" description="Updated as you change the conditions." padded>
        <Flex direction="column" gap="3" aria-live="polite">
          {blocked ? (
            <Text as="p" size="2" color="gray">
              {blocked}
            </Text>
          ) : (
            result && (
              <KeyValueList
                density="compact"
                items={[
                  { label: 'Transactions', value: result.matches.transactions.toLocaleString() },
                  ...(appliesTo === tagRuleAppliesTo.enum.budget_items ? [{ label: 'Budget items', value: result.matches.budget_items.toLocaleString() }] : []),
                ]}
              />
            )
          )}
          {status && (
            <Text as="p" size="1" color={error && !loading ? 'red' : 'gray'}>
              {status}
            </Text>
          )}
        </Flex>
      </SectionCard>

      {!blocked && result && appliesTo === tagRuleAppliesTo.enum.budget_items && result.budget_items.length > 0 && (
        <SectionCard label="Budget items" count={count(result.budget_items.length, 'item', 'items')} padded>
          <Flex direction="column" gap="1" asChild>
            <ul aria-label="Matching budget items">
              {result.budget_items.map((item) => (
                <Text as="span" key={item.uuid} size="2" asChild>
                  <li>{item.name}</li>
                </Text>
              ))}
            </ul>
          </Flex>
        </SectionCard>
      )}

      {!blocked && result && result.sample.length > 0 && (
        <SectionCard
          label="Latest matching transactions"
          padded
          description={result.matches.transactions > result.sample.length ? `The latest ${result.sample.length} of ${result.matches.transactions.toLocaleString()}.` : undefined}
        >
          <KeyValueList density="compact">
            {result.sample.map((transaction) => (
              <KeyValueRow
                key={transaction.uuid}
                label={
                  <>
                    <Box as="span" display="block">
                      <Text size="2">{transaction.merchant_name || transaction.description || 'No description'}</Text>
                    </Box>
                    <Box as="span" display="block">
                      <Text size="1" color="gray">
                        {formatCalendarDate(transaction.transaction_date, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                        {transaction.account_name ? ` · ${transaction.account_name}` : ''}
                        {transaction.budget_item_name ? ` · ${transaction.budget_item_name}` : ''}
                      </Text>
                    </Box>
                  </>
                }
                value={<Money amount={transaction.amount} tone="signed" />}
              />
            ))}
          </KeyValueList>
        </SectionCard>
      )}
    </>
  );
};

export default TagRulePreview;
