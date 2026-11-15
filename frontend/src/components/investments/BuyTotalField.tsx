import React from 'react';
import { Flex, Text } from '@radix-ui/themes';
import { FormField } from '../FormSection';
import { Money } from '../LedgerMoneyFormat';
import { scaled } from '../templateStyles';

/** The buy form's total: the id of its figure, and of the fields it is worked out from. */
export const BUY_TOTAL_ID = 'buy-total';

/**
 * What the buy costs, worked out as its shares, price and fees are typed: a figure in a
 * field's place that can't be typed in (a tinted box, not an input), "—" until there is one.
 */
const BuyTotalField: React.FC<{ amount: string | null }> = ({ amount }) => (
  <FormField label="Total" htmlFor={BUY_TOTAL_ID} labelId={`${BUY_TOTAL_ID}-label`} hint="Shares × price, plus fees.">
    <Flex
      asChild
      align="center"
      height={scaled(40)}
      px="3"
      className="rounded-[var(--radius-2)] border border-[var(--hairline)] bg-[var(--surface-subtle)]"
    >
      <output id={BUY_TOTAL_ID} aria-labelledby={`${BUY_TOTAL_ID}-label`} htmlFor="buy-shares buy-price buy-fees">
        <Text size="3" weight="bold">
          <Money amount={amount} />
        </Text>
      </output>
    </Flex>
  </FormField>
);

export default BuyTotalField;
