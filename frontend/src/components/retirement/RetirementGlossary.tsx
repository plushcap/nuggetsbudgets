import React from 'react';
import { Box, Button, Card, Flex, Text } from '@radix-ui/themes';
import { Collapsible } from 'radix-ui';
import { ChevronDown } from 'lucide-react';

/** The words the answers use, in plain language: the glossary's terms, in the order the cards use them. */
export const GLOSSARY: readonly { term: string; meaning: (target: number) => string }[] = [
  {
    term: 'Confidence',
    meaning: (target) =>
      `How sure the answer is, over many possible markets. At ${target}% confidence, the plan holds in at least ${target} of every 100 market paths simulated: the earliest retirement and the spending supported are the ones that do.`,
  },
  {
    term: 'Success rate',
    meaning: () => 'The share of the simulated market paths in which the plan, as it is, never runs short and ends at or above the target you set. “86% of market paths” means 86 in 100 of them.',
  },
  {
    term: 'Steady returns',
    meaning: () => 'One projection where every year earns the return set’s average, with no ups and downs. It is easier to follow year by year, but real markets vary, so it reads more hopeful than the confidence answer.',
  },
  {
    term: 'Today’s dollars',
    meaning: () =>
      'Amounts after inflation, as what they would buy today: $50,000 in 2045 in today’s dollars buys what $50,000 buys now. The answers are always in today’s dollars; the charts and the table can show future dollars instead.',
  },
  {
    term: 'Future dollars',
    meaning: () => 'Each year’s amounts as that year’s own dollars, grown by the plan’s inflation: the figures a statement would show then.',
  },
  {
    term: 'Full retirement age',
    meaning: () =>
      'The age Social Security pays a person’s full benefit: 67 for anyone born in 1960 or later, a little earlier before then. Claiming earlier pays less a month for life; waiting until 70 pays more.',
  },
];

/**
 * "What these mean": the answers' words in plain language, folded away until asked for (by its
 * own button, or the one beside the answer cards, which opens it and moves the focus here).
 */
const RetirementGlossary: React.FC<{ target: number; open: boolean; onOpenChange: (open: boolean) => void; anchor: React.Ref<HTMLDivElement> }> = ({ target, open, onOpenChange, anchor }) => (
  <Card size="2" ref={anchor} tabIndex={-1}>
    <Collapsible.Root open={open} onOpenChange={onOpenChange}>
      <Collapsible.Trigger asChild>
        <Button variant="ghost" color="gray" size="2" highContrast>
          What these mean
          <ChevronDown size={15} aria-hidden="true" className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
        </Button>
      </Collapsible.Trigger>
      <Collapsible.Content>
        <Box asChild mt="3">
          <dl aria-label="What these mean">
            {GLOSSARY.map(({ term, meaning }) => (
              <Flex key={term} direction="column" gap="1" mb="3">
                <Text asChild size="2" weight="bold">
                  <dt>{term}</dt>
                </Text>
                <Text asChild size="2" color="gray" m="0">
                  <dd>{meaning(target)}</dd>
                </Text>
              </Flex>
            ))}
          </dl>
        </Box>
      </Collapsible.Content>
    </Collapsible.Root>
  </Card>
);

export default RetirementGlossary;
