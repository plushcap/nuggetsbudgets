import React from 'react';
import { Box, Flex, RadioCards, Text } from '@radix-ui/themes';
import type { CostBasisMethod } from '@nuggets/shared';
import { METHOD_CHOICES, METHOD_ORDER } from './costBasisText';

/** The choice that sends no override: the account's own method. */
export const ACCOUNT_DEFAULT = 'account' as const;

interface MethodRadioCardsProps<Value extends string> {
  value: Value;
  onValueChange: (value: Value) => void;
  /** The list's name, for a screen reader ("Default cost-basis method"). */
  label: string;
  /** A first choice above the five methods (the override dialog's "Use the account's default"). */
  first?: { value: Value; label: string; hint: string } | undefined;
  disabled?: boolean;
}

/** A choice's radio dot: drawn, since RadioCards marks the chosen card by its border alone. */
const Dot: React.FC = () => (
  <Box
    as="span"
    aria-hidden="true"
    flexShrink="0"
    mt="1"
    width="14px"
    height="14px"
    className="rounded-full border border-[var(--gray-8)] group-data-[state=checked]:border-[4px] group-data-[state=checked]:border-[var(--gray-12)]"
  />
);

/**
 * The cost-basis methods as radio cards, each with its line: Edit account → Investments' default
 * method, and the override dialog (with "Use the account's default" first).
 */
export function MethodRadioCards<Value extends string>({ value, onValueChange, label, first, disabled = false }: MethodRadioCardsProps<Value>) {
  const choices: { value: string; label: string; hint: string }[] = [
    ...(first ? [first] : []),
    ...METHOD_ORDER.map((method: CostBasisMethod) => ({ value: method, ...METHOD_CHOICES[method] })),
  ];
  return (
    <RadioCards.Root value={value} onValueChange={(next) => onValueChange(next as Value)} columns="1" gap="2" aria-label={label} disabled={disabled}>
      {choices.map((choice) => (
        <RadioCards.Item key={choice.value} value={choice.value} className="group justify-start">
          <Flex gap="3" align="start" width="100%">
            <Dot />
            <Flex direction="column" minWidth="0">
              <Text weight="medium">{choice.label}</Text>
              <Text color="gray" className="note-text">
                {choice.hint}
              </Text>
            </Flex>
          </Flex>
        </RadioCards.Item>
      ))}
    </RadioCards.Root>
  );
}
