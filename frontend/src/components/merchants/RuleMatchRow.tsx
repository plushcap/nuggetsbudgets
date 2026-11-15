import React from 'react';
import { Checkbox, Flex, Table, Text } from '@radix-ui/themes';
import type { MerchantRuleMatch } from '../../hooks/useMerchantRuleTest';
import { MEDIUM_DATE, formatCalendarDate } from '../../utils/dateUtils';
import { Money } from '../LedgerMoneyFormat';
import { MoneyCell, TableRow } from '../TableCard';
import { SMALL_TEXT, cx } from '../templateStyles';
import { describeMerchantRule } from './merchantRuleTest';

/** The Rule column's cells, shown from a 512px card; under it the rule is a line of the transaction cell. */
export const RULE_COLUMN = '@max-lg:hidden';
const RULE_FOLDED = '@lg:hidden';

interface RuleMatchRowProps {
  match: MerchantRuleMatch;
  selected: boolean;
  onToggle: (transactionId: number) => void;
}

/** A transaction the merchant's rules match, as a row: its checkbox, what it is, which rule matched, and its amount. */
const RuleMatchRow: React.FC<RuleMatchRowProps> = ({ match, selected, onToggle }) => (
  <TableRow align="center">
    <Table.Cell width="1%">
      <Checkbox checked={selected} onCheckedChange={() => onToggle(match.id)} aria-label={`Select ${match.description}`} />
    </Table.Cell>
    <Table.RowHeaderCell>
      <Flex direction="column" minWidth="0">
        <Text weight="medium">{match.description}</Text>
        <Text color="gray" className={SMALL_TEXT}>
          {match.account_name} · {formatCalendarDate(match.transaction_date, 'en-US', MEDIUM_DATE)} · <Text className="capitalize">{match.type}</Text>
        </Text>
        {/* In a narrow card (a phone) the Rule column folds in here, so the amount stays in view. */}
        <Text color="gray" className={cx(SMALL_TEXT, RULE_FOLDED)}>
          {describeMerchantRule(match.matchingRule)}
        </Text>
      </Flex>
    </Table.RowHeaderCell>
    <Table.Cell className={RULE_COLUMN}>
      <Text color="gray" className={SMALL_TEXT}>
        {describeMerchantRule(match.matchingRule)}
      </Text>
    </Table.Cell>
    <MoneyCell>
      <Money amount={match.amount} tone="signed" />
    </MoneyCell>
  </TableRow>
);

export default RuleMatchRow;
